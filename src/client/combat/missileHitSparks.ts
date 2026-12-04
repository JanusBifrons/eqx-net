/**
 * Point-defence hit sparks held for the drawn missile (PDC redo: hits must
 * be visible). A PDC round that hits a missile without killing it is dropped
 * by the server (`PdcRoundSweep`); the only trace on the wire is the
 * missile's snapshot `hp` going down. `MissileMirror.applyMissileSnapshot`
 * sees the drop and holds one spark per point lost at that snapshot's pose,
 * stamped like a held detonation (`missileWallHits.ts` is the same shape).
 * The per-frame step releases a spark when the missile read point reaches
 * the stamp, i.e. the frame the drawn missile is AT that pose, so the spark
 * lands on the missile, not ahead of it. Released sparks ride
 * `mirror.pendingMissileExplosions` flagged `hit` (the missile FX queue,
 * drained by `missileSpriteUpdater`). Presentation only.
 *
 * Flat pooled storage `[x, y, stampMs, deadlineMs]`; no allocation once warm
 * (#14) beyond the queue entry the release pushes (as detonations do).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';

const STRIDE = 4;
const _held: number[] = [];
let _len = 0;
/** At most this many sparks per hp drop (a backlog must not flood). */
const MAX_SPARKS_PER_DROP = 3;
/** Extra sparks of one drop sit this far apart (u), so two read as two. */
const SPARK_SPREAD_U = 3;

/** Queue a hit spark to draw now. */
export function pushHitSpark(mirror: RenderMirror, missileId: number, x: number, y: number): void {
  (mirror.pendingMissileExplosions ??= []).push({ x, y, splashRadius: 0, missileId, hit: true });
}

/** Sparks for one hp drop `lost` points at (x, y): pushed at once when
 *  `stampMs` is NaN (no tick clock yet), else held until the read point
 *  reaches `stampMs` or wall `deadlineMs` passes. */
export function noteMissileHpDrop(
  mirror: RenderMirror, missileId: number, lost: number, x: number, y: number, stampMs: number, deadlineMs: number,
): void {
  const n = Math.min(MAX_SPARKS_PER_DROP, Math.max(0, Math.round(lost)));
  for (let k = 0; k < n; k++) {
    const sx = x + (k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * SPARK_SPREAD_U);
    if (Number.isNaN(stampMs)) { pushHitSpark(mirror, missileId, sx, y); continue; }
    const i = _len;
    _held[i] = sx; _held[i + 1] = y; _held[i + 2] = stampMs; _held[i + 3] = deadlineMs;
    _len = i + STRIDE;
  }
}

/** Release each held spark whose stamp `readPointMs` (NaN: none this frame)
 *  reached or whose deadline `nowMs` passed. */
export function releaseHitSparks(mirror: RenderMirror, nowMs: number, readPointMs: number): void {
  let i = 0;
  while (i < _len) {
    if (!(readPointMs >= _held[i + 2]! || nowMs >= _held[i + 3]!)) { i += STRIDE; continue; }
    pushHitSpark(mirror, -1, _held[i]!, _held[i + 1]!);
    const last = _len - STRIDE;
    for (let k = 0; k < STRIDE; k++) _held[i + k] = _held[last + k]!;
    _len = last;
  }
}

/** Drop every held spark (welcome / sector change: the old room's). */
export function clearHitSparks(): void { _len = 0; }

/** Held sparks (tests). */
export function heldHitSparkCount(): number { return _len / STRIDE; }
