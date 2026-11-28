/**
 * Structure shapes A-freight: the art geometry of a kind's option-B parts
 * (`STRUCTURE_B_SHAPES`, read through `structureBParts` / `structureBApron` /
 * `structureBCranes`), in PIXI space (Y down). Pure data, no Pixi: the style
 * drawer (`structureStyleC.transport.dockB.ts`) and the deck zone paint
 * (`structureDeckZones.ts`) both read it, so every drawn part sits exactly on
 * its rule part. Built once per kind and cached (build time only).
 *
 * The B art is drawn only while the kind is LIVE (`STRUCTURE_B_SHAPES_LIVE`);
 * otherwise today's art is untouched.
 */
import { STRUCTURE_B_SHAPES, STRUCTURE_B_SHAPES_LIVE, structureBApron, structureBCranes, structureBParts } from '../../../shared-types/structureKinds/outline.js';
import { isStructureKindId } from '../../../shared-types/structureKinds/lookup.js';
import type { Pt, Pts } from './structureStyleKit.js';

/** A storage tub: its centre, tank radius and gauge-ring radius (pixi). */
export interface BTub { x: number; y: number; r: number; ringR: number }
/** A crane base box (pixi), centred on its crane pivot. */
export interface BCraneBase { x: number; y: number; hw: number; hh: number }

export interface BShapeArt {
  /** The house outline scaled by `coreScale`: the island (pixi). */
  core: Pts;
  coreScale: number;
  tubs: readonly BTub[];
  craneBases: readonly BCraneBase[];
  /** Boxes that are neither a tub, its ring, nor a crane base (pixi rects). */
  other: readonly Pts[];
  /** The symmetric bbox of every part: the art's footprint. */
  footprint: { w: number; h: number };
  /** The keep-clear apron hex (pixi), or null without one. */
  apron: Pts | null;
}

/** True while `kindId`'s option-B shape is live (its rules use the parts). */
export function isBShapeLive(kindId: string | undefined): boolean {
  return kindId !== undefined && isStructureKindId(kindId) && STRUCTURE_B_SHAPES_LIVE.has(kindId);
}

const EPS = 1;

function boxOf(part: readonly { x: number; y: number }[]): { x: number; y: number; hw: number; hh: number } {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of part) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, -p.y); y1 = Math.max(y1, -p.y);
  }
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 };
}

function build(kindId: string): BShapeArt | null {
  const parts = structureBParts(kindId);
  if (parts === null || !isStructureKindId(kindId)) return null;
  const shape = STRUCTURE_B_SHAPES[kindId]!;
  const toPx = (p: { x: number; y: number }): Pt => [p.x, -p.y] as const;
  const core = parts[0]!.map(toPx);
  const pivots = structureBCranes(kindId).map(toPx);
  const boxes = parts.slice(1).map(boxOf);
  const craneBases: BCraneBase[] = [];
  const rest: typeof boxes = [];
  for (const b of boxes) {
    if (pivots.some(([px, py]) => Math.abs(px - b.x) < EPS && Math.abs(py - b.y) < EPS)) craneBases.push(b);
    else rest.push(b);
  }
  // A tub is a concentric pair: the smaller box is the tank, the larger its gauge ring.
  const tubs: BTub[] = [];
  const used = new Set<number>();
  for (let i = 0; i < rest.length; i++) {
    if (used.has(i)) continue;
    for (let j = i + 1; j < rest.length; j++) {
      if (used.has(j)) continue;
      const a = rest[i]!, b = rest[j]!;
      if (Math.abs(a.x - b.x) >= EPS || Math.abs(a.y - b.y) >= EPS) continue;
      const [inner, outer] = a.hw < b.hw ? [a, b] : [b, a];
      tubs.push({ x: inner.x, y: inner.y, r: Math.min(inner.hw, inner.hh), ringR: Math.min(outer.hw, outer.hh) });
      used.add(i); used.add(j);
      break;
    }
  }
  const other: Pts[] = [];
  rest.forEach((b, i) => {
    if (!used.has(i)) other.push([[b.x - b.hw, b.y - b.hh], [b.x + b.hw, b.y - b.hh], [b.x + b.hw, b.y + b.hh], [b.x - b.hw, b.y + b.hh]]);
  });
  let hw = 0, hh = 0;
  for (const part of parts) for (const p of part) { hw = Math.max(hw, Math.abs(p.x)); hh = Math.max(hh, Math.abs(p.y)); }
  const apron = structureBApron(kindId);
  return Object.freeze({
    core, coreScale: shape.coreScale ?? 1, tubs, craneBases, other,
    footprint: { w: 2 * hw, h: 2 * hh },
    apron: apron === null ? null : apron.map(toPx),
  });
}

const cache = new Map<string, BShapeArt | null>();

/** `kindId`'s option-B art geometry, live or not (tests force it); null
 *  without a B shape. Cached: build time only. */
export function bShapeArt(kindId: string): BShapeArt | null {
  let hit = cache.get(kindId);
  if (hit === undefined) { hit = build(kindId); cache.set(kindId, hit); }
  return hit;
}

/** The art footprint of a LIVE B-shape kind (its parts' symmetric bbox), else null. */
export function liveBShapeFootprint(kindId: string): { w: number; h: number } | null {
  return isBShapeLive(kindId) ? (bShapeArt(kindId)?.footprint ?? null) : null;
}
