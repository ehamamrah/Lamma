// Package meeting owns the meeting lifecycle: creation, public lookup,
// settings (lock, waiting room), ending, and LiveKit room bookkeeping.
package meeting

import (
	"crypto/rand"
	"errors"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

// Meeting is the meeting aggregate. PasswordHash never leaves the server.
type Meeting struct {
	ID           uuid.UUID
	Code         string
	Title        string
	PasswordHash string
	WaitingRoom  bool
	Locked       bool
	CreatedAt    time.Time
	ExpiresAt    time.Time
	RoomCreated  bool
	// PasswordChangedAt is when a host last set, changed or removed the
	// password after creation; zero if never.
	PasswordChangedAt time.Time
	// UnderAttack: the wrong-password budget was spent since the last
	// password change, so even correct passwords wait for the host.
	UnderAttack bool
}

// EntryState is what a join re-reads under the meeting row lock.
type EntryState struct {
	Locked       bool
	WaitingRoom  bool
	PasswordHash string // "" when the meeting has no password
	UnderAttack  bool
}

// RequiresPassword reports whether joining needs a password.
func (m Meeting) RequiresPassword() bool { return m.PasswordHash != "" }

// Password length bounds for new passwords. Existing 8–9 character
// passwords keep working; only setting one enforces the minimum (SP9-1).
const (
	minPasswordRunes = 10
	MaxPasswordRunes = 64
)

// ValidPassword reports whether pw may be set as a meeting password.
func ValidPassword(pw string) bool {
	n := utf8.RuneCountInString(pw)
	return n >= minPasswordRunes && n <= MaxPasswordRunes
}

// codeAlphabet is Crockford base32 in lower case (no i, l, o, u): 32 symbols,
// so masking a random byte with 31 is unbiased. 12 symbols = 60 bits.
const codeAlphabet = "0123456789abcdefghjkmnpqrstvwxyz"

var codePattern = regexp.MustCompile(`^[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}$`)

// NewCode returns a cryptographically random code formatted xxxx-xxxx-xxxx.
func NewCode() (string, error) {
	raw := make([]byte, 12)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	out := make([]byte, 0, 14)
	for i, b := range raw {
		if i == 4 || i == 8 {
			out = append(out, '-')
		}
		out = append(out, codeAlphabet[b&31])
	}
	return string(out), nil
}

// ValidCode reports whether s is a canonical meeting code. Checking the
// format first avoids database lookups for garbage input.
func ValidCode(s string) bool { return codePattern.MatchString(s) }

// Errors returned by the meeting module.
var (
	ErrCodeTaken = errors.New("meeting code collision")

	errInvalidTitle    = apperr.New(apperr.KindInvalid, "invalid_title", "Title must be at most 120 characters.")
	ErrInvalidPassword = apperr.New(apperr.KindInvalid, "invalid_password", "Password must be 10–64 characters.")
	errInvalidExpiry   = apperr.New(apperr.KindInvalid, "invalid_expiry", "Meeting duration is out of range.")
	errInvalidName     = apperr.New(apperr.KindInvalid, "invalid_display_name", "Name must be 1–40 characters.")
)
