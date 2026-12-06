// Package postgres provides the pgx connection pool, a context-carried
// transaction manager and pool metrics.
package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Connect opens a tuned pgx pool and verifies connectivity.
func Connect(ctx context.Context, url string, maxConns int) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	cfg.MaxConns = int32(maxConns) //nolint:gosec // small validated pool size
	cfg.MinConns = 2
	cfg.MaxConnLifetime = 30 * time.Minute
	// Spread expiry so a startup burst does not reconnect all at once.
	cfg.MaxConnLifetimeJitter = 5 * time.Minute
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.HealthCheckPeriod = time.Minute
	setSessionParams(cfg.ConnConfig.RuntimeParams)
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create pool: %w", err)
	}
	return pool, pingWithTimeout(ctx, pool)
}

// setSessionParams bounds every statement, lock wait and idle transaction.
func setSessionParams(p map[string]string) {
	p["application_name"] = "lamma-api"
	p["statement_timeout"] = "5000"
	// A hot row must not park pooled connections for the whole statement
	// timeout: give up on a lock after 1s and let the client retry.
	p["lock_timeout"] = "1000"
	p["idle_in_transaction_session_timeout"] = "10000"
}

func pingWithTimeout(ctx context.Context, pool *pgxpool.Pool) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return fmt.Errorf("ping database: %w", err)
	}
	return nil
}
