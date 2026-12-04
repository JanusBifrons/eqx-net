/**
 * Sensors B1 (client): a ship the server leaves out of this side's stream
 * leaves quietly. No death, no explosion; no prediction body (no collision
 * predicted with a ship we cannot see); back at the snapshot pose when it is
 * sent again; a parked hull sent again gets its kind at once. Switch off:
 * nothing changes. Guide: docs/architecture/sensors.md "B1 ships per side".
 */
import { describe, expect, it } from 'vitest';
import { ColyseusGameClient } from '../net/ColyseusClient.js';
import { PhysicsWorld } from '../../core/physics/World.js';
import type { RenderMirror, ShipRenderState } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '@shared-types/messages';
import { routeSnapshotShipStates, type ShipRouterCtx } from '../net/snapshotShipRouter.js';
import { dropUnsentShipBodies, roomHullKind } from './hiddenShips.js';

interface Internals {
  spawnRemoteShipBodies(snap: unknown): void;
  predWorld: PhysicsWorld | null;
  predRemoteShipIds: Set<string>;
  mirror: RenderMirror & { ships: Map<string, ShipRenderState>; localPlayerId: string | null };
  _unsentBodies: string[];
  _boundDropOutOfWorld: (key: string) => void;
}

const st = (x: number, playerId = 'foe'): SnapshotMessage['states'][string] =>
  ({ x, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, playerId, isActive: true });

async function client(sensors: boolean): Promise<Internals> {
  const c = new ColyseusGameClient() as unknown as Internals;
  c.predWorld = await PhysicsWorld.create();
  c.mirror.localPlayerId = 'me';
  c.mirror.sensors = sensors;
  c.mirror.explodingShips = new Set();
  c.mirror.ships.set('foe', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter', isActive: true, ownerPlayerId: 'foe' });
  c.mirror.ships.set('pal', { x: 50, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter', isActive: true, ownerPlayerId: 'pal' });
  c.spawnRemoteShipBodies({ states: { foe: st(0), pal: st(50, 'pal') } });
  return c;
}

const drop = (c: Internals, snap: { states: SnapshotMessage['states'] }): void =>
  dropUnsentShipBodies(snap as SnapshotMessage, c.mirror, c.predRemoteShipIds, c._unsentBodies, c._boundDropOutOfWorld);

describe('sensors B1 (client): a hidden ship leaves quietly', () => {
  it('left out of the snapshot: its body goes, its entry stays, nothing explodes; sent again: body back at the snapshot pose', async () => {
    const c = await client(true);
    expect(c.predWorld!.hasShip('foe')).toBe(true);
    drop(c, { states: { pal: st(50, 'pal') } });
    expect(c.predWorld!.hasShip('foe')).toBe(false);
    expect(c.predWorld!.hasShip('pal')).toBe(true);
    expect(c.mirror.ships.has('foe')).toBe(true); // the room-state row's: no despawn
    expect(c.mirror.explodingShips!.size).toBe(0); // no death
    // Stepping the world with the ship gone is fine (no stuck body).
    c.predWorld!.tick(1 / 60);
    const snap = { states: { foe: st(4000), pal: st(50, 'pal') } };
    c.spawnRemoteShipBodies(snap);
    drop(c, snap);
    expect(c.predWorld!.hasShip('foe')).toBe(true);
    expect(c.predWorld!.getShipState('foe')!.x).toBeCloseTo(4000, 0);
  });

  it('switch off: an absent ship keeps its body (unchanged behaviour)', async () => {
    const c = await client(false);
    drop(c, { states: {} });
    expect(c.predWorld!.hasShip('foe')).toBe(true);
    expect(c.predWorld!.hasShip('pal')).toBe(true);
  });

  it('a hidden parked hull leaves through the quiet drop path; sent again it comes back with its kind', () => {
    const mirror = { ships: new Map<string, ShipRenderState>(), localPlayerId: 'me', explodingShips: new Set<string>() } as unknown as RenderMirror;
    const dropped: string[] = [];
    const ctx: ShipRouterCtx = {
      mirror, hullSeenScratch: new Set(), hullEvictScratch: [],
      dropShip: (k) => { dropped.push(k); mirror.ships.delete(k); },
      hullKindOf: (sid) => roomHullKind({ ships: new Map([['hull-foe', { kind: 'gunship' }]]) }, sid),
    };
    const hull = { x: 7, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, playerId: 'foe', isActive: false };
    routeSnapshotShipStates({ states: { 'hull-foe': { ...hull } } } as unknown as SnapshotMessage, ctx);
    expect(mirror.ships.get('hull-foe')!.kind).toBe('gunship');
    routeSnapshotShipStates({ states: {} } as unknown as SnapshotMessage, ctx);
    expect(dropped).toEqual(['hull-foe']);
    expect(mirror.explodingShips!.size).toBe(0);
    routeSnapshotShipStates({ states: { 'hull-foe': { ...hull, x: 900 } } } as unknown as SnapshotMessage, ctx);
    const back = mirror.ships.get('hull-foe')!;
    expect(back.kind).toBe('gunship');
    expect(back.x).toBe(900);
  });

  it('roomHullKind: undefined without a row or a kind', () => {
    expect(roomHullKind(undefined, 'x')).toBeUndefined();
    expect(roomHullKind({ ships: new Map([['x', {}]]) }, 'x')).toBeUndefined();
    expect(roomHullKind({ ships: new Map([['x', { kind: 'fighter' }]]) }, 'x')).toBe('fighter');
  });
});
