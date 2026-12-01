/**
 * Sensors S4: a lock on you by a ship your side can't see shows as a
 * BEARING tick on the edge radar (direction only, no icon). The two-sided
 * wire test is tests/unit/lockedByBearingParity.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { Camera } from './worker/Camera';
import { encodeLockedByBearing } from '../../shared-types/sensors/lockedByBearing.js';

vi.mock('pixi.js', () => {
  class FakeContainer {
    x = 0; y = 0; rotation = 0; alpha = 1; visible = true; eventMode = 'auto';
    parent: FakeContainer | null = null;
    children: FakeContainer[] = [];
    scale = { x: 1, y: 1, set(v: number, w?: number): void { this.x = v; this.y = w ?? v; } };
    addChild(...cs: FakeContainer[]): FakeContainer { for (const c of cs) { c.parent = this; this.children.push(c); } return cs[0]!; }
    removeChild(c: FakeContainer): void { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; }
    destroy(): void { /* noop */ }
  }
  class FakeGraphics extends FakeContainer {}
  for (const m of ['clear', 'circle', 'fill', 'stroke', 'moveTo', 'lineTo', 'closePath', 'rect', 'poly', 'roundRect']) {
    (FakeGraphics.prototype as unknown as Record<string, unknown>)[m] = function (this: unknown) { return this; };
  }
  class FakeText extends FakeContainer {
    text: string;
    anchor = { set(): void { /* noop */ } };
    constructor(o: { text: string }) { super(); this.text = o.text; }
  }
  class FakeTextStyle { constructor(public o: unknown) {} }
  class FakeSprite extends FakeContainer {}
  return { Container: FakeContainer, Graphics: FakeGraphics, Text: FakeText, TextStyle: FakeTextStyle, Sprite: FakeSprite, Texture: { EMPTY: {} } };
});

const { HaloRadar } = await import('./HaloRadar.js');
const { Container } = await import('pixi.js');

const W = 1280, H = 720;
function fakeCamera(): Camera {
  return {
    parent: new Container(),
    scale: { x: 1, y: 1 },
    screenWidth: W,
    screenHeight: H,
    toScreenInto(wx: number, wy: number, out: { x: number; y: number }) { out.x = W / 2 + wx; out.y = H / 2 + wy; },
    centerInto(out: { x: number; y: number }) { out.x = 0; out.y = 0; return out; },
  } as unknown as Camera;
}

function mirror(bearings: number[] | undefined): RenderMirror {
  return {
    localPlayerId: 'me',
    ships: new Map([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map(),
    projectiles: new Map(),
    localLockedByBearings: bearings,
  } as unknown as RenderMirror;
}

describe('HaloRadar lock bearing ticks (sensors S4)', () => {
  it('draws a bearing tick for an unseen locker on the edge it locks from, and no icon', () => {
    const halo = new HaloRadar(false);
    halo.init(fakeCamera());
    // West of the pilot (game-space bearing π).
    halo.update(mirror([encodeLockedByBearing(Math.PI)]));
    const ticks = halo.lockTicks.debugTicks();
    expect(ticks).toHaveLength(1);
    expect(ticks[0]!.x).toBeLessThan(W / 4); // left edge
    expect(Math.abs(ticks[0]!.y - H / 2)).toBeLessThan(H / 4);
    expect(halo.getDebugIcons()).toHaveLength(0); // direction only: no contact icon
    // North (+y game) draws at the TOP of the screen (Y flip).
    halo.update(mirror([encodeLockedByBearing(Math.PI / 2)]));
    expect(halo.lockTicks.debugTicks()[0]!.y).toBeLessThan(H / 4);
  });

  it('hides the ticks when the locks end', () => {
    const halo = new HaloRadar(false);
    halo.init(fakeCamera());
    halo.update(mirror([encodeLockedByBearing(0), encodeLockedByBearing(Math.PI)]));
    expect(halo.lockTicks.debugTicks()).toHaveLength(2);
    halo.update(mirror(undefined));
    expect(halo.lockTicks.debugTicks()).toHaveLength(0);
  });
});
