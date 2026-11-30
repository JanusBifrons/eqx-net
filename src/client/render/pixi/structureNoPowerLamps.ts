/**
 * The default no-power look on a building's body (no-power look, PR 2): a
 * finished structure that draws power and has none goes dark — every lamp of
 * its art covered — and two of its lamps blink red. Drawn on the live
 * body-status overlay (`BodyStatusHook`, structureSocketNubs.ts), so the baked
 * art never re-bakes; the out-of-power chip above it is
 * `drawNoPowerChip` (structureStatusMarks.ts).
 *
 * Only kinds with no body look of their own get it: a kind whose family file
 * already registers a status hook (fences, storage windows, a dry reactor,
 * the light-production work glow, gates, teleporters) keeps its own look.
 * The lamps come from the kind's own style-C draw plan (`lights`, read once
 * per kind, powered), in the plan's frame: the same frame the overlay draws
 * in (the parts seam has already scaled the core lamps). Nothing is listed
 * per kind. The blink is the teleporter chamber's `AMBER_FLASH_TICKS`, so
 * the code has three states (lit, dark, dark + red) and the cached overlay
 * contexts never grow.
 */
import type { GraphicsContext } from 'pixi.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import { getStructureKind, STRUCTURE_KINDS_LIST, type StructureKindId } from '../../../shared-types/structureKinds.js';
import type { BodyStatusHook, BodyStatusHookTable } from './structureSocketNubs.js';
import type { LightOp } from './structureVisualPaint.js';
import { AMBER_FLASH_TICKS } from './structureStyleC.transport.chamber.js';
import { NO_SUPPLY_RED } from './structureStyleC.power.js';

/** An inner hook's codes stay below this (the parts gauges pack theirs
 *  under 1024 x 5); the lamp state rides above it. */
const LAMP_PACK = 8192;
/** Lamp codes: lit (0, nothing drawn), dark, dark with the red pair on. */
export const LAMPS_DARK = 1;
export const LAMPS_RED = 2;

/** A lamp with no power: the soot disc drawn over a lit one (also the
 *  shipyard frame's dark work lamps, structureStyleC.heavyIndustry.ts). */
export const NO_POWER_LAMP_DARK = 0x14171c;
const DARK = NO_POWER_LAMP_DARK;
const _fill = { color: 0, alpha: 0 };

/** The lamp state of a row: 0 unless built, drawing power and unpowered;
 *  then dark, with the red pair on every other `AMBER_FLASH_TICKS`. */
export function noPowerLampCode(kind: StructureKindId, st: StructureRenderState | undefined, tick: number): number {
  if (st === undefined || !st.built || st.powered !== false || getStructureKind(kind).powerConsumption <= 0) return 0;
  return (Math.floor(tick / AMBER_FLASH_TICKS) & 1) === 1 ? LAMPS_RED : LAMPS_DARK;
}

const LAMPS = new Map<StructureKindId, readonly LightOp[]>();
const PAIRS = new Map<StructureKindId, readonly [number, number]>();
const NO_LAMPS: readonly LightOp[] = Object.freeze([]);

/** Reads a kind's lamps from its powered style-C plan. Set by
 *  structureVisuals.ts at load (this module sits under the style table, so
 *  it cannot import the plan builder without an import cycle). */
let lampPlan: ((kind: StructureKindId) => readonly LightOp[]) | null = null;
export function setLampPlanSource(fn: (kind: StructureKindId) => readonly LightOp[]): void {
  lampPlan = fn;
  LAMPS.clear();
  PAIRS.clear();
}

/** The kind's lamps as its in-game art bakes them (style C, powered; cached).
 *  The plan's lamps do not vary with the bake seed. */
export function kindLamps(kind: StructureKindId): readonly LightOp[] {
  if (lampPlan === null) return NO_LAMPS;
  let out = LAMPS.get(kind);
  if (out === undefined) {
    out = Object.freeze(lampPlan(kind).slice());
    LAMPS.set(kind, out);
  }
  return out;
}

/** The two lamps that blink red: the pair farthest apart (corner warning
 *  lights on a big building); [-1, -1] with no lamps, [0, -1] with one. */
export function redLampPair(kind: StructureKindId): readonly [number, number] {
  let out = PAIRS.get(kind);
  if (out !== undefined) return out;
  const ls = kindLamps(kind);
  let a = ls.length > 0 ? 0 : -1, b = -1, best = -1;
  for (let i = 0; i < ls.length; i++) {
    for (let j = i + 1; j < ls.length; j++) {
      const d = Math.hypot(ls[i]!.x - ls[j]!.x, ls[i]!.y - ls[j]!.y);
      if (d > best) { best = d; a = i; b = j; }
    }
  }
  out = [a, b];
  PAIRS.set(kind, out);
  return out;
}

/** Draw a lamp code (cold: once per code, into a cached context). */
export function drawNoPowerLamps(g: GraphicsContext, code: number, kind: StructureKindId): void {
  if (code === 0) return;
  const ls = kindLamps(kind);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!;
    g.circle(l.x, l.y, l.r);
    _fill.color = DARK; _fill.alpha = 0.92; g.fill(_fill);
  }
  if (code !== LAMPS_RED) return;
  const [a, b] = redLampPair(kind);
  for (const i of [a, b]) {
    if (i < 0) continue;
    const l = ls[i]!;
    g.circle(l.x, l.y, l.r * 1.1);
    _fill.color = NO_SUPPLY_RED; _fill.alpha = 0.3; g.fill(_fill);
    g.circle(l.x, l.y, l.r * 0.6);
    _fill.color = NO_SUPPLY_RED; _fill.alpha = 0.95; g.fill(_fill);
  }
}

/** A kind's hook with the no-power lamps added over it (or a lamp-only hook). */
function lampHook(inner: BodyStatusHook | undefined): BodyStatusHook {
  return {
    code: (kind, st, tick, id) => (inner === undefined ? 0 : inner.code(kind, st, tick, id)) + LAMP_PACK * noPowerLampCode(kind, st, tick),
    draw: (g, code, kind) => {
      if (inner !== undefined && code % LAMP_PACK !== 0) inner.draw(g, code % LAMP_PACK, kind);
      drawNoPowerLamps(g, Math.floor(code / LAMP_PACK), kind);
    },
  };
}

/** Kinds that get the default: they draw power and their family registers
 *  no body look of its own (`own`: the families' status hooks, before the
 *  parts gauges are added). */
export function noPowerLampKinds(own: BodyStatusHookTable): StructureKindId[] {
  return STRUCTURE_KINDS_LIST.filter((k) => k.powerConsumption > 0 && own[k.id] === undefined).map((k) => k.id);
}

/** `table` (the hooks with gauges added) with the default no-power lamps on
 *  every kind `noPowerLampKinds(own)` names, over any gauge it has. */
export function withNoPowerLamps(table: BodyStatusHookTable, own: BodyStatusHookTable): BodyStatusHookTable {
  const out: Partial<Record<StructureKindId, BodyStatusHook>> = { ...table };
  for (const kind of noPowerLampKinds(own)) out[kind] = lampHook(table[kind]);
  return out;
}
