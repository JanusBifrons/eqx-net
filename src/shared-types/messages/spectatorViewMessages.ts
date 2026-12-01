import { z } from 'zod';

/**
 * Client → server `view`: where a SPECTATING player's camera is (Command view
 * / spectator), so the server's per-viewer detail window (drone HP, charge
 * glow, turret angles) follows what they are looking at instead of their
 * parked hull. `x`/`y` = camera centre, `half` = the larger half of the
 * visible world (game units). The server keeps it only while the player has
 * no active hull, at most one per tick, and caps how far `half` widens the
 * window (`MAX_VIEW_REACH`, server-thresholds.md). The client sends it from
 * the RAF loop only when the view moved or zoomed (`SpectatorViewThrottle`).
 */

/** Largest coordinate or half-extent a `view` may name (sectors are far smaller). */
export const VIEW_COORD_MAX = 10_000_000;

const coord = z.number().finite().min(-VIEW_COORD_MAX).max(VIEW_COORD_MAX);

export const SpectatorViewSchema = z.object({
  type: z.literal('view'),
  x: coord,
  y: coord,
  half: z.number().finite().min(0).max(VIEW_COORD_MAX),
}).strict();
export type SpectatorViewMessage = z.infer<typeof SpectatorViewSchema>;
