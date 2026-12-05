/**
 * Shots from the dark D (docs/architecture/sensors.md "Shots from the dark —
 * slice D"): a laser from a shooter I cannot see (a FADING ghost, or the
 * server's masked `?<slot>`) draws only the part of its wire line inside my
 * eyes, cut off where it enters my sight, never from the muzzle; no part in
 * sight, nothing. The shield flash at the hit shows only when the hit point
 * or the target is in sight. Own, own-side and seen beams, and every beam
 * with the switch off, draw as before.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { eyeRangeFor } from '@shared-types/sensors/sensorRanges';
import { getShipKind } from '@shared-types/shipKinds';
import { freezeSensorGhosts } from './sensorFogView';
import { createBeamCtx, updateBeams, type RemoteBeamSlot } from '../render/pixi/beamUpdater';

/** My eye: a fighter's. */
const E = eyeRangeFor(getShipKind('fighter'));

/** 'me' at the origin, my parked hull 'inst-mine' and my built structure 7
 *  far off; swarm 1 an enemy drone 3 eyes south (FADING), swarm 4 one SEEN. */
function world(sensors: boolean): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me', localShipInstanceId: 'inst-me', sensors, sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['inst-mine', { x: 10 * E, y: 10 * E, vx: 0, vy: 0, angle: 0, kind: 'fighter', ownerPlayerId: 'me', isActive: false }],
    ]),
    swarm: new Map<number, unknown>([
      [1, { kind: 1, shipKind: 'fighter', x: 500, y: -3 * E, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: 3 * E, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [7, { kind: 2, x: -10 * E, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([[7, { owner: 'me', built: true }]]),
    localGroups: [], localLockedBy: [],
  } as unknown as RenderMirror;
  table.apply([1, encodeContactCode(SENSOR_FADING, 2), 4, 0]);
  freezeSensorGhosts(m);
  return m;
}

interface Beam { shooterId: string; from: [number, number, number, number]; hit?: boolean; targetId?: string }
interface Drawn { slots: Array<{ id: string; fromX: number; fromY: number; toX: number; toY: number }>; flashes: Array<[string, number, number]> }

let frame = 0;
function draw(m: RenderMirror, beams: Beam[]): Drawn {
  const out: Drawn = { slots: [], flashes: [] };
  const pool = { setBeams: (s: RemoteBeamSlot[], n: number) => { for (let i = 0; i < n; i++) out.slots.push({ id: s[i]!.shooterId, fromX: s[i]!.fromX, fromY: s[i]!.fromY, toX: s[i]!.toX, toY: s[i]!.toY }); }, hideAll: () => {} };
  const ctx = createBeamCtx({
    beamsDisabled: false, fxNow: () => 0, remoteBeamPool: pool, remoteBeamGfx: { visible: false },
    miningBeamPool: null, miningBeamGfx: null, liveBeamPool: null, liveBeamGfx: null,
    fxRemoteBeams: null, fxLiveBeams: null,
    fxShields: { beam: (id: string, _k: number, x: number, y: number) => { out.flashes.push([id, x, y]); } },
    fxFences: null, fxShieldPose: () => false,
    swarmPoseScratch: { x: 0, y: 0, angle: 0 }, feedback: {},
  } as never);
  ctx.fxShieldsOn = true;
  m.frameTimeMs = ++frame; // a new frame: my eyes are re-listed
  m.remoteLasers = new Map(beams.map((b) => [b.shooterId, new Map([['forward', {
    fromX: b.from[0], fromY: b.from[1], toX: b.from[2], toY: b.from[3], range: 1, expiresAt: 1e9, hit: b.hit ?? false, targetId: b.targetId,
  }]])])) as never;
  updateBeams(m, ctx);
  return out;
}

/** A beam from 3 eyes south straight at me. */
const AT_ME: Beam['from'] = [0, -3 * E, 0, 0];

describe('shots from the dark D: a hidden shooter beam draws only inside my sight', () => {
  it('a FADING shooter: from where it enters my eye to its end, never the muzzle or the ghost pose', () => {
    const d = draw(world(true), [{ shooterId: 'swarm-1', from: AT_ME, hit: true, targetId: 'me' }]);
    expect(d.slots).toHaveLength(1);
    const s = d.slots[0]!;
    expect(s.fromX).toBeCloseTo(0, 6);
    expect(s.fromY).toBeCloseTo(-E, 6);
    expect([s.toX, s.toY]).toEqual([0, 0]);
    expect(s.fromY).not.toBeCloseTo(-3 * E, 0);
    expect(d.flashes).toEqual([['me', 0, 0]]); // the hit point is in sight
  });

  it('the server masked shooter (`?<slot>`) is clipped the same', () => {
    const d = draw(world(true), [{ shooterId: '?0', from: AT_ME }, { shooterId: '?1', from: [3 * E, 0, 0, 0] }]);
    expect(d.slots.map((s) => [s.id, Math.round(s.fromX), Math.round(s.fromY)])).toEqual([['?0', 0, Math.round(-E)], ['?1', Math.round(E), 0]]);
  });

  it('no part in sight: nothing drawn', () => {
    expect(draw(world(true), [{ shooterId: 'swarm-1', from: [0, -3 * E, 0, -2 * E], hit: true, targetId: 'stranger' }])).toEqual({ slots: [], flashes: [] });
  });

  it('a beam through my sight that ends outside it: cut at the exit; the flash only if the target is in sight', () => {
    const through: Beam['from'] = [0, -3 * E, 0, 3 * E];
    const hidden = draw(world(true), [{ shooterId: 'swarm-1', from: through, hit: true, targetId: 'stranger' }]);
    expect(hidden.slots.map((s) => [Math.round(s.fromY), Math.round(s.toY)])).toEqual([[Math.round(-E), Math.round(E)]]);
    expect(hidden.flashes).toEqual([]);
    const seen = draw(world(true), [{ shooterId: 'swarm-1', from: through, hit: true, targetId: 'swarm-4' }]);
    expect(seen.flashes).toEqual([['swarm-4', 0, 3 * E]]);
  });

  it('own and own-side beams draw exactly as with the switch off', () => {
    const own: Beam[] = [{ shooterId: 'inst-mine', from: [0, 0, 1, 1] }, { shooterId: '7', from: [-10 * E, 0, -12 * E, 0] }];
    expect(draw(world(true), own)).toEqual(draw(world(false), own));
    expect(draw(world(true), own).slots).toHaveLength(2);
  });

  it('switch off: the shooter beam draws whole, from its live barrel', () => {
    const d = draw(world(false), [{ shooterId: 'swarm-1', from: AT_ME }, { shooterId: '?0', from: [0, -3 * E, 0, -2 * E] }]);
    expect(d.slots).toHaveLength(2);
    expect(d.slots[0]!.fromY).toBeLessThan(-2 * E); // the drone's barrel, not the cut
    expect([d.slots[1]!.fromY, d.slots[1]!.toY]).toEqual([-3 * E, -2 * E]);
  });
});
