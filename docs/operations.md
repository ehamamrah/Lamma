# Operations

## Services

| Service | Image | Notes |
| --- | --- | --- |
| `postgres` | postgres:17-alpine (pinned by digest) | Persistent `pgdata` volume. The owner role runs migrations; `lamma_app` has data access only |
| `redis` | redis:8-alpine | No persistence. Holds rate limits, chat history and pub/sub only. The `default` user is off; the app user `lamma` cannot run `@dangerous` commands (`CONFIG`, `FLUSHALL`, `KEYS`, `DEBUG`) |
| `migrate` | `lamma/api` | One-shot `api migrate up`, run before the API starts |
| `livekit` | livekit-server v1.13.11 | SFU plus TURN. Rooms are never auto-created |
| `api` | `lamma/api` (distroless, non-root, read-only) | `:8000` HTTP (edge and data networks); metrics on `172.30.1.20:9090`, the data network only |
| `web` | `lamma/web` (unprivileged Nginx, read-only) | Serves the SPA, proxies `/api`, sets security headers. Fixed IP `172.30.0.10` |

Two networks keep internet-facing services away from the data stores:

| Network | Members | Notes |
| --- | --- | --- |
| `lamma` (edge, `172.30.0.0/24`) | web, livekit, api | Nginx and LiveKit cannot reach Postgres or Redis |
| `data` (`172.30.1.0/24`) | api, migrate, postgres, redis | `internal: true` in production (no route out). Dev keeps egress so test containers (`--network lamma_data`) can fetch Go modules |

**IPv6 clients behind Docker:** with Docker's default `userland-proxy` and an
IPv4-only bridge, IPv6 clients reach Nginx from the bridge gateway, so they
would all share one rate-limit key. Before serving IPv6, set
`"userland-proxy": false` and `"ip6tables": true` in the daemon config (or
put a PROXY-protocol load balancer in front) and check `$remote_addr` once
from an IPv6 client.

Nginx also caps each client address at 128 app connections (64 on the RTC
host) and 20 API requests per second (burst 80), with `keepalive_timeout 15s`.
These are deliberately loose because an office NAT shares one address; the
API's own per-address limits are the fine-grained ones.

Start order is enforced by health checks:
postgres → migrate → redis and livekit → api → web.

## Local

```sh
docker compose up --build          # dev overlay loads automatically
docker compose logs -f api         # JSON logs
docker compose down -v             # stop and wipe data
```

## Production

1. Get TLS certificates for the app domain (`app.crt`/`app.key`) and the RTC
   domain (`rtc.crt`/`rtc.key`), plus a TURN certificate (`turn.crt`/`turn.key`),
   all in `TLS_CERT_DIR`.
2. Create `.env` from `.env.example`. Generate every secret with
   `openssl rand -base64 48`, and set `APP_ENV=production`,
   `PUBLIC_BASE_URL=https://…`, `LIVEKIT_PUBLIC_URL=wss://rtc.…`,
   `TRUSTED_PROXY_CIDRS`, `COOKIE_SECURE=true`, `LIVEKIT_USE_EXTERNAL_IP=true`,
   `LIVEKIT_TURN_DOMAIN`, and `LIVEKIT_TURN_TLS_PORT=5349`.
3. Start it:

```sh
docker compose -f compose.yaml -f compose.prod.yaml up -d --build
```

The API refuses to start in production with weak or dev secrets, insecure
cookies, missing trusted proxies, or non-https/wss public URLs.

### Scaling

The API is stateless. Run more replicas behind Nginx; Redis coordinates
rate limits and waiting-room events, and Postgres `SKIP LOCKED` keeps
maintenance work from being duplicated. LiveKit runs as a single node here.
To run LiveKit as multiple nodes, follow LiveKit's own guide (it adds its
Redis config).

## LiveKit networking

HTTP ports alone are **not** enough for video. Open:

| Port | Proto | Why |
| --- | --- | --- |
| 443 | TCP | App (Nginx) and LiveKit signalling (`wss://rtc.…` through Nginx) |
| 7882 | UDP | WebRTC media (single-port mux). This is the main media path |
| 7881 | TCP | ICE over TCP, used when UDP is blocked |
| 3478 | UDP | TURN over UDP |
| 5349 | TCP | TURN over TLS, for strict corporate networks (ideally 443 on a separate IP) |

- **Local:** `NODE_IP=127.0.0.1` with `use_external_ip: false`. For LAN
  testing, set `LIVEKIT_NODE_IP` and `LIVEKIT_PUBLIC_URL` to your LAN IP.
- **Production:** `LIVEKIT_USE_EXTERNAL_IP=true` (STUN discovery), or set
  `LIVEKIT_NODE_IP` to the public IP.
- **TURN restrictions:** TURN may not relay to private, loopback,
  link-local, CGNAT or the stack's own network (`deny_peer_cidrs` in
  `compose.yaml`).
- **Webhooks:** LiveKit posts webhooks to
  `http://api:8000/internal/livekit/webhook` on the internal network. Nginx
  never exposes `/internal`.
- **Tuning:** for production, raise the kernel UDP buffer:
  `sysctl -w net.core.rmem_max=5000000`.

## Database migrations

Migrations are embedded in the API binary (`backend/db/migrations`) and run
by the `migrate` service on every `up`.

```sh
docker compose run --rm migrate migrate up     # apply
docker compose run --rm migrate migrate down   # roll back one step
```

To add a migration, create the next numbered pair
`NNNNNN_name.up.sql` / `.down.sql`, then run `scripts/sqlc.sh` if any
queries change.

Migrations that drop or rename columns break API replicas still running the
old code (sqlc expands `SELECT *` into explicit columns). For those, stop the
API, migrate, then start the new version. `000002_unlimited_participants`
(drops `meetings.max_participants`) is one of them:

```sh
docker compose stop api
docker compose up -d --build   # migrate runs before the new api starts
```

## Environment variables

Defaults are in [.env.example](../.env.example) and
`backend/internal/platform/config`.

| Variable | Default (dev) | Purpose |
| --- | --- | --- |
| `APP_ENV` | `production` in the binary, `development` in compose | Turns on HSTS and the production guards |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | Meeting URLs and the CSRF origin |
| `DATABASE_URL` / `DATABASE_MIGRATE_URL` | — | App role / owner role |
| `DB_MAX_CONNS` | 20 | pgx pool size |
| `REDIS_URL` | — | Redis connection |
| `LIVEKIT_URL` / `LIVEKIT_PUBLIC_URL` | `http://livekit:7880` / `ws://localhost:7880` | Server API URL / browser URL |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | dev values | Secret is at least 32 bytes in production |
| `LIVEKIT_TOKEN_TTL` | `2m` | JWT lifetime, which is also the seat lease (30s–5m) |
| `LIVEKIT_CALL_TIMEOUT` | `3s` | Per LiveKit API call |
| `ORIGIN_HASH_KEY` | dev value | HMAC key for client-origin hashes and rate-limit keys |
| `COOKIE_SECURE` | `false` in dev | Must be `true` in production |
| `TRUSTED_PROXY_CIDRS` | `172.30.0.10/32` | Peers whose `X-Forwarded-For` is trusted |
| `CORS_ALLOWED_ORIGINS` | empty | Extra allowed origins (https only in production) |
| `MEETING_DEFAULT_TTL` / `MEETING_MAX_TTL` / `MEETING_RETENTION` | `24h` / `168h` / `168h` | Meeting lifetime and data retention |
| `RATE_LIMIT_*` | see `.env.example` | `N/period`, e.g. `10/m`, `5/15m` |
| `RATE_LIMIT_GENERAL` / `RATE_LIMIT_GENERAL_IP` | `120/m` / `600/m` | General budget per session (per IP without one), behind a coarse per-IP ceiling checked before the session lookup |
| `RATE_LIMIT_CREATE` / `RATE_LIMIT_CREATE_NET` | `10/h` / `30/h` | Meeting creation per IP (/64) and per network (/48) |
| `RATE_LIMIT_PASSWORD_*` | `NET=30/h`, `FAILURES=30/h`, `CHANGE=5/10m` | Private-meeting brute-force controls (see security.md) |
| `ARGON2_MAX_CONCURRENT` | `GOMAXPROCS` | Password-hashing slots (19 MiB each) |
| `API_MEM_LIMIT` | `1g` | API container memory limit |
| `BREAKER_FAILURE_THRESHOLD` / `BREAKER_OPEN_TIMEOUT` | 5 / `30s` | LiveKit circuit breakers |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | empty | Turns on trace export (host:port) |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

## Observability

- **Logs:** JSON on stdout, with `request_id`, `trace_id`, `meeting_id` (the
  internal UUID) and `participant_id`. Secrets, codes and names are redacted.
- **Metrics:** `api:9090/metrics` (internal). `meetings_active` and
  `participants_in_room` are global values, so aggregate them with `max()`.
- **Health:** `/health/live` (process only) and `/health/ready` (fails only
  on Postgres or while draining; Redis and LiveKit status is reported in the
  body).

## Migration notes

- **000003** builds an index with `CREATE INDEX CONCURRENTLY`, which cannot
  run in a transaction. If it fails partway it leaves an INVALID index and
  the migration marked dirty. Recover with
  `DROP INDEX CONCURRENTLY IF EXISTS participants_admitted_origin;` and
  `UPDATE schema_migrations SET version = 2, dirty = false;` (as the owner),
  then run `api migrate up` again.
- **000004/000005** add a CHECK constraint `NOT VALID` and validate it in a
  separate step, so the audit table is never scanned under an exclusive lock.
