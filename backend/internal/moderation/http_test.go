package moderation

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

func TestDecodeSettingsPassword(t *testing.T) {
	tests := []struct {
		name       string
		body       string
		want       *string // nil: unchanged
		wantCode   string
		wantCharge bool
	}{
		{"absent leaves it unchanged", `{"locked":true}`, nil, "", false},
		{"string sets it", `{"password":"correct-horse"}`, ptr("correct-horse"), "", true},
		{"null removes it", `{"password":null}`, ptr(""), "", true},
		{"empty string is rejected, not a silent removal", `{"password":""}`, nil, "invalid_password", false},
		{"too short is rejected before spending budget", `{"password":"short"}`, nil, "invalid_password", false},
		{"non-string is rejected", `{"password":42}`, nil, "invalid_password", false},
		{"budget spent", `{"password":"correct-horse"}`, nil, "rate_limited", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			charged := false
			h := NewHandler(nil, nil, func(*http.Request) error {
				charged = true
				if tt.wantCode == "rate_limited" {
					return apperr.ErrRateLimited
				}
				return nil
			})
			req := httptest.NewRequest(http.MethodPatch, "/settings", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			in, err := h.decodeSettings(httptest.NewRecorder(), req)
			if e, _ := apperr.As(err); (e == nil && tt.wantCode != "") || (e != nil && e.Code != tt.wantCode) {
				t.Fatalf("err = %v, want %q", err, tt.wantCode)
			}
			if charged != tt.wantCharge {
				t.Fatalf("password-change budget charged = %v", charged)
			}
			if err == nil && !samePtr(in.Password, tt.want) {
				t.Fatalf("password = %v, want %v", in.Password, tt.want)
			}
		})
	}
}

func ptr(s string) *string { return &s }

func samePtr(a, b *string) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
