/**
 * Sensors S2 on the edge radar (docs/architecture/sensors.md "S2 client fog"):
 * the radar's view of the shared fog rule (`sensors/sensorFogView.ts`). A
 * GONE enemy has no icon; a FADING one shows a dimmed pip at the bearing of
 * its frozen last-seen position. Alloc-free (#14): one scratch look and one
 * scratch position, overwritten per call.
 */
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import { FOG_GHOST, FOG_HIDDEN, type FogDraw } from '@shared-types/sensors/sensorFog';
import { fogOfShip, fogOfSwarm, newFogLook } from '../../sensors/sensorFogView.js';

/** A ghost pip's opacity relative to a live one, before its fade. */
export const RADAR_GHOST_DIM = 0.6;

const _look = newFogLook();
/** A ghost's frozen position (game space), valid after a call returned < 1. */
export const radarFogPos = { x: 0, y: 0 };

function dimOf(d: FogDraw): number {
  if (d === FOG_HIDDEN) return 0;
  if (d !== FOG_GHOST) return 1;
  radarFogPos.x = _look.x;
  radarFogPos.y = _look.y;
  // A ghost faded to nothing is gone; keep a live-looking 1 out of reach.
  const a = RADAR_GHOST_DIM * _look.alpha;
  return a > 0 ? (a < 1 ? a : 0.99) : 0;
}

/** 0 = no icon; 1 = live, as today; (0, 1) = a ghost: its opacity factor,
 *  drawn at `radarFogPos`. */
export function radarFogSwarm(mirror: RenderMirror, id: number, e: SwarmRenderState): number {
  return dimOf(fogOfSwarm(mirror, id, e, _look));
}

/** As `radarFogSwarm`, for a pilot hull. */
export function radarFogShip(mirror: RenderMirror, key: string, s: ShipRenderState): number {
  return dimOf(fogOfShip(mirror, key, s, _look));
}
