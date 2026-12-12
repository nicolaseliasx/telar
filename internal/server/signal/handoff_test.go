package signal

import (
	"encoding/json"
	"testing"

	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
)

func TestViewerCanClaimVacantRoomWithOtherViewers(t *testing.T) {
	h := startHarness(t, harnessOptions{})
	first, second := openClient(t, h), openClient(t, h)
	authenticate(t, first, h.room, protocol.RoleViewer, "vacant-first", 1, "", presenceOptions{codeOnly: true})
	authenticate(t, second, h.room, protocol.RoleViewer, "vacant-second", 1, "", presenceOptions{codeOnly: true})
	request := func(client *testClient) string {
		client.sendJSON(map[string]any{"type": "request-idle-host"})
		var reply protocol.HostHandoffOfferMessage
		if err := json.Unmarshal(client.next("host-handoff-offer").raw, &reply); err != nil || !reply.IdleOnly {
			t.Fatalf("invalid manual offer: %v", err)
		}
		return reply.Token
	}
	firstToken, secondToken := request(first), request(second)
	if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, secondToken); err != nil || !accepted {
		t.Fatalf("viewer could not take the vacant room: %t, %v", accepted, err)
	}
	if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, firstToken); err != nil || accepted {
		t.Fatalf("competing offer remained valid after takeover: %t, %v", accepted, err)
	}
	first.sendJSON(map[string]any{"type": "request-idle-host", "onlyParticipant": true})
	expectEqual(t, first.next("host-handoff-status").raw, `{"type":"host-handoff-status","status":"unavailable"}`)
}

func TestOnlyViewerCanClaimVacantRoom(t *testing.T) {
	h := startHarness(t, harnessOptions{})
	viewer := openClient(t, h)
	join := func(client *testClient, id string) {
		authenticate(t, client, h.room, protocol.RoleViewer, id, 1, "", presenceOptions{
			codeOnly: true, viewerPresence: true, displayName: id,
		})
	}
	join(viewer, "solo-test-viewer")
	viewer.next("viewer-presence")
	request := map[string]any{"type": "request-idle-host", "onlyParticipant": true}
	readOffer := func() string {
		viewer.sendJSON(request)
		var offer protocol.HostHandoffOfferMessage
		if err := json.Unmarshal(viewer.next("host-handoff-offer").raw, &offer); err != nil || !offer.IdleOnly {
			t.Fatalf("invalid solo host offer: %v", err)
		}
		return offer.Token
	}
	assertRejected := func(token string) {
		t.Helper()
		if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, token); err != nil || accepted {
			t.Fatalf("solo host offer accepted with another participant present: %t, %v", accepted, err)
		}
	}

	token := readOffer()
	other := openClient(t, h)
	join(other, "solo-test-other")
	viewer.next("viewer-presence")
	assertRejected(token)
	viewer.sendJSON(request)
	expectEqual(t, viewer.next("host-handoff-status").raw, `{"type":"host-handoff-status","status":"unavailable"}`)
	h.closeClient(other)
	viewer.next("viewer-presence")

	token = readOffer()
	host := openClient(t, h)
	authenticate(t, host, h.room, protocol.RoleHost, "solo-test-host", 1, "", presenceOptions{
		roomSession: true, roomOnly: true, displayName: "solo-test-host",
	})
	assertRejected(token)
	viewer.sendJSON(request)
	expectEqual(t, viewer.next("host-handoff-status").raw, `{"type":"host-handoff-status","status":"unavailable"}`)
	viewer.next("viewer-presence")
	h.closeClient(host)
	viewer.next("viewer-presence")

	token = readOffer()
	if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, token); err != nil || !accepted {
		t.Fatalf("sole viewer could not become host: %t, %v", accepted, err)
	}
	h.locked(func() {
		if _, err := h.store.HostManagedRoom(h.room.RoomID, token); err != nil {
			t.Fatalf("same room did not recognize the new host: %v", err)
		}
		if _, err := h.store.HostManagedRoom(h.room.RoomID, h.room.HostToken); err == nil {
			t.Fatal("old host credential still manages the room")
		}
	})
}

func TestIdleHostTakeoverRechecksTheShareAtCommit(t *testing.T) {
	h := startHarness(t, harnessOptions{})
	host, viewer := openClient(t, h), openClient(t, h)
	authenticate(t, host, h.room, protocol.RoleHost, "idle-test-host", 1, "", presenceOptions{roomSession: true, roomOnly: true})
	authenticate(t, viewer, h.room, protocol.RoleViewer, "idle-test-viewer", 1, "", presenceOptions{codeOnly: true})

	request := map[string]any{"type": "request-idle-host"}
	readOffer := func() string {
		viewer.sendJSON(request)
		var offer protocol.HostHandoffOfferMessage
		if err := json.Unmarshal(viewer.next("host-handoff-offer").raw, &offer); err != nil || !offer.IdleOnly {
			t.Fatalf("invalid idle offer: %v", err)
		}
		return offer.Token
	}
	staleToken := readOffer()
	const generation = "new_publication_generation"
	host.sendJSON(map[string]any{"type": "start-sharing", "shareGeneration": generation, "routePolicy": protocol.DefaultRoutePolicy})
	host.next("sharing-started")
	viewer.next("host-status")
	if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, staleToken); err != nil || accepted {
		t.Fatalf("accepted after host started sharing: %t, %v", accepted, err)
	}
	setSharingPaused(host, generation, true)
	viewer.next("host-status")
	viewer.sendJSON(request)
	expectEqual(t, viewer.next("host-handoff-status").raw, `{"type":"host-handoff-status","status":"unavailable"}`)
	host.sendJSON(map[string]any{"type": "stop-sharing", "shareGeneration": generation})
	viewer.next("sharing-stopped")

	nextToken := readOffer()
	if accepted, err := h.server.AcceptHostHandoff(h.room.RoomID, nextToken); err != nil || !accepted {
		t.Fatalf("idle host takeover failed: %t, %v", accepted, err)
	}
	h.locked(func() {
		if _, err := h.store.HostManagedRoom(h.room.RoomID, h.room.HostToken); err == nil {
			t.Fatal("the former host retained authority")
		}
	})
}
