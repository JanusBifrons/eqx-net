/**
 * Sensors B1c (client): in a sensors room a ship's room-state row leaves this
 * client's view when its side may no longer see the ship. That is NOT a death
 * and NOT a leave: no explosion, no hostility purge, no stuck prediction body;
 * the entry goes quietly and comes back at the snapshot pose (never at the
 * origin from a pose-less row). Switch off: unchanged (the row makes the
 * entry, a row gone is a leave). Guide: docs/architecture/sensors.md "B1c
 * ship rows per side".
 */
import { describe, expect, it, vi } from 'vitest';
import { ColyseusGameClient } from '../net/ColyseusClient.js';
import { PhysicsWorld } from '../../core/physics/World.js';
import type { RenderMirror, ShipRenderState } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '@shared-types/messages';

type Row = Record<string, unknown>;
interface Internals {
  syncMirror(state: unknown): void;
  handleSnapshotShips(snap: SnapshotMessage): void;
  spawnRemoteShipBodies(snap: unknown): void;
  _routeSnapshotShipStatesCtx: unknown;
  predWorld: PhysicsWorld | null;
  room: { state: unknown } | null;
  _aiController: { purgeHostility(id: string): void };
  mirror: RenderMirror & { ships: Map<string, ShipRenderState>; localPlayerId: string | null };
}

const row = (playerId: string, sid: string, isActive = true): Row =>
  ({ playerId, shipInstanceId: sid, isActive, alive: true, kind: 'gunship', displayName: playerId });
const st = (x: number, playerId: string, isActive = true): SnapshotMessage['states'][string] =>
  ({ x, y: 500, vx: 0, vy: 0, angle: 0, angvel: 0, playerId, isActive });

async function client(sensors: boolean) {
  const c = new ColyseusGameClient() as unknown as Internals;
  c.predWorld = await PhysicsWorld.create();
  c.mirror.localPlayerId = 'me';
  c.mirror.sensors = sensors;
  c.mirror.explodingShips = new Set();
  const ships = new Map<string, Row>();
  const state = { ships };
  c.room = { state };
  const purge = vi.spyOn(c._aiController, 'purgeHostility');
  /** One snapshot through the real router + body spawn (the snapshot handler's first steps). */
  const snapshot = async (states: SnapshotMessage['states']): Promise<void> => {
    const { routeSnapshotShipStates } = await import('../net/snapshotShipRouter.js');
    const snap = { states: { ...states } } as SnapshotMessage;
    routeSnapshotShipStates(snap, c._routeSnapshotShipStatesCtx as never);
    c.spawnRemoteShipBodies(snap);
  };
  return { c, ships, state, purge, snapshot };
}

describe('sensors B1c (client): a ship row leaving the view is not a death or a leave', () => {
  it('pilot: made from the snapshot pose, never the pose-less row; hidden → gone quietly; back → at its pose', async () => {
    const { c, ships, state, purge, snapshot } = await client(true);
    ships.set('S-foe', row('foe', 'S-foe'));
    c.syncMirror(state); // the row arrives first: no entry at the origin
    expect(c.mirror.ships.has('foe')).toBe(false);
    await snapshot({ 'S-foe': st(4000, 'foe') });
    const e = c.mirror.ships.get('foe')!;
    expect([e.x, e.kind, e.isActive, e.shipInstanceId]).toEqual([4000, 'gunship', true, 'S-foe']);
    expect(c.predWorld!.hasShip('foe')).toBe(true);
    c.syncMirror(state); // identity pass keeps the snapshot pose
    expect(c.mirror.ships.get('foe')!.x).toBe(4000);
    expect(c.mirror.ships.get('foe')!.displayName).toBe('foe');

    // Hidden: the row leaves this client's view (the same delete a death or leave makes).
    ships.delete('S-foe');
    c.syncMirror(state);
    expect(c.mirror.ships.has('foe')).toBe(false);
    expect(c.predWorld!.hasShip('foe')).toBe(false); // no body left to collide with
    expect(c.mirror.explodingShips!.size).toBe(0); // no death
    expect(purge).not.toHaveBeenCalled(); // no leave
    c.predWorld!.tick(1 / 60); // no crash stepping without it

    // Seen again: the snapshot first, then the row (the other order).
    await snapshot({ 'S-foe': st(-2500, 'foe') });
    expect(c.mirror.ships.has('foe')).toBe(false); // its row is not here yet: wait
    ships.set('S-foe', row('foe', 'S-foe'));
    c.syncMirror(state);
    expect(c.mirror.ships.has('foe')).toBe(false);
    await snapshot({ 'S-foe': st(-2500, 'foe') });
    expect(c.mirror.ships.get('foe')!.x).toBe(-2500);
    expect(c.predWorld!.getShipState('foe')!.x).toBeCloseTo(-2500, 0);
  });

  it('parked hull: never made from its row alone; made by the router with its kind; hidden → dropped quietly', async () => {
    const { c, ships, state, purge, snapshot } = await client(true);
    ships.set('H1', row('foe', 'H1', false));
    c.syncMirror(state);
    expect(c.mirror.ships.has('H1')).toBe(false);
    await snapshot({ H1: st(700, 'foe', false) });
    expect(c.mirror.ships.get('H1')!.kind).toBe('gunship');
    expect(c.mirror.ships.get('H1')!.x).toBe(700);
    ships.delete('H1');
    c.syncMirror(state);
    await snapshot({});
    expect(c.mirror.ships.has('H1')).toBe(false);
    expect(c.mirror.explodingShips!.size).toBe(0);
    expect(purge).not.toHaveBeenCalled();
  });

  it('a hull sent before its row is not made kindless: it waits for the row', async () => {
    const { c, ships, snapshot } = await client(true);
    await snapshot({ H2: st(10, 'foe', false) });
    expect(c.mirror.ships.has('H2')).toBe(false);
    ships.set('H2', row('foe', 'H2', false));
    await snapshot({ H2: st(10, 'foe', false) });
    expect(c.mirror.ships.get('H2')!.kind).toBe('gunship');
  });

  it('switch off: unchanged (the row makes the entry; a row gone is a leave: hostility purged)', async () => {
    const { c, ships, state, purge } = await client(false);
    ships.set('S-foe', row('foe', 'S-foe'));
    c.syncMirror(state);
    expect(c.mirror.ships.has('foe')).toBe(true);
    ships.delete('S-foe');
    c.syncMirror(state);
    expect(c.mirror.ships.has('foe')).toBe(false);
    expect(purge).toHaveBeenCalledWith('foe');
  });
});
