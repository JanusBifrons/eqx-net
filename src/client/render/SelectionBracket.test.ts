/**
 * Lock for `SelectionBracket`: THE selection marker (structures follow-up
 * Item B4; RTS Part A: one selection concept, invariant #14).
 *
 *  - one screen-space Graphics for every selected entity (one draw call)
 *  - the same bracket around EVERY selected ship, plus the focus when it is
 *    not one of them; never a second marker for the focus
 *  - resolves live poses from the mirror by id (ship / swarm-N / parked hull)
 *  - `resolveFocus` reports false (so the caller clears the focus) when the
 *    entity is gone
 *  - a bracket keeps a minimum on-screen size at far zoom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { MIN_HALF_PX, resolveSelectable, SelectionBracket } from './SelectionBracket.js';
import { getStructureKind, structureFootprintHalf } from '@shared-types/structureKinds';
import { STRUCTURE_B_SHAPES_LIVE } from '../../shared-types/structureKinds/outline.js';

vi.mock('pixi.js', () => {
  class FakeContainer {
    x = 0;
    y = 0;
    visible = true;
    children: unknown[] = [];
    addChild(c: unknown): void { this.children.push(c); }
    destroy(_opts?: unknown): void { /* noop */ }
  }
  class FakeGraphics extends FakeContainer {
    clear = vi.fn().mockReturnThis();
    moveTo = vi.fn().mockReturnThis();
    lineTo = vi.fn().mockReturnThis();
    stroke = vi.fn().mockReturnThis();
    destroy = vi.fn();
  }
  return { Container: FakeContainer, Graphics: FakeGraphics };
});

type FakeGfx = {
  clear: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  visible: boolean;
};

function mirror(over: Partial<RenderMirror>): RenderMirror {
  return { ships: new Map(), swarm: new Map(), localPlayerId: null, ...over } as RenderMirror;
}
function gfxOf(b: SelectionBracket): FakeGfx {
  return (b as unknown as { gfx: FakeGfx }).gfx;
}
/** Identity projection: pixi-world (x, -gameY) in = screen out. */
const project = (wx: number, wy: number, out: { x: number; y: number }): void => { out.x = wx; out.y = wy; };
const ship = (x: number, y: number, extra: Record<string, unknown> = {}) => ({ x, y, angle: 0, vx: 0, vy: 0, kind: 'fighter', ...extra });

describe('SelectionBracket', () => {
  let bracket: SelectionBracket;

  beforeEach(() => {
    bracket = new SelectionBracket({ addChild: vi.fn() } as never);
  });

  it('nothing selected: hidden, nothing drawn', () => {
    bracket.draw(mirror({}), new Set(), null, project, 1);
    expect(gfxOf(bracket).visible).toBe(false);
    expect(bracket.lastMarkerCount).toBe(0);
  });

  it('draws the SAME bracket around every selected ship, in one stroke', () => {
    const m = mirror({ ships: new Map([['a', ship(0, 0)], ['b', ship(100, 50)]]) as never });
    bracket.draw(m, new Set(['a', 'b']), 'a', project, 1);
    const g = gfxOf(bracket);
    expect(g.visible).toBe(true);
    expect(bracket.lastMarkerCount).toBe(2); // the focus (a) is not drawn twice
    expect(g.moveTo).toHaveBeenCalledTimes(8); // 4 corners × 2 ships
    expect(g.stroke).toHaveBeenCalledTimes(1);
  });

  it('a focus outside the ship selection (inspecting a drone) gets the same bracket', () => {
    const sw = { x: 5, y: 7, radius: 50, kind: 1 };
    const m = mirror({ swarm: new Map([[42, sw]]) as never });
    bracket.draw(m, new Set(), 'swarm-42', project, 1);
    expect(bracket.lastMarkerCount).toBe(1);
    expect(bracket.lastMarkerId).toBe('swarm-42');
    expect(bracket.lastMarker).toEqual({ x: 5, y: -7 }); // pixiY = -gameY
  });

  // Phone bug (owner, 2026-11-30): "the selection box is leading the thing
  // its selected". A swarm packet decoded in `onMessage` writes the server's
  // NEWEST pose into the drone's `entry.x/y` between frames, while the drone
  // sprite still shows the delayed drawn pose; the bracket (drawn in the
  // ticker) read the entry and ran ahead. It must frame the DRAWN sprite.
  it('frames the drawn sprite, not a fresher mirror pose (drone and ship)', () => {
    const sprites = new Map<string, { x: number; y: number }>([
      ['swarm-42', { x: 100, y: -200 }], // drawn at game (100, 200)
      ['a', { x: -30, y: 40 }], // drawn at game (-30, -40)
    ]);
    const b = new SelectionBracket({ addChild: vi.fn() } as never, sprites);
    // The packet already moved the entry 60 u ahead of the drawn drone.
    const m = mirror({
      swarm: new Map([[42, { x: 160, y: 240, radius: 20, kind: 1 }]]) as never,
      ships: new Map([['a', ship(0, 0)]]) as never,
    });
    b.draw(m, new Set(), 'swarm-42', project, 1);
    expect(b.lastMarker).toEqual({ x: 100, y: -200 });
    b.draw(m, new Set(['a']), null, project, 1);
    expect(b.lastMarker).toEqual({ x: -30, y: 40 });
    // No sprite yet (its first frame): the mirror pose.
    b.draw(mirror({ swarm: new Map([[9, { x: 5, y: 7, radius: 20, kind: 1 }]]) as never }), new Set(), 'swarm-9', project, 1);
    expect(b.lastMarker).toEqual({ x: 5, y: -7 });
  });

  it('skips ids that left the mirror; hides when none resolve', () => {
    bracket.draw(mirror({}), new Set(['gone']), null, project, 1);
    expect(bracket.lastMarkerCount).toBe(0);
    expect(gfxOf(bracket).visible).toBe(false);
  });

  it('keeps a minimum on-screen size at far zoom', () => {
    const m = mirror({ ships: new Map([['a', ship(0, 0)]]) as never });
    bracket.draw(m, new Set(['a']), null, project, 0.01);
    const g = gfxOf(bracket);
    // First corner starts at (x - half, y - half + arm): half = MIN_HALF_PX.
    const [x0] = g.moveTo.mock.calls[0] as [number, number];
    expect(x0).toBeCloseTo(-MIN_HALF_PX);
  });

  it('resolveFocus: a parked hull resolves from the one ship list', () => {
    const m = mirror({ ships: new Map([['hull-1', ship(11, 22, { ownerPlayerId: 'o1', isActive: false })]]) as never });
    expect(bracket.resolveFocus(m, 'hull-1')).toBe(true);
  });

  it('resolveFocus: false when the focus is gone or null', () => {
    const m = mirror({ ships: new Map([['p1', ship(0, 0)]]) as never });
    expect(bracket.resolveFocus(m, 'p1')).toBe(true);
    expect(bracket.resolveFocus(mirror({}), 'p1')).toBe(false);
    expect(bracket.resolveFocus(m, null)).toBe(false);
  });

  // Phone bug: a selected Shipyard (960x600 footprint, 567 u bounding radius)
  // got a radius SQUARE: as wide as the yard but nearly twice as tall. The
  // bracket must hug the structure's (quarter-turn) footprint box, as the pick does.
  describe('structures: the bracket hugs the footprint box, not the bounding radius', () => {
    const yard = (angle: number) => ({ x: -1488, y: -405, radius: 567, kind: 2, shipKind: 'shipyard', angle });
    const YARD = structureFootprintHalf('shipyard');
    function drawnBox(b: SelectionBracket): { x0: number; x1: number; y0: number; y1: number } {
      const g = gfxOf(b);
      const pts = [...g.moveTo.mock.calls, ...g.lineTo.mock.calls] as [number, number][];
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    }

    it('a Shipyard at default rotation: its parts box (S5) plus the pad', () => {
      const m = mirror({ swarm: new Map([[7, yard(0)]]) as never });
      bracket.draw(m, new Set(), 'swarm-7', project, 1);
      const box = drawnBox(bracket);
      expect(box.x1 - box.x0).toBeCloseTo(2 * YARD.hw + 16);
      expect(box.y1 - box.y0).toBeCloseTo(2 * YARD.hh + 16);
      expect((box.x0 + box.x1) / 2).toBeCloseTo(-1488);
      expect((box.y0 + box.y1) / 2).toBeCloseTo(405); // pixiY = -gameY
    });

    it('a quarter-turned Shipyard: the box swaps axes', () => {
      const m = mirror({ swarm: new Map([[7, yard(Math.PI / 2)]]) as never });
      bracket.draw(m, new Set(), 'swarm-7', project, 1);
      const box = drawnBox(bracket);
      expect(box.x1 - box.x0).toBeCloseTo(2 * YARD.hh + 16);
      expect(box.y1 - box.y0).toBeCloseTo(2 * YARD.hw + 16);
    });
  });

  // Structure shapes C1: a kind on its option-B parts (`STRUCTURE_B_SHAPES_LIVE`)
  // is framed by its true parts box (`structureFootprintHalf`), not the old
  // catalogue footprint; every other kind keeps its catalogue box.
  describe('structures: the bracket reads the shared footprint (live B-shape kinds)', () => {
    const at = (kind: string, angle: number) => mirror({ swarm: new Map([[3, { x: 0, y: 0, radius: 100, kind: 2, shipKind: kind, angle }]]) as never });
    const out = { x: 0, y: 0, r: 0, hw: 0, hh: 0 };

    it('a live kind matches structureFootprintHalf, both quarter turns', () => {
      expect(STRUCTURE_B_SHAPES_LIVE.has('reactor')).toBe(true);
      const fp = structureFootprintHalf('reactor');
      expect(resolveSelectable(at('reactor', 0), 'swarm-3', out)).toBe(true);
      expect(out.hw).toBeCloseTo(fp.hw);
      expect(out.hh).toBeCloseTo(fp.hh);
      expect(resolveSelectable(at('reactor', Math.PI / 2), 'swarm-3', out)).toBe(true);
      expect(out.hw).toBeCloseTo(fp.hh);
      expect(out.hh).toBeCloseTo(fp.hw);
    });

    it('every live kind is framed by its parts box', () => {
      for (const kind of STRUCTURE_B_SHAPES_LIVE) {
        const fp = structureFootprintHalf(kind);
        resolveSelectable(at(kind, 0), 'swarm-3', out);
        expect([out.hw, out.hh], kind).toEqual([fp.hw, fp.hh]);
      }
    });

    it('a non-live kind keeps its catalogue footprint box', () => {
      expect(STRUCTURE_B_SHAPES_LIVE.has('shield_pylon')).toBe(false);
      const { w, h } = getStructureKind('shield_pylon').footprint;
      resolveSelectable(at('shield_pylon', 0), 'swarm-3', out);
      expect([out.hw, out.hh]).toEqual([w / 2, h / 2]);
    });
  });
});
