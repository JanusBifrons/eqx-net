/**
 * Missiles inbound (plan ordnance 4d): the lock band's missile row. Every
 * missile locked on YOUR ship carries the snapshot's per-recipient `atYou`
 * flag (`SnapshotBroadcaster`, mirrored by `MissileMirror`, #16), so this is
 * a pure read of the render mirror: how many, when the nearest one lands, and
 * which way it comes from.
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

/** Pure: summarise the missiles locked on the local ship (null = none). */
export function summariseInbound(mirror: RenderMirror): InboundSummary | null {
  const missiles = mirror.missiles;
  if (!missiles || missiles.size === 0 || !mirror.localPlayerId) return null;
  const me = mirror.ships.get(mirror.localPlayerId);
  if (!me) return null;
  let count = 0;
  let nearD = Infinity;
  let nearDx = 0;
  let nearDy = 0;
  let nearClosing = 0;
  for (const m of missiles.values()) {
    if (m.atYou !== true) continue;
    count++;
    const dx = m.x - me.x;
    const dy = m.y - me.y;
    const d = Math.hypot(dx, dy);
    if (d >= nearD) continue;
    nearD = d;
    nearDx = dx;
    nearDy = dy;
    // Closing speed: the missile's velocity toward you, less yours toward it.
    nearClosing = d > 0 ? -((m.vx - (me.vx ?? 0)) * dx + (m.vy - (me.vy ?? 0)) * dy) / d : 0;
  }
  if (count === 0) return null;
  return {
    count,
    etaS: nearClosing > 1 ? nearD / nearClosing : null,
    from: compassPoint(nearDx, nearDy),
  };
}
