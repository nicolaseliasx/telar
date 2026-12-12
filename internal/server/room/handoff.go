package room

import (
	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
)

// Give the promoted browser time to open its Host signaling connection.
const hostHandoffConnectWindowMs = 5000

func (s *Store) HostHandoffInProgress(roomID string) bool {
	current, ok := s.rooms.Get(roomID)
	return ok && s.now() < current.hostHandoffUntilMs
}

// TransferHost replaces authority only for the currently connected Host.
func (s *Store) TransferHost(roomID, sessionID, nextToken string) error {
	if err := s.ensureInitialized(); err != nil {
		return err
	}
	current, err := s.getAvailableRoom(roomID)
	if err != nil {
		return err
	}
	if current.host == nil || sessionID == "" || current.host.sessionID != sessionID {
		return codeError(CodeInvalidToken)
	}
	return s.replaceHostAuthority(roomID, current, nextToken)
}

// ClaimVacantHost replaces authority for a connected viewer in a room without a Host.
func (s *Store) ClaimVacantHost(roomID, peerID, sessionID, nextToken string) error {
	if err := s.ensureInitialized(); err != nil {
		return err
	}
	current, err := s.getAvailableRoom(roomID)
	if err != nil {
		return err
	}
	viewer, connected := s.GetConnectedViewer(roomID, peerID)
	if (current.host != nil && current.host.sessionID != "") ||
		!connected || viewer.SessionID != sessionID || s.HostHandoffInProgress(roomID) {
		return codeError(CodeInvalidToken)
	}
	return s.replaceHostAuthority(roomID, current, nextToken)
}

func (s *Store) replaceHostAuthority(roomID string, current *Room, nextToken string) error {
	if !protocol.ValidToken(nextToken) || verifyDigest(nextToken, current.hostTokenDigest) {
		return codeError(CodeInvalidToken)
	}
	nextDigest := digest(nextToken)
	if err := s.writeDatabase(func() error {
		return s.database.replaceHostToken(roomID, current.hostTokenDigest, nextDigest)
	}); err != nil {
		return err
	}
	current.hostTokenDigest = nextDigest
	current.hostHandoffUntilMs = s.now() + hostHandoffConnectWindowMs
	return nil
}

func (d *Database) replaceHostToken(roomID string, previous, next []byte) error {
	return d.transaction(func() error {
		changes, err := d.exec(
			`UPDATE rooms SET host_token_digest = ? WHERE room_id = ? AND host_token_digest = ?`,
			next, roomID, previous)
		if err != nil {
			return err
		}
		return assertSingleChange(changes, "host transfer")
	})
}

func (s *Store) HostCanReturnAsViewer(roomID, viewerGrant string) bool {
	current, err := s.getAvailableRoom(roomID)
	return err == nil && (current.codeEntryPolicy == protocol.CodeEntryOpen ||
		(viewerGrant != "" && viewerGrantIsValid(current, viewerGrant)))
}
