/** The Host opens room voice once per share; later closing it must stay closed. */
export function shouldOpenRoomVoice({ live, connected, hasRoom, requested }: {
  live: boolean; connected: boolean; hasRoom: boolean; requested: boolean;
}): boolean {
  return live && connected && hasRoom && !requested;
}

/** Closing voice ends it for everyone; a deployment may keep that to the room itself. */
export function voiceActionAvailable({ host, joined, canClose }: { host: boolean; joined: boolean; canClose: boolean }): boolean {
  return !(host && joined && !canClose);
}
