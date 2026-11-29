/**
 * Structure shapes, the heavy industry + mining gauges lit from real row data
 * (plan v4 #7: the nearest real value). The parts art bakes each gauge's
 * glass dead (`gaugeIn`, structurePartsKit.ts); this lights its cells on the
 * body-status overlay (`BodyStatusHook`, structureSocketNubs.ts), so a level
 * change redraws one cached overlay context, never the bake.
 *
 *  - miner: the chunk bin, `minerals` / its `storageCapacity`;
 *  - deep core rig: the winch house (lit while it has a mining target) and
 *    the ore bin, `minerals` / its `storageCapacity`;
 *  - reclaimer, assembly plant (three stock bars), ore complex (its bins):
 *    the loaded cycle, `prodFrac`.
 *
 * Unbuilt: dark. The gauge windows are read once per kind by rerunning the
 * kind's parts drawer with a collector (`partsGaugeWindows`), so the lit
 * cells sit exactly on the baked glass. `withPartsGauges` adds the gauge to a
 * kind's existing status hook (the reclaimer's work glow) by packing both
 * codes into one; that hook's core-art drawing is scaled by `coreScale`,
 * like the core art itself (structurePartsArt.ts).
 */
import type { GraphicsContext } from 'pixi.js';
import { getStructureKind, type StructureKindId } from '../../../shared-types/structureKinds.js';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import type { PolyOp } from './structureStyleKit.js';
import { partsCtx } from './structurePartsKit.js';
import { HEAVY_POLY_PARTS } from './structurePartsArt.heavy.js';
import { hasPartsArt, structureArtCoreScale } from './structurePartsArt.js';
import type { BodyStatusHook, BodyStatusHookTable } from './structureSocketNubs.js';

/** A gauge window's glass, px (the kind's Pixi frame). */
export interface GaugeWindow { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** Cells per window (`gaugeIn` draws four, between three ticks). */
export const GAUGE_CELLS = 4;
/** An inner hook's codes stay below this; the gauge code rides above it. */
const PACK = 1024;
const LIT = 0xffb24a;
const HOT = 0xffe2a8;

const WINDOWS = new Map<StructureKindId, readonly GaugeWindow[]>();
const NOOP = (): void => {};

/** The kind's gauge windows in draw order (cached; empty for other kinds). */
export function partsGaugeWindows(kind: StructureKindId): readonly GaugeWindow[] {
  let out = WINDOWS.get(kind);
  if (out !== undefined) return out;
  const found: GaugeWindow[] = [];
  const draw = HEAVY_POLY_PARTS[kind];
  if (draw !== undefined && hasPartsArt(kind)) {
    const under: PolyOp[] = [];
    draw(partsCtx(kind, {
      kindId: kind, styleId: 'c', W: 0, H: 0, accent: 0, seed: 1, live: true, livery: false,
      polys: [], sigils: [], bands: [], lit: NOOP,
    }, under, (x, y, w, h) => { found.push(Object.freeze({ x, y, w, h })); }));
  }
  out = Object.freeze(found);
  WINDOWS.set(kind, out);
  return out;
}

const cellsOf = (frac: number): number => (frac > 0 ? Math.max(1, Math.min(GAUGE_CELLS, Math.round(frac * GAUGE_CELLS))) : 0);
const binFrac = (kind: StructureKindId, st: StructureRenderState): number => {
  const cap = getStructureKind(kind).storageCapacity;
  return cap > 0 ? (st.minerals ?? 0) / cap : 0;
};

/** The gauge code for a row: lit cells of window group A, plus group B
 *  (the rig's ore bin) times `GAUGE_CELLS + 1`. 0 = dark (or unbuilt). */
export function partsGaugeCode(kind: StructureKindId, st: StructureRenderState | undefined): number {
  if (st === undefined || !st.built) return 0;
  switch (kind) {
    case 'miner': return cellsOf(binFrac(kind, st));
    case 'deep_core_rig': return (st.miningTargetId !== undefined ? GAUGE_CELLS : 0) + (GAUGE_CELLS + 1) * cellsOf(binFrac(kind, st));
    case 'reclaimer':
    case 'assembly_plant':
    case 'ore_processing_complex': return cellsOf(st.prodFrac ?? 0);
    default: return 0;
  }
}

const _fill = { color: 0, alpha: 0 };

/** Light `n` of a window's cells (left to right, or bottom up when tall). */
function lightWindow(g: GraphicsContext, w: GaugeWindow, n: number): void {
  const along = w.w >= w.h;
  const len = along ? w.w : w.h, gap = Math.max(0.6, len * 0.03);
  const cell = (len - gap * (GAUGE_CELLS + 1)) / GAUGE_CELLS;
  for (let i = 0; i < n; i++) {
    const o = gap + i * (cell + gap);
    if (along) g.rect(w.x + o, w.y + gap, cell, w.h - 2 * gap);
    else g.rect(w.x + gap, w.y + w.h - o - cell, w.w - 2 * gap, cell);
    _fill.color = LIT; _fill.alpha = 0.95; g.fill(_fill);
    if (along) g.rect(w.x + o + cell * 0.2, w.y + w.h / 2 - 0.5, cell * 0.6, 1);
    else g.rect(w.x + w.w / 2 - 0.5, w.y + w.h - o - cell * 0.8, 1, cell * 0.6);
    _fill.color = HOT; _fill.alpha = 0.8; g.fill(_fill);
  }
}

/** Draw a gauge code (cold: once per code, into a cached context). */
export function drawPartsGauges(g: GraphicsContext, code: number, kind: StructureKindId): void {
  if (code === 0) return;
  const wins = partsGaugeWindows(kind);
  const a = code % (GAUGE_CELLS + 1), b = Math.floor(code / (GAUGE_CELLS + 1));
  // The rig: window 0 is the winch house, the rest its ore bin.
  for (let i = 0; i < wins.length; i++) lightWindow(g, wins[i]!, kind === 'deep_core_rig' && i > 0 ? b : a);
}

/** A kind's hook with its gauges added (or a gauge-only hook). */
function gaugeHook(inner: BodyStatusHook | undefined): BodyStatusHook {
  return {
    code: (kind, st, tick, id) => (inner === undefined ? 0 : inner.code(kind, st, tick, id)) + PACK * partsGaugeCode(kind, st),
    draw: (g, code, kind) => {
      if (inner !== undefined && code % PACK !== 0) {
        const s = structureArtCoreScale(kind);
        g.save().scale(s, s);
        inner.draw(g, code % PACK, kind);
        g.restore();
      }
      drawPartsGauges(g, Math.floor(code / PACK), kind);
    },
  };
}

/** The status-hook table with the parts gauges added to every live kind
 *  that has gauge windows (built once at load). */
export function withPartsGauges(table: BodyStatusHookTable): BodyStatusHookTable {
  const out: Partial<Record<StructureKindId, BodyStatusHook>> = { ...table };
  for (const kind of Object.keys(HEAVY_POLY_PARTS) as StructureKindId[]) {
    if (partsGaugeWindows(kind).length > 0) out[kind] = gaugeHook(table[kind]);
  }
  return out;
}
