package room

import (
	"testing"

	"github.com/TNTcraftHIM/Piik/internal/server/protocol"
)

func TestHostHandoffPreservesRoomAndRevokesOldAuthority(t *testing.T) {
	path := databasePath(t)
	store := stableStore(t, path, Options{})
	created := createRoom(t, store, protocol.CodeEntryPrivate, "", "4321")
	next := "replacement-host-token-0123456789AB"
	mustConnect(t, store, hostInput(created.RoomID, created.HostToken, "host-session"))
	if err := store.TransferHost(created.RoomID, "viewer-session", next); err == nil {
		t.Fatal("an unrelated session transferred the room")
	}
	if err := store.TransferHost(created.RoomID, "host-session", next); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	restored := stableStore(t, path, Options{})
	if _, err := restored.HostManagedRoom(created.RoomID, created.HostToken); err == nil {
		t.Fatal("old host retained authority")
	}
	if _, err := restored.HostManagedRoom(created.RoomID, next); err != nil {
		t.Fatal(err)
	}
	valid, err := restored.ViewerGrantMayEnter(created.RoomID, created.ViewerGrant)
	if err != nil || !valid {
		t.Fatalf("viewer grant changed: %v", err)
	}
}
