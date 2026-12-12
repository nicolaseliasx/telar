package signal

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"time"

	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
	"github.com/coder/websocket"
)

const hostHandoffLifetime = 45 * time.Second

type hostHandoff struct {
	token           string
	targetSessionID string
	viewerGrant     string
	expires         int64
	stop            func() bool
	idleOnly        bool
	onlyParticipant bool
}

func (s *Server) offerHostHandoff(sess *session, source *authenticatedSession, message protocol.OfferHostHandoffMessage) {
	if source.role != protocol.RoleHost {
		s.sendError(sess, "FORBIDDEN", "Only the current host can transfer the room")
		return
	}
	target, ok := s.store.GetConnectedViewer(source.roomID, message.PeerID)
	viewer := s.sessionsByID[target.SessionID]
	if !ok || viewer == nil || !viewer.open() || !viewer.hostHandoffEnabled ||
		!viewer.siteAccessAuthenticated || !s.store.HostCanReturnAsViewer(source.roomID, message.ViewerGrant) {
		s.send(sess, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "unavailable"})
		return
	}
	if sess.hostHandoff != nil && s.now() < sess.hostHandoff.expires {
		s.send(sess, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "pending"})
		return
	}
	if s.createHostHandoff(sess, viewer, source.roomID, message.ViewerGrant, false, false) {
		s.send(sess, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "pending"})
	} else {
		s.send(sess, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "unavailable"})
	}
}

func (s *Server) requestIdleHost(viewer *session, source *authenticatedSession, message protocol.RequestIdleHostMessage) {
	if source.role == protocol.RoleViewer && viewer.siteAccessAuthenticated &&
		s.activeHostShareGeneration(source.roomID) == "" && !s.store.HostHandoffInProgress(source.roomID) {
		host, connected := s.store.GetConnectedHost(source.roomID)
		owner := viewer
		if connected {
			owner = s.sessionsByID[host.SessionID]
		}
		eligible := !message.OnlyParticipant ||
			(!connected && len(s.store.GetConnectedViewers(source.roomID)) == 1)
		if eligible && owner != nil && owner.open() &&
			(!connected || owner.hostHandoff == nil || s.now() >= owner.hostHandoff.expires) &&
			s.createHostHandoff(owner, viewer, source.roomID, message.ViewerGrant, true, message.OnlyParticipant) {
			return
		}
	}
	s.send(viewer, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "unavailable"})
}

// Vacant-room offers are attached to the requesting viewer's session.
func (s *Server) vacantHandoffOwner(roomID, token string) *session {
	viewers := s.store.GetConnectedViewers(roomID)
	for _, peer := range viewers {
		viewer := s.sessionsByID[peer.SessionID]
		if viewer != nil && viewer.hostHandoff != nil &&
			subtle.ConstantTimeCompare([]byte(viewer.hostHandoff.token), []byte(token)) == 1 &&
			(!viewer.hostHandoff.onlyParticipant || len(viewers) == 1) {
			return viewer
		}
	}
	return nil
}

func (s *Server) createHostHandoff(owner, viewer *session, roomID, viewerGrant string, idleOnly, onlyParticipant bool) bool {
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return false
	}
	clearHostHandoff(owner)
	offer := &hostHandoff{
		token: base64.RawURLEncoding.EncodeToString(secret[:]), targetSessionID: viewer.sessionID,
		viewerGrant: viewerGrant, expires: s.now() + hostHandoffLifetime.Milliseconds(), idleOnly: idleOnly,
		onlyParticipant: onlyParticipant,
	}
	if valid, _ := s.store.ViewerGrantMayEnter(roomID, offer.viewerGrant); !valid {
		offer.viewerGrant = ""
	}
	owner.hostHandoff = offer
	offer.stop = s.afterFunc(hostHandoffLifetime, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if owner.hostHandoff != offer || !s.sessions.Has(owner) {
			return
		}
		owner.hostHandoff = nil
		recipient := owner
		if idleOnly {
			recipient = viewer
		}
		s.send(recipient, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "expired"})
	})
	s.send(viewer, protocol.HostHandoffOfferMessage{
		Type: "host-handoff-offer", Token: offer.token, ViewerGrant: offer.viewerGrant, IdleOnly: idleOnly,
	})
	return true
}

func (s *Server) declineHostHandoff(sess *session, source *authenticatedSession, token string) {
	host, ok := s.store.GetConnectedHost(source.roomID)
	if !ok {
		return
	}
	owner := s.sessionsByID[host.SessionID]
	if owner == nil || owner.hostHandoff == nil || owner.hostHandoff.targetSessionID != sess.sessionID ||
		subtle.ConstantTimeCompare([]byte(owner.hostHandoff.token), []byte(token)) != 1 {
		return
	}
	clearHostHandoff(owner)
	s.send(owner, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "declined"})
}

// AcceptHostHandoff is idempotent for the new credential if the HTTP response
// was lost. Pending offers only work while the required participants are present.
func (s *Server) AcceptHostHandoff(roomID, token string) (bool, error) {
	if !protocol.ValidToken(token) {
		return false, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.store.HostManagedRoom(roomID, token); err == nil {
		return true, nil
	}
	if s.store.HostHandoffInProgress(roomID) {
		return false, nil
	}
	host, connected := s.store.GetConnectedHost(roomID)
	owner := s.sessionsByID[host.SessionID]
	if !connected {
		owner = s.vacantHandoffOwner(roomID, token)
	}
	if owner == nil || !owner.open() || owner.hostHandoff == nil {
		return false, nil
	}
	offer := owner.hostHandoff
	if s.now() >= offer.expires || subtle.ConstantTimeCompare([]byte(offer.token), []byte(token)) != 1 {
		return false, nil
	}
	viewer := s.sessionsByID[offer.targetSessionID]
	if viewer == nil || !viewer.open() || !s.isCurrentSession(viewer) ||
		(!offer.idleOnly && !s.store.HostCanReturnAsViewer(roomID, offer.viewerGrant)) {
		return false, nil
	}
	if offer.idleOnly && s.activeHostShareGeneration(roomID) != "" {
		clearHostHandoff(owner)
		return false, nil
	}
	if offer.viewerGrant != "" {
		if valid, err := s.store.ViewerGrantMayEnter(roomID, offer.viewerGrant); err != nil || !valid {
			clearHostHandoff(owner)
			s.send(owner, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "unavailable"})
			return false, err
		}
	}
	if connected {
		if err := s.store.TransferHost(roomID, owner.sessionID, token); err != nil {
			return false, err
		}
	} else if err := s.store.ClaimVacantHost(roomID, viewer.authenticated.peerID, viewer.sessionID, token); err != nil {
		return false, err
	}
	clearHostHandoff(owner)
	for _, peer := range s.store.GetConnectedViewers(roomID) {
		if other := s.sessionsByID[peer.SessionID]; other != nil {
			clearHostHandoff(other)
		}
	}
	s.stopSharing(roomID)
	if connected {
		s.send(owner, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "completed", ViewerGrant: offer.viewerGrant})
		s.handleDisconnect(owner)
		owner.close(websocket.StatusCode(protocol.SignalCloseSessionReplaced), "Host transferred")
	}
	peerID := viewer.authenticated.peerID
	s.handleDisconnect(viewer)
	s.store.RemoveDisconnectedViewer(roomID, peerID)
	s.clearViewerState(roomID, peerID)
	s.router.removeViewer(roomID, peerID)
	if voice := s.voices[roomID]; voice != nil {
		delete(voice.members, peerID)
		s.syncRoomVoice(roomID)
	}
	viewer.close(websocket.StatusCode(protocol.SignalCloseSessionReplaced), "Host transferred")
	return true, nil
}

func clearHostHandoff(sess *session) {
	if offer := sess.hostHandoff; offer != nil {
		sess.hostHandoff = nil
		if offer.stop != nil {
			offer.stop()
		}
	}
}

func (s *Server) cancelHostHandoffOnDisconnect(sess *session) {
	clearHostHandoff(sess)
	if sess.authenticated == nil || sess.authenticated.role != protocol.RoleViewer {
		return
	}
	host, ok := s.store.GetConnectedHost(sess.authenticated.roomID)
	if !ok {
		return
	}
	owner := s.sessionsByID[host.SessionID]
	if owner != nil && owner.hostHandoff != nil && owner.hostHandoff.targetSessionID == sess.sessionID {
		clearHostHandoff(owner)
		s.send(owner, protocol.HostHandoffStatusMessage{Type: "host-handoff-status", Status: "unavailable"})
	}
}
