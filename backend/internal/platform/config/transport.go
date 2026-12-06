package config

import (
	"fmt"
	"net/url"
	"slices"
)

// localServices are hosts reached over the single-host internal Docker
// network, where plaintext is accepted (review B7). Any other host must be
// reached over verified TLS in production.
var localServices = []string{"postgres", "redis", "livekit", "localhost", "127.0.0.1", "::1"}

// validateTransport rejects plaintext connections to off-host services.
func validateTransport(c Config) []error {
	var errs []error
	for key, raw := range map[string]string{"DATABASE_URL": c.DatabaseURL, "DATABASE_MIGRATE_URL": c.MigrateURL} {
		if err := securePostgres(key, raw); err != nil {
			errs = append(errs, err)
		}
	}
	if err := secureScheme("REDIS_URL", c.RedisURL, "rediss"); err != nil {
		errs = append(errs, err)
	}
	if err := secureScheme("LIVEKIT_URL", c.LiveKit.URL, "https"); err != nil {
		errs = append(errs, err)
	}
	return errs
}

func securePostgres(key, raw string) error {
	u, local, err := parseRemote(raw)
	if err != nil || local {
		return err
	}
	if mode := u.Query().Get("sslmode"); mode != "verify-full" && mode != "verify-ca" {
		return fmt.Errorf("%s: off-host database needs sslmode=verify-full in production", key)
	}
	return nil
}

func secureScheme(key, raw, want string) error {
	u, local, err := parseRemote(raw)
	if err != nil || local {
		return err
	}
	if u.Scheme != want {
		return fmt.Errorf("%s: off-host service must use %s:// in production", key, want)
	}
	return nil
}

// parseRemote reports local=true for empty URLs and internal service hosts.
func parseRemote(raw string) (*url.URL, bool, error) {
	if raw == "" {
		return nil, true, nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, false, fmt.Errorf("invalid URL: %w", err)
	}
	return u, slices.Contains(localServices, u.Hostname()), nil
}
