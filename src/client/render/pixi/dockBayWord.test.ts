/**
 * Freight dock D3: the deck word on the dock's rig view follows the arm's
 * clip and a ship sitting still on the bay, through the real rig registry.
 */
import { describe, expect, it } from 'vitest';
import { Container } from 'pixi.js';
import { CRANE_CARGO_BOTH, CRANE_CARGO_OUT } from '../../../core/articulation/craneCargo.js';
import { DOCK_BAY_CX, DOCK_BAY_CY, craneBayFor } from '../../../core/articulation/craneRig.js';
import type { ShipRenderState } from '../../../core/contracts/render/ShipRenderState.js';
import type { SwarmRenderState } from '../../../core/contracts/render/SwarmRenderState.js';
import { StructureRigs } from './structureRigs.js';
import { BAY_WORD_COLOR, BAY_WORD_Y, DockBayWord, bayWordRotation, SHIP_CHECK_TICKS, dockBayWordsFor, shipOnBay, updateDockBayWords } from './dockBayWord.js';
import { FREIGHT_TERMINAL_BAYS } from '../../../core/articulation/craneRig.js';

const ship = (x: number, y: number, vx = 0): ShipRenderState => ({ x, y, angle: 0, vx, vy: 0 });

describe('dock bay word (D3)', () => {
  const bay = craneBayFor('freight_dock')!;
  const arm = bay.arms[0]!;

  it('the registry gives the dock one word on its deck group, and none to other kinds', () => {
    const rigs = new StructureRigs(new Container());
    rigs.begin();
    const v = rigs.update('s1', 'freight_dock', new Container(), 0, 0, 0, undefined, 100)!;
    const t = v.under.getChildByLabel('bay-word');
    expect(t).not.toBeNull();
    expect(t!.y * v.coreScale).toBeCloseTo(-BAY_WORD_Y, 6);
    expect((t as unknown as { text: string }).text).toBe('FREE');
  });

  it('FREE, DOCKED once a ship sits still on the bay, then UNLOADING / LOADING with the arm', () => {
    const w = new DockBayWord(bay, 'freight_dock', 0.5);
    const ships = new Map<string, ShipRenderState>();
    const src = { ships };
    expect(w.update(null, 0, 0, 0, 0, undefined, src)).toBe(0);
    expect(w.text.text).toBe('FREE');
    ships.set('a', ship(DOCK_BAY_CX, DOCK_BAY_CY));
    expect(w.update(null, 5, 0, 0, 0, undefined, src)).toBe(0); // throttled
    expect(w.update(null, SHIP_CHECK_TICKS, 0, 0, 0, undefined, src)).toBe(1);
    expect(w.text.text).toBe('DOCKED');
    const reach = { clipId: arm.reachClip, startTick: 20, holdTicks: 0, cargo: CRANE_CARGO_BOTH };
    expect(w.update(reach, 30, 0, 0, 0, undefined, src)).toBe(2);
    expect(w.text.text).toBe('UNLOADING');
    expect(w.text.tint).toBe(BAY_WORD_COLOR[2]);
    const hold = { clipId: arm.holdClip, startTick: 100, holdTicks: 100, cargo: CRANE_CARGO_BOTH };
    expect(w.update(hold, 190, 0, 0, 0, undefined, src)).toBe(3);
    expect(w.text.text).toBe('LOADING');
    const load = { clipId: arm.reachClip, startTick: 300, holdTicks: 0, cargo: CRANE_CARGO_OUT };
    expect(w.update(load, 301, 0, 0, 0, undefined, src)).toBe(3);
  });

  it('a mirrored dock keeps the word readable', () => {
    const w = new DockBayWord(bay, 'freight_dock', 0.5);
    w.update(null, 0, 0, 0, 0, true, undefined);
    expect(w.text.scale.x).toBe(-2);
    w.update(null, 0, 0, 0, 0, false, undefined);
    expect(w.text.scale.x).toBe(2);
  });

  it('shipOnBay: still ships and AI hulls on the bay only, on a moved and turned dock', () => {
    const hx = 1000, hy = -500, ha = Math.PI / 2;
    // Bay centre (0, cy) turned 90° CCW: (-cy, 0) from the host.
    const bx = hx - DOCK_BAY_CY, by = hy;
    expect(shipOnBay('freight_dock', hx, hy, ha, undefined, { ships: new Map([['a', ship(bx, by)]]) })).toBe(true);
    expect(shipOnBay('freight_dock', hx, hy, ha, undefined, { ships: new Map([['a', ship(bx, by, 200)]]) })).toBe(false);
    expect(shipOnBay('freight_dock', hx, hy, ha, undefined, { ships: new Map([['a', ship(hx + 5000, hy)]]) })).toBe(false);
    const drone = { kind: 1, x: bx, y: by, vx: 0, vy: 0 } as SwarmRenderState;
    const rock = { kind: 0, x: bx, y: by, vx: 0, vy: 0 } as SwarmRenderState;
    expect(shipOnBay('freight_dock', hx, hy, ha, undefined, { swarm: new Map([[1, drone]]) })).toBe(true);
    expect(shipOnBay('freight_dock', hx, hy, ha, undefined, { swarm: new Map([[1, rock]]) })).toBe(false);
  });
});

describe('Freight Terminal bay words (D6b)', () => {
  it('one word per bay, each on the outer part of its own bay', () => {
    const under = new Container();
    const words = dockBayWordsFor('freight_terminal', under, 0.8);
    expect(words.length).toBe(6);
    expect(under.children.length).toBe(6);
    words.forEach((w, i) => {
      const b = FREIGHT_TERMINAL_BAYS[i]!;
      expect(w.bay).toBe(b);
      expect(w.slot).toBe(i);
      const lx = w.text.x * 0.8, ly = -w.text.y * 0.8;
      expect(Math.hypot(lx, ly)).toBeGreaterThan(Math.hypot(b.ox, b.oy)); // out past the bay centre
      expect(Math.hypot(lx - b.ox, ly - b.oy)).toBeLessThan(b.apronInradius); // still on the bay
    });
    expect(dockBayWordsFor('solar', new Container(), 1).length).toBe(0);
    expect(dockBayWordsFor('freight_dock', new Container(), 0.5).length).toBe(1);
  });

  it('each word follows its own arm slot and its own bay ship', () => {
    const words = dockBayWordsFor('freight_terminal', new Container(), 0.8);
    const b2 = FREIGHT_TERMINAL_BAYS[2]!;
    const ships = new Map([['a', ship(b2.cx, b2.cy)]]);
    updateDockBayWords(words, null, undefined, 0, 0, 0, 0, undefined, { ships });
    expect(words.map((w) => w.text.text)).toEqual(['FREE', 'FREE', 'DOCKED', 'FREE', 'FREE', 'FREE']);
    // Slot 2 = rigArms[1]: bay 2's arm reaching to unload; slot 0 = bay 0's arm loading.
    const a0 = FREIGHT_TERMINAL_BAYS[0]!.arms[0]!;
    const arms = [undefined, { clipId: b2.arms[0]!.reachClip, startTick: 1, holdTicks: 0, cargo: CRANE_CARGO_BOTH }];
    const main = { clipId: a0.reachClip, startTick: 1, holdTicks: 0, cargo: CRANE_CARGO_OUT };
    updateDockBayWords(words, main, arms, 2 * SHIP_CHECK_TICKS, 0, 0, 0, undefined, { ships });
    expect(words.map((w) => w.text.text)).toEqual(['LOADING', 'FREE', 'UNLOADING', 'FREE', 'FREE', 'FREE']);
  });
});
describe('Freight Terminal words lie along their bay outer edge (D8)', () => {
  /** Screen direction (Pixi) of a word's baseline: group R(r)·S(m), word R(t)·S(m). */
  function screenBaseline(t: number, r: number, flip: boolean): [number, number] {
    const m = flip ? -1 : 1;
    const lx = m * Math.cos(t), ly = m * Math.sin(t); // word: R(t) · (m, 0)
    const gx = m * lx; // group flip
    return [Math.cos(r) * gx - Math.sin(r) * ly, Math.sin(r) * gx + Math.cos(r) * ly];
  }

  it('every bay, any turn, mirrored or not: parallel to the outer edge and never upside down', () => {
    for (const flip of [false, true]) {
      for (let deg = 0; deg < 360; deg += 15) {
        const r = (deg * Math.PI) / 180;
        for (const b of FREIGHT_TERMINAL_BAYS) {
          const d = Math.hypot(b.ox, b.oy);
          const ux = b.oy / d, uy = b.ox / d; // edge direction, group frame (Pixi)
          const t = bayWordRotation(ux, uy, r, flip);
          const [sx, sy] = screenBaseline(t, r, flip);
          const m = flip ? -1 : 1;
          const ex = Math.cos(r) * m * ux - Math.sin(r) * uy, ey = Math.sin(r) * m * ux + Math.cos(r) * uy;
          expect(Math.abs(sx * ey - sy * ex), `bay (${b.ox},${b.oy}) at ${deg}° flip=${flip}`).toBeLessThan(1e-9);
          expect(sx > 1e-6 || (Math.abs(sx) <= 1e-6 && sy < 0)).toBe(true);
        }
      }
    }
  });

  it('the registry lays each terminal word along its edge; the small dock word stays level', () => {
    const rigs = new StructureRigs(new Container());
    rigs.begin();
    const host = new Container();
    host.rotation = -(120 * Math.PI) / 180;
    rigs.update('t1', 'freight_terminal', host, 0, 0, (120 * Math.PI) / 180, undefined, 100);
    rigs.begin();
    const v = rigs.update('t1', 'freight_terminal', host, 0, 0, (120 * Math.PI) / 180, undefined, 101)!;
    const words = v.under.children.filter((c) => c.label === 'bay-word');
    expect(words).toHaveLength(6);
    words.forEach((w, i) => {
      const b = FREIGHT_TERMINAL_BAYS[i]!;
      const d = Math.hypot(b.ox, b.oy);
      expect(w.rotation).toBeCloseTo(bayWordRotation(b.oy / d, b.ox / d, v.under.rotation, false), 9);
    });
    expect(new Set(words.map((w) => Math.round(w.rotation * 1000))).size).toBeGreaterThan(1);
    const dock = new DockBayWord(craneBayFor('freight_dock')!, 'freight_dock', 1);
    const g = new Container();
    g.addChild(dock.text);
    g.rotation = 1;
    dock.update(null, 0, 0, 0, 1, undefined, undefined);
    expect(dock.text.rotation).toBe(0);
  });
});
