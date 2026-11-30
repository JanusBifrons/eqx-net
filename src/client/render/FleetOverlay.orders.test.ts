/**
 * Lock for FleetOverlay order lines (RTS slice 15a): for SELECTED ships only,
 * the Course (2 px green line to a ring at the move destination), the escort
 * line and the patrol loop; one stroke on the single Graphics; capped at
 * MAX_ORDER_SEGMENTS. Target lines are `fleetTargetLines` (FleetOverlay.targets).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FleetOverlayShip, RenderMirror } from '@core/contracts/IRenderer';
import { COURSE_LINE_WIDTH, DEST_RING_PX, FleetOverlay, MAX_ORDER_SEGMENTS, resolveEntityPos, type OrderFlash } from './FleetOverlay.js';

vi.mock('pixi.js', () => {
  class FakeGraphics {
    visible = true;
    clear = vi.fn().mockReturnThis();
    circle = vi.fn().mockReturnThis();
    rect = vi.fn().mockReturnThis();
    fill = vi.fn().mockReturnThis();
    stroke = vi.fn().mockReturnThis();
    moveTo = vi.fn().mockReturnThis();
    lineTo = vi.fn().mockReturnThis();
    destroy = vi.fn();
  }
  class FakeContainer {
    addChild(): void { /* noop */ }
  }
  return { Container: FakeContainer, Graphics: FakeGraphics };
});

type Fn = ReturnType<typeof vi.fn>;
type G = { visible: boolean; moveTo: Fn; lineTo: Fn; stroke: Fn; circle: Fn };
const gfxOf = (o: FleetOverlay): G => (o as unknown as { gfx: G }).gfx;

const m = {
  localPlayerId: 'me',
  ships: new Map([['me', { x: 10, y: 20, angle: 0 }], ['enemy', { x: 300, y: 40, angle: 0 }], ['hull-1', { x: -5, y: 5, angle: 0, ownerPlayerId: 'me', isActive: false }]]),
  swarm: new Map([[42, { x: 7, y: -9 }]]),
} as unknown as RenderMirror;

const identity = (x: number, y: number, out: { x: number; y: number }): void => { out.x = x; out.y = y; };
const noFlash = (): OrderFlash => ({ x: 0, y: 0, attack: false, t0: -1 });
const orders = (...ships: FleetOverlayShip[]): Map<string, FleetOverlayShip> => new Map(ships.map((s) => [s.id, s]));
const base = (id: string): FleetOverlayShip => ({ id, squadId: null, orderKind: null });

describe('resolveEntityPos', () => {
  const out = { x: 0, y: 0 };
  it('resolves ships, lingering hulls and swarm-<n> ids', () => {
    expect(resolveEntityPos(m, 'enemy', out)).toBe(true);
    expect(out).toEqual({ x: 300, y: 40 });
    expect(resolveEntityPos(m, 'hull-1', out)).toBe(true);
    expect(out).toEqual({ x: -5, y: 5 });
    expect(resolveEntityPos(m, 'swarm-42', out)).toBe(true);
    expect(out).toEqual({ x: 7, y: -9 });
  });
  it('is false for unknown or malformed ids', () => {
    expect(resolveEntityPos(m, 'nobody', out)).toBe(false);
    expect(resolveEntityPos(m, 'swarm-9', out)).toBe(false);
    expect(resolveEntityPos(m, 'swarm-4x', out)).toBe(false);
  });
});

describe('FleetOverlay order lines', () => {
  let ov: FleetOverlay;
  beforeEach(() => {
    ov = new FleetOverlay({ addChild: vi.fn() } as never);
  });
  const run = (sel: string[], o: Map<string, FleetOverlayShip> | null): G => {
    ov.update(m, new Set(sel), null, noFlash(), 1000, identity, null, o);
    return gfxOf(ov);
  };

  it('draws the Course: a 2 px line from the ship to a ring at its destination (pixi y-down)', () => {
    const g = run(['me'], orders({ ...base('me'), orderKind: 'move', destX: 100, destY: 50 }));
    expect(g.moveTo).toHaveBeenCalledWith(10, -20);
    // The line stops at the ring's edge: DEST_RING_PX short of the point.
    const [ex, ey] = g.lineTo.mock.calls[0]! as [number, number];
    expect(Math.hypot(100 - ex, -50 - ey)).toBeCloseTo(DEST_RING_PX, 5);
    // The ring is its own subpath (arcSubpath), never circle().
    expect(g.moveTo).toHaveBeenCalledWith(100 + DEST_RING_PX, -50);
    expect(g.circle).not.toHaveBeenCalled();
    expect(g.stroke).toHaveBeenCalledTimes(1);
    expect(g.stroke.mock.calls[0]![0]).toMatchObject({ width: COURSE_LINE_WIDTH, color: 0x7dff9a });
    expect(ov.lastOrderSegments).toBe(2);
  });

  it('a Target is not an order line (it is the Command-view Target line)', () => {
    const g = run(['hull-1'], orders({ ...base('hull-1'), orderKind: 'attack', targetId: 'enemy' }));
    expect(g.lineTo).not.toHaveBeenCalled();
    expect(ov.lastOrderSegments).toBe(0);
  });

  it('draws the patrol route as a closed loop', () => {
    const route: [number, number][] = [[0, 0], [100, 0], [100, 100]];
    const g = run(['me'], orders({ ...base('me'), route }));
    expect(g.moveTo).toHaveBeenCalledWith(100, -100); // starts at the last waypoint
    expect(g.lineTo.mock.calls).toEqual([[0, -0], [100, -0], [100, -100]]);
    expect(ov.lastOrderSegments).toBe(3);
  });

  it('draws an escort line to the escorted ship', () => {
    const g = run(['hull-1'], orders({ ...base('hull-1'), escortId: 'me' }));
    expect(g.lineTo).toHaveBeenCalledWith(10, -20);
    expect(ov.lastOrderSegments).toBe(1);
  });

  it('draws nothing for ships that are not selected', () => {
    const g = run(['hull-1'], orders({ ...base('me'), orderKind: 'move', destX: 1, destY: 1 }));
    expect(g.lineTo).not.toHaveBeenCalled();
    expect(ov.lastOrderSegments).toBe(0);
  });

  it("uses one stroke for every ship's Course, escort and patrol lines", () => {
    const g = run(['me', 'hull-1'], orders(
      { ...base('me'), orderKind: 'move', destX: 100, destY: 50 },
      { ...base('hull-1'), escortId: 'me' },
    ));
    expect(g.stroke).toHaveBeenCalledTimes(1);
  });

  it('caps total segments at MAX_ORDER_SEGMENTS', () => {
    const route: [number, number][] = [];
    for (let i = 0; i < MAX_ORDER_SEGMENTS * 2; i++) route.push([i, i]);
    const g = run(['me', 'hull-1'], orders({ ...base('me'), route }, { ...base('hull-1'), route }));
    expect(ov.lastOrderSegments).toBe(MAX_ORDER_SEGMENTS);
    expect(g.lineTo).toHaveBeenCalledTimes(MAX_ORDER_SEGMENTS);
  });

  it('no orders model: a selection alone draws nothing (the marker is SelectionBracket, RTS Part A)', () => {
    const g = run(['me'], null);
    expect(g.lineTo).not.toHaveBeenCalled();
    expect(g.circle).not.toHaveBeenCalled();
    expect(g.visible).toBe(false);
  });
});
