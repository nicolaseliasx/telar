/** Where a floating panel opens so it lines up with the room layout (side column and TV bottom). */
export function alignedPanelPoint({ wide, sidebar, tv, panelHeight, top }: {
  wide: boolean; sidebar?: { left: number } | null; tv?: { bottom: number } | null; panelHeight: number; top: number;
}): { x: number; y: number } | null {
  if (!wide || !sidebar || !tv) return null;
  return { x: sidebar.left, y: Math.max(top, tv.bottom - panelHeight) };
}
