package signal

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"math/big"

	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
	"github.com/TNTcraftHIM/Piik/internal/server/room"
)

const telarPublisherConnectWindowMs = 5000

type telarPublisherReservation struct {
	token string
	until int64
}

const shortTelarAlphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func ValidShortTelarCode(code string) bool {
	if len(code) != 5 {
		return false
	}
	for _, char := range code {
		if !('0' <= char && char <= '9' || 'A' <= char && char <= 'Z' || 'a' <= char && char <= 'z') {
			return false
		}
	}
	return true
}

func TelarLinkGrant(key string) string {
	sum := sha256.Sum256([]byte("telar-room-link:" + key))
	return base64.RawURLEncoding.EncodeToString(sum[:16])
}

func (s *Server) CreateTelarShortRoom() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closing || s.telarRoomID == "" {
		return "", errors.New("Telar room is unavailable")
	}
	const base = len(shortTelarAlphabet)
	space := big.NewInt(int64(base * base * base * base * base))
	for range 8 {
		draw, err := rand.Int(rand.Reader, space)
		if err != nil {
			return "", err
		}
		value := int(draw.Int64())
		var code [5]byte
		for index := range code {
			code[index] = shortTelarAlphabet[value%base]
			value /= base
		}
		grant := TelarLinkGrant("s/" + string(code[:]))
		existing, err := s.store.ResolveTelarRoom(grant, false)
		if err != nil {
			return "", err
		}
		if existing != "" {
			continue
		}
		_, err = s.store.ResolveTelarRoom(grant, true)
		return string(code[:]), err
	}
	return "", errors.New("Could not allocate a distinct Telar code")
}

// ReserveTelarPublisher reserves the slot while the capture owner connects.
func (s *Server) ReserveTelarPublisher() (string, error) {
	return s.reserveTelarPublisher(s.telarRoomID, "", false)
}

func (s *Server) ReserveTelarLinkPublisher(viewerGrant string) (string, error) {
	return s.reserveTelarPublisher("", viewerGrant, true)
}

func (s *Server) reserveTelarPublisher(roomID, viewerGrant string, linkRoom bool) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closing || s.telarRoomID == "" {
		return "", errors.New("Telar room is unavailable")
	}
	if linkRoom {
		var err error
		roomID, err = s.store.ResolveTelarRoom(viewerGrant, false)
		if err != nil || roomID == "" {
			return "", err
		}
	}
	_, connected := s.store.GetConnectedHost(roomID)
	if connected || s.now() < s.telarPublishers[roomID].until {
		return "", nil
	}
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	s.telarPublishers[roomID] = telarPublisherReservation{token: token, until: s.now() + telarPublisherConnectWindowMs}
	return token, nil
}

func (s *Server) ResolveTelarLink(viewerGrant string, create bool) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closing || s.telarRoomID == "" {
		return "", errors.New("Telar room is unavailable")
	}
	return s.store.ResolveTelarRoom(viewerGrant, create)
}

func (s *Server) RetireTelarLink(viewerGrant string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	roomID, err := s.store.ResolveTelarRoom(viewerGrant, false)
	if err != nil || roomID == "" {
		return err == nil, err
	}
	if _, connected := s.store.GetConnectedHost(roomID); connected ||
		len(s.store.GetConnectedViewers(roomID)) != 0 || s.now() < s.telarPublishers[roomID].until {
		return false, nil
	}
	if err := s.abandonRoom(roomID); err != nil {
		return false, err
	}
	delete(s.telarPublishers, roomID)
	return true, nil
}

func (s *Server) connectTelarParticipant(sess *session, request authRequest) (room.ConnectedParticipant, error) {
	defaultRoom := request.roomID == s.telarRoomID
	if !sess.siteAccessAuthenticated || (!defaultRoom && request.role == protocol.RoleViewer && request.viewerGrant == "") {
		return room.ConnectedParticipant{}, &room.Error{Code: room.CodeInvalidToken}
	}
	if request.role == protocol.RoleHost {
		reservation := s.telarPublishers[request.roomID]
		if request.roomOnly || request.roomSession || request.shareGeneration == "" ||
			reservation.token == "" || s.now() >= reservation.until ||
			subtle.ConstantTimeCompare([]byte(request.token), []byte(reservation.token)) != 1 {
			return room.ConnectedParticipant{}, &room.Error{Code: room.CodeInvalidToken}
		}
		delete(s.telarPublishers, request.roomID)
	}
	return s.store.ConnectTelarParticipant(room.ConnectParticipantInput{
		RoomID: request.roomID, Role: request.role, ClientID: request.clientID, SessionID: sess.sessionID,
		ViewerGrant: request.viewerGrant,
	}, defaultRoom)
}
