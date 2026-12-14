package moderation

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/participant"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
	"github.com/ehamamrah/lamma/backend/internal/platform/httpx"
)

// RequestCheck admits or rejects a request with an *apperr.Error.
type RequestCheck func(r *http.Request) error

// Handler exposes host-only endpoints on the {code} subrouter.
type Handler struct {
	svc            *Service
	limit          func(http.Handler) http.Handler
	passwordChange RequestCheck
}

// NewHandler creates the moderation handler; limit rate-limits per session,
// passwordChange additionally gates requests that change the password.
func NewHandler(svc *Service, limit func(http.Handler) http.Handler, passwordChange RequestCheck) *Handler {
	return &Handler{svc: svc, limit: limit, passwordChange: passwordChange}
}

// Routes registers the moderation endpoints. Every route requires a host or
// co-host session (middleware; roles and ending are host-only) and the
// service re-checks the policy.
func (h *Handler) Routes(r chi.Router) {
	r.With(access.Require(access.ActionModerate)).Get("/participants", h.listWaiting)
	r.Group(func(r chi.Router) {
		r.Use(access.Require(access.ActionModerate), h.limit)
		r.Post("/participants/deny-waiting", h.denyWaiting)
		r.Post("/participants/{id}/admit", h.target(h.svc.Admit))
		r.Post("/participants/{id}/deny", h.target(h.svc.Deny))
		r.Post("/participants/{id}/remove", h.remove)
		r.Post("/participants/{id}/mute", h.mute)
		r.Patch("/settings", h.settings)
	})
	r.Group(func(r chi.Router) {
		r.Use(access.Require(access.ActionRoles), h.limit)
		r.Post("/participants/{id}/role", h.role)
		r.Post("/participants/{id}/make-host", h.target(h.svc.TransferHost))
	})
	r.With(access.Require(access.ActionEnd), h.limit).Post("/end", h.end)
}

type roleRequest struct {
	Role string `json:"role"`
}

func (h *Handler) role(w http.ResponseWriter, r *http.Request) {
	var req roleRequest
	id, err := targetID(r)
	if err == nil {
		err = httpx.Decode(w, r, &req)
	}
	if err == nil {
		pr, _ := access.FromContext(r.Context())
		err = h.svc.SetRole(r.Context(), pr, id, access.Role(req.Role))
	}
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

var errBadID = apperr.New(apperr.KindInvalid, "invalid_participant_id", "Invalid participant id.")

func targetID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return uuid.Nil, errBadID
	}
	return id, nil
}

type targetAction func(ctx context.Context, pr access.Principal, target uuid.UUID) error

func (h *Handler) target(action targetAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := targetID(r)
		if err == nil {
			pr, _ := access.FromContext(r.Context())
			err = action(r.Context(), pr, id)
		}
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *Handler) listWaiting(w http.ResponseWriter, r *http.Request) {
	pr, _ := access.FromContext(r.Context())
	ps, err := h.svc.ListWaiting(r.Context(), pr)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	out := make([]participant.DTO, 0, len(ps))
	for _, p := range ps {
		out = append(out, participant.ToDTO(p))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"participants": out})
}

func (h *Handler) denyWaiting(w http.ResponseWriter, r *http.Request) {
	pr, _ := access.FromContext(r.Context())
	n, err := h.svc.DenyAllWaiting(r.Context(), pr)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"denied": n})
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	id, err := targetID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	pr, _ := access.FromContext(r.Context())
	res, err := h.svc.Remove(r.Context(), pr, id)
	writeResult(w, r, res, err)
}

type muteRequest struct {
	Source string `json:"source"`
}

// validSources are the track sources a host may mute.
var validSources = map[string]bool{"microphone": true, "camera": true, "screen_share": true}

var errBadSource = apperr.New(apperr.KindInvalid, "invalid_source", "Source must be microphone, camera or screen_share.")

func (h *Handler) mute(w http.ResponseWriter, r *http.Request) {
	var req muteRequest
	id, err := targetID(r)
	if err == nil {
		err = httpx.Decode(w, r, &req)
	}
	if err == nil && !validSources[req.Source] {
		err = errBadSource
	}
	if err == nil {
		pr, _ := access.FromContext(r.Context())
		err = h.svc.Mute(r.Context(), pr, id, req.Source)
	}
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// settingsRequest: password is a JSON string to set or replace the
// password, null to remove it, or absent to leave it unchanged. Go cannot
// tell null from absent with *string, hence the raw message.
type settingsRequest struct {
	Locked      *bool           `json:"locked"`
	WaitingRoom *bool           `json:"waitingRoom"`
	Password    json.RawMessage `json:"password"`
}

// password decodes the password change: nil = unchanged, "" = remove.
func (req settingsRequest) password() (*string, error) {
	if len(req.Password) == 0 {
		return nil, nil
	}
	if string(req.Password) == "null" {
		none := ""
		return &none, nil
	}
	var pw string
	// "" must not silently remove the password; length is checked here so a
	// typo does not spend the password-change budget.
	if err := json.Unmarshal(req.Password, &pw); err != nil || !meeting.ValidPassword(pw) {
		return nil, meeting.ErrInvalidPassword
	}
	return &pw, nil
}

func (h *Handler) settings(w http.ResponseWriter, r *http.Request) {
	in, err := h.decodeSettings(w, r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	pr, _ := access.FromContext(r.Context())
	m, err := h.svc.UpdateSettings(r.Context(), pr, in)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{
		"locked": m.Locked, "waitingRoom": m.WaitingRoom, "requiresPassword": m.RequiresPassword(),
		"passwordUnderAttack": m.UnderAttack,
	})
}

// decodeSettings parses the body and, for a password change, charges the
// password-change budget before any argon2 work.
func (h *Handler) decodeSettings(w http.ResponseWriter, r *http.Request) (meeting.Settings, error) {
	var req settingsRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		return meeting.Settings{}, err
	}
	pw, err := req.password()
	if err == nil && pw != nil {
		err = h.passwordChange(r)
	}
	return meeting.Settings{Locked: req.Locked, WaitingRoom: req.WaitingRoom, Password: pw}, err
}

func (h *Handler) end(w http.ResponseWriter, r *http.Request) {
	pr, _ := access.FromContext(r.Context())
	res, err := h.svc.End(r.Context(), pr)
	writeResult(w, r, res, err)
}

func writeResult(w http.ResponseWriter, r *http.Request, res Result, err error) {
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if res.LiveKitPending {
		httpx.JSON(w, http.StatusAccepted, map[string]bool{"livekitPending": true})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
