package config

import "testing"

func TestValidateTransport(t *testing.T) {
	base := Config{
		DatabaseURL: "postgres://u:p@postgres:5432/db?sslmode=disable",
		RedisURL:    "redis://u:p@redis:6379/0",
		LiveKit:     LiveKit{URL: "http://livekit:7880"},
	}
	if errs := validateTransport(base); len(errs) != 0 {
		t.Fatalf("internal services rejected: %v", errs)
	}
	remote := base
	remote.DatabaseURL = "postgres://u:p@db.example.com:5432/db?sslmode=require"
	remote.RedisURL = "redis://u:p@cache.example.com:6379/0"
	remote.LiveKit.URL = "http://lk.example.com"
	if errs := validateTransport(remote); len(errs) != 3 {
		t.Fatalf("want 3 errors for plaintext remotes, got %v", errs)
	}
	secure := remote
	secure.DatabaseURL = "postgres://u:p@db.example.com:5432/db?sslmode=verify-full"
	secure.RedisURL = "rediss://u:p@cache.example.com:6379/0"
	secure.LiveKit.URL = "https://lk.example.com"
	if errs := validateTransport(secure); len(errs) != 0 {
		t.Fatalf("verified TLS rejected: %v", errs)
	}
}
