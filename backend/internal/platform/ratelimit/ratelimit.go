// Package ratelimit implements distributed GCRA rate limiting on Redis with a
// per-policy failure mode (PLAN.md §7, §10).
package ratelimit

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"hash"
	"io"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-redis/redis_rate/v10"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
	"golang.org/x/time/rate"

	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
	"github.com/ehamamrah/lamma/backend/internal/platform/clientip"
	"github.com/ehamamrah/lamma/backend/internal/platform/config"
	"github.com/ehamamrah/lamma/backend/internal/platform/httpx"
)

const (
	// redisBudget bounds the time a request waits on Redis for a decision.
	redisBudget = 150 * time.Millisecond
	// skipWindow stops consulting Redis briefly after an error, so a
	// blackholed Redis does not add latency to every request.
	skipWindow = time.Second
	// maxFallbackKeys bounds the per-replica fallback limiter's memory.
	maxFallbackKeys = 10000
)

// Policy is a named rate with a failure mode for Redis outages.
type Policy struct {
	Name       string
	Rate       config.Rate
	FailClosed bool // abuse-sensitive: reject when Redis is down
}

// Limiter enforces policies; safe for concurrent use.
type Limiter struct {
	gcra       *redis_rate.Limiter
	secret     []byte
	macs       sync.Pool // hash.Hash keyed with secret, reused across calls
	rejections *prometheus.CounterVec
	skipUntil  atomic.Int64
	inFallback atomic.Bool // fallback buckets exist; dropped once Redis answers
	mu         sync.Mutex
	fallback   map[string]*rate.Limiter
}

// New creates a Limiter backed by rdb. Keys are HMAC'd with secret so no raw
// client addresses are stored in Redis.
func New(rdb *redis.Client, secret []byte, rejections *prometheus.CounterVec) *Limiter {
	l := &Limiter{
		gcra:       redis_rate.NewLimiter(rdb),
		secret:     secret,
		rejections: rejections,
		fallback:   make(map[string]*rate.Limiter),
	}
	l.macs.New = func() any { return hmac.New(sha256.New, secret) }
	return l
}

var errUnavailable = apperr.New(apperr.KindUnavailable, "rate_limit_unavailable",
	"Temporarily unavailable. Try again shortly.").WithRetry(5 * time.Second)

// Allow consumes one unit of p for key. It returns an *apperr.Error on rejection.
func (l *Limiter) Allow(ctx context.Context, p Policy, key string) error {
	id := l.hashKey(p.Name, key)
	if time.Now().UnixNano() < l.skipUntil.Load() {
		return l.degraded(ctx, p, id, nil)
	}
	res, err := l.allowRedis(ctx, p, id)
	if err != nil && ctx.Err() != nil {
		return errUnavailable // the caller went away; not a Redis failure
	}
	if err != nil {
		l.skipUntil.Store(time.Now().Add(skipWindow).UnixNano())
		return l.degraded(ctx, p, id, err)
	}
	if l.inFallback.Load() {
		l.dropFallback()
	}
	if res.Allowed > 0 {
		return nil
	}
	return l.reject(p, res.RetryAfter)
}

func (l *Limiter) allowRedis(ctx context.Context, p Policy, id string) (*redis_rate.Result, error) {
	ctx, cancel := context.WithTimeout(ctx, redisBudget)
	defer cancel()
	return l.gcra.Allow(ctx, redisKey(p, id), gcraLimit(p))
}

func redisKey(p Policy, id string) string { return "rl:" + p.Name + ":" + id }

func gcraLimit(p Policy) redis_rate.Limit {
	return redis_rate.Limit{Rate: p.Rate.Count, Burst: p.Rate.Count, Period: p.Rate.Period}
}

func (l *Limiter) hashKey(policy, key string) string {
	mac := l.macs.Get().(hash.Hash) //nolint:forcetypeassert // pool only holds hash.Hash
	defer l.macs.Put(mac)
	mac.Reset()
	_, _ = io.WriteString(mac, policy)
	_, _ = mac.Write([]byte{0})
	_, _ = io.WriteString(mac, key)
	var sum [sha256.Size]byte
	var out [32]byte
	hex.Encode(out[:], mac.Sum(sum[:0])[:16])
	return string(out[:])
}

func (l *Limiter) reject(p Policy, retryAfter time.Duration) error {
	l.rejections.WithLabelValues(p.Name).Inc()
	return apperr.ErrRateLimited.WithRetry(max(retryAfter, time.Second))
}

// degraded applies the policy's failure mode while Redis is unavailable:
// fail-closed policies reject; fail-open ones use a per-client in-memory limiter.
func (l *Limiter) degraded(ctx context.Context, p Policy, id string, err error) error {
	if err != nil {
		slog.WarnContext(ctx, "rate limiter degraded", slog.String("policy", p.Name), slog.Any("error", err))
	}
	if p.FailClosed {
		return errUnavailable
	}
	lim := l.fallbackFor(p, id)
	if lim == nil || lim.Allow() {
		return nil // map full: fail open, as the policy asks
	}
	return l.reject(p, p.Rate.Period/time.Duration(p.Rate.Count))
}

// dropFallback forgets per-replica buckets once Redis is authoritative again.
func (l *Limiter) dropFallback() {
	l.mu.Lock()
	defer l.mu.Unlock()
	clear(l.fallback)
	l.inFallback.Store(false)
}

func (l *Limiter) fallbackFor(p Policy, id string) *rate.Limiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.inFallback.Store(true)
	if lim, ok := l.fallback[id]; ok {
		return lim
	}
	if len(l.fallback) >= maxFallbackKeys {
		// Full: existing buckets are kept (clearing would let address cycling
		// reset everyone), and new keys are not tracked. A shared overflow
		// bucket would throttle every new client and protect nothing; only
		// fail-open policies get here, and Nginx still limits per address.
		return nil
	}
	lim := rate.NewLimiter(rate.Every(p.Rate.Period/time.Duration(p.Rate.Count)), p.Rate.Count)
	l.fallback[id] = lim
	return lim
}

// Check is the port services depend on: consume one unit for key or return
// an *apperr.Error. Services never import this package directly.
type Check func(ctx context.Context, key string) error

// For binds a policy, for injection into services.
func (l *Limiter) For(p Policy) Check {
	return func(ctx context.Context, key string) error { return l.Allow(ctx, p, key) }
}

// Outcome is what Redis said about a budget after recording one event.
type Outcome int

const (
	// Unknown means Redis could not answer; callers must not escalate on it.
	Unknown Outcome = iota
	// Within means the budget still has room.
	Within
	// Spent means the budget is used up; the next event would not fit.
	Spent
)

// Record counts one event against p for key in a single round trip. It
// never blocks the event, never uses the in-memory fallback and never opens
// the skip window, so a Redis blip reads as Unknown rather than Spent.
func (l *Limiter) Record(ctx context.Context, p Policy, key string) Outcome {
	if time.Now().UnixNano() < l.skipUntil.Load() {
		return Unknown
	}
	res, err := l.allowRedis(ctx, p, l.hashKey(p.Name, key))
	if err != nil {
		return Unknown
	}
	if res.Allowed == 0 || res.Remaining < 1 {
		return Spent
	}
	return Within
}

// Budget counts an event (such as a failure) and reports the outcome.
type Budget func(ctx context.Context, key string) Outcome

// BudgetFor binds p as a Budget, for injection into services.
func (l *Limiter) BudgetFor(p Policy) Budget {
	return func(ctx context.Context, key string) Outcome { return l.Record(ctx, p, key) }
}

// KeyFunc derives the limit key from a request; "" skips limiting.
type KeyFunc func(r *http.Request) string

// ByIP keys on the client IP (IPv6 /64).
func ByIP(r *http.Request) string { return clientip.Key(clientip.FromContext(r.Context())) }

// Middleware enforces p on every request using key.
func (l *Limiter) Middleware(p Policy, key KeyFunc) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			k := key(r)
			if k == "" {
				next.ServeHTTP(w, r)
				return
			}
			if err := l.Allow(r.Context(), p, k); err != nil {
				httpx.Error(w, r, err)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
