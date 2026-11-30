/**
 * Command-view Target lines (ship intent S3): for SELECTED own ships only, a
 * red line to the Target, solid with an arrowhead while a group fires,
 * dashed until then; a gone Target fades to an amber cross over
 * TARGET_LOST_FADE_MS. Fly view draws none; unselected ships draw none (the
 * old white lock marks for every fleet ship are gone).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FleetOverlayShip, RenderMirror } from '@core/contracts/IRenderer';
import { FleetOverlay, type OrderFlash } from './FleetOverlay.js';
import {
  MAX_TARGET_SEGMENTS, TARGET_DASH_PX, TARGET_END_TRIM_PX, TARGET_GAP_PX, TARGET_LINE_COLOUR,
  TARGET_LINE_WIDTH, TARGET_LOST_COLOUR, TARGET_LOST_FADE_MS, TARGET_LOST_HOLD_MAX_MS,
} from './fleetTargetLines.js';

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

const SHIPS: [string, { x: number; y: number; angle: number }][] = [
  ['hull-1', { x: 0, y: 0, angle: 0 }],
  ['hull-2', { x: 0, y: 100, angle: 0 }],
  ['enemy', { x: 200, y: 0, angle: 0 }],
];
const mirrorWith = (extra: [string, { x: number; y: number; angle: number }][] = []): RenderMirror => ({
  localPlayerId: 'me',
  ships: new Map([...SHIPS, ...extra]),
  swarm: new Map([[7, { x: 0, y: -300 }]]),
  localGroups: [],
}) as unknown as RenderMirror;
const m = mirrorWith();

const identity = (x: number, y: number, out: { x: number; y: number }): void => { out.x = x; out.y = y; };
const noFlash = (): OrderFlash => ({ x: 0, y: 0, attack: false, t0: -1 });
const ship = (id: string, extra: Partial<FleetOverlayShip> = {}): FleetOverlayShip => ({ id, squadId: null, orderKind: null, ...extra });
const model = (...s: FleetOverlayShip[]): Map<string, FleetOverlayShip> => new Map(s.map((x) => [x.id, x]));
type Stroke = { width: number; color: number; alpha: number };

describe('FleetOverlay Target lines', () => {
  let ov: FleetOverlay;
  beforeEach(() => { ov = new FleetOverlay({ addChild: vi.fn() } as never); });
  const run = (orders: Map<string, FleetOverlayShip>, command: boolean, sel: string[], now = 1000): G => {
    ov.update(m, new Set(sel), null, noFlash(), now, identity, null, orders, null, null, command);
    return gfxOf(ov);
  };

  it('Fly view (command off) draws no Target line', () => {
    run(model(ship('hull-1', { targetId: 'enemy', targetFiring: true })), false, ['hull-1']);
    expect(ov.lastTargetLines.segments).toBe(0);
  });

  it('an UNSELECTED ship draws nothing, even with a locked lock (no fleet-wide lock marks)', () => {
    const g = run(model(ship('hull-1', { targetId: 'enemy', locks: [{ targetId: 'enemy', locked: true }] })), true, []);
    expect(g.visible).toBe(false);
    expect(ov.lastTargetLines.segments).toBe(0);
  });

  it('firing: one solid 2 px red line, trimmed at both ends, plus an arrowhead at the Target', () => {
    const g = run(model(ship('hull-1', { targetId: 'enemy', targetFiring: true })), true, ['hull-1']);
    expect(ov.lastTargetLines).toEqual({ firingLines: 1, waitingLines: 0, lostMarks: 0, heldLines: 0, segments: 2 });
    expect(g.moveTo).toHaveBeenCalledWith(TARGET_END_TRIM_PX, 0);
    const tip = 200 - TARGET_END_TRIM_PX;
    // The shaft and the arrowhead's first stroke both end at the tip.
    expect(g.lineTo.mock.calls.filter((c) => c[0] === tip && c[1] === 0)).toHaveLength(2);
    expect(g.stroke).toHaveBeenCalledTimes(1);
    expect(g.stroke.mock.calls[0]![0]).toMatchObject({ width: TARGET_LINE_WIDTH, color: TARGET_LINE_COLOUR });
  });

  it('not firing yet: dashed and fainter; firing + waiting stroke once each', () => {
    // hull-2 (0,100) → swarm-7 (0,-300) game ⇒ screen (0,-100) → (0,300): 400 px.
    const g = run(model(
      ship('hull-1', { targetId: 'enemy', targetFiring: true }),
      ship('hull-2', { targetId: 'swarm-7' }),
    ), true, ['hull-1', 'hull-2']);
    const span = 400 - 2 * TARGET_END_TRIM_PX;
    const dashes = Math.ceil(span / (TARGET_DASH_PX + TARGET_GAP_PX));
    expect(ov.lastTargetLines).toEqual({ firingLines: 1, waitingLines: 1, lostMarks: 0, heldLines: 0, segments: 2 + dashes });
    const [solid, dashed] = g.stroke.mock.calls.map((c) => c[0] as Stroke);
    expect(dashed!.alpha).toBeLessThan(solid!.alpha);
  });

  it('no Target slot: a LOCKED lock (a stance fight) is drawn as the Target; an acquiring one is not', () => {
    run(model(ship('hull-1', {
      locks: [{ targetId: 'swarm-7', locked: false }, { targetId: 'enemy', locked: true }], targetFiring: true,
    })), true, ['hull-1']);
    expect(ov.lastTargetLines.firingLines).toBe(1);
    run(model(ship('hull-1', { locks: [{ targetId: 'enemy', locked: false }] })), true, ['hull-1']);
    expect(ov.lastTargetLines.segments).toBe(0);
  });

  it('a gone Target fades its line and leaves an amber cross, ending after the fade window', () => {
    const gone = model(ship('hull-1', { lostX: 200, lostY: 0, lostAgeSecs: 0 }));
    let g = run(gone, true, ['hull-1'], 1000);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
    const first = g.stroke.mock.calls.map((c) => ({ ...(c[0] as Stroke) }));
    expect(first[0]).toMatchObject({ color: TARGET_LINE_COLOUR });
    expect(first[1]).toMatchObject({ color: TARGET_LOST_COLOUR, alpha: 1 });
    // Three quarters in: the line is fainter, the cross is fading.
    g = run(gone, true, ['hull-1'], 1000 + TARGET_LOST_FADE_MS * 0.75);
    const late = g.stroke.mock.calls.slice(-2).map((c) => ({ ...(c[0] as Stroke) }));
    expect(late[0]!.alpha).toBeCloseTo(0.9 * 0.25, 5);
    expect(late[1]!.alpha).toBeCloseTo(0.5, 5);
    // The server stops sending the mark: the fade still runs to its end...
    run(model(ship('hull-1')), true, ['hull-1'], 1000 + TARGET_LOST_FADE_MS * 0.9);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
    // ...then it is gone.
    run(model(ship('hull-1')), true, ['hull-1'], 1000 + TARGET_LOST_FADE_MS);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
  });

  // Ship intent S3 stills review (2026-11-30): the server notes the Target
  // gone ~1.2 s before this client stops drawing it, so the 2 s cross faded
  // while the foe still looked alive. The mark waits for the foe to leave
  // the screen (capped), keeping the line to it meanwhile.
  it('a gone Target still drawn here holds the line, and the cross starts when it leaves the screen', () => {
    const upd = (mir: RenderMirror, orders: Map<string, FleetOverlayShip>, now: number): G => {
      ov.update(mir, new Set(['hull-1']), null, noFlash(), now, identity, null, orders, null, null, true);
      return gfxOf(ov);
    };
    upd(m, model(ship('hull-1', { targetId: 'enemy', targetFiring: true })), 1000);
    const gone = model(ship('hull-1', { lostX: 200, lostY: 0, lostAgeSecs: 0.4 }));
    // The server says gone; 'enemy' is still in the mirror: no cross yet, the line stays.
    upd(m, gone, 1100);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
    expect(ov.lastTargetLines.heldLines).toBe(1);
    upd(m, gone, 2300);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
    // It leaves the mirror: the full fade starts NOW (cross at full strength).
    const after = mirrorWith().ships;
    after.delete('enemy');
    const m2 = { ...m, ships: after } as unknown as RenderMirror;
    const g = upd(m2, gone, 2400);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
    expect({ ...(g.stroke.mock.calls.at(-1)![0] as Stroke) }).toMatchObject({ color: TARGET_LOST_COLOUR, alpha: 1 });
    upd(m2, model(ship('hull-1')), 2400 + TARGET_LOST_FADE_MS * 0.9);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
    upd(m2, model(ship('hull-1')), 2400 + TARGET_LOST_FADE_MS);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
  });

  it('a held mark starts its fade anyway after TARGET_LOST_HOLD_MAX_MS', () => {
    const upd = (orders: Map<string, FleetOverlayShip>, now: number): void => {
      ov.update(m, new Set(['hull-1']), null, noFlash(), now, identity, null, orders, null, null, true);
    };
    upd(model(ship('hull-1', { targetId: 'enemy' })), 1000);
    const gone = model(ship('hull-1', { lostX: 200, lostY: 0, lostAgeSecs: 0 }));
    upd(gone, 1100);
    expect(ov.lastTargetLines.heldLines).toBe(1);
    upd(gone, 1100 + TARGET_LOST_HOLD_MAX_MS);
    expect(ov.lastTargetLines.heldLines).toBe(0);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
  });

  it('the mark starts at its sent age, and a new Target ends it', () => {
    run(model(ship('hull-1', { lostX: 200, lostY: 0, lostAgeSecs: TARGET_LOST_FADE_MS / 1000 })), true, ['hull-1']);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
    run(model(ship('hull-1', { lostX: 200, lostY: 0, lostAgeSecs: 0 })), true, ['hull-1']);
    expect(ov.lastTargetLines.lostMarks).toBe(1);
    run(model(ship('hull-1', { targetId: 'enemy' })), true, ['hull-1']);
    expect(ov.lastTargetLines.lostMarks).toBe(0);
    expect(ov.lastTargetLines.waitingLines).toBe(1);
  });

  // Owner phone report (2026-11-30): marks ran ahead of what they framed. A
  // swarm packet writes the NEWEST pose into the mirror between frames; the
  // line must end on the DRAWN sprite (drawnPose.ts).
  it('ends on the drawn sprites, not a fresher mirror pose', () => {
    // Drawn: hull-1 at game (0, 50), the drone at game (0, -250).
    const sprites = new Map([['hull-1', { x: 0, y: -50 }], ['swarm-7', { x: 0, y: 250 }]]);
    const drawnOv = new FleetOverlay({ addChild: vi.fn() } as never, sprites);
    drawnOv.update(m, new Set(['hull-1']), null, noFlash(), 1000, identity, null,
      model(ship('hull-1', { targetId: 'swarm-7', targetFiring: true })), null, null, true);
    const g = gfxOf(drawnOv);
    expect(g.moveTo).toHaveBeenCalledWith(0, -50 + TARGET_END_TRIM_PX);
    expect(g.lineTo).toHaveBeenCalledWith(0, 250 - TARGET_END_TRIM_PX);
  });

  it('skips unknown targets and ships, and stays under MAX_TARGET_SEGMENTS', () => {
    run(model(ship('hull-1', { targetId: 'gone' }), ship('ghost', { targetId: 'enemy' })), true, ['hull-1', 'ghost']);
    expect(ov.lastTargetLines.segments).toBe(0);
    // 40 selected ships at hull-2's pose, each with a 400 px dashed line (~29 dashes).
    const big = new Map<string, FleetOverlayShip>();
    const extra: [string, { x: number; y: number; angle: number }][] = [];
    for (let i = 0; i < 40; i++) {
      big.set(`h${i}`, ship(`h${i}`, { targetId: 'swarm-7' }));
      extra.push([`h${i}`, { x: 0, y: 100, angle: 0 }]);
    }
    ov.update(mirrorWith(extra), new Set(big.keys()), null, noFlash(), 1000, identity, null, big, null, null, true);
    expect(ov.lastTargetLines.segments).toBe(MAX_TARGET_SEGMENTS);
  });

  it("skips the dotted preview when the focus is already every selected ship's Target", () => {
    ov.update(m, new Set(['hull-1']), null, noFlash(), 1000, identity, null,
      model(ship('hull-1', { targetId: 'enemy' })), null, 'enemy', true);
    expect(ov.lastTargetDots).toBe(0);
    // A focus that is NOT its Target yet still gets the preview.
    ov.update(m, new Set(['hull-1']), null, noFlash(), 1000, identity, null,
      model(ship('hull-1', { targetId: 'swarm-7' })), null, 'enemy', true);
    expect(ov.lastTargetDots).toBeGreaterThan(0);
  });
});
