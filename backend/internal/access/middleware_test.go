package access

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type resolverFunc func(context.Context, string) (Principal, error)

func (f resolverFunc) Resolve(ctx context.Context, token string) (Principal, error) {
	return f(ctx, token)
}

func TestLoadPrincipal(t *testing.T) {
	tests := []struct {
		name       string
		err        error
		wantStatus int
		wantAnon   bool
	}{
		{"unknown session continues anonymously", ErrUnknownSession, http.StatusOK, true},
		{"database error is a 503, never anonymous (SP9-13)", errors.New("conn refused"), http.StatusServiceUnavailable, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := resolverFunc(func(context.Context, string) (Principal, error) { return Principal{}, tt.err })
			reached := false
			h := LoadPrincipal(res, Cookies{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, has := FromContext(r.Context())
				reached = !has
			}))
			req := httptest.NewRequest(http.MethodPost, "/", nil)
			req.AddCookie(&http.Cookie{Name: Cookies{}.Name(), Value: "tok"})
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tt.wantStatus || reached != tt.wantAnon {
				t.Fatalf("status = %d, anonymous handler reached = %v", rec.Code, reached)
			}
		})
	}
}
