/**
 * Missiles inbound (plan ordnance 4d): the lock band's missile row and the
 * incoming-fire marker. Every missile locked on YOUR ship carries the
 * snapshot's per-recipient `atYou` flag (`SnapshotBroadcaster`, mirrored by
 * `MissileMirror`, #16), so this is a pure read of the render mirror: how
 * many, when the nearest one lands, and which way it comes from.
 *
 * Direction is a compass point on the north-up map (game +y is screen up,
 * `rendererProbes.worldToScreenGame`). ETA is distance over the missile's
 * current speed toward you (its closing speed); a missile still boosting or
 * turning reads a little long and tightens as it closes.
 *
 * Shots from the dark B (docs/architecture/sensors.md): a missile whose
 * shooter my side does not see LIVE warns only once it is inside one of my
 * side's eyes (`shotEffectHidden`); before that it gives no count, compass,
 * chevron or FOCUS glide. Runs on the React main thread and in the renderer:
 * the eye list is per thread, stamped by the mirror's frame time.
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import { shotEffectHidden } from '../sensors/sensorShotFog.js';

export interface InboundSummary {
  /** Missiles locked on you. */
  count: number;
  /** Seconds until the nearest one arrives at its current closing speed
   *  (null: none is closing yet). */
  etaS: number | null;
  /** Compass point the nearest one comes from ("N", "NE", ...). */
  from: string;
}

/** Caller-owned scratch for the per-frame scan (#14). */
export interface InboundScan {
  count: number;
  /** Nearest missile: position, distance and closing speed (m/s, > 0 = closing). */
  x: number;
  y: number;
  d: number;
  closing: number;
  /** Its own speed (m/s) and velocity. */
  speed: number;
  vx: number;
  vy: number;
}

export function makeInboundScan(): InboundScan {
  return { count: 0, x: 0, y: 0, d: 0, closing: 0, speed: 0, vx: 0, vy: 0 };
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Compass point of the vector (dx, dy), north = +y, east = +x. */
export function compassPoint(dx: number, dy: number): string {
  // Clockwise from north: atan2(east, north).
  const a = Math.atan2(dx, dy);
  const i = Math.round(a / (Math.PI / 4));
  return POINTS[((i % 8) + 8) % 8]!;
}

/** "0:07", "1:23". */
export function etaText(s: number): string {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** Alloc-free: scan the missiles locked on the local ship into `out`.
 *  Returns false (and `out.count` 0) when there are none. */
export function scanInbound(mirror: RenderMirror, out: InboundScan): boolean {
  out.count = 0;
  const missiles = mirror.missiles;
  if (!missiles || missiles.size === 0 || !mirror.localPlayerId) return false;
  const me = mirror.ships.get(mirror.localPlayerId);
  if (!me) return false;
  const mvx = me.vx ?? 0;
  const mvy = me.vy ?? 0;
  let nearD = Infinity;
  for (const m of missiles.values()) {
    if (m.atYou !== true || shotEffectHidden(mirror, m.ownerId, m.x, m.y)) continue;
    out.count++;
    const dx = m.x - me.x;
    const dy = m.y - me.y;
    const d = Math.hypot(dx, dy);
    if (d >= nearD) continue;
    nearD = d;
    out.x = m.x;
    out.y = m.y;
    out.d = d;
    // Closing speed: the missile's velocity toward you, less yours toward it.
    out.closing = d > 0 ? -((m.vx - mvx) * dx + (m.vy - mvy) * dy) / d : 0;
    out.speed = Math.hypot(m.vx, m.vy);
    out.vx = m.vx;
    out.vy = m.vy;
  }
  return out.count > 0;
}

const scratch = makeInboundScan();

/** Pure: summarise the missiles locked on the local ship (null = none). */
export function summariseInbound(mirror: RenderMirror): InboundSummary | null {
  if (!scanInbound(mirror, scratch)) return null;
  const me = mirror.ships.get(mirror.localPlayerId!)!;
  return {
    count: scratch.count,
    etaS: scratch.closing > 1 ? scratch.d / scratch.closing : null,
    from: compassPoint(scratch.x - me.x, scratch.y - me.y),
  };
}

/** FOCUS (wireframe: "swings the camera to the salvo and back"): out over
 *  this, hold, then back over the same time. */
export const FOCUS_GLIDE_MS = 450;
export const FOCUS_HOLD_MS = 1500;

/** The camera surface FOCUS needs (`IRenderer.glideCameraTo`). */
export interface FocusCamera {
  glideCameraTo(gameX: number, gameY: number, durationMs: number, toScale?: number, holdMs?: number): void;
}

/**
 * FOCUS tap: swing the camera to the nearest missile locked on you, hold, and
 * swing back (a look glide on the one camera glide). The point leads the
 * missile to where it will be mid-hold, never past your ship. False (and no
 * camera move) when nothing is inbound.
 */
export function focusInbound(mirror: RenderMirror, cam: FocusCamera): boolean {
  if (!scanInbound(mirror, scratch)) return false;
  const lead = (FOCUS_GLIDE_MS + FOCUS_HOLD_MS / 2) / 1000;
  // Never lead it past you: at most half its time to reach you.
  const t = scratch.speed > 0 ? Math.min(lead, (scratch.d / scratch.speed) * 0.5) : 0;
  cam.glideCameraTo(scratch.x + scratch.vx * t, scratch.y + scratch.vy * t, FOCUS_GLIDE_MS, 0, FOCUS_HOLD_MS);
  return true;
}
