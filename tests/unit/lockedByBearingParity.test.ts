/**
 * Sensors S4 (#15): the "locked by an unseen ship" bearing is one contract on
 * both sides. The server helper (`SensorLockedBy`) encodes it, the snapshot
 * carries it as JSON (`lockedByB`), and the edge radar (`LockBearingTicks`)
 * draws it on the side the locker really is. Fails if either side stops using
 * the shared codec or the two disagree on the convention (y up, atan2).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SensorLockedBy } from '../../src/server/rooms/sensorLockedBy.js';
import type { TrackRect } from '../../src/client/render/halo/edgeRadar.js';
import type { Camera } from '../../src/client/render/worker/Camera.js';

vi.mock('pixi.js', () => {
  class FakeGraphics {
    x = 0; y = 0; rotation = 0; visible = true;
    moveTo(): this { return this; }
    lineTo(): this { return this; }
    stroke(): this { return this; }
  }
  return { Graphics: FakeGraphics };
});

const { LockBearingTicks } = await import('../../src/client/render/halo/lockBearingTicks.js');

const W = 1000, H = 600;
const cam = {
  toScreenInto(wx: number, wy: number, out: { x: number; y: number }) { out.x = W / 2 + wx * 0.01; out.y = H / 2 + wy * 0.01; },
} as unknown as Camera;
const track: TrackRect = { left: 10, top: 10, right: W - 10, bottom: H - 10 };
const container = { addChild: () => undefined } as never;

function serverBearings(me: { x: number; y: number }, locker: { x: number; y: number }): number[] {
  const at: Record<string, { x: number; y: number }> = { me, rival: locker };
  const lb = new SensorLockedBy({
    sensors: () => ({
      enabled: true, sideOf: (id: string) => id, sideSees: () => false,
      positionOf: (id: string, out: { x: number; y: number }) => { out.x = at[id]!.x; out.y = at[id]!.y; return true; },
    }),
    npcLocks: () => ({ wireFor: () => undefined, totalFor: () => 0, lockedTotalFor: () => 0, forEachLocked: () => undefined }),
    locks: () => ({ enabledPlayers: () => ['me'][Symbol.iterator](), forEachLocked: (v) => v.locked('rival', 'p:me') }),
    stamp: () => 1,
  });
  // Through the snapshot's JSON, as the client gets it.
  return (JSON.parse(JSON.stringify({ lockedByB: lb.bearingsFor('me') })) as { lockedByB: number[] }).lockedByB;
}

function drawn(b: number[]): { x: number; y: number } {
  const ticks = new LockBearingTicks();
  ticks.draw(b, container, cam, 0, 0, W, H, track, new Float64Array(0), 0, 2 * (W + H));
  const t = ticks.debugTicks();
  expect(t).toHaveLength(1);
  return t[0]!;
}

describe('locked-by bearing wire parity (sensors S4, #15)', () => {
  it('a locker east / west / north / south of the pilot ticks on that screen edge', () => {
    const me = { x: 300, y: -200 };
    const east = drawn(serverBearings(me, { x: me.x + 5000, y: me.y }));
    expect(east.x).toBeGreaterThan(W * 0.9);
    const west = drawn(serverBearings(me, { x: me.x - 5000, y: me.y }));
    expect(west.x).toBeLessThan(W * 0.1);
    const north = drawn(serverBearings(me, { x: me.x, y: me.y + 5000 })); // game +y = screen top
    expect(north.y).toBeLessThan(H * 0.1);
    const south = drawn(serverBearings(me, { x: me.x, y: me.y - 5000 }));
    expect(south.y).toBeGreaterThan(H * 0.9);
  });

  it('both sides import the one shared codec', () => {
    const server = readFileSync('src/server/rooms/sensorLockedBy.ts', 'utf8');
    const client = readFileSync('src/client/render/halo/lockBearingTicks.ts', 'utf8');
    expect(server).toContain("from '../../shared-types/sensors/lockedByBearing.js'");
    expect(server).toContain('encodeLockedByBearing(');
    expect(client).toContain("from '../../../shared-types/sensors/lockedByBearing.js'");
    expect(client).toContain('decodeLockedByBearing(');
  });
});
