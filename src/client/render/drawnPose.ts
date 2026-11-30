/**
 * The pose an entity is DRAWN at this frame: its sprite, keyed by the same id
 * the selection uses (a `mirror.ships` key or `swarm-<n>`).
 *
 * Screen-space overlays drawn in the Pixi ticker (the selection bracket, the
 * fleet order and Target lines) must frame what is on screen. The mirror is
 * not that between frames: a swarm packet decoded in `onMessage` writes the
 * server's NEWEST pose into a drone's `entry.x/y` (and an inline `syncMirror`
 * can re-pose a ship), while the sprite keeps the frame's resolved pose until
 * the next `update()`. Reading the mirror there put the bracket ahead of the
 * drone it framed (owner phone report, 2026-11-30). Alloc-free (#14).
 */
export type DrawnSprites = ReadonlyMap<string, { readonly x: number; readonly y: number }>;

/** Game-space (y up) drawn pose of `id` into `out`; false when it has no sprite yet. */
export function drawnPoseInto(drawn: DrawnSprites | undefined, id: string, out: { x: number; y: number }): boolean {
  const sp = drawn?.get(id);
  if (sp === undefined) return false;
  out.x = sp.x;
  out.y = -sp.y; // pixiY = -gameY
  return true;
}
