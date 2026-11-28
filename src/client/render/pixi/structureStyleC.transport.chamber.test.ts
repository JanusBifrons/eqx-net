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
import { PAD_SPECS, TP_PHASE, isHexPadKind, isPolyPadKind, padChamberParts, padPostCenters } from '../../../shared-types/teleport.js';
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

describe('teleporter chamber art (T4)', () => {
  it('all three pads draw the chamber (Large from T5); the Ancients\' gate keeps its art; version bumped', () => {
    for (const id of PADS) {
      expect(kinds[id], id).toBe(chamber);
      expect(structureStyleDrawer('c', id), id).toBe(chamber);
      expect(structureStyleVersion('c', id), id).toBe(version);
      expect(status[id], id).toBe(chamberStatus);
      expect(hasBodyStatus(id), id).toBe(true);
    }
    expect(version).toBe('ssa1');
    expect(rigs['tp-doors-large']?.partArt).toBe(rigs['tp-doors']?.partArt);
    expect(structureStyleDrawer('c', 'alien_gate')).not.toBe(chamber);
  });

  for (const id of PADS) {
    // Square chamber: the wall boxes (`padChamberWalls`). Hex chamber (S7,
    // structure shapes A-teleporter) and plate chamber (S7b): every part of
    // `padChamberParts`, the towers last.
    it(`${id}: a tower on every core tower box, a wall on every core wall part, all inside the frame`, () => {
      const hex = isHexPadKind(id), poly = isPolyPadKind(id);
      const parts = padChamberParts(id) ?? [], nWalls = parts.length - padPostCenters(id).length;
      const partBounds = parts.map((p) => polyBounds(p.map((q) => [q.x, -q.y] as const)));
      const post = PAD_SPECS[id].post;
      const wallBounds = poly
        ? partBounds.slice(0, nWalls)
        : padChamberWalls(id).map((w) => ({ x: w.cx - w.hw, y: -w.cy - w.hh, w: 2 * w.hw, h: 2 * w.hh }));
      const towerBounds = poly
        ? partBounds.slice(nWalls)
        : padPostCenters(id).map(([x, y]) => ({ x: x - post / 2, y: -y - post / 2, w: post, h: post }));
      if (hex) expect(wallBounds.length, id).toBe(8); // 4 slanted walls + 4 door stubs
      else if (poly) expect(wallBounds.length, id).toBe(20); // 16 walls + 4 door stubs
      for (const live of [true, false]) {
        const v = buildStructureVisual(id, { accent: 0x66ccaa, style: 'c', livery: true, powered: live });
        const bounds = v.polys!.map((p) => polyBounds(p.pts));
        for (const t of towerBounds) {
          const hit = bounds.some((b) => near(b.x, t.x) && near(b.y, t.y) && near(b.w, t.w) && near(b.h, t.h));
          expect(hit, `${id} tower ${t.x},${t.y}`).toBe(true);
        }
        for (const w of wallBounds) {
          const hit = bounds.some((b) => near(b.x, w.x) && near(b.y, w.y) && near(b.w, w.w) && near(b.h, w.h));
          expect(hit, `${id} wall ${w.x},${w.y}`).toBe(true);
        }
        const frame = artFramePx(id, 'c');
        for (const p of v.polys!) for (const [x, y] of p.pts) expect(polyEdgeDist(frame, x, y)).toBeGreaterThan(-0.5);
        for (const l of v.lights) expect(insidePoly(frame, l.x, l.y)).toBe(true);
        expect(v.polys!.some((p) => p.mat === 'hazard'), id).toBe(true);
        expect(v.bands!.length, id).toBeGreaterThan(0);
        expect(v.sigils!.length, id).toBe(hex ? 4 : poly ? 16 : 2); // one per wall
        expect(live ? v.lights.length > 0 : v.lights.length === 0, `${id} lamps ${live}`).toBe(true);
      }
    });
  }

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
