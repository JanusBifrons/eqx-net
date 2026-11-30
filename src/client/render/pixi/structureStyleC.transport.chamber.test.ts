/**
 * Teleporter redesign T4 — the style C chamber (800 pads). The teleporter and
 * the transit pad draw the chamber from the T1 core geometry (towers, wall
 * boxes, door line), the blast doors wear the gatehouse leaf art, and the live
 * lights ride the body-status hook: floor lights by jump phase, coils by
 * banked charge, door strips by the decoded door segment.
 */
import { describe, expect, it } from 'vitest';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import { rigForStructureKind } from '../../../core/articulation/rigCatalogue.js';
import { padChamberWalls } from '../../../core/structures/padChamber.js';
import { DOOR_POS_MAX, DOOR_POWER_LEVELS } from '../../../core/structures/gateGeometry.js';
import {
  FLOWER_CHAMBER_FLOOR_POLY, PAD_SPECS, TP_PHASE, isPolyPadKind, onFlowerFloor, padChamberParts, padPostCenters,
} from '../../../shared-types/teleport.js';
import { buildStructureVisual } from './structureVisuals.js';
import { structureStyleDrawer, structureStyleVersion } from './structureStyles.js';
import { artFramePx, insidePoly, polyBounds, polyEdgeDist } from './structureStyleKit.js';
import { StructureRigView } from './structureRigs.js';
import { bodyStatusCode, hasBodyStatus, socketNubContext } from './structureSocketNubs.js';
import { DECK_END_DARK, DECK_END_OPEN, DECK_END_SHUT, DECK_LIGHT_OPEN, DECK_LIGHT_SHUT, doorLeafContext } from './structureStyleC.fences.gate.js';
import { GraphicsContext } from 'pixi.js';
import { kinds, rigs, status, version } from './structureStyleC.transport.js';
import {
  AMBER_FLASH_TICKS, COIL_STEPS, TP_AMBER, TP_AMBER_OFF, chamber, chamberCode, chamberStatus, coilStep, phaseLightColor,
} from './structureStyleC.transport.chamber.js';

const PADS = ['teleporter', 'pocket_pad', 'teleporter_large'] as const;
const PHASES = [TP_PHASE.IDLE, TP_PHASE.ARMED, TP_PHASE.CLOSING, TP_PHASE.SEALED, TP_PHASE.OPEN] as const;

/** A built pad row at `phase` with `chargePct`, door fully open or shut. */
function row(phase: number, chargePct: number, powered = true, open = true): StructureRenderState {
  return {
    powered, netPower: 0, connTo: [], built: true, buildPct: 1, deconstructPct: 0,
    teleport: { phase, phaseMs: 0, chargePct, partner: -1, rules: 0, loadGood: 0, loadQty: 0, keepGood: 0, keepQty: 0, padWeight: 0, toll: 0 },
    doorA: { p0: open ? DOOR_POS_MAX : 0, t0: 0, dir: open ? 1 : -1, level: DOOR_POWER_LEVELS },
  } as unknown as StructureRenderState;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;
const area = (pts: ReadonlyArray<readonly [number, number]>): number =>
  Math.abs(pts.reduce((s, [x, y], i) => { const [x1, y1] = pts[(i + 1) % pts.length]!; return s + x * y1 - x1 * y; }, 0)) / 2;

describe('teleporter chamber art (T4)', () => {
  it('all three pads draw the chamber (Large from T5); the Ancients\' gate keeps its art; version bumped', () => {
    for (const id of PADS) {
      expect(kinds[id], id).toBe(chamber);
      expect(structureStyleDrawer('c', id), id).toBe(chamber);
      expect(structureStyleVersion('c', id), id).toBe(version);
      expect(status[id], id).toBe(chamberStatus);
      expect(hasBodyStatus(id), id).toBe(true);
    }
    expect(version).toBe('t5i');
    expect(rigs['tp-doors-large']?.partArt).toBe(rigs['tp-doors']?.partArt);
    expect(structureStyleDrawer('c', 'alien_gate')).not.toBe(chamber);
  });

  for (const id of PADS.filter((k) => !isPolyPadKind(k))) {
    // The polygon chambers (S7, S7b) draw their collider parts: their own test below.
    it(`${id}: a tower on every core tower box, a wall on every core wall box, all inside the frame`, () => {
      for (const live of [true, false]) {
        const v = buildStructureVisual(id, { accent: 0x66ccaa, style: 'c', livery: true, powered: live });
        const bounds = v.polys!.map((p) => polyBounds(p.pts));
        const post = PAD_SPECS[id].post;
        for (const [x, y] of padPostCenters(id)) {
          const hit = bounds.some((b) => near(b.x, x - post / 2) && near(b.y, -y - post / 2) && near(b.w, post) && near(b.h, post));
          expect(hit, `${id} tower ${x},${y}`).toBe(true);
        }
        for (const w of padChamberWalls(id)) {
          const hit = bounds.some((b) => near(b.x, w.cx - w.hw) && near(b.y, -w.cy - w.hh) && near(b.w, 2 * w.hw) && near(b.h, 2 * w.hh));
          expect(hit, `${id} wall ${w.cx},${w.cy}`).toBe(true);
        }
        const frame = artFramePx(id, 'c');
        for (const p of v.polys!) for (const [x, y] of p.pts) expect(polyEdgeDist(frame, x, y)).toBeGreaterThan(-0.5);
        for (const l of v.lights) expect(insidePoly(frame, l.x, l.y)).toBe(true);
        expect(v.polys!.some((p) => p.mat === 'hazard'), id).toBe(true);
        expect(v.bands!.length, id).toBeGreaterThan(0);
        expect(v.sigils!.length, id).toBe(2);
        expect(live ? v.lights.length > 0 : v.lights.length === 0, `${id} lamps ${live}`).toBe(true);
      }
    });
  }

  for (const id of PADS.filter((k) => isPolyPadKind(k))) {
    it(`${id}: a tower on every tower part, a wall on every wall / stub part, all inside the frame`, () => {
      const box = (pts: ReadonlyArray<{ x: number; y: number }>) => polyBounds(pts.map((p) => [p.x, -p.y] as const));
      const same = (a: ReturnType<typeof polyBounds>, b: ReturnType<typeof polyBounds>): boolean =>
        near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
      // One code path draws the hex chamber and the plate chamber from their parts.
      const parts = padChamberParts(id)!, nT = padPostCenters(id).length;
      const towers = parts.slice(-nT);
      const walls = parts.slice(0, -nT);
      expect(walls.length).toBe(id === 'teleporter_large' ? 20 : 8); // plate: 16 walls + 4 stubs; hex: 4 + 4
      for (const live of [true, false]) {
        const v = buildStructureVisual(id, { accent: 0x66ccaa, style: 'c', livery: true, powered: live });
        const bounds = v.polys!.map((p) => polyBounds(p.pts));
        for (const t of towers) expect(bounds.some((b) => same(b, box(t))), `${id} tower ${t[0]!.x},${t[0]!.y}`).toBe(true);
        for (const w of walls) {
          // A raised slab inside the part (Pixi frame) over most of it: the
          // part stops at its corner towers' centre lines, under the towers.
          const part = w.map((p) => [p.x, -p.y] as const);
          const hit = v.polys!.some((p) => p.lift > 10 && p.pts.every(([x, y]) => polyEdgeDist(part, x, y) > -0.5)
            && area(p.pts) > 0.75 * area(part));
          expect(hit, `${id} wall ${w[0]!.x},${w[0]!.y}`).toBe(true);
        }
        // Everything inside the hull frame (the hex's ±x towers reach past 519).
        const frame = artFramePx(id, 'c');
        for (const p of v.polys!) for (const [x, y] of p.pts) expect(polyEdgeDist(frame, x, y)).toBeGreaterThan(-0.5);
        for (const l of v.lights) expect(insidePoly(frame, l.x, l.y)).toBe(true);
        expect(v.polys!.some((p) => p.mat === 'hazard'), id).toBe(true);
        expect(v.bands!.length, id).toBeGreaterThan(0);
        expect(v.sigils!.length, id).toBe(2);
        expect(live ? v.lights.length > 0 : v.lights.length === 0, `${id} lamps ${live}`).toBe(true);
      }
    });
  }

  it("a hex chamber's floor is the hex: no floor plate past its edge, and its plates reach the corners", () => {
    const r = PAD_SPECS.teleporter.padRadius;
    const v = buildStructureVisual('teleporter', { accent: 0x66ccaa, style: 'c', powered: true });
    const onFloor = (x: number, y: number): boolean => Math.abs(y) <= r + 0.01 && (Math.sqrt(3) / 2) * Math.abs(x) + Math.abs(y) / 2 <= r + 0.01;
    // Floor plates: the low seamed metal plates (lift 1.5) inside the walls.
    const plates = v.polys!.filter((p) => p.mat === 'metal' && p.lift === 1.5 && p.seams !== undefined && p.pts.every(([, y]) => Math.abs(y) < r));
    expect(plates.length).toBeGreaterThan(20);
    for (const p of plates) for (const [x, y] of p.pts) expect(onFloor(x, y), `plate pt ${x},${y}`).toBe(true);
    const maxX = Math.max(...plates.flatMap((p) => p.pts.map(([x]) => Math.abs(x))));
    expect(maxX).toBeGreaterThan(r + 40); // past the old square floor's edge, into the hex corners
  });

  it("the plate chamber's floor is its polygon: every floor plate on it, plates out into the petals", () => {
    const v = buildStructureVisual('teleporter_large', { accent: 0x66ccaa, style: 'c', powered: true });
    const r = PAD_SPECS.teleporter_large.padRadius;
    const plates = v.polys!.filter((p) => p.mat === 'metal' && p.lift === 1.5 && p.seams !== undefined && p.pts.every(([, y]) => Math.abs(y) < r));
    expect(plates.length).toBeGreaterThan(100);
    // Plate corners sit on the floor (game frame: y flipped back), never in a wall.
    for (const p of plates) for (const [x, y] of p.pts) expect(onFlowerFloor(x * 0.999, -y * 0.999), `plate pt ${x},${y}`).toBe(true);
    const maxX = Math.max(...FLOWER_CHAMBER_FLOOR_POLY.map((q) => Math.abs(q.x)));
    expect(Math.max(...plates.flatMap((p) => p.pts.map(([x]) => Math.abs(x))))).toBeGreaterThan(maxX - 200);
  });

  for (const id of ['teleporter_large'] as const) it(`${id}: the lit strips line up with the baked glass (one code path with the hex)`, () => {
    const v = buildStructureVisual(id, { accent: 0x66ccaa, style: 'c', powered: true });
    const g = new GraphicsContext();
    const drawn: number[][] = [];
    const realPoly = g.poly.bind(g);
    (g as unknown as { poly(p: number[], c: boolean): GraphicsContext }).poly = (p, c) => { drawn.push(p.slice()); return realPoly(p, c); };
    chamberStatus.draw(g, chamberCode(id, row(TP_PHASE.IDLE, 100), 0), id);
    const glass = v.polys!.filter((p) => p.mat === 'glow' || p.mat === 'mark').map((p) => p.pts.flatMap(([x, y]) => [x, y]));
    const key = (a: number[]): string => a.map((n) => n.toFixed(2)).join(',');
    const baked = new Set(glass.map(key));
    expect(drawn.filter((p) => !baked.has(key(p))).length, `${id} overlay shapes with no baked glass`).toBe(0);
    expect(drawn.length).toBeGreaterThan(40);
  });

  it("the hex chamber's lit strips line up with the baked glass (status overlay vs bake)", () => {
    const v = buildStructureVisual('teleporter', { accent: 0x66ccaa, style: 'c', powered: true });
    const g = new GraphicsContext();
    const drawn: number[][] = [];
    const realPoly = g.poly.bind(g);
    (g as unknown as { poly(p: number[], c: boolean): GraphicsContext }).poly = (p, c) => { drawn.push(p.slice()); return realPoly(p, c); };
    chamberStatus.draw(g, chamberCode('teleporter', row(TP_PHASE.IDLE, 100), 0), 'teleporter');
    const glass = v.polys!.filter((p) => p.mat === 'glow' || p.mat === 'mark').map((p) => p.pts.flatMap(([x, y]) => [x, y]));
    const key = (a: number[]): string => a.map((n) => n.toFixed(2)).join(',');
    const baked = new Set(glass.map(key));
    // Every overlay shape (ring, chevrons, wall and door strips, coils, lens) sits exactly on a baked one.
    const misses = drawn.filter((p) => !baked.has(key(p)));
    expect(misses.length, 'overlay shapes with no baked glass under them').toBe(0);
    expect(drawn.length).toBeGreaterThan(40);
  });

  it('the blast doors wear the gatehouse leaf art', () => {
    expect(rigs['tp-doors']?.partArt).toBe(doorLeafContext);
    const rig = rigForStructureKind('teleporter')!;
    expect(rig.id).toBe('tp-doors');
    const view = new StructureRigView(rig);
    expect(view.parts.length).toBe(12); // 4 leaves x 3 telescoping sections (D1)
    view.parts.forEach((g, i) => {
      const ctx = doorLeafContext(rig, i);
      expect(ctx).not.toBeNull();
      expect(g.context).toBe(ctx);
    });
  });

  it('floor lights by phase: green idle / open, amber (flashing) armed / closing, red sealed', () => {
    expect(phaseLightColor(TP_PHASE.IDLE, false, DECK_END_OPEN)).toBe(DECK_LIGHT_OPEN);
    expect(phaseLightColor(TP_PHASE.OPEN, false, DECK_END_OPEN)).toBe(DECK_LIGHT_OPEN);
    expect(phaseLightColor(TP_PHASE.ARMED, false, DECK_END_OPEN)).toBe(TP_AMBER);
    expect(phaseLightColor(TP_PHASE.CLOSING, true, DECK_END_SHUT)).toBe(TP_AMBER_OFF);
    expect(phaseLightColor(TP_PHASE.SEALED, false, DECK_END_SHUT)).toBe(DECK_LIGHT_SHUT);
    // Armed flashes with the rig clock; idle never does.
    const armed = row(TP_PHASE.ARMED, 100);
    expect(chamberCode('teleporter', armed, 0)).not.toBe(chamberCode('teleporter', armed, AMBER_FLASH_TICKS));
    const idle = row(TP_PHASE.IDLE, 100);
    expect(chamberCode('teleporter', idle, 0)).toBe(chamberCode('teleporter', idle, AMBER_FLASH_TICKS));
  });

  it('green only once the doors are fully open: an arriving pad stays red while its doors are shut or opening', () => {
    // Just after the swap (OPEN) the doors are still shut, then sliding open.
    expect(phaseLightColor(TP_PHASE.OPEN, false, DECK_END_SHUT)).toBe(DECK_LIGHT_SHUT);
    expect(phaseLightColor(TP_PHASE.IDLE, false, DECK_END_SHUT)).toBe(DECK_LIGHT_SHUT);
    expect(phaseLightColor(TP_PHASE.OPEN, false, DECK_END_DARK)).toBe(DECK_LIGHT_SHUT);
    // The drawn floor ring follows the door state carried in the code.
    const ringColour = (open: boolean): number | undefined => {
      const g = new GraphicsContext();
      const fills: number[] = [];
      const real = g.fill.bind(g);
      (g as unknown as { fill(f: { color: number }): GraphicsContext }).fill = (f) => { fills.push(f.color); return real(f); };
      chamberStatus.draw(g, chamberCode('teleporter', row(TP_PHASE.OPEN, 100, true, open), 0), 'teleporter');
      return fills[0]; // the first fill is a floor ring segment
    };
    expect(ringColour(false)).toBe(DECK_LIGHT_SHUT);
    expect(ringColour(true)).toBe(DECK_LIGHT_OPEN);
  });

  it('a distinct code per phase, charge step and door state; each draws without throwing', () => {
    for (const id of PADS) {
      const seen = new Set<number>();
      for (const p of PHASES) {
        for (const pct of [0, 50, 100]) {
          for (const open of [true, false]) {
            const code = chamberCode(id, row(p, pct, true, open), 0);
            expect(code, `${id} ${p} ${pct} ${open}`).toBeGreaterThan(0);
            expect(seen.has(code)).toBe(false);
            seen.add(code);
            expect(bodyStatusCode(id, row(p, pct, true, open), 0)).toBe(code);
            expect(() => socketNubContext(id, 0, code)).not.toThrow();
          }
        }
      }
    }
  });

  it('coils fill with the banked charge: full only at 100 %', () => {
    expect(coilStep(0)).toBe(0);
    expect(coilStep(99)).toBe(COIL_STEPS - 1);
    expect(coilStep(100)).toBe(COIL_STEPS);
    expect(coilStep(250)).toBe(COIL_STEPS);
    const at = (pct: number): number => chamberCode('teleporter', row(TP_PHASE.IDLE, pct), 0);
    expect(at(0)).not.toBe(at(100));
  });

  it('no power: a teleporter goes dark (charge still shown); the free transit pad stays lit; unbuilt shows the bake', () => {
    const dark = chamberCode('teleporter', row(TP_PHASE.IDLE, 50, false), 0);
    expect(dark).toBe(1 + coilStep(50));
    expect(chamberCode('teleporter', row(TP_PHASE.SEALED, 50, false), 0)).toBe(dark);
    expect(chamberCode('pocket_pad', row(TP_PHASE.IDLE, 50, false), 0)).toBe(chamberCode('pocket_pad', row(TP_PHASE.IDLE, 50, true), 0));
    expect(() => socketNubContext('teleporter', 0, dark)).not.toThrow();
    const unbuilt = row(TP_PHASE.IDLE, 0);
    unbuilt.built = false;
    expect(chamberCode('teleporter', unbuilt, 0)).toBe(0);
    expect(chamberCode('teleporter', undefined, 0)).toBe(0);
  });
});
