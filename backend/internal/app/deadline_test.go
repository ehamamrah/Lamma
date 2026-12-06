package app

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDeadlineSetsContextDeadlineExceptStreams(t *testing.T) {
	var has bool
	h := deadline(time.Second, "/events")(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, has = r.Context().Deadline()
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/x", nil))
	if !has {
		t.Fatal("expected deadline on normal route")
	}
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/m/events", nil))
	if has {
		t.Fatal("stream route must not get a deadline")
	}
}
