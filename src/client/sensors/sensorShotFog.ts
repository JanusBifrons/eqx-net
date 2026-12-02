/**
 * Sensors S2 shot fog (docs/architecture/sensors.md "S2 client fog"): a shot
 * fired by a ship my side cannot see never shows where that ship is. You see
 * what flies at you, not where it came from.
 *
 * Rule: a shot whose shooter the fog hides (`fogHidesId`: hidden or a FADING
 * ghost) draws only while it is inside one of my side's eyes, the same EYE
 * circles the server's spotting uses (`eyeRangeFor`, #15): my ships (active or
 * parked, not on a warp run) and my built structures. Shots from ships I see,
 * from structures, and every shot with the switch off draw as before.
 *
 * Cost: the shooter check first (one Map read per shot); my eyes are listed
 * only when a hidden shooter's shot is met, once per pass (`beginShotFog`),
 * into a grow-only typed array. Allocation-free once warm (#14). Mirror-only,
 * so the worker renderer's clone works too.
 */
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import type { StructureRenderState } from '@core/contracts/render/StructureRenderState';
import { getShipKind } from '@shared-types/shipKinds';
import { eyeRangeFor } from '@shared-types/sensors/sensorRanges';
import type { ZoomKind } from '@shared-types/shipScale/tuning';
import { isOwnedByMe } from '../render/shipOwnership';
import { fogHidesId } from './sensorFogView';

/** My side's eyes: (x, y, range²) triples. Grows only past its high-water mark. */
let _eyes = new Float64Array(3 * 16);
let _n = 0;
let _stale = true;
let _m: RenderMirror | null = null;
const _zk: ZoomKind = { radius: 0 };

function addEye(x: number, y: number, range: number): void {
  if ((_n + 1) * 3 > _eyes.length) {
    const g = new Float64Array(_eyes.length * 2); // grows past the high-water mark only
    g.set(_eyes);
    _eyes = g;
  }
  const i = _n * 3;
  _eyes[i] = x; _eyes[i + 1] = y; _eyes[i + 2] = range * range;
  _n++;
}

/** ACTIVE and LINGERING hulls I own (#17); a TRAVELLING one (warp run) neither sees nor is seen. */
function shipEye(s: ShipRenderState, key: string): void {
  if (s.warp === 2 || !isOwnedByMe(_m!, key, s)) return;
  addEye(s.x, s.y, eyeRangeFor(getShipKind(s.kind ?? null)));
}

/** A built structure I own: the hull-floor eye of its size, as the server's `structureSenses`. */
function structureEye(st: StructureRenderState, id: number): void {
  if (!st.built || st.owner !== _m!.localPlayerId) return;
  const e: SwarmRenderState | undefined = _m!.swarm?.get(id);
  if (e === undefined) return;
  _zk.radius = e.radius;
  addEye(e.x, e.y, eyeRangeFor(_zk));
}

function listEyes(m: RenderMirror): void {
  _n = 0;
  _m = m;
  m.ships.forEach(shipEye);
  m.structures?.forEach(structureEye);
  _m = null;
  _stale = false;
}

/** Start a shot pass (once per frame per pass): my eyes are re-listed on first need. */
export function beginShotFog(): void {
  _stale = true;
}

/** True when the fog hides the shooter `ownerId` (hidden or ghost). Switch off: false. */
export function shotShooterHidden(mirror: RenderMirror, ownerId: string): boolean {
  return mirror.sensors === true && fogHidesId(mirror, ownerId);
}

/** Whether game point (x, y) is inside any of my side's eyes. */
export function inMySight(mirror: RenderMirror, x: number, y: number): boolean {
  if (_stale) listEyes(mirror);
  const e = _eyes;
  for (let i = 0, n = _n * 3; i < n; i += 3) {
    const dx = x - e[i]!, dy = y - e[i + 1]!;
    if (dx * dx + dy * dy <= e[i + 2]!) return true;
  }
  return false;
}

/** A shot at (x, y) from `ownerId` must not draw: its shooter is fogged and
 *  the shot is outside every eye of my side. */
export function shotHidden(mirror: RenderMirror, ownerId: string, x: number, y: number): boolean {
  return shotShooterHidden(mirror, ownerId) && !inMySight(mirror, x, y);
}
