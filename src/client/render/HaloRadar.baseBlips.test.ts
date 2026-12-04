/**
 * Sensors S10: a base known only from far away is one edge-radar icon (the
 * structure category) at its remembered centre, sized by its size class,
 * dimmer when only remembered; none once its buildings break it out, none
 * with the switch off. Guide: docs/architecture/sensors.md "S10 base blips".
 */
import { describe, expect, it, vi } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { Camera } from './worker/Camera';
import { SensorContactTable, type SensorWire } from '../../shared-types/sensors/sensorWire.js';
import { BASE_SIZE_HUGE, BASE_SIZE_SMALL } from '../../shared-types/sensors/baseCluster.js';
import { BASE_BLIP_LIVE_ALPHA, BASE_BLIP_STALE_ALPHA } from '../sensors/baseBlipView.js';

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

const A = 'npc:robots:a', B = 'npc:robots:b';
function world(sensors = true): { m: RenderMirror; table: SensorContactTable } {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', sensors, sensorContacts: table,
    ships: new Map([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map(), structures: new Map(), projectiles: new Map(),
  } as unknown as RenderMirror;
  return { m, table };
}
const blips: SensorWire = [[A, 0, -3000, 0, BASE_SIZE_SMALL, B, 0, 3000, 0, BASE_SIZE_HUGE]];
const icon = (halo: InstanceType<typeof HaloRadar>, owner: string) => halo.getDebugIcons().find((i) => i.key === `base:${owner}`);

// Real time between frames: each update is 50 ms later (the appear fade settles).
let clockMs = 0;
vi.spyOn(performance, 'now').mockImplementation(() => (clockMs += 50));

describe('HaloRadar base blips (sensors S10)', () => {
  it('one structure icon per blip at its centre, bigger for a bigger base', () => {
    const { m, table } = world();
    table.apply(blips);
    const halo = new HaloRadar(false);
    halo.init(fakeCamera());
    for (let i = 0; i < 20; i++) halo.update(m);
    const a = icon(halo, A)!, b = icon(halo, B)!;
    expect(halo.getDebugIcons()).toHaveLength(2);
    expect(a.cat).toBe('structure');
    expect([a.wx, a.wy]).toEqual([-3000, 0]);
    expect(a.x).toBeLessThan(W / 2);
    expect(b.x).toBeGreaterThan(W / 2);
    expect(b.size).toBeGreaterThan(a.size);
  });

  it('dimmer when only remembered; none when broken out; none with the switch off', () => {
    const { m, table } = world();
    table.apply(blips);
    const halo = new HaloRadar(false);
    halo.init(fakeCamera());
    for (let i = 0; i < 20; i++) halo.update(m);
    const live = icon(halo, A)!.alpha;
    table.apply([]);
    for (let i = 0; i < 20; i++) halo.update(m);
    expect(icon(halo, A)!.alpha / live).toBeCloseTo(BASE_BLIP_STALE_ALPHA / BASE_BLIP_LIVE_ALPHA, 2);
    table.baseMemory.blips.get(A)!.shown = false;
    halo.update(m);
    expect(icon(halo, A)).toBeUndefined();
    const off = world(false);
    off.table.apply(blips);
    const h2 = new HaloRadar(false);
    h2.init(fakeCamera());
    h2.update(off.m);
    expect(h2.getDebugIcons()).toHaveLength(0);
  });
});
