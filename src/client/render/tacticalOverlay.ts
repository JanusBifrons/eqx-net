/**
 * Tactical overlay, world space (slice 3): round a SUBJECT ship, one range
 * outline per gun group, drawn from its turrets (the outer boundary of its
 * mounts' reach circles, `tacticalReachOutline`; in its HUD colour), faint
 * dashed tick rings every 10 km inside the largest ring, and a swing wedge
 * outline for each group whose guns cannot cover the full circle (the union
 * of its mounts' arcs, turned with the hull).
 *
 * Reads the ONE per-group model (`gunGroupModel`, core) and the existing
 * wedge maths (`arcWedgeScreenAnglesInto`, `isArcLimited`, `arcSubpath`);
 * it builds no reach or arc data of its own. Its look is `TACTICAL_LOOK`. Hosted by `AimFeedbackRenderer`.
 *
 * Zoomed in (the subject's hull radius × camera scale ≥
 * `TACTICAL_TURRET_WEDGE_HULL_PX` screen px) the group wedges give way to one
 * short wedge outline per arc-limited turret (`isArcLimited`; all-round mounts get
 * none), from the mount's spot on the hull, in its group colour. Facing lines
 * are MountVisualManager's aim lines, not drawn here.
 *
 * Two paths: `TacticalOverlayGeom.set` (cold, on a kind change: derives the
 * per-group rings + merged arcs) and `drawTacticalOverlay` (per frame: draws
 * them; no allocation, #14). Game space is Y-up, Pixi Y-down: points at (x, -y).
 */
import type { GunGroupModel } from '../../core/combat/gunGroupModel.js';
import { groupColour } from '../hud/groupColours.js';
import { arcSubpath } from './arcSubpath.js';
import { drawReachOutline, OutlineJoin, reachOutlineInto } from './tacticalReachOutline.js';
import { arcWedgeScreenAnglesInto, isArcLimited, type ArcWedgeAngles } from './pixi/connectorVisual.js';

/** Tick-ring spacing: 10 km (1 km = 1000 world units). */
export const TACTICAL_TICK_SPACING = 10_000;
/** Tick rings: neutral, so the coloured group rings read over them. */
export const TACTICAL_TICK_COLOUR = 0xcfd8e6;
/** One dash + gap on a tick ring, in screen px. */
const TICK_DASH_PERIOD_PX = 18;
const TICK_DASHES_MIN = 24;
const TICK_DASHES_MAX = 120;
/**
 * The overlay's look, in one place (owner 2026-11-28 on the #1400 stills:
 * wedges must not stack, the full-range rings subtler, the arcs clear).
 * Wedges are OUTLINE ONLY (the arc + its two limit edges): a fill stacks
 * where wedges overlap. Widths are screen px.
 */
export const TACTICAL_LOOK = {
  wedgeAlpha: 0.7,
  wedgeWidthPx: 1.5,
  ringAlpha: 0.2,
  ringWidthPx: 1,
  tickAlpha: 0.08,
  tickWidthPx: 1,
} as const;
const TWO_PI = Math.PI * 2;
/** Per-turret wedges show once the subject's hull radius is this many screen px. */
export const TACTICAL_TURRET_WEDGE_HULL_PX = 90;
/** Per-turret wedge radius, screen px: a short fan round the mount, not its reach. */
export const TACTICAL_TURRET_WEDGE_PX = 28;

/** One gun group's drawn geometry. */
export interface TacticalGroupGeom {
  reach: number;
  /** Ring / wedge colour (`groupColour(group.colour)`). */
  colour: number;
  /** Merged swing arcs, hull-relative game radians, flat [lo0, hi0, lo1, hi1, …]. */
  readonly arcs: number[];
  /** Arcs in use; 0 = the group covers the full circle (no wedge). */
  arcCount: number;
  /** Arc-limited turrets, flat [localX, localY, lo, hi, …]: mount offset
   *  (catalogue; sprite-local (localX, -localY)) and hull-relative arc. */
  readonly turrets: number[];
  turretCount: number;
  /** Range outline from the turrets (`reachOutlineInto`), sprite-local. */
  readonly outline: number[];
  outlineCount: number;
}

/** The subject's overlay geometry, rebuilt only when its gun-group model changes. */
export class TacticalOverlayGeom {
  model: GunGroupModel | null = null;
  readonly groups: TacticalGroupGeom[] = [];
  groupCount = 0;
  maxReach = 0;
  /** The subject's hull radius (world units), for the zoom-in threshold. */
  hullRadius = 0;
  /** Tick rings at 10 km, 20 km, … : `floor(maxReach / 10 km)`. */
  tickCount = 0;

  /** Point at `model` for a hull of `hullRadius` world units (null: nothing
   *  to draw). Same model = no work. */
  set(model: GunGroupModel | null, hullRadius: number): void {
    this.hullRadius = hullRadius;
    if (model === this.model) return;
    this.model = model;
    this.groupCount = 0;
    this.maxReach = 0;
    this.tickCount = 0;
    if (!model) return;
    for (let gi = 0; gi < model.groups.length; gi++) {
      const grp = model.groups[gi]!;
      let geo = this.groups[gi];
      if (!geo) { geo = { reach: 0, colour: 0, arcs: [], arcCount: 0, turrets: [], turretCount: 0, outline: [], outlineCount: 0 }; this.groups[gi] = geo; }
      geo.reach = grp.reach;
      geo.colour = groupColour(grp.colour);
      mergeArcsInto(geo, grp.mounts);
      turretsInto(geo, grp.mounts);
      geo.outlineCount = reachOutlineInto(geo.outline, grp.mounts);
      if (grp.reach > this.maxReach) this.maxReach = grp.reach;
    }
    this.groupCount = model.groups.length;
    this.tickCount = Math.floor(this.maxReach / TACTICAL_TICK_SPACING);
  }
}

/**
 * The union of `mounts`' arcs (`baseAngle + [arcMin, arcMax]`, hull-relative)
 * into `geo.arcs`, merged and sorted; `arcCount` 0 when any mount is all-round
 * or the union closes the circle. Cold path (a kind change).
 */
function mergeArcsInto(geo: TacticalGroupGeom, mounts: GunGroupModel['groups'][number]['mounts']): void {
  const a = geo.arcs;
  a.length = 0;
  geo.arcCount = 0;
  if (mounts.length === 0) return;
  for (let i = 0; i < mounts.length; i++) {
    const m = mounts[i]!;
    if (!isArcLimited(m.arcMin, m.arcMax)) return;
    const lo = m.baseAngle + m.arcMin;
    const shift = Math.floor(lo / TWO_PI) * TWO_PI;
    // Insertion by start angle (lo normalised into [0, 2π)).
    let j = a.length;
    a.push(0, 0);
    while (j > 0 && a[j - 2]! > lo - shift) { a[j] = a[j - 2]!; a[j + 1] = a[j - 1]!; j -= 2; }
    a[j] = lo - shift;
    a[j + 1] = m.baseAngle + m.arcMax - shift;
  }
  // Merge overlaps in order, then across the 2π seam.
  let n = 1;
  for (let k = 2; k < a.length; k += 2) {
    const last = (n - 1) * 2;
    if (a[k]! <= a[last + 1]!) { if (a[k + 1]! > a[last + 1]!) a[last + 1] = a[k + 1]!; continue; }
    a[n * 2] = a[k]!; a[n * 2 + 1] = a[k + 1]!; n++;
  }
  while (n > 1 && a[(n - 1) * 2 + 1]! - TWO_PI >= a[0]!) {
    const lo = a[(n - 1) * 2]! - TWO_PI, hi = a[(n - 1) * 2 + 1]! - TWO_PI;
    a[0] = lo;
    if (hi > a[1]!) a[1] = hi;
    n--;
  }
  for (let k = 0; k < n; k++) if (a[k * 2 + 1]! - a[k * 2]! >= TWO_PI - 1e-6) return;
  a.length = n * 2;
  geo.arcCount = n;
}

/** `mounts`' arc-limited turrets into `geo.turrets` (cold path, a kind change). */
function turretsInto(geo: TacticalGroupGeom, mounts: GunGroupModel['groups'][number]['mounts']): void {
  const t = geo.turrets;
  t.length = 0;
  for (let i = 0; i < mounts.length; i++) {
    const m = mounts[i]!;
    if (!isArcLimited(m.arcMin, m.arcMax)) continue;
    t.push(m.mount.localX, m.mount.localY, m.baseAngle + m.arcMin, m.baseAngle + m.arcMax);
  }
  geo.turretCount = t.length / 4;
}

/** The Graphics calls the overlay makes (a Pixi `Graphics` fits). */
export interface TacticalSink {
  circle(x: number, y: number, r: number): unknown;
  moveTo(x: number, y: number): unknown;
  lineTo(x: number, y: number): unknown;
  closePath(): unknown;
  stroke(style: { color: number; alpha: number; width: number }): unknown;
}

/** Pie edge for a wedge: `arcSubpath`'s opening moveTo joins the centre point
 *  as a lineTo, so the wedge is one closed path (never moveTo + arc(), LESSONS). */
class PieEdge {
  g: TacticalSink | null = null;
  moveTo(x: number, y: number): void { this.g!.lineTo(x, y); }
  lineTo(x: number, y: number): void { this.g!.lineTo(x, y); }
}

/** Reused per-frame scratch for `drawTacticalOverlay` (hold one, #14). */
export class TacticalDrawScratch {
  readonly angles: ArcWedgeAngles = { start: 0, end: 0 };
  readonly strokeStyle = { color: 0, alpha: 0, width: 0 };
  readonly pie = new PieEdge();
  readonly join = new OutlineJoin();
  /** Last frame's counts (tests / debug). */
  rings = 0;
  ticks = 0;
  wedges = 0;
  turretWedges = 0;
}

/**
 * Draw `geom` round a ship at game (x, y) facing `angle`, at camera `scale`
 * (line widths stay ~constant on screen). Wedges (per group, or per turret
 * when zoomed in) first, then tick rings, then
 * the group range outlines (from the turrets) on top. Allocates nothing (#14).
 */
export function drawTacticalOverlay(g: TacticalSink, geom: TacticalOverlayGeom, x: number, y: number, angle: number, scale: number, s: TacticalDrawScratch): void {
  s.rings = 0; s.ticks = 0; s.wedges = 0; s.turretWedges = 0;
  if (geom.groupCount === 0) return;
  const cx = x, cy = -y;
  const stroke = s.strokeStyle;
  const px = 1 / (scale > 0 ? scale : 1);
  s.pie.g = g;
  const perTurret = geom.hullRadius * scale >= TACTICAL_TURRET_WEDGE_HULL_PX;
  const tr = TACTICAL_TURRET_WEDGE_PX * px;
  const ww = TACTICAL_LOOK.wedgeWidthPx * px;
  // The sprite turns by -angle; a mount at sprite-local (lx, -ly) lands at
  // (cx + lx·cos a − ly·sin a, cy − (lx·sin a + ly·cos a)).
  const ca = Math.cos(angle), sa = Math.sin(angle);
  for (let gi = 0; gi < geom.groupCount; gi++) {
    const geo = geom.groups[gi]!;
    if (geo.reach <= 0) continue;
    if (perTurret) {
      const t = geo.turrets;
      for (let k = 0; k < geo.turretCount; k++) {
        const lx = t[k * 4]!, ly = t[k * 4 + 1]!;
        pieWedge(g, s, cx + lx * ca - ly * sa, cy - (lx * sa + ly * ca), tr, angle, t[k * 4 + 2]!, t[k * 4 + 3]!, geo.colour, ww);
        s.turretWedges++;
      }
      continue;
    }
    for (let k = 0; k < geo.arcCount; k++) {
      pieWedge(g, s, cx, cy, geo.reach, angle, geo.arcs[k * 2]!, geo.arcs[k * 2 + 1]!, geo.colour, ww);
      s.wedges++;
    }
  }
  if (geom.tickCount > 0) {
    for (let t = 1; t <= geom.tickCount; t++) {
      const r = t * TACTICAL_TICK_SPACING;
      const dashes = Math.max(TICK_DASHES_MIN, Math.min(TICK_DASHES_MAX, Math.round((TWO_PI * r) / (TICK_DASH_PERIOD_PX * px))));
      const step = TWO_PI / dashes;
      for (let d = 0; d < dashes; d++) arcSubpath(g, cx, cy, r, d * step, d * step + step * 0.5);
      s.ticks++;
    }
    stroke.color = TACTICAL_TICK_COLOUR; stroke.alpha = TACTICAL_LOOK.tickAlpha; stroke.width = TACTICAL_LOOK.tickWidthPx * px;
    g.stroke(stroke);
  }
  for (let gi = 0; gi < geom.groupCount; gi++) {
    const geo = geom.groups[gi]!;
    if (geo.reach <= 0 || geo.outlineCount === 0) continue;
    drawReachOutline(g, s.join, geo.outline, geo.outlineCount, cx, cy, angle, ca, sa, geo.reach);
    g.closePath();
    stroke.color = geo.colour; stroke.alpha = TACTICAL_LOOK.ringAlpha; stroke.width = TACTICAL_LOOK.ringWidthPx * px;
    g.stroke(stroke);
    s.rings++;
  }
}

/** One outlined pie (arc + both limit edges, no fill) from (px, py), radius
 *  `r`, over hull-relative arc [lo, hi], `width` world units wide. */
function pieWedge(g: TacticalSink, s: TacticalDrawScratch, px: number, py: number, r: number, angle: number, lo: number, hi: number, colour: number, width: number): void {
  const w = arcWedgeScreenAnglesInto(s.angles, angle, 0, lo, hi);
  g.moveTo(px, py);
  arcSubpath(s.pie, px, py, r, w.start, w.end);
  g.closePath();
  s.strokeStyle.color = colour; s.strokeStyle.alpha = TACTICAL_LOOK.wedgeAlpha; s.strokeStyle.width = width;
  g.stroke(s.strokeStyle);
}
