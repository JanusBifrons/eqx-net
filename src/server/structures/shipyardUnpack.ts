/**
 * F3 S2 — unpacking goes through a Shipyard (owner design 2026-12-03). The
 * Unpack button takes a packed hull out of storage and hands it to a Shipyard
 * on the same grid network (`rec.unpacking`, saved like `prodChunk`). Before
 * its next build cycle loads, the yard readies it in about a tenth of the
 * hull's build time, then launches it from the bay through the same
 * `launchHull` hook a finished build uses. A launch that can't happen (full
 * roster, no slot) leaves the hull waiting ready at the yard (`blocked`),
 * retried every pulse; it is never packed again.
 *
 * Runs from `ProductionSubsystem.step` (1 Hz pulse); allocates nothing.
 */
import { RECIPES, buildRecipeFor, isHullYardKind } from '../../shared-types/recipes.js';
import { PROD_STATE } from '../../shared-types/production.js';
import { structureWorkRate } from '../../shared-types/structurePower.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';

/** Hulls one yard holds waiting to unpack. */
export const MAX_UNPACK_WAITING = 4;
/** Shortest unpack, in 1 Hz pulses. */
export const MIN_UNPACK_PULSES = 3;
/** A hull with no build recipe readies in this many pulses. */
const NO_RECIPE_UNPACK_PULSES = 10;

/** The ship kind of a packed hull product (`hull:<kind>`), else null. */
export function hullKindOfPacked(product: string): string | null {
  return product.startsWith('hull:') ? product.slice(5) : null;
}

/** Pulses to ready a packed `kind` at a yard: a tenth of its build time. */
export function unpackPulses(kind: string): number {
  const r = buildRecipeFor(kind as ShipKindId);
  return r === null ? NO_RECIPE_UNPACK_PULSES : Math.max(MIN_UNPACK_PULSES, Math.round(RECIPES[r].cyclePulses / 10));
}

/**
 * The owner's built Shipyard in `from`'s grid network to unpack at: an idle
 * one first, then the one with the least work, then the lowest id. Null when
 * there is none, or every one already holds `MAX_UNPACK_WAITING` hulls.
 * Message cadence (not a hot loop).
 */
export function pickUnpackYard(
  from: StructureRecord,
  registry: Pick<StructureRegistry, 'get'>,
  componentOf: (id: string) => readonly string[],
): StructureRecord | null {
  let best: StructureRecord | null = null;
  let bestLoad = Infinity;
  for (const id of componentOf(from.id)) {
    const r = registry.get(id);
    if (r === undefined || r.owner !== from.owner || !r.isConstructed || !isHullYardKind(r.kind)) continue;
    const waiting = r.unpacking?.length ?? 0;
    if (waiting >= MAX_UNPACK_WAITING) continue;
    const load = waiting * 2 + (r.prodLoaded === true ? 1 : 0);
    if (load < bestLoad || (load === bestLoad && best !== null && r.id < best.id)) {
      best = r;
      bestLoad = load;
    }
  }
  return best;
}

export interface UnpackStepDeps {
  powered(id: string): boolean;
  launchHull?(rec: StructureRecord, kind: string, quality: number): boolean;
}

/** One pulse of the yard's first waiting hull: ready it, then launch it. */
export function stepUnpack(rec: StructureRecord, d: UnpackStepDeps): void {
  const list = rec.unpacking;
  const item = list?.[0];
  const kind = item === undefined ? null : hullKindOfPacked(item.product);
  if (list === undefined || item === undefined || kind === null) {
    if (list !== undefined && item !== undefined) list.shift(); // not a hull: never stalls the yard
    if (list !== undefined && list.length === 0) delete rec.unpacking;
    return;
  }
  if (!d.powered(rec.id)) {
    rec.prodState = PROD_STATE.unpowered;
    return;
  }
  const pulses = unpackPulses(kind);
  const progress = rec.unpackProgress ?? 0;
  if (progress < pulses) rec.unpackProgress = Math.min(pulses, progress + structureWorkRate(rec));
  if ((rec.unpackProgress ?? 0) < pulses - 1e-6) {
    rec.prodState = PROD_STATE.running;
    return;
  }
  if (d.launchHull?.(rec, kind, item.quality) !== true) {
    rec.prodState = PROD_STATE.blocked; // ready, waiting to fly out
    return;
  }
  list.shift();
  if (list.length === 0) delete rec.unpacking;
  delete rec.unpackProgress;
  rec.prodState = PROD_STATE.running;
}
