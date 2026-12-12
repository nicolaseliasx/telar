/** The Host opens room voice once per share; later closing it must stay closed. */
export function shouldOpenRoomVoice({ live, connected, hasRoom, requested }: {
  live: boolean; connected: boolean; hasRoom: boolean; requested: boolean;
}): boolean {
  return live && connected && hasRoom && !requested;
}
