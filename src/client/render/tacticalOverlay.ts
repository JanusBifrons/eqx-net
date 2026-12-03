/**
 * Tactical overlay, world space: round a SUBJECT ship, per gun group (in its
 * HUD colour):
 * - a coverage STENCIL: the union of its mounts' swing sectors, each from the
 *   mount out to its reach (`tacticalStencil`), as ONE very faint fill (so
 *   overlapping turrets never stack; blind spots are cut out) with a
 *   one-device-pixel edge;
 * - DISTANCE ARCS across the whole reach area: the same union's reach arcs
 *   at the ruler spacing (1, 2, 5, 10 km, … by zoom; every 5th stronger),
 *   hairlines inside the stencil only (none in blind spots);
 * - the AIM: the only stronger mark, at every zoom a narrow wedge from each
 *   turret's mount along its current facing out to its reach, with km ruler
 *   marks across it. A group's wedge fills go into one stencil-masked layer
 *   (`TacticalAimLayer`: the wedges are the mask, one flat fill shows
 *   through), so turrets aiming the same way merge instead of stacking.
 * Groups draw shortest reach first: the main battery is on top.
 * Nothing starts at the ship centre: every vertex comes from a mount.
 *
 * Reads the ONE per-group model (`gunGroupModel`, core) and the live mount
 * angles MountVisualManager turns the guns by (`mountAngles`, catalogue
 * order, arc-local); it keeps no aim state of its own. While Tactical is on
 * the subject's per-mount aim lines are off (`MountVisualManager`): this aim
 * wedge replaces them. Look: `TACTICAL_LOOK`. Hosted by `AimFeedbackRenderer`.
 *
 * Two paths: `TacticalOverlayGeom.set` (cold, on a kind change: builds the
 * stencils and every-km arcs) and `drawTacticalOverlay` (per frame: draws
 * them; no allocation, #14). Game space is Y-up, Pixi Y-down: points at
 * (x, -y). Every line is one DEVICE pixel (Pixi's `pixelLine`), so a phone's
 * DPR never fattens them.
 *
 * Distance arcs and ruler marks stop at the widest view any camera, Fly or
 * Command, can pull out to (`widestViewReach`, shared with the aim line): a
 * cruise missile reaches the whole sector (~5,657 km), and an arc every km
 * out that far was ~5,700 cold builds and as many arcs and ruler marks per
 * frame. The stencil and aim wedges still run to the full reach (their vertex
 * count does not grow with it).
 */
import type { GunGroupModel } from '../../core/combat/gunGroupModel.js';
import { groupColour } from '../hud/groupColours.js';
import { widestViewReach } from './aimLineLength.js';
import {
  groupSectors, LOOP_STRIDE, markerArcsInto, PIECE_ARC, PIECE_STRIDE, stencilInto, type StencilShape,
} from './tacticalStencil.js';

/** Distance arcs are built every this many world units (1 km); the drawn spacing is a multiple. */
export const TACTICAL_TICK_SPACING = 1_000;
/**
 * The overlay's look, in one place (owner-approved mock v3, 2026-11-28:
 * a very subtle filled stencil with distance arcs across it, and only the
 * aim a little stronger). Alphas 0..1; every line is 1 device px.
 */
export const TACTICAL_LOOK = {
  stencilFillAlpha: 0.025,
  /** Stencil fill for anti-air / point-defence groups (`aaSlotIds`). */
  aaStencilFillAlpha: 0.03,
  aaSlotIds: ['aa', 'pd'],
  stencilEdgeAlpha: 0.12,
  markerAlpha: 0.05,
  /** Every 5th distance arc. */
  markerMajorAlpha: 0.11,
  markerMajorEvery: 5,
  aimFillAlpha: 0.045,
  aimEdgeAlpha: 0.28,
  /** Ruler marks across each aim wedge. */
  rulerAlpha: 0.2,
  /** Ruler and distance-arc spacings, world units (1, 2, 5, 10 km, …; multiples of `TACTICAL_TICK_SPACING`): the smallest at least `rulerMinGapPx` apart on screen. */
  rulerSpacings: [1_000, 2_000, 5_000, 10_000, 20_000, 50_000],
  rulerMinGapPx: 40,
  /** A ruler mark is at least this many CSS px long (narrow near the mount). */
  rulerMinLenPx: 6,
  /** Aim wedge half-spread round the facing, radians (±1.5°). */
  aimHalfSpread: (1.5 * Math.PI) / 180,
  /** The aim wedge is at least this many CSS px wide at its far end. */
  aimMinWidthPx: 4,
} as const;
/** Arc sag allowed when drawing, screen px. */
const ARC_SAG_PX = 0.25;
const ARC_STEPS_MAX = 256;

/** One gun group's drawn geometry (hull-local). */
export interface TacticalGroupGeom {
  /** Longest gun reach. */
  reach: number;
  /** Fill / edge colour (`groupColour(group.colour)`). */
  colour: number;
  /** Stencil fill alpha (AA groups a touch stronger). */
  fillAlpha: number;
  /** Coverage: union of the mounts' sectors. */
  readonly stencil: StencilShape;
  /** Distance arcs every `TACTICAL_TICK_SPACING` out to the reach or the widest view (`widestViewReach`), flat [cx, cy, r, a0, sweep, …]. */
  readonly markers: number[];
  /** Each marker arc's distance in ticks (r / `TACTICAL_TICK_SPACING`). */
  readonly markerTicks: number[];
  markerCount: number;
  /** Every mount, flat [localX, localY, baseAngle, mountIndex, reach, …]. */
  readonly mounts: number[];
  mountCount: number;
  /** Farthest any wedge reaches from the hull centre (mount offset + reach): the aim layer's fill box. */
  extent: number;
}

/** The subject's overlay geometry, rebuilt only when its gun-group model changes. */
export class TacticalOverlayGeom {
  model: GunGroupModel | null = null;
  readonly groups: TacticalGroupGeom[] = [];
  groupCount = 0;
  maxReach = 0;
  /** Group indices in draw order: shortest reach first, so the main battery draws on top. */
  readonly order: number[] = [];

  /** Point at `model` (null: nothing to draw). Same model = no work. */
  set(model: GunGroupModel | null): void {
    if (model === this.model) return;
    this.model = model;
    this.groupCount = 0;
    this.maxReach = 0;
    this.order.length = 0;
    if (!model) return;
    for (let gi = 0; gi < model.groups.length; gi++) {
      const grp = model.groups[gi]!;
      let geo = this.groups[gi];
      if (!geo) {
        geo = { reach: 0, colour: 0, fillAlpha: 0, stencil: { pieces: [], loops: [], loopCount: 0 }, markers: [], markerTicks: [], markerCount: 0, mounts: [], mountCount: 0, extent: 0 };
        this.groups[gi] = geo;
      }
      geo.reach = grp.reach;
      geo.colour = groupColour(grp.colour);
      geo.fillAlpha = (TACTICAL_LOOK.aaSlotIds as ReadonlyArray<string>).includes(grp.slotId) ? TACTICAL_LOOK.aaStencilFillAlpha : TACTICAL_LOOK.stencilFillAlpha;
      stencilInto(geo.stencil, groupSectors(grp.mounts, null));
      geo.markers.length = 0;
      geo.markerTicks.length = 0;
      const markLimit = Math.min(grp.reach - 1, widestViewReach());
      for (let t = 1; t * TACTICAL_TICK_SPACING < markLimit; t++) {
        markerArcsInto(geo.markers, groupSectors(grp.mounts, t * TACTICAL_TICK_SPACING));
        while (geo.markerTicks.length < geo.markers.length / 5) geo.markerTicks.push(t);
      }
      geo.markerCount = geo.markers.length / 5;
      geo.mounts.length = 0;
      geo.extent = 0;
      for (const m of grp.mounts) {
        geo.mounts.push(m.mount.localX, m.mount.localY, m.baseAngle, m.index, m.reach);
        geo.extent = Math.max(geo.extent, Math.hypot(m.mount.localX, m.mount.localY) + m.reach);
      }
      geo.mountCount = grp.mounts.length;
      if (grp.reach > this.maxReach) this.maxReach = grp.reach;
    }
    this.groupCount = model.groups.length;
    for (let gi = 0; gi < this.groupCount; gi++) this.order.push(gi);
    this.order.sort((a, b) => this.groups[a]!.reach - this.groups[b]!.reach || a - b);
  }
}

/** Fill style the overlay passes (a Pixi `FillInput` fits). */
export interface TacticalFill { color: number; alpha: number }
/** Stroke style the overlay passes (a Pixi `StrokeInput` fits). */
export interface TacticalStroke { color: number; alpha: number; width: number; pixelLine: boolean }
/** The Graphics calls the overlay makes (a Pixi `Graphics` fits). */
export interface TacticalSink {
  moveTo(x: number, y: number): unknown;
  lineTo(x: number, y: number): unknown;
  closePath(): unknown;
  fill(style: TacticalFill): unknown;
  /** Cut the path drawn since the last fill out of that fill (holes). */
  cut(): unknown;
  stroke(style: TacticalStroke): unknown;
}

/**
 * One group's aim-fill layer: `fill` draws one flat box in the group colour
 * and is masked by `mask` (a Pixi Graphics mask is a stencil: overlapping
 * wedges in it cover once), so the group's wedge fill never stacks.
 */
export interface TacticalAimLayer { readonly mask: TacticalSink; readonly fill: TacticalSink }

/** Reused per-frame scratch for `drawTacticalOverlay` (hold one, #14). */
export class TacticalDrawScratch {
  readonly fillStyle: TacticalFill = { color: 0, alpha: 0 };
  /** Mask shapes: opaque (only coverage matters). */
  readonly maskStyle: TacticalFill = { color: 0xffffff, alpha: 1 };
  readonly strokeStyle: TacticalStroke = { color: 0, alpha: 0, width: 1, pixelLine: true };
  /** Hull pose for the current draw: Pixi centre and cos / sin of the game angle. */
  cx = 0; cy = 0; ca = 1; sa = 0; angle = 0; scale = 1;
  /** Last frame's counts (tests / debug). */
  stencils = 0;
  markers = 0;
  turretAims = 0;
  rulerMarks = 0;
  /** Aim layers used this frame (the host hides the rest). */
  aimLayers = 0;
}

/** Pixi x of hull-local (lx, ly). */
const px = (s: TacticalDrawScratch, lx: number, ly: number): number => s.cx + lx * s.ca - ly * s.sa;
/** Pixi y of hull-local (lx, ly). */
const py = (s: TacticalDrawScratch, lx: number, ly: number): number => s.cy - (lx * s.sa + ly * s.ca);

/** Steps for an arc of radius `r` (world) over `sweep` at the draw's scale. */
function arcSteps(s: TacticalDrawScratch, r: number, sweep: number): number {
  const rpx = r * s.scale;
  const step = Math.sqrt((8 * ARC_SAG_PX) / Math.max(rpx, 1e-6));
  return Math.max(2, Math.min(ARC_STEPS_MAX, Math.ceil(Math.abs(sweep) / step)));
}

/** A hull-local arc (math angles) as lineTos; `move` starts a subpath at its first point. */
function arcLocal(g: TacticalSink, s: TacticalDrawScratch, cx: number, cy: number, r: number, a0: number, sweep: number, move: boolean): void {
  const n = arcSteps(s, r, sweep);
  for (let k = 0; k <= n; k++) {
    const a = a0 + (sweep * k) / n;
    const x = px(s, cx + Math.cos(a) * r, cy + Math.sin(a) * r), y = py(s, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    if (k === 0 && move) g.moveTo(x, y); else g.lineTo(x, y);
  }
}

/** Loop `li` of `st` as one closed subpath. */
function loopPath(g: TacticalSink, s: TacticalDrawScratch, st: StencilShape, li: number): void {
  const p = st.pieces, first = st.loops[li * LOOP_STRIDE]!, count = st.loops[li * LOOP_STRIDE + 1]!;
  for (let k = 0; k < count; k++) {
    const o = (first + k) * PIECE_STRIDE;
    if (p[o] === PIECE_ARC) arcLocal(g, s, p[o + 1]!, p[o + 2]!, p[o + 3]!, p[o + 4]!, p[o + 5]!, k === 0);
    else if (k === 0) { g.moveTo(px(s, p[o + 1]!, p[o + 2]!), py(s, p[o + 1]!, p[o + 2]!)); g.lineTo(px(s, p[o + 3]!, p[o + 4]!), py(s, p[o + 3]!, p[o + 4]!)); }
    else g.lineTo(px(s, p[o + 3]!, p[o + 4]!), py(s, p[o + 3]!, p[o + 4]!));
  }
  g.closePath();
}

/**
 * Draw `geom` round a ship at game (x, y) facing `angle`, at camera `scale`,
 * the guns at `mountAngles`
 * (catalogue order, arc-local; undefined = at rest). `g`: stencils and
 * distance arcs; `layers`: one aim-fill layer per drawn group, in draw
 * order (a group past the last layer gets edges only); `a` (above the
 * layers): aim edges and ruler marks. Allocates nothing (#14).
 */
export function drawTacticalOverlay(
  g: TacticalSink, layers: ReadonlyArray<TacticalAimLayer>, a: TacticalSink, geom: TacticalOverlayGeom,
  x: number, y: number, angle: number, scale: number, mountAngles: ReadonlyArray<number> | undefined, s: TacticalDrawScratch,
): void {
  s.stencils = 0; s.markers = 0; s.turretAims = 0; s.rulerMarks = 0; s.aimLayers = 0;
  if (geom.groupCount === 0) return;
  s.cx = x; s.cy = -y; s.ca = Math.cos(angle); s.sa = Math.sin(angle); s.angle = angle; s.scale = scale > 0 ? scale : 1;
  const fill = s.fillStyle, stroke = s.strokeStyle;
  stroke.pixelLine = true; stroke.width = 1;
  const spacing = rulerSpacing(s.scale);
  const step = Math.round(spacing / TACTICAL_TICK_SPACING), major = step * TACTICAL_LOOK.markerMajorEvery;
  for (let oi = 0; oi < geom.groupCount; oi++) {
    const geo = geom.groups[geom.order[oi]!]!;
    const st = geo.stencil;
    if (geo.reach <= 0 || st.loopCount === 0) continue;
    // One fill per outer loop, its blind spots cut out: never stacks.
    fill.color = geo.colour; fill.alpha = geo.fillAlpha;
    for (let li = 0; li < st.loopCount; li++) {
      if (st.loops[li * LOOP_STRIDE + 2] === 1) continue;
      loopPath(g, s, st, li);
      g.fill(fill);
      let holes = 0;
      for (let h = li + 1; h < st.loopCount && st.loops[h * LOOP_STRIDE + 2] === 1; h++) { loopPath(g, s, st, h); holes++; }
      if (holes > 0) g.cut();
    }
    for (let li = 0; li < st.loopCount; li++) loopPath(g, s, st, li);
    stroke.color = geo.colour; stroke.alpha = TACTICAL_LOOK.stencilEdgeAlpha;
    g.stroke(stroke);
    s.stencils++;
    if (step <= 0) continue;
    // Distance arcs at the ruler spacing: the plain ones, then every 5th.
    for (let pass = 0; pass < 2; pass++) {
      const n = markerPass(g, s, geo, step, major, pass === 1);
      if (n === 0) continue;
      stroke.alpha = pass === 1 ? TACTICAL_LOOK.markerMajorAlpha : TACTICAL_LOOK.markerAlpha;
      g.stroke(stroke);
      s.markers += n;
    }
  }
  for (let oi = 0; oi < geom.groupCount; oi++) {
    const geo = geom.groups[geom.order[oi]!]!;
    if (geo.reach <= 0 || geo.mountCount === 0) continue;
    const mt = geo.mounts;
    const layer = s.aimLayers < layers.length ? layers[s.aimLayers]! : null;
    // Each turret's wedge from its own mount: edges above, fill into the mask.
    for (let k = 0; k < geo.mountCount; k++) {
      const o = k * 5, f = facing(s, mt[o + 2]!, mt[o + 3]!, mountAngles);
      turretAim(a, s, mt[o]!, mt[o + 1]!, f, mt[o + 4]!);
      if (layer) turretAim(layer.mask, s, mt[o]!, mt[o + 1]!, f, mt[o + 4]!);
      s.turretAims++;
    }
    stroke.color = geo.colour; stroke.alpha = TACTICAL_LOOK.aimEdgeAlpha;
    a.stroke(stroke);
    if (layer) {
      layer.mask.fill(s.maskStyle);
      // The flat fill the mask lets through: one box round every wedge.
      const e = geo.extent;
      layer.fill.moveTo(s.cx - e, s.cy - e); layer.fill.lineTo(s.cx + e, s.cy - e);
      layer.fill.lineTo(s.cx + e, s.cy + e); layer.fill.lineTo(s.cx - e, s.cy + e);
      layer.fill.closePath();
      fill.color = geo.colour; fill.alpha = TACTICAL_LOOK.aimFillAlpha;
      layer.fill.fill(fill);
      s.aimLayers++;
    }
    if (spacing <= 0) continue;
    // Ruler: short cross-lines across each wedge every `spacing` from its mount.
    let marks = 0;
    for (let k = 0; k < geo.mountCount; k++) {
      const o = k * 5;
      marks += turretRuler(a, s, mt[o]!, mt[o + 1]!, facing(s, mt[o + 2]!, mt[o + 3]!, mountAngles), mt[o + 4]!, spacing);
    }
    if (marks === 0) continue;
    stroke.alpha = TACTICAL_LOOK.rulerAlpha;
    a.stroke(stroke);
    s.rulerMarks += marks;
  }
}

/** The distance arcs of `geo` every `step` ticks, major (every `major` ticks) or not, as subpaths; returns the count. */
function markerPass(g: TacticalSink, s: TacticalDrawScratch, geo: TacticalGroupGeom, step: number, major: number, wantMajor: boolean): number {
  const m = geo.markers, t = geo.markerTicks;
  let n = 0;
  for (let k = 0; k < geo.markerCount; k++) {
    const tk = t[k]!;
    if (tk % step !== 0 || (tk % major === 0) !== wantMajor) continue;
    arcLocal(g, s, m[k * 5]!, m[k * 5 + 1]!, m[k * 5 + 2]!, m[k * 5 + 3]!, m[k * 5 + 4]!, true);
    n++;
  }
  return n;
}

/** The ruler spacing at camera `scale`: the smallest of `rulerSpacings` at least `rulerMinGapPx` apart (0: none fits). */
export function rulerSpacing(scale: number): number {
  const sp = TACTICAL_LOOK.rulerSpacings;
  for (let i = 0; i < sp.length; i++) if (sp[i]! * scale >= TACTICAL_LOOK.rulerMinGapPx) return sp[i]!;
  return 0;
}

/** A mount's current facing as a Pixi angle (−π/2 − bearing). */
function facing(s: TacticalDrawScratch, base: number, index: number, angles: ReadonlyArray<number> | undefined): number {
  return -Math.PI / 2 - (s.angle + base + (angles?.[index] ?? 0));
}

/** Half-spread for a wedge of radius `r`: the look's spread, at least `aimMinWidthPx` wide on screen. */
function halfSpread(s: TacticalDrawScratch, r: number): number {
  const minHalf = Math.asin(Math.min(1, TACTICAL_LOOK.aimMinWidthPx / (2 * r * s.scale)));
  return Math.max(TACTICAL_LOOK.aimHalfSpread, minHalf);
}

/** One turret's aim wedge from its mount along Pixi angle `f` out to `r` (subpath, closed). */
function turretAim(g: TacticalSink, s: TacticalDrawScratch, lx: number, ly: number, f: number, r: number): void {
  const ax = px(s, lx, ly), ay = py(s, lx, ly);
  const h = halfSpread(s, r);
  const n = arcSteps(s, r, 2 * h);
  g.moveTo(ax, ay);
  for (let k = 0; k <= n; k++) { const t = f - h + (2 * h * k) / n; g.lineTo(ax + Math.cos(t) * r, ay + Math.sin(t) * r); }
  g.closePath();
}

/** Ruler marks across one turret's wedge (apex at the mount, Pixi facing `f`, reach `r`), no farther than the widest view; returns the count. */
function turretRuler(g: TacticalSink, s: TacticalDrawScratch, lx: number, ly: number, f: number, r: number, spacing: number): number {
  const ax = px(s, lx, ly), ay = py(s, lx, ly);
  const h = halfSpread(s, r);
  const ux = Math.cos(f), uy = Math.sin(f), nx = -uy, ny = ux;
  const minHalf = TACTICAL_LOOK.rulerMinLenPx / (2 * s.scale);
  const limit = Math.min(r - 1, widestViewReach());
  let n = 0;
  for (let d = spacing; d < limit; d += spacing) {
    const half = Math.max(d * Math.sin(h), minHalf);
    const cx = ax + ux * d * Math.cos(h), cy = ay + uy * d * Math.cos(h);
    g.moveTo(cx - nx * half, cy - ny * half);
    g.lineTo(cx + nx * half, cy + ny * half);
    n++;
  }
  return n;
}
