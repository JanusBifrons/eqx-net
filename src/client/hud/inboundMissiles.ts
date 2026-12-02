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
 */
import type { RenderMirror } from '@core/contracts/IRenderer';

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
  /** Its own speed (m/s). */
  speed: number;
}

export function makeInboundScan(): InboundScan {
  return { count: 0, x: 0, y: 0, d: 0, closing: 0, speed: 0 };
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
    if (m.atYou !== true) continue;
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
