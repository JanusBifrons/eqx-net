/**
 * Spectator camera → server `view` (the server's per-viewer detail window
 * follows what a spectator looks at: drone HP, charge glow, turret angles).
 * Schema + server side: `shared-types/messages/spectatorViewMessages.ts`,
 * `server/interest/SpectatorViews.ts`; guide:
 * docs/architecture/spectator-and-construction-mode.md.
 *
 * `SpectatorViewThrottle` decides WHEN to send (pure, alloc-free): on entering
 * spectator, when the camera moved or zoomed noticeably, and as a 1 s
 * heartbeat; never more often than every 200 ms (5 Hz, under the server's
 * one-per-tick cap). `sendSpectatorView` is called every RAF frame and reuses
 * one message object (#14).
 */
import { getGameClient } from './clientSingleton.js';

/** Shortest gap between two sends (ms): at most 5 Hz. */
export const VIEW_SEND_MIN_GAP_MS = 200;
/** Resend an unchanged view this often (ms) while spectating. */
export const VIEW_HEARTBEAT_MS = 1000;
/** A move counts once it passes max(this, 10 % of the half-extent) (units). */
export const VIEW_MOVE_MIN = 256;
/** A zoom counts once the half-extent changes by this fraction. */
export const VIEW_ZOOM_FRACTION = 0.1;

export class SpectatorViewThrottle {
  private wasSpectating = false;
  private lastSentAt = -Infinity;
  private sx = 0;
  private sy = 0;
  private sHalf = 0;

  /** True when the view (x, y, half) at `now` (ms) should be sent; records it
   *  as sent. Not spectating ⇒ false, and the next entry sends at once. */
  shouldSend(spectating: boolean, x: number, y: number, half: number, now: number): boolean {
    if (!spectating) { this.wasSpectating = false; return false; }
    const entered = !this.wasSpectating;
    this.wasSpectating = true;
    const since = now - this.lastSentAt;
    if (!entered) {
      if (since < VIEW_SEND_MIN_GAP_MS) return false;
      const moveMin = Math.max(VIEW_MOVE_MIN, this.sHalf * VIEW_ZOOM_FRACTION);
      const moved = Math.abs(x - this.sx) > moveMin || Math.abs(y - this.sy) > moveMin;
      const zoomed = Math.abs(half - this.sHalf) > this.sHalf * VIEW_ZOOM_FRACTION;
      if (!moved && !zoomed && since < VIEW_HEARTBEAT_MS) return false;
    }
    this.lastSentAt = now; this.sx = x; this.sy = y; this.sHalf = half;
    return true;
  }
}

const throttle = new SpectatorViewThrottle();
const msg = { type: 'view' as const, x: 0, y: 0, half: 0 };

/** Per-frame: send the spectator camera to the server when the throttle says
 *  so. Non-finite values (a camera not laid out yet) are skipped. */
export function sendSpectatorView(spectating: boolean, x: number, y: number, half: number, now: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(half)) return;
  if (!throttle.shouldSend(spectating, x, y, half, now)) return;
  const room = getGameClient()?.getRoom();
  if (!room) return;
  msg.x = x; msg.y = y; msg.half = half;
  room.send('view', msg);
}
