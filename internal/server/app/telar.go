package app

import (
	"crypto/subtle"
	"net/http"
	"strings"

	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
	"github.com/TNTcraftHIM/Piik/internal/server/signal"
)

type telarRoomResponse struct {
	RoomID      string `json:"roomId"`
	ViewerGrant string `json:"viewerGrant,omitempty"`
}

func (s *Server) handleTelarRoom(writer http.ResponseWriter, request *http.Request, signaling *signal.Server, suffix string) {
	noStoreJSON(writer)
	if suffix == "/short" {
		if !allowMethod(writer, request, http.MethodPost) || !s.authorizeTelarBot(writer, request) {
			return
		}
		code, err := signaling.CreateTelarShortRoom()
		if err != nil {
			sendJSON(writer, http.StatusServiceUnavailable, errorBody{"Could not create the room"})
			return
		}
		sendJSON(writer, http.StatusCreated, struct {
			Code string `json:"code"`
		}{code})
		return
	}
	key := strings.TrimPrefix(suffix, "/")
	grant := ""
	shortRoom := strings.HasPrefix(key, "s/")
	legacyBotRoom := strings.HasPrefix(key, "d-")
	botRoom := shortRoom || legacyBotRoom
	if suffix != "" {
		valid := protocol.ValidOpaqueID(key)
		if shortRoom {
			valid = signal.ValidShortTelarCode(strings.TrimPrefix(key, "s/"))
		} else if legacyBotRoom {
			valid = protocol.ValidViewerGrant(strings.TrimPrefix(key, "d-"))
		}
		if !valid {
			notFoundJSON(writer, request)
			return
		}
		grant = signal.TelarLinkGrant(key)
	}
	switch request.Method {
	case http.MethodGet:
		if grant == "" {
			sendJSON(writer, http.StatusOK, telarRoomResponse{RoomID: s.config.TelarRoomID})
			return
		}
		if !s.roomCreationAuthorized(request) {
			sendJSON(writer, http.StatusUnauthorized, errorBody{"Unauthorized"})
			return
		}
		s.resolveTelarRoom(writer, request, signaling, grant, !botRoom)
	case http.MethodPost:
		if !s.allowedRequestOrigin(request) {
			sendJSON(writer, http.StatusForbidden, errorBody{"Origin not allowed"})
			return
		}
		if !s.roomCreationAuthorized(request) {
			sendJSON(writer, http.StatusUnauthorized, errorBody{"Unauthorized"})
			return
		}
		var token string
		var err error
		if grant == "" {
			token, err = signaling.ReserveTelarPublisher()
		} else {
			token, err = signaling.ReserveTelarLinkPublisher(grant)
		}
		switch {
		case err != nil:
			sendJSON(writer, http.StatusServiceUnavailable, errorBody{"Could not start sharing"})
		case token == "":
			sendJSON(writer, http.StatusConflict, errorBody{"The room is already sharing"})
		default:
			sendJSON(writer, http.StatusOK, struct {
				Token string `json:"token"`
			}{token})
		}
	case http.MethodPut, http.MethodDelete:
		if !botRoom {
			notFoundJSON(writer, request)
			return
		}
		if !s.authorizeTelarBot(writer, request) {
			return
		}
		if request.Method == http.MethodPut {
			if shortRoom {
				writer.Header().Set("Allow", "GET, POST, DELETE")
				sendJSON(writer, http.StatusMethodNotAllowed, errorBody{"Method not allowed"})
				return
			}
			s.resolveTelarRoom(writer, request, signaling, grant, true)
			return
		}
		retired, err := signaling.RetireTelarLink(grant)
		switch {
		case err != nil:
			sendJSON(writer, http.StatusServiceUnavailable, errorBody{"Could not retire the room"})
		case !retired:
			sendJSON(writer, http.StatusConflict, errorBody{"The room is still occupied"})
		default:
			writer.WriteHeader(http.StatusNoContent)
		}
	default:
		allowed := "GET, POST"
		if shortRoom {
			allowed += ", DELETE"
		} else if botRoom {
			allowed += ", PUT, DELETE"
		}
		writer.Header().Set("Allow", allowed)
		sendJSON(writer, http.StatusMethodNotAllowed, errorBody{"Method not allowed"})
	}
}

func (s *Server) authorizeTelarBot(writer http.ResponseWriter, request *http.Request) bool {
	expected := s.config.TelarBotAPIToken
	if expected != "" && subtle.ConstantTimeCompare([]byte(bearerToken(request)), []byte(expected)) == 1 {
		return true
	}
	sendJSON(writer, http.StatusUnauthorized, errorBody{"Unauthorized"})
	return false
}

func (s *Server) resolveTelarRoom(writer http.ResponseWriter, request *http.Request, signaling *signal.Server, grant string, create bool) {
	roomID, err := signaling.ResolveTelarLink(grant, create)
	switch {
	case err != nil:
		sendJSON(writer, http.StatusServiceUnavailable, errorBody{"Could not open the room"})
	case roomID == "":
		notFoundJSON(writer, request)
	default:
		sendJSON(writer, http.StatusOK, telarRoomResponse{RoomID: roomID, ViewerGrant: grant})
	}
}
