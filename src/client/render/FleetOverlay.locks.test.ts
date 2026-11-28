/**
 * Command view fleet lock marks (owner decision 2026-11-28): FleetOverlay
 * draws, on its one Graphics and in Command view only, a thin own-fleet line
 * from EVERY fleet ship (selected or not) to each lock target: solid once
 * locked, dashed while acquiring. One stroke per style; Fly view draws none.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FleetOverlayShip, RenderMirror } from '@core/contracts/IRenderer';
import { FleetOverlay, type OrderFlash } from './FleetOverlay.js';
import { LOCK_DASH_PX, LOCK_END_TRIM_PX, LOCK_GAP_PX, LOCK_MARK_COLOUR, MAX_LOCK_SEGMENTS } from './fleetLockMarks.js';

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
type G = { visible: boolean; moveTo: Fn; lineTo: Fn; stroke: Fn };
const gfxOf = (o: FleetOverlay): G => (o as unknown as { gfx: G }).gfx;

const m = {
  localPlayerId: 'me',
  ships: new Map([
    ['hull-1', { x: 0, y: 0, angle: 0 }],
    ['hull-2', { x: 0, y: 100, angle: 0 }],
    ['enemy', { x: 200, y: 0, angle: 0 }],
  ]),
  swarm: new Map([[7, { x: 0, y: -300 }]]),
} as unknown as RenderMirror;

const identity = (x: number, y: number, out: { x: number; y: number }): void => { out.x = x; out.y = y; };
const noFlash = (): OrderFlash => ({ x: 0, y: 0, attack: false, t0: -1 });
const ship = (id: string, locks?: FleetOverlayShip['locks']): FleetOverlayShip => ({ id, squadId: null, orderKind: null, ...(locks ? { locks } : {}) });
const model = (...s: FleetOverlayShip[]): Map<string, FleetOverlayShip> => new Map(s.map((x) => [x.id, x]));

describe('FleetOverlay fleet lock marks', () => {
  let ov: FleetOverlay;
  beforeEach(() => { ov = new FleetOverlay({ addChild: vi.fn() } as never); });
  const run = (orders: Map<string, FleetOverlayShip>, command: boolean, sel: string[] = []): G => {
    ov.update(m, new Set(sel), null, noFlash(), 1000, identity, null, orders, null, null, command);
    return gfxOf(ov);
  };

  it('Fly view (command off) draws no lock marks and stays hidden', () => {
    const g = run(model(ship('hull-1', [{ targetId: 'enemy', locked: true }])), false);
    expect(g.visible).toBe(false);
    expect(ov.lastLockMarks).toEqual({ lockedLines: 0, acquiringLines: 0, segments: 0 });
  });

  it('a locked target gets one solid own-fleet line, trimmed at both ends, for an UNSELECTED ship', () => {
    const g = run(model(ship('hull-1', [{ targetId: 'enemy', locked: true }])), true);
    expect(g.visible).toBe(true);
    expect(ov.lastLockMarks).toEqual({ lockedLines: 1, acquiringLines: 0, segments: 1 });
    expect(g.moveTo).toHaveBeenCalledWith(LOCK_END_TRIM_PX, 0);
    expect(g.lineTo).toHaveBeenCalledWith(200 - LOCK_END_TRIM_PX, 0);
    expect(g.stroke).toHaveBeenCalledTimes(1);
    expect(g.stroke.mock.calls[0]![0]).toMatchObject({ width: 1, color: LOCK_MARK_COLOUR });
  });

  it('an acquiring lock is dashed and fainter; locked + acquiring stroke once each', () => {
    // hull-2 (0,100) → swarm-7 (0,-300) in game space ⇒ screen (0,-100) → (0,300): 400 px.
    const g = run(model(
      ship('hull-1', [{ targetId: 'enemy', locked: true }]),
      ship('hull-2', [{ targetId: 'swarm-7', locked: false }]),
    ), true);
    const span = 400 - 2 * LOCK_END_TRIM_PX;
    const dashes = Math.ceil(span / (LOCK_DASH_PX + LOCK_GAP_PX));
    expect(ov.lastLockMarks).toEqual({ lockedLines: 1, acquiringLines: 1, segments: 1 + dashes });
    expect(g.stroke).toHaveBeenCalledTimes(2);
    const [solid, dashed] = g.stroke.mock.calls.map((c) => c[0] as { alpha: number });
    expect(dashed!.alpha).toBeLessThan(solid!.alpha);
  });

  it('skips unknown targets and ships, and stays under MAX_LOCK_SEGMENTS', () => {
    run(model(ship('hull-1', [{ targetId: 'gone', locked: true }]), ship('ghost', [{ targetId: 'enemy', locked: true }])), true);
    expect(ov.lastLockMarks.segments).toBe(0);
    // 40 model entries all drawing hull-2's 400 px dashed line (~35 dashes each).
    const big = new Map<string, FleetOverlayShip>();
    for (let i = 0; i < 40; i++) big.set(`h${i}`, { id: 'hull-2', squadId: null, orderKind: null, locks: [{ targetId: 'swarm-7', locked: false }] });
    run(big, true);
    expect(ov.lastLockMarks.segments).toBe(MAX_LOCK_SEGMENTS);
  });
});
