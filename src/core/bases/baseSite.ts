/**
 * Where an NPC base goes in a real galaxy sector, and where a ship may spawn
 * once bases exist (plan soft-leaping-truffle v3, phase T1). Pure, zone-blind.
 *
 * A grown base is laid out around its Capital at (0, 0). `chooseBaseSite`
 * scans the sector for a Capital position where the whole base (plus a margin)
 * fits inside the sector and touches no HARD blocker: saved player structures
 * and parked hulls always win the space. Among those it prefers the fewest
 * SOFT obstacles (asteroids — the caller clears the ones it returns), then the
 * site farthest from the origin (players spawn near it), with a seeded
 * tie-break so a sector's base is stable across restarts.
 *
 * A deck base (base platforms, slice 24) is sited by its PLATE extent
 * (`deckExtent`: every plate's 7 hexes, empty deck included) and only on a
 * plate centre (`deck` option), so its plates sit on the world's deck lattice
 * and the rock is cleared from the whole deck, not just its buildings.
 */
import { isPlateAnchorKind, structureHalfExtents } from '../../shared-types/structureKinds.js';
import { keepClearBox, placementRejection } from '../structures/placementRules.js';
import { plateOverlapsObstacle } from '../structures/plateClearance.js';
import type { GridObstacle } from '../structures/Grid.js';
import { HEX_DIRS, pixelToAxialInto, type AxialHex, type HexPoint } from '../hex/hex.js';
import { DECK_HEX_FLAT, DECK_HEX_SIZE, deckHexCentreInto, plateCentreWorldInto, type PlateIndex } from '../hex/plates.js';
import { plateCentreAtWorldInto } from '../hex/plateSet.js';
import { seededRandom } from './baseProfile.js';
import type { GrownPlacement } from './growBase.js';

/** An axis-aligned box: centre + half extents. */
export interface SiteBox { x: number; y: number; hw: number; hh: number }
/** A circle (an asteroid). */
export interface SiteCircle { x: number; y: number; r: number }
/** A thick segment (a shield wall): ends + half thickness. */
export interface SiteSegment { ax: number; ay: number; bx: number; by: number; r: number }
/** A base's extent relative to its Capital. */
export interface BaseExtent { x0: number; x1: number; y0: number; y1: number }

/** The box around every structure of a grown base, and every dock's landing
 *  pad (relative to its Capital). */
export function grownExtent(placements: readonly GrownPlacement[]): BaseExtent {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of placements) {
    const { hw, hh } = structureHalfExtents(p.kind, p.rot ?? 0);
    x0 = Math.min(x0, p.x - hw); x1 = Math.max(x1, p.x + hw);
    y0 = Math.min(y0, p.y - hh); y1 = Math.max(y1, p.y + hh);
    // A dock's landing pad is part of the base: it needs the space too.
    const pad = keepClearBox(p.kind, p.x, p.y, p.rot ?? 0);
    if (pad !== null) {
      x0 = Math.min(x0, pad.x - pad.hw); x1 = Math.max(x1, pad.x + pad.hw);
      y0 = Math.min(y0, pad.y - pad.hh); y1 = Math.max(y1, pad.y + pad.hh);
    }
  }
  return placements.length === 0 ? { x0: 0, x1: 0, y0: 0, y1: 0 } : { x0, x1, y0, y1 };
}

/** A deck base's extent: `grownExtent` grown to cover every plate it lays
 *  (each plate anchor's 7 whole hexes), so the site reserves the empty deck
 *  too. Seed-time (allocates). */
export function deckExtent(placements: readonly GrownPlacement[]): BaseExtent {
  const e = grownExtent(placements);
  const plate: PlateIndex = { i: 0, j: 0 };
  const c: AxialHex = { q: 0, r: 0 };
  const p: HexPoint = { x: 0, y: 0 };
  const hw = DECK_HEX_FLAT / 2, hh = DECK_HEX_SIZE;
  for (const a of placements) {
    if (!isPlateAnchorKind(a.kind) || !plateCentreAtWorldInto(a.x, a.y, plate)) continue;
    pixelToAxialInto(a.x, a.y, DECK_HEX_SIZE, c);
    for (let k = -1; k < HEX_DIRS.length; k++) {
      const d = k < 0 ? null : HEX_DIRS[k]!;
      deckHexCentreInto(c.q + (d?.q ?? 0), c.r + (d?.r ?? 0), p);
      e.x0 = Math.min(e.x0, p.x - hw); e.x1 = Math.max(e.x1, p.x + hw);
      e.y0 = Math.min(e.y0, p.y - hh); e.y1 = Math.max(e.y1, p.y + hh);
    }
  }
  return e;
}

/** A deck base cannot sit on rocks (no rock carving; a base that does not
 *  fit is skipped): with its origin plate at (ox, oy), does any plate it lays
 *  (a plate anchor's 7 hexes, `plateOverlapsObstacle`, the rule a new plate
 *  obeys) or any structure or fence piece on it touch one of `obstacles`
 *  (field rocks)? The exact test behind `deckExtent`'s box. */
export function deckSiteOnRock(placements: readonly GrownPlacement[], ox: number, oy: number, obstacles: readonly GridObstacle[]): boolean {
  if (obstacles.length === 0) return false;
  const plate: PlateIndex = { i: 0, j: 0 };
  for (const a of placements) {
    const x = ox + a.x, y = oy + a.y;
    if (isPlateAnchorKind(a.kind) && plateCentreAtWorldInto(x, y, plate)) {
      for (const o of obstacles) if (plateOverlapsObstacle(plate.i, plate.j, o)) return true;
    }
    if (placementRejection(a.kind, x, y, [], obstacles, a.rot ?? 0) === 'overlap-obstacle') return true;
  }
  return false;
}

export interface ChooseSiteOptions {
  /** Half extent of the square searched (centred on the origin, or on
   *  `centreX/centreY`). */
  halfExtent: number;
  /** Centre of the search (default the origin): a solar-system sector's
   *  outer base pocket (Phase 4). Sites score by distance from it. */
  centreX?: number;
  centreY?: number;
  /** Clear space kept around the base (and inside the sector edge). */
  margin: number;
  /** Candidate grid spacing (u). */
  step: number;
  seed: number;
  /** A circle the whole base (plus `margin`) must also lie inside: the
   *  pocket's rock-free clearing in a cut field (`pocketClearing`). The square
   *  search alone reaches past a clearing's rim at its corners. */
  within?: SiteCircle;
  /** Base platforms: try only plate centres (the deck lattice) for the
   *  Capital's origin plate; pass the `deckExtent`. Absent = today's grid. */
  deck?: boolean;
}

export interface BaseSite {
  /** World position for the Capital. */
  x: number;
  y: number;
  /** Indices into `soft` the base overlaps (the caller clears them). */
  overlapped: number[];
}

function boxHitsBox(ax0: number, ax1: number, ay0: number, ay1: number, b: SiteBox): boolean {
  return ax0 < b.x + b.hw && ax1 > b.x - b.hw && ay0 < b.y + b.hh && ay1 > b.y - b.hh;
}

function boxHitsCircle(ax0: number, ax1: number, ay0: number, ay1: number, c: SiteCircle): boolean {
  const dx = Math.max(ax0 - c.x, 0, c.x - ax1);
  const dy = Math.max(ay0 - c.y, 0, c.y - ay1);
  return dx * dx + dy * dy < c.r * c.r;
}

/** The best Capital position, or null when the base fits nowhere. */
export function chooseBaseSite(
  ext: BaseExtent,
  hard: readonly SiteBox[],
  soft: readonly SiteCircle[],
  o: ChooseSiteOptions,
): BaseSite | null {
  const lim = o.halfExtent - o.margin;
  const ox = o.centreX ?? 0, oy = o.centreY ?? 0;
  const cxMin = ox - lim - ext.x0, cxMax = ox + lim - ext.x1;
  const cyMin = oy - lim - ext.y0, cyMax = oy + lim - ext.y1;
  if (cxMin > cxMax || cyMin > cyMax) return null;
  const rnd = seededRandom(o.seed);
  type Best = { x: number; y: number; soft: number; score: number };
  let best: Best | null = null as Best | null;
  const consider = (cx: number, cy: number): void => {
    const x0 = cx + ext.x0 - o.margin, x1 = cx + ext.x1 + o.margin;
    const y0 = cy + ext.y0 - o.margin, y1 = cy + ext.y1 + o.margin;
    const w = o.within;
    if (w !== undefined) {
      // The box's farthest corner from the circle's centre must be inside it.
      const fx = Math.max(Math.abs(x0 - w.x), Math.abs(x1 - w.x));
      const fy = Math.max(Math.abs(y0 - w.y), Math.abs(y1 - w.y));
      if (fx * fx + fy * fy > w.r * w.r) return;
    }
    let blocked = false;
    for (const b of hard) if (boxHitsBox(x0, x1, y0, y1, b)) { blocked = true; break; }
    if (blocked) return;
    let n = 0;
    for (const c of soft) if (boxHitsCircle(x0, x1, y0, y1, c)) n++;
    // Fewest asteroids first, then farthest from the origin (spawn), then a
    // small seeded jitter so equal sites don't all pick the same corner.
    const score = Math.hypot(cx - ox, cy - oy) + rnd() * o.step * 0.5;
    if (best === null || n < best.soft || (n === best.soft && score > best.score)) {
      best = { x: cx, y: cy, soft: n, score };
    }
  };
  if (o.deck === true) {
    // Every plate centre in the search box, in lattice order (no flush sites:
    // a deck base sits on the lattice, never flush against a box).
    const ax: AxialHex = { q: 0, r: 0 };
    const pt: HexPoint = { x: 0, y: 0 };
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
    for (const [x, y] of [[cxMin, cyMin], [cxMax, cyMin], [cxMin, cyMax], [cxMax, cyMax]] as const) {
      pixelToAxialInto(x, y, DECK_HEX_SIZE, ax);
      // Invert q = 2i − j, r = i + 3j (plates.ts).
      const fi = (3 * ax.q + ax.r) / 7, fj = (2 * ax.r - ax.q) / 7;
      i0 = Math.min(i0, Math.floor(fi) - 1); i1 = Math.max(i1, Math.ceil(fi) + 1);
      j0 = Math.min(j0, Math.floor(fj) - 1); j1 = Math.max(j1, Math.ceil(fj) + 1);
    }
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        plateCentreWorldInto(i, j, pt);
        if (pt.x >= cxMin - 1e-6 && pt.x <= cxMax + 1e-6 && pt.y >= cyMin - 1e-6 && pt.y <= cyMax + 1e-6) consider(pt.x, pt.y);
      }
    }
    return finish(best, ext, soft, o.margin);
  }
  for (let cx = cxMin; cx <= cxMax + 1e-6; cx += o.step) {
    for (let cy = cyMin; cy <= cyMax + 1e-6; cy += o.step) consider(cx, cy);
  }
  // Flush sites: the grid starts flush with the low sector edges but stops
  // short of the high ones (by up to a step), and it rarely lands flush
  // against a placed base. Also try the sites flush with the high edges and
  // with every hard box's sides, so bases pack tight and leave the room
  // between them whole for the next one. Tried AFTER the grid, so the grid's
  // seeded jitter (and every site the grid already wins) is unchanged.
  const ex: number[] = [], ey: number[] = [];
  const onGrid = (v: number, lo: number): boolean => Math.abs((v - lo) / o.step - Math.round((v - lo) / o.step)) < 1e-6;
  const addX = (v: number): void => { if (v >= cxMin - 1e-6 && v <= cxMax + 1e-6 && !onGrid(v, cxMin) && !ex.includes(v)) ex.push(v); };
  const addY = (v: number): void => { if (v >= cyMin - 1e-6 && v <= cyMax + 1e-6 && !onGrid(v, cyMin) && !ey.includes(v)) ey.push(v); };
  addX(cxMax); addY(cyMax);
  for (const b of hard) {
    // A box inside another (a seeded base's own structures, inside its gap
    // box) adds nothing: bases pack against the outer box.
    let inside = false;
    for (const c of hard) {
      if (c !== b && b.x - b.hw >= c.x - c.hw && b.x + b.hw <= c.x + c.hw && b.y - b.hh >= c.y - c.hh && b.y + b.hh <= c.y + c.hh) { inside = true; break; }
    }
    if (inside) continue;
    addX(b.x + b.hw - ext.x0 + o.margin); addX(b.x - b.hw - ext.x1 - o.margin);
    addY(b.y + b.hh - ext.y0 + o.margin); addY(b.y - b.hh - ext.y1 - o.margin);
  }
  for (let cx = cxMin; cx <= cxMax + 1e-6; cx += o.step) for (const cy of ey) consider(cx, cy);
  for (const cx of ex) {
    for (let cy = cyMin; cy <= cyMax + 1e-6; cy += o.step) consider(cx, cy);
    for (const cy of ey) consider(cx, cy);
  }
  return finish(best, ext, soft, o.margin);
}

/** Cold sectors C5a — the asteroids under a base already sited at `at` (a
 *  saved base rebuilt where it stood), with the same margin box as a chosen site. */
export function baseSiteAt(at: { x: number; y: number }, ext: BaseExtent, soft: readonly SiteCircle[], margin: number): BaseSite {
  return finish(at, ext, soft, margin)!;
}

/** The chosen site and the asteroids under its footprint (plus margin). */
function finish(best: { x: number; y: number } | null, ext: BaseExtent, soft: readonly SiteCircle[], margin: number): BaseSite | null {
  if (best === null) return null;
  const x0 = best.x + ext.x0 - margin, x1 = best.x + ext.x1 + margin;
  const y0 = best.y + ext.y0 - margin, y1 = best.y + ext.y1 + margin;
  const overlapped: number[] = [];
  for (let i = 0; i < soft.length; i++) if (boxHitsCircle(x0, x1, y0, y1, soft[i]!)) overlapped.push(i);
  return { x: best.x, y: best.y, overlapped };
}

/**
 * The nearest point to (x, y) where a body of `radius` overlaps none of
 * `boxes` (spawning a ship inside a structure would trap or fling it).
 * Searches rings outward; returns (x, y) unchanged when already clear, or the
 * original point if nothing within `maxDistance` is clear.
 * `circleRadius` (default `radius`) is the body's own extent against
 * `circles`: a structure keeps a wide berth, but two hulls only need their
 * own extents apart (a spawn beside a parked ship is fine). `segments`
 * (walls) are kept `circleRadius` clear too.
 */
export function nearestClearPoint(
  x: number, y: number, boxes: readonly SiteBox[], radius: number, maxDistance = 6000,
  circles: readonly SiteCircle[] = [], circleRadius = radius, segments: readonly SiteSegment[] = [],
): { x: number; y: number } {
  const clear = (px: number, py: number): boolean => {
    for (const b of boxes) {
      if (boxHitsCircle(b.x - b.hw, b.x + b.hw, b.y - b.hh, b.y + b.hh, { x: px, y: py, r: radius })) return false;
    }
    for (const c of circles) {
      const rr = c.r + circleRadius;
      if ((c.x - px) * (c.x - px) + (c.y - py) * (c.y - py) < rr * rr) return false;
    }
    for (const s of segments) {
      const dx = s.bx - s.ax, dy = s.by - s.ay, len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / len2)) : 0;
      const qx = s.ax + t * dx - px, qy = s.ay + t * dy - py, rr = s.r + circleRadius;
      if (qx * qx + qy * qy < rr * rr) return false;
    }
    return true;
  };
  if (clear(x, y)) return { x, y };
  const RING = 150;
  for (let d = RING; d <= maxDistance; d += RING) {
    const steps = Math.max(8, Math.ceil((2 * Math.PI * d) / RING));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
      if (clear(px, py)) return { x: px, y: py };
    }
  }
  return { x, y };
}
