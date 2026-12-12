package protocol

import "errors"

type OfferHostHandoffMessage struct {
	Type        string `json:"type"`
	PeerID      string `json:"peerId"`
	ViewerGrant string `json:"viewerGrant,omitempty"`
}

type DeclineHostHandoffMessage struct {
	Type  string `json:"type"`
	Token string `json:"token"`
}

type HostHandoffOfferMessage struct {
	Type        string `json:"type"`
	Token       string `json:"token"`
	ViewerGrant string `json:"viewerGrant,omitempty"`
	IdleOnly    bool   `json:"idleOnly,omitempty"`
}

type HostHandoffStatusMessage struct {
	Type        string `json:"type"`
	Status      string `json:"status"`
	ViewerGrant string `json:"viewerGrant,omitempty"`
}

func (OfferHostHandoffMessage) isClientMessage()   {}
func (DeclineHostHandoffMessage) isClientMessage() {}
func (HostHandoffOfferMessage) isServerMessage()   {}
func (HostHandoffStatusMessage) isServerMessage()  {}

func decodeOfferHostHandoff(data []byte) (ClientMessage, error) {
	var message OfferHostHandoffMessage
	present, err := decodeObject(data, &message)
	if err != nil {
		return nil, err
	}
	if err := present.require("type", "peerId"); err != nil {
		return nil, err
	}
	if !ValidOpaqueID(message.PeerID) || (message.ViewerGrant != "" && !ValidViewerGrant(message.ViewerGrant)) {
		return nil, errors.New("invalid handoff offer")
	}
	return message, nil
}

func decodeDeclineHostHandoff(data []byte) (ClientMessage, error) {
	var message DeclineHostHandoffMessage
	present, err := decodeObject(data, &message)
	if err != nil {
		return nil, err
	}
	if err := present.require("type", "token"); err != nil {
		return nil, err
	}
	if !ValidToken(message.Token) {
		return nil, errors.New("invalid handoff token")
	}
	return message, nil
}

type SubscribeHostHandoffMessage struct {
	Type string `json:"type"`
}

func (SubscribeHostHandoffMessage) isClientMessage() {}

func decodeHostHandoffOffer(data []byte) (ServerMessage, error) {
	var message HostHandoffOfferMessage
	present, err := decodeObject(data, &message)
	if err != nil {
		return nil, err
	}
	if err := present.require("type", "token"); err != nil {
		return nil, err
	}
	if !ValidToken(message.Token) || (message.ViewerGrant != "" && !ValidViewerGrant(message.ViewerGrant)) {
		return nil, errors.New("invalid host handoff offer")
	}
	return message, nil
}

func decodeHostHandoffStatus(data []byte) (ServerMessage, error) {
	var message HostHandoffStatusMessage
	present, err := decodeObject(data, &message)
	if err != nil {
		return nil, err
	}
	if err := present.require("type", "status"); err != nil {
		return nil, err
	}
	switch message.Status {
	case "pending", "unavailable", "declined", "expired", "completed":
	default:
		return nil, errors.New("invalid host handoff status")
	}
	if message.ViewerGrant != "" && !ValidViewerGrant(message.ViewerGrant) {
		return nil, errors.New("invalid host handoff viewer grant")
	}
	return message, nil
}

type RequestIdleHostMessage struct {
	Type            string `json:"type"`
	ViewerGrant     string `json:"viewerGrant,omitempty"`
	OnlyParticipant bool   `json:"onlyParticipant,omitempty"`
}

func (RequestIdleHostMessage) isClientMessage() {}

func decodeRequestIdleHost(data []byte) (ClientMessage, error) {
	var message RequestIdleHostMessage
	present, err := decodeObject(data, &message)
	if err != nil {
		return nil, err
	}
	if err := present.require("type"); err != nil {
		return nil, err
	}
	if err := present.optional("onlyParticipant"); err != nil {
		return nil, err
	}
	if message.ViewerGrant != "" && !ValidViewerGrant(message.ViewerGrant) {
		return nil, errors.New("invalid idle host viewer grant")
	}
	return message, nil
}
