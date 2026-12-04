/**
 * Tactical overlay (owner-approved mock v3, 2026-11-28): per gun group a
 * subtle filled coverage stencil (the union of its mounts' swing sectors,
 * from each mount), hairline distance arcs across it at the ruler spacing,
 * and at every zoom a thin aim wedge per turret from its mount along its live
 * facing, its fill in one stencil-masked layer per group. Nothing is drawn
 * from the ship centre; the main battery draws last.
 */
import { describe, it, expect } from 'vitest';
import { gunGroupModel, type GunGroupModel } from '../../core/combat/gunGroupModel.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { groupColour } from '../hud/groupColours.js';
import {
  drawTacticalOverlay, TacticalDrawScratch, TacticalOverlayGeom, TACTICAL_LOOK, TACTICAL_TICK_SPACING,
  rulerSpacing, type TacticalFill, type TacticalSink, type TacticalStroke,
} from './tacticalOverlay.js';
import { groupSectors, insideSector, stencilInto, type StencilShape } from './tacticalStencil.js';
import { widestViewReach } from './aimLineLength.js';

type Pt = { x: number; y: number };
type Op = { op: 'fill'; style: TacticalFill; paths: Pt[][] } | { op: 'cut'; paths: Pt[][] } | { op: 'stroke'; style: TacticalStroke; paths: Pt[][] };
type Rec = TacticalSink & { ops: Op[]; points: Pt[] };
type FillOp = Extract<Op, { op: 'fill' }>;
type StrokeOp = Extract<Op, { op: 'stroke' }>;

/** Records every fill / cut / stroke with the subpaths it consumed (Pixi space). */
function recorder(): Rec {
  let paths: Pt[][] = [];
  const r = {
    ops: [] as Op[], points: [] as Pt[],
    moveTo(x: number, y: number) { paths.push([{ x, y }]); r.points.push({ x, y }); },
    lineTo(x: number, y: number) { paths[paths.length - 1]!.push({ x, y }); r.points.push({ x, y }); },
    closePath() {},
    fill(style: TacticalFill) { r.ops.push({ op: 'fill', style: { ...style }, paths }); paths = []; },
    cut() { r.ops.push({ op: 'cut', paths }); paths = []; },
    stroke(style: TacticalStroke) { r.ops.push({ op: 'stroke', style: { ...style }, paths }); paths = []; },
  };
  return r;
}

/** One draw into fresh sinks: stencil sink `g`, six aim layers, aim sink `a`. */
function draw(geom: TacticalOverlayGeom, x: number, y: number, angle: number, scale: number, angles: ReadonlyArray<number> | undefined, s = new TacticalDrawScratch()) {
  const g = recorder(), a = recorder();
  const layers = Array.from({ length: 6 }, () => ({ mask: recorder(), fill: recorder() }));
  drawTacticalOverlay(g, layers, a, geom, x, y, angle, scale, angles, s);
  return { g, a, layers, s };
}

const fills = (r: Rec): FillOp[] => r.ops.filter((o): o is FillOp => o.op === 'fill');
const strokes = (r: Rec): StrokeOp[] => r.ops.filter((o): o is StrokeOp => o.op === 'stroke');

function inPoly(poly: ReadonlyArray<Pt>, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

const kind = getShipKind('battleship');
const model = gunGroupModel(kind);
/** Camera scales: close in (1 km ruler) and far out (10 km ruler). */
const zoomIn = 0.05;
const zoomOut = 0.005;
const colours = model.groups.map((g) => groupColour(g.colour));
const stencilAlphas: number[] = [TACTICAL_LOOK.stencilFillAlpha, TACTICAL_LOOK.aaStencilFillAlpha];
const mainGi = model.groups.reduce((b, g, i) => (g.reach > model.groups[b]!.reach ? i : b), 0);

describe('tactical overlay look (battleship)', () => {
  it('values are the owner-approved mock v3', () => {
    expect(TACTICAL_LOOK.stencilFillAlpha).toBe(0.025);
    expect(TACTICAL_LOOK.aaStencilFillAlpha).toBe(0.03);
    expect(TACTICAL_LOOK.stencilEdgeAlpha).toBe(0.12);
    expect(TACTICAL_LOOK.markerAlpha).toBe(0.05);
    expect(TACTICAL_LOOK.markerMajorAlpha).toBe(0.11);
    expect(TACTICAL_LOOK.markerMajorEvery).toBe(5);
    expect(TACTICAL_LOOK.aimFillAlpha).toBe(0.045);
    expect(TACTICAL_LOOK.aimEdgeAlpha).toBe(0.28);
    expect(TACTICAL_LOOK.rulerAlpha).toBe(0.2);
  });

  it.each([['zoomed out', zoomOut], ['zoomed in', zoomIn]])('%s: every line is one device pixel; fills subtle', (_n, scale) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const { g, a, layers, s } = draw(geom, 10, 20, 0.4, scale, undefined);
    expect(s.stencils).toBe(model.groups.length);
    expect(s.markers).toBeGreaterThan(0);
    for (const f of fills(g)) { expect(colours).toContain(f.style.color); expect(stencilAlphas).toContain(f.style.alpha); }
    for (const st of [...strokes(g), ...strokes(a)]) { expect(st.style.pixelLine).toBe(true); expect(st.style.width).toBe(1); }
    for (const st of strokes(g)) expect([TACTICAL_LOOK.stencilEdgeAlpha, TACTICAL_LOOK.markerAlpha, TACTICAL_LOOK.markerMajorAlpha]).toContain(st.style.alpha);
    for (const st of strokes(a)) expect([TACTICAL_LOOK.aimEdgeAlpha, TACTICAL_LOOK.rulerAlpha]).toContain(st.style.alpha);
    expect(strokes(a).filter((st) => st.style.alpha === TACTICAL_LOOK.aimEdgeAlpha).length).toBe(model.groups.length);
    expect(s.aimLayers).toBe(model.groups.length);
    for (let i = 0; i < s.aimLayers; i++) {
      expect(fills(layers[i]!.fill).map((f) => f.style.alpha)).toEqual([TACTICAL_LOOK.aimFillAlpha]);
      expect(fills(layers[i]!.mask).map((f) => f.style.alpha)).toEqual([1]);
    }
  });

  it('AA groups use the AA stencil fill', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    model.groups.forEach((grp, gi) => {
      const aa = (TACTICAL_LOOK.aaSlotIds as ReadonlyArray<string>).includes(grp.slotId);
      expect(geom.groups[gi]!.fillAlpha).toBe(aa ? TACTICAL_LOOK.aaStencilFillAlpha : TACTICAL_LOOK.stencilFillAlpha);
    });
    expect(model.groups.some((g) => g.slotId === 'aa')).toBe(true);
  });

  it('one stencil fill per outer loop of each group: overlapping turrets are one shape, never stacked fills', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const { g } = draw(geom, 0, 0, 0, zoomOut, undefined);
    const stencilFills = fills(g);
    const outers = geom.groups.slice(0, geom.groupCount).reduce((n, geo) => {
      let k = 0;
      for (let li = 0; li < geo.stencil.loopCount; li++) if (geo.stencil.loops[li * 4 + 2] === 0) k++;
      return n + k;
    }, 0);
    expect(stencilFills.length).toBe(outers);
    for (const f of stencilFills) expect(f.paths.length).toBe(1);
    // Fewer outer loops than turrets: the sectors were merged, not drawn one by one.
    expect(outers).toBeLessThan(model.groups.reduce((n, grp) => n + grp.mounts.length, 0));
  });

  it('nothing is drawn from the hull centre: no stencil, edge, marker, wedge or ruler vertex sits on it', () => {
    for (const grp of model.groups) for (const m of grp.mounts) expect(Math.hypot(m.mount.localX, m.mount.localY)).toBeGreaterThan(1);
    const X = 1200, Y = -800;
    for (const scale of [zoomOut, zoomIn]) {
      const geom = new TacticalOverlayGeom();
      geom.set(model);
      const { g, a, layers } = draw(geom, X, Y, 0.6, scale, undefined);
      const pts = [...g.points, ...a.points, ...layers.flatMap((l) => l.mask.points)];
      expect(pts.length).toBeGreaterThan(0);
      for (const p of pts) expect(Math.hypot(p.x - X, p.y + Y)).toBeGreaterThan(1);
    }
  });

  it('set() with the same model is a no-op; null clears', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const first = geom.groups[0];
    geom.set(model);
    expect(geom.groups[0]).toBe(first);
    geom.set(null);
    expect(geom.groupCount).toBe(0);
    const { s } = draw(geom, 0, 0, 0, 1, undefined);
    expect(s.stencils).toBe(0);
    expect(s.aimLayers).toBe(0);
  });

  it('the main battery (longest reach) draws last: on top of the stencils and the aims', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    expect(geom.order[geom.groupCount - 1]).toBe(mainGi);
    const { g, a, layers, s } = draw(geom, 0, 0, 0, zoomIn, undefined);
    const edges = strokes(g).filter((st) => st.style.alpha === TACTICAL_LOOK.stencilEdgeAlpha);
    expect(edges[edges.length - 1]!.style.color).toBe(colours[mainGi]);
    const aims = strokes(a).filter((st) => st.style.alpha === TACTICAL_LOOK.aimEdgeAlpha);
    expect(aims[aims.length - 1]!.style.color).toBe(colours[mainGi]);
    expect(fills(layers[s.aimLayers - 1]!.fill)[0]!.style.color).toBe(colours[mainGi]);
  });
});

describe('tactical stencil = union of the mounts\' swing sectors (battleship)', () => {
  const X = 1200, Y = -800, ANGLE = 0.6;
  const ca = Math.cos(ANGLE), sa = Math.sin(ANGLE);
  const toLocal = (wx: number, wy: number): Pt => { const dx = wx - X, dy = wy - Y; return { x: dx * ca + dy * sa, y: -dx * sa + dy * ca }; };

  it.each(model.groups.map((grp, gi) => [grp.slotId, gi] as const))('%s: a point is inside the drawn stencil exactly when some mount\'s sector covers it', (_id, gi) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const { g } = draw(geom, X, Y, ANGLE, 0.05, undefined);
    // Group gi's fill(s) and cut(s), in draw order (`geom.order`): they precede its edge stroke.
    const oi = geom.order.indexOf(gi);
    const ops: Op[] = [];
    let seen = 0;
    for (const o of g.ops) {
      if (o.op === 'stroke' && o.style.alpha === TACTICAL_LOOK.stencilEdgeAlpha) { if (seen === oi) break; seen++; ops.length = 0; continue; }
      if (o.op !== 'stroke') ops.push(o);
    }
    const outers = ops.filter((o) => o.op === 'fill').flatMap((o) => o.paths);
    const holes = ops.filter((o) => o.op === 'cut').flatMap((o) => o.paths);
    const drawnIn = (wx: number, wy: number): boolean => outers.some((p) => inPoly(p, wx, -wy)) && !holes.some((p) => inPoly(p, wx, -wy));
    const grp = model.groups[gi]!;
    const sectors = groupSectors(grp.mounts, null);
    const span = grp.reach * 1.2 + 2000;
    let seed = 11 + gi;
    const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let inCount = 0;
    for (let i = 0; i < 3000; i++) {
      const w = { x: X + (rnd() * 2 - 1) * span, y: Y + (rnd() * 2 - 1) * span };
      const l = toLocal(w.x, w.y);
      // Margin so polygon sampling of the arcs never decides the answer.
      const inside = sectors.some((s) => insideSector({ ...s, r: s.r - 50 }, l.x, l.y, 2));
      const outside = !sectors.some((s) => insideSector({ ...s, r: s.r + 50, lo: s.lo - 0.01, span: Math.min(Math.PI * 2, s.span + 0.02) }, l.x, l.y, -2));
      if (inside) { inCount++; expect(drawnIn(w.x, w.y)).toBe(true); }
      if (outside) expect(drawnIn(w.x, w.y)).toBe(false);
    }
    expect(inCount).toBeGreaterThan(50);
  });

  it('two overlapping sectors union into one loop; a gap between their arcs stays a gap', () => {
    const st: StencilShape = { pieces: [], loops: [], loopCount: 0 };
    stencilInto(st, [{ x: -100, y: 0, r: 1000, lo: 0, span: Math.PI / 2 }, { x: 100, y: 0, r: 1000, lo: Math.PI / 4, span: Math.PI / 2 }]);
    expect(st.loopCount).toBe(1);
    stencilInto(st, [{ x: 0, y: 0, r: 1000, lo: 0, span: 0.3 }, { x: 0, y: 10, r: 1000, lo: Math.PI, span: 0.3 }]);
    expect(st.loopCount).toBe(2);
  });

  it('fore and aft mounts with rear / front blind cones enclose a blind spot: it is cut out as a hole', () => {
    const st: StencilShape = { pieces: [], loops: [], loopCount: 0 };
    const deg = Math.PI / 180;
    stencilInto(st, [
      { x: 0, y: 100, r: 5000, lo: -135 * deg + Math.PI / 2, span: 270 * deg },
      { x: 0, y: -100, r: 5000, lo: 45 * deg + Math.PI / 2, span: 270 * deg },
    ]);
    const holes = Array.from({ length: st.loopCount }, (_, i) => st.loops[i * 4 + 2]).filter((h) => h === 1).length;
    expect(st.loopCount - holes).toBe(1);
    expect(holes).toBe(1);
  });

  it('distance arcs: built every km from the mounts, all inside the stencil, across the whole reach', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    model.groups.forEach((grp, gi) => {
      const geo = geom.groups[gi]!;
      const sectors = groupSectors(grp.mounts, null);
      expect(geo.markerCount).toBeGreaterThan(0);
      let maxTick = 0;
      for (let k = 0; k < geo.markerCount; k++) {
        const [cx, cy, r, a0, sw] = geo.markers.slice(k * 5, k * 5 + 5) as [number, number, number, number, number];
        expect(r).toBeCloseTo(geo.markerTicks[k]! * TACTICAL_TICK_SPACING, 6);
        maxTick = Math.max(maxTick, geo.markerTicks[k]!);
        expect(grp.mounts.some((m) => Math.abs(m.mount.localX - cx) < 1e-9 && Math.abs(m.mount.localY - cy) < 1e-9)).toBe(true);
        const mid = a0 + sw / 2;
        expect(sectors.some((s) => insideSector(s, cx + Math.cos(mid) * r, cy + Math.sin(mid) * r))).toBe(true);
      }
      expect(maxTick).toBe(Math.ceil((grp.reach - 1) / TACTICAL_TICK_SPACING) - 1);
    });
  });

  it.each([['1 km', 0.05], ['2 km', 0.03], ['10 km', 0.005]])('drawn distance arcs follow the %s ruler spacing; every 5th is the stronger one', (_n, scale) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const { g, s } = draw(geom, 0, 0, 0, scale, undefined);
    const step = rulerSpacing(scale) / TACTICAL_TICK_SPACING;
    let want = 0;
    for (let gi = 0; gi < geom.groupCount; gi++) {
      const geo = geom.groups[gi]!;
      for (let k = 0; k < geo.markerCount; k++) if (geo.markerTicks[k]! % step === 0) want++;
    }
    expect(s.markers).toBe(want);
    const major = strokes(g).filter((st) => st.style.alpha === TACTICAL_LOOK.markerMajorAlpha).reduce((n, st) => n + st.paths.length, 0);
    let wantMajor = 0;
    for (let gi = 0; gi < geom.groupCount; gi++) {
      const geo = geom.groups[gi]!;
      for (let k = 0; k < geo.markerCount; k++) if (geo.markerTicks[k]! % (step * 5) === 0) wantMajor++;
    }
    expect(major).toBe(wantMajor);
  });
});

describe('tactical aim wedges', () => {
  it.each([['zoomed out', zoomOut], ['zoomed in', zoomIn]])('%s: one wedge per turret from its mount along its live facing, out to its reach', (_n, scale) => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const angles = kind.mounts!.map((_, i) => ((i % 5) - 2) * 0.1);
    const X = 500, Y = -300, A = 0.7;
    const { a, layers, s } = draw(geom, X, Y, A, scale, angles);
    const total = model.groups.reduce((n, grp) => n + grp.mounts.length, 0);
    expect(s.turretAims).toBe(total);
    const edges = strokes(a).filter((st) => st.style.alpha === TACTICAL_LOOK.aimEdgeAlpha);
    const ca = Math.cos(A), sa = Math.sin(A);
    geom.order.slice(0, geom.groupCount).forEach((gi, oi) => {
      const grp = model.groups[gi]!;
      const wedges = edges[oi]!.paths;
      const masked = fills(layers[oi]!.mask)[0]!.paths;
      expect(wedges.length).toBe(grp.mounts.length);
      expect(masked.length).toBe(grp.mounts.length);
      grp.mounts.forEach((m, k) => {
        for (const path of [wedges[k]!, masked[k]!]) {
          const apex = path[0]!;
          expect(apex.x).toBeCloseTo(X + m.mount.localX * ca - m.mount.localY * sa, 6);
          expect(apex.y).toBeCloseTo(-(Y + m.mount.localX * sa + m.mount.localY * ca), 6);
          // The far middle point lies along the game bearing A + base + aim: direction (-sin b, cos b).
          const mid = path[Math.floor(path.length / 2)]!;
          const b = A + m.baseAngle + angles[m.index]!;
          const dx = mid.x - apex.x, dy = -(mid.y - apex.y);
          expect(Math.hypot(dx, dy)).toBeCloseTo(m.reach, 0);
          const off = Math.atan2(dx, dy) + b;
          expect(Math.abs(off - Math.round(off / (2 * Math.PI)) * 2 * Math.PI)).toBeLessThan(0.1);
        }
      });
    });
  });

  it('a group with fore and aft mounts yields one aim wedge per mount, each starting at its own mount (battleship main battery)', () => {
    const main = model.groups[mainGi]!;
    expect(main.mounts.some((m) => m.mount.localY > 1)).toBe(true);
    expect(main.mounts.some((m) => m.mount.localY < -1)).toBe(true);
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    for (const scale of [zoomOut, zoomIn]) {
      const { a } = draw(geom, 0, 0, 0, scale, undefined);
      const edges = strokes(a).filter((st) => st.style.alpha === TACTICAL_LOOK.aimEdgeAlpha);
      const mainEdges = edges[edges.length - 1]!;
      expect(mainEdges.style.color).toBe(colours[mainGi]);
      expect(mainEdges.paths.length).toBe(main.mounts.length);
      main.mounts.forEach((m, k) => {
        expect(mainEdges.paths[k]![0]!.x).toBeCloseTo(m.mount.localX, 6);
        expect(mainEdges.paths[k]![0]!.y).toBeCloseTo(-m.mount.localY, 6);
      });
    }
  });

  it('a group\'s wedge fill is one masked layer: the wedges are the stencil, one flat fill shows through (never stacks)', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    // Every gun dead ahead: the wedges overlap heavily.
    const ahead = kind.mounts!.map((m) => -m.baseAngle);
    const { layers, s } = draw(geom, 0, 0, 0, zoomOut, ahead);
    for (let i = 0; i < s.aimLayers; i++) {
      const box = fills(layers[i]!.fill);
      expect(box.length).toBe(1);
      expect(box[0]!.paths.length).toBe(1);
      expect(layers[i]!.mask.ops.filter((o) => o.op === 'stroke').length).toBe(0);
    }
    for (let i = s.aimLayers; i < layers.length; i++) expect(layers[i]!.fill.ops.length).toBe(0);
  });

  it('ruler: spacing from 1/2/5/10 km keeps marks ≥ 40 screen px apart', () => {
    expect(rulerSpacing(0.04)).toBe(1_000);   // 40 px per km
    expect(rulerSpacing(0.039)).toBe(2_000);
    expect(rulerSpacing(0.01)).toBe(5_000);
    expect(rulerSpacing(0.004)).toBe(10_000);
    for (const sc of [0.0005, 0.002, 0.01, 0.05, 0.2]) {
      const sp = rulerSpacing(sc);
      if (sp > 0) expect(sp * sc).toBeGreaterThanOrEqual(TACTICAL_LOOK.rulerMinGapPx);
    }
  });

  it('ruler marks cross each aim wedge at every spacing step from its mount, inside its reach', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(model);
    const { a, s } = draw(geom, 0, 0, 0, zoomIn, undefined);
    const sp = rulerSpacing(zoomIn);
    expect(sp).toBeGreaterThan(0);
    const want = model.groups.reduce((n, grp) => n + grp.mounts.reduce((k, m) => k + Math.max(0, Math.ceil((m.reach - 1) / sp) - 1), 0), 0);
    expect(s.rulerMarks).toBe(want);
    const rulers = strokes(a).filter((st) => st.style.alpha === TACTICAL_LOOK.rulerAlpha);
    expect(rulers.length).toBeGreaterThan(0);
    for (const r of rulers) for (const seg of r.paths) expect(seg.length).toBe(2);
  });

  it('an all-round mount still gets an aim wedge', () => {
    const grp = model.groups[0]!;
    const allRound = { ...grp.mounts[0]!, arcMin: -Math.PI, arcMax: Math.PI };
    const fake: GunGroupModel = { kindId: 'fake', latent: [], groups: [{ ...grp, mounts: [allRound] }] };
    const geom = new TacticalOverlayGeom();
    geom.set(fake);
    const { s } = draw(geom, 0, 0, 0, zoomIn, undefined);
    expect(s.turretAims).toBe(1);
    expect(geom.groups[0]!.stencil.loopCount).toBe(1);
  });
});

describe('tactical geometry stops at the widest view (sector-wide cruise reach)', () => {
  // A cruise missile reaches the whole sector (~5,657 km at 10x): distance
  // arcs every km out that far meant ~5,700 cold builds and as many arcs and
  // ruler marks per frame. Past the widest view any camera can pull out to
  // none of it is ever on screen.
  const cruise = gunGroupModel(getShipKind('missile-frigate'));
  const far = Math.max(...cruise.groups.map((g) => g.reach));

  it('a cruise group builds distance arcs only out to the widest view', () => {
    expect(far).toBeGreaterThan(widestViewReach() * 10);
    const geom = new TacticalOverlayGeom();
    geom.set(cruise);
    let ticks = 0;
    for (let gi = 0; gi < geom.groupCount; gi++) {
      const geo = geom.groups[gi]!;
      for (let k = 0; k < geo.markerCount; k++) expect(geo.markerTicks[k]! * TACTICAL_TICK_SPACING).toBeLessThan(widestViewReach());
      ticks += geo.markerCount;
    }
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(geom.groupCount * 4 * Math.ceil(widestViewReach() / TACTICAL_TICK_SPACING));
  });

  it('ruler marks across a cruise wedge stop at the widest view (zoomed in: 1 km spacing)', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(cruise);
    let mounts = 0;
    for (let gi = 0; gi < geom.groupCount; gi++) mounts += geom.groups[gi]!.mountCount;
    const scale = TACTICAL_LOOK.rulerMinGapPx / 1_000;
    expect(rulerSpacing(scale)).toBe(1_000);
    const { s } = draw(geom, 0, 0, 0, scale, undefined);
    expect(s.rulerMarks).toBeGreaterThan(0);
    expect(s.rulerMarks).toBeLessThanOrEqual(mounts * Math.ceil(widestViewReach() / 1_000));
  });

  it('a battleship (reach inside the view) keeps every distance arc out to its reach', () => {
    const geom = new TacticalOverlayGeom();
    geom.set(gunGroupModel(kind));
    for (let gi = 0; gi < geom.groupCount; gi++) {
      const geo = geom.groups[gi]!;
      if (geo.reach <= TACTICAL_TICK_SPACING + 1) continue;
      expect(Math.max(...geo.markerTicks.slice(0, geo.markerCount))).toBe(Math.ceil((geo.reach - 1) / TACTICAL_TICK_SPACING) - 1);
    }
  });
});
