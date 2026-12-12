package app

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/TNTcraftHIM/Piik/internal/server/config"
)

func TestTelarLinkRoomsAreIsolatedAndSurviveRestart(t *testing.T) {
	cfg, err := config.Load(map[string]string{"TELAR_ROOM_ID": "6177"})
	if err != nil {
		t.Fatal(err)
	}
	cfg.Port = 0
	cfg.AllowedOrigins = map[string]struct{}{allowedOrigin: {}}
	cfg.RoomDatabasePath = filepath.Join(t.TempDir(), "telar.sqlite")
	h := start(t, Options{Config: cfg})
	a := h.do(http.MethodGet, "/api/telar/asdasdasd").expectStatus(http.StatusOK)
	b := h.do(http.MethodGet, "/api/telar/outra-sala").expectStatus(http.StatusOK)
	var first, second struct {
		RoomID      string `json:"roomId"`
		ViewerGrant string `json:"viewerGrant"`
	}
	if err := json.Unmarshal([]byte(a.body), &first); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(b.body), &second); err != nil {
		t.Fatal(err)
	}
	if first.RoomID == "" || second.RoomID == "" || first.RoomID == second.RoomID ||
		first.RoomID == "6177" || second.RoomID == "6177" ||
		first.ViewerGrant == "" || first.ViewerGrant == second.ViewerGrant {
		t.Fatal("links should have separate rooms and access grants")
	}
	for _, path := range []string{"/api/telar", "/api/telar/asdasdasd", "/api/telar/outra-sala"} {
		h.do(http.MethodPost, path, withOrigin(allowedOrigin)).expectStatus(http.StatusOK)
		h.do(http.MethodPost, path, withOrigin(allowedOrigin)).expectStatus(http.StatusConflict)
	}
	h.do(http.MethodGet, "/api/telar/d-unregistered").expectStatus(http.StatusNotFound)
	if err := h.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	restarted := start(t, Options{Config: cfg})
	restarted.do(http.MethodGet, "/api/telar/asdasdasd").expect(http.StatusOK, a.body)
	restarted.do(http.MethodGet, "/api/telar/outra-sala").expect(http.StatusOK, b.body)
}

func TestTelarBotCanRegisterAndRetireItsLinks(t *testing.T) {
	const token = "test_bot_api_token_with_enough_bytes"
	const path = "/api/telar/d-AAAAAAAAAAAAAAAAAAAAAA"
	cfg, err := config.Load(map[string]string{"TELAR_ROOM_ID": "6177", "TELAR_BOT_API_TOKEN": token})
	if err != nil {
		t.Fatal(err)
	}
	cfg.Port = 0
	cfg.AllowedOrigins = map[string]struct{}{allowedOrigin: {}}
	var now atomic.Int64
	h := start(t, Options{Config: cfg, Now: now.Load})
	botAuth := func(request *http.Request) { request.Header.Set("Authorization", "Bearer "+token) }
	h.do(http.MethodGet, path).expectStatus(http.StatusNotFound)
	h.do(http.MethodPut, path).expectStatus(http.StatusUnauthorized)
	created := h.do(http.MethodPut, path, botAuth).expectStatus(http.StatusOK)
	h.do(http.MethodPut, path, botAuth).expect(http.StatusOK, created.body)
	h.do(http.MethodGet, path).expect(http.StatusOK, created.body)
	h.do(http.MethodPost, path, withOrigin(allowedOrigin)).expectStatus(http.StatusOK)
	h.do(http.MethodDelete, path, botAuth).expectStatus(http.StatusConflict)
	now.Add(6000)
	h.do(http.MethodDelete, path, botAuth).expectStatus(http.StatusNoContent)
	h.do(http.MethodDelete, path, botAuth).expectStatus(http.StatusNoContent)
	h.do(http.MethodGet, path).expectStatus(http.StatusNotFound)
}

func TestTelarBotAllocatesFiveCharacterLinks(t *testing.T) {
	const token = "test_bot_api_token_with_enough_bytes"
	cfg, err := config.Load(map[string]string{"TELAR_ROOM_ID": "6177", "TELAR_BOT_API_TOKEN": token})
	if err != nil {
		t.Fatal(err)
	}
	cfg.Port = 0
	h := start(t, Options{Config: cfg})
	auth := func(request *http.Request) { request.Header.Set("Authorization", "Bearer "+token) }
	h.do(http.MethodPost, "/api/telar/short").expectStatus(http.StatusUnauthorized)
	makeLink := func() string {
		reply := h.do(http.MethodPost, "/api/telar/short", auth).expectStatus(http.StatusCreated)
		var body struct{ Code string }
		if err := json.Unmarshal([]byte(reply.body), &body); err != nil || len(body.Code) != 5 {
			t.Fatalf("expected a five-character code, got %q (%v)", body.Code, err)
		}
		return "/api/telar/s/" + body.Code
	}
	first, second := makeLink(), makeLink()
	if first == second {
		t.Fatal("duplicate active link")
	}
	h.do(http.MethodGet, first).expectStatus(http.StatusOK)
	h.do(http.MethodGet, second).expectStatus(http.StatusOK)
	h.do(http.MethodDelete, first, auth).expectStatus(http.StatusNoContent)
	h.do(http.MethodGet, first).expectStatus(http.StatusNotFound)
	h.do(http.MethodGet, second).expectStatus(http.StatusOK)
}

func TestTelarReservesOnePublisher(t *testing.T) {
	cfg, err := config.Load(map[string]string{"TELAR_ROOM_ID": "6177"})
	if err != nil {
		t.Fatal(err)
	}
	cfg.Port = 0
	cfg.AllowedOrigins = map[string]struct{}{allowedOrigin: {}}
	cfg.RoomDatabasePath = filepath.Join(t.TempDir(), "telar.sqlite")
	var now atomic.Int64
	h := start(t, Options{Config: cfg, Now: now.Load})
	h.do(http.MethodGet, "/api/telar").expect(http.StatusOK, `{"roomId":"6177"}`)
	h.do(http.MethodPost, "/api/telar").expectStatus(http.StatusForbidden)
	h.do(http.MethodPost, "/api/telar", withOrigin(allowedOrigin)).expectStatus(http.StatusOK)
	h.do(http.MethodPost, "/api/telar", withOrigin(allowedOrigin)).expectStatus(http.StatusConflict)
	h.do(http.MethodPost, "/api/rooms", withOrigin(allowedOrigin)).expectStatus(http.StatusNotFound)
	now.Add(6000)
	h.do(http.MethodPost, "/api/telar", withOrigin(allowedOrigin)).expectStatus(http.StatusOK)
	if err := h.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	restarted := start(t, Options{Config: cfg, Now: now.Load})
	restarted.do(http.MethodGet, "/api/telar").expect(http.StatusOK, `{"roomId":"6177"}`)
	if restarted.store.Size() != 1 {
		t.Fatal("restarting duplicated the room")
	}
	restarted.do(http.MethodPost, "/api/telar", withOrigin(allowedOrigin)).expectStatus(http.StatusOK)
}
