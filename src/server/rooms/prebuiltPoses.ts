/**
 * Deck only s1 — the poses a test room's `prebuiltStructures` seed at
 * (`seedStructureScenario`). An entry is either a hand pose (`x`, `y`) or a
 * kind laid on the hex deck: every kind-only entry is handed to the base
 * generator's deck layout (`layDeckBase`, origin plate at 0,0) and the WHOLE
 * laid deck is seeded in its order (plate anchors first, so each plate exists
 * before its buildings), so a test room's base is laid by the same rules as a
 * real one. A kind-only entry names one laid structure of its kind: `nth`
 * (default: how many entries of that kind came before it) — its `gateAccess`
 * and `recipe` go on that one.
 *
 * A Capital in the list anchors the origin plate (as in a real base); none =
 * a connector does (`capital: false`). A listed kind the layout leaves out
 * (no deck slot, or no room on its plate) THROWS: a test room never seeds
 * short.
 */
import { layDeckBase } from '../../core/bases/growDeck.js';
import type { Want } from '../../core/bases/roleUnits.js';
import type { GateAccess } from '../../shared-types/gateAccess.js';
import type { RecipeId } from '../../shared-types/recipes.js';
import { isPlateAnchorKind, type StructureKindId } from '../../shared-types/structureKinds.js';

/** One `prebuiltStructures` entry: a hand pose, or (no `x`/`y`) a laid kind. */
export interface PrebuiltEntry {
  kind: string;
  x?: number;
  y?: number;
  rot?: number;
  /** Kind-only: which laid structure of this kind (0 = the first). */
  nth?: number;
  gateAccess?: GateAccess;
  recipe?: RecipeId;
}

/** A resolved entry: always posed. */
export interface PrebuiltPose {
  kind: string;
  x: number;
  y: number;
  rot?: number;
  gateAccess?: GateAccess;
  recipe?: RecipeId;
}

/** Hand poses as given, then the laid deck of every kind-only entry. */
export function prebuiltPoses(entries: readonly PrebuiltEntry[]): PrebuiltPose[] {
  const out: PrebuiltPose[] = [];
  const laid: PrebuiltEntry[] = [];
  for (const e of entries) {
    if (e.x !== undefined && e.y !== undefined) out.push(e as PrebuiltPose);
    else laid.push(e);
  }
  if (laid.length === 0) return out;
  const wants: Want[] = [];
  for (const e of laid) {
    if (!isPlateAnchorKind(e.kind)) wants.push({ kind: e.kind as StructureKindId, ...(e.recipe !== undefined ? { recipe: e.recipe } : {}) });
  }
  const capital = laid.some((e) => e.kind === 'capital');
  const placements = layDeckBase(wants, undefined, null, capital ? {} : { capital: false }).B.placements;
  const claimed = new Map<number, PrebuiltEntry>();
  const before = new Map<string, number>();
  for (const e of laid) {
    const nth = e.nth ?? before.get(e.kind) ?? 0;
    before.set(e.kind, (before.get(e.kind) ?? 0) + 1);
    let at = -1;
    for (let i = 0, k = 0; i < placements.length; i++) {
      if (placements[i]!.kind !== e.kind) continue;
      if (k++ === nth) { at = i; break; }
    }
    if (at < 0 || claimed.has(at)) throw new Error(`prebuiltStructures: ${e.kind} #${nth} is not on the laid deck (no deck slot or no room)`);
    claimed.set(at, e);
  }
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i]!;
    const e = claimed.get(i);
    const recipe = e?.recipe ?? p.recipe;
    out.push({
      kind: p.kind, x: p.x, y: p.y,
      ...(p.rot !== undefined ? { rot: p.rot } : {}),
      ...(e?.gateAccess !== undefined ? { gateAccess: e.gateAccess } : {}),
      ...(recipe !== undefined ? { recipe } : {}),
    });
  }
  return out;
}
