/**
 * Sensors S2 shot fog (docs/architecture/sensors.md "S2 client fog"): a shot
 * fired by a ship my side cannot see never shows where that ship is. You see
 * what flies at you, not where it came from.
 *
 * Rule: a shot whose shooter is not drawn LIVE (`fogHidesShooter`: hidden, a
 * FADING ghost, or an id the client cannot resolve, which fails closed: shots
 * from the dark A) draws only while it is inside one of my side's eyes, the
 * same EYE circles the server's spotting uses (`eyeRangeFor`, #15): my ships
 * (active or parked, not on a warp run) and my built structures. My own
 * shots, shots from shooters I see, and every shot with the switch off draw
 * as before.
 *
 * Sensors S11b: the same eye list is the client half of "no placing into
 * fog" (`placementSightFor`): the placing ghost hands it to the shared core
 * rule (`core/sensors/placementSight.ts`), whose server half is
 * `SensorSubsystem.listOwnerEyes`.
 *
 * Cost: the shooter check first (one Map read per shot); my eyes are listed
 * only when a hidden shooter's shot is met, once per frame (`beginShotFog`
 * with the frame's `mirror.frameTimeMs`; no stamp: once per pass),
 * into a grow-only typed array (`EyeCircles`). Allocation-free once warm
 * (#14). Mirror-only, so the worker renderer's clone works too.
 */
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';
import { EyeCircles, type PlacementSight } from '@core/sensors/placementSight';
import type { SightSpan } from '@core/sensors/sightSpan';
import { getShipKind } from '@shared-types/shipKinds';
import { eyeRangeFor } from '@shared-types/sensors/sensorRanges';
import type { ZoomKind } from '@shared-types/shipScale/tuning';
import { isOwnedByMe } from '../render/shipOwnership';
import { fogHidesShooter } from './sensorFogView';

/** My side's eyes. */
const _eyes = new EyeCircles();
let _stale = true;
/** The frame stamp and the mirror my eyes were last listed for. */
let _stamp = NaN;
let _of: RenderMirror | null = null;
let _m: RenderMirror | null = null;
const _zk: ZoomKind = { radius: 0 };

/** ACTIVE and LINGERING hulls I own (#17); a TRAVELLING one (warp run) neither sees nor is seen. */
function shipEye(s: ShipRenderState, key: string): void {
  if (s.warp === 2 || !isOwnedByMe(_m!, key, s)) return;
  _eyes.add(s.x, s.y, eyeRangeFor(getShipKind(s.kind ?? null)));
}

/** A built structure I own: the hull-floor eye of its size, as the server's `structureSenses`. */
function structureEye(st: StructureRenderState, id: number): void {
  if (!st.built || st.owner !== _m!.localPlayerId) return;
  const e: SwarmRenderState | undefined = _m!.swarm?.get(id);
  if (e === undefined) return;
  _zk.radius = e.radius;
  _eyes.add(e.x, e.y, eyeRangeFor(_zk));
}

function listEyes(m: RenderMirror): void {
  _eyes.reset();
  _m = m;
  m.ships.forEach(shipEye);
  m.structures?.forEach(structureEye);
  _m = null;
  _of = m;
  _stale = false;
}

/** Start a shot pass: my eyes are re-listed on first need, once per frame
 *  `stamp` (`mirror.frameTimeMs`: every pass of one frame shares the list).
 *  No stamp: every pass re-lists. */
export function beginShotFog(stamp?: number): void {
  if (stamp !== undefined && stamp === _stamp) return;
  _stamp = stamp ?? NaN;
  _stale = true;
}

/** True when the shooter `ownerId` is not drawn LIVE: hidden, a ghost, or
 *  unresolved (fail closed). Mine never. Switch off: false. */
export function shotShooterHidden(mirror: RenderMirror, ownerId: string): boolean {
  return fogHidesShooter(mirror, ownerId);
}

/** Whether game point (x, y) is inside any of my side's eyes. */
export function inMySight(mirror: RenderMirror, x: number, y: number): boolean {
  if (_stale || _of !== mirror) listEyes(mirror);
  return _eyes.covers(x, y);
}

/** A shot at (x, y) from `ownerId` must not draw: its shooter is fogged and
 *  the shot is outside every eye of my side. */
export function shotHidden(mirror: RenderMirror, ownerId: string, x: number, y: number): boolean {
  return shotShooterHidden(mirror, ownerId) && !inMySight(mirror, x, y);
}

/**
 * Shots from the dark B: an EFFECT of a shot from `ownerId` at (x, y) (its
 * explosion, intercept burst, shell burst, flak puff or inbound warning) is
 * withheld: the shooter is fogged and the point is outside every eye of my
 * side. For callers outside a renderer shot pass (snapshot and event
 * handlers, the per-frame missile step, the React HUD): it stamps the pass
 * itself with `mirror.frameTimeMs` (one eye list per frame, shared with the
 * renderer when it runs on this thread; module state is per thread). The
 * shooter check comes first, so an own or seen shot costs one Map read.
 */
export function shotEffectHidden(mirror: RenderMirror, ownerId: string, x: number, y: number): boolean {
  if (!shotShooterHidden(mirror, ownerId)) return false;
  beginShotFog(mirror.frameTimeMs);
  return !inMySight(mirror, x, y);
}

/**
 * Shots from the dark D: the part of a hidden shooter's beam (x0, y0) →
 * (x1, y1) inside my side's eyes this frame (first entry into any eye to the
 * last exit, or the end if it ends inside; `core/sensors/sightSpan.ts`, the
 * server's clip geometry, #15), into `out`. False: no part is in sight.
 * Stamps the pass itself (one eye list per frame). No allocation.
 */
export function clipToMySight(mirror: RenderMirror, x0: number, y0: number, x1: number, y1: number, out: SightSpan): boolean {
  beginShotFog(mirror.frameTimeMs);
  if (_stale || _of !== mirror) listEyes(mirror);
  return _eyes.clipSegment(x0, y0, x1, y1, out);
}

/**
 * Sensors S11b: my eyes NOW, for the placement rule (the ghost's verdict and
 * the planned list's batch check pass it to `placementRejection`), or null
 * when the sensors switch is off (no sight rule). Re-lists from `mirror` on
 * every call (one walk of my ships and structures; no allocation), then
 * marks the list stale so the next shot pass re-lists too.
 */
export function placementSightFor(mirror: RenderMirror): PlacementSight | null {
  if (mirror.sensors !== true || mirror.localPlayerId === null) return null;
  listEyes(mirror);
  _stale = true;
  return _eyes;
}
