package app

import (
	"context"
	"net/http"
	"strings"
	"time"
)

// deadline cancels a request's context after d, so a handler waiting on a
// saturated pool gives up instead of working after the client has gone.
// Paths ending in any of streamSuffixes (long-lived SSE) are exempt.
func deadline(d time.Duration, streamSuffixes ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isStream(r.URL.Path, streamSuffixes) {
				next.ServeHTTP(w, r)
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), d)
			defer cancel()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func isStream(path string, suffixes []string) bool {
	for _, s := range suffixes {
		if strings.HasSuffix(path, s) {
			return true
		}
	}
	return false
}
