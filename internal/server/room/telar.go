package room

import "github.com/TNTcraftHIM/Piik/internal/server/protocol"

func (s *Store) EnsureTelarRoom(roomID string) error {
	if _, exists := s.rooms.Get(roomID); exists {
		return nil
	}
	_, err := s.CreateRoom(protocol.CodeEntryOpen, nil, nil, roomID)
	return err
}

// ResolveTelarRoom uses the existing durable viewer-grant authority to map links
// to rooms. The database keeps the digest rather than the link's credential.
func (s *Store) ResolveTelarRoom(viewerGrant string, create bool) (string, error) {
	for _, current := range s.rooms.Values() {
		if current.codeEntryPolicy == protocol.CodeEntryPrivate && viewerGrantIsValid(current, viewerGrant) {
			return current.roomID, nil
		}
	}
	if !create {
		return "", nil
	}
	room, err := s.createRoom(protocol.CodeEntryPrivate, nil, nil, "", viewerGrant)
	return room.RoomID, err
}

// ConnectTelarParticipant admits participants to the default or a link room.
// Signaling validates the temporary publisher reservation before calling it.
func (s *Store) ConnectTelarParticipant(input ConnectParticipantInput, defaultRoom bool) (ConnectedParticipant, error) {
	current, err := s.getAvailableRoom(input.RoomID)
	if err != nil {
		return ConnectedParticipant{}, err
	}
	var participant ConnectedParticipant
	if input.Role == protocol.RoleHost {
		participant, err = s.connectHost(current, input)
	} else if !defaultRoom {
		return s.ConnectParticipant(input)
	} else {
		participant, err = s.connectViewer(current, input.ClientID, input.SessionID, admittedByCode)
	}
	if defaultRoom {
		participant.CodeEntryPolicy = protocol.CodeEntryOpen
		participant.ViewerPasswordEnabled = false
	}
	return participant, err
}
