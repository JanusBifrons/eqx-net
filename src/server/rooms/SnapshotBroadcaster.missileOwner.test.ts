/**
 * Shots from the dark A (docs/architecture/sensors.md): a missile's owner
 * goes on the wire in the same form as a bolt's (`wireOwnerId`). A drone's
 * raw id (`swarm-drone-12`) or a structure's (`pstruct-3`) means nothing to
 * the client, whose fog then could not tell whose missile it was; the swarm
 * wire id `swarm-<eid>` it can. Pilots pass through unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Client, ClientArray } from 'colyseus';
import type { Logger } from 'pino';
import type { MapSchema } from '@colyseus/schema';
import { SnapshotBroadcaster, type SnapshotBroadcasterDeps } from './SnapshotBroadcaster.js';
import type { ShipPhysicsState } from '../../core/physics/World.js';
import type { ShipState } from './schema/SectorState.js';
import type { SnapshotMessage } from '../../shared-types/messages.js';
import { CELL_SIZE, SpatialGrid } from '../interest/SpatialGrid.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

const VIEWER = 'viewer';
const VSID = `s-${VIEWER}`;
const REGISTRY: Record<string, { id: string; entityId: number; kind: number }> = {
  'swarm-drone-12': { id: 'swarm-drone-12', entityId: 42, kind: 1 },
  'pstruct-3': { id: 'pstruct-3', entityId: 77, kind: 2 },
};

function missile(id: number, ownerId: string): unknown {
  return {
    id, x: 100, y: 100, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId, weaponId: 'heat-seeker',
    weaponDef: { lifetimeTicks: 100 }, ticksRemaining: 50, hp: 1, lockedTargetId: null,
  };
}

function missileOwners(owners: string[]): string[] {
  const viewer: ShipState = {
    alive: true, isActive: true, shipInstanceId: `inst-${VIEWER}`, playerId: VIEWER, kind: 'fighter',
    level: 1, mounts: [], warp: 0, poseEpoch: 0, shield: 1,
  } as unknown as ShipState;
  const stubLogger = {
    debug: () => {}, info: () => {}, warn: () => {}, error: () => {},
    fatal: () => {}, trace: () => {}, silent: () => {}, child: () => stubLogger,
  } as unknown as Logger;
  const sent: string[][] = [];
  const pose: ShipPhysicsState = { x: 100, y: 100, vx: 0, vy: 0, angle: 0, angvel: 0 };
  const live = owners.map((o, i) => missile(i + 1, o));
  const deps = {
    serverTick: () => 100,
    sabU32: new Uint32Array(1024),
    clients: [{ sessionId: VSID, socket: { bufferedAmount: 0 }, send: vi.fn(), leave: vi.fn() }] as unknown as ClientArray<Client>,
    sessionToPlayer: new Map([[VSID, VIEWER]]),
    playerToSlot: new Map([[VIEWER, 0]]),
    getActiveShip: (pid: string) => (pid === VIEWER ? viewer : undefined),
    shipPoseCache: new Map([[VIEWER, pose]]),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    shipsMap: new Map([[`inst-${VIEWER}`, viewer]]) as unknown as MapSchema<ShipState>,
    liveProjectiles: new Map(),
    boostingPlayers: new Set(),
    thrustingPlayers: new Set(),
    swarmRegistry: { get: (id: string) => REGISTRY[id], getByEntityId: () => null, forEachRecord: () => {} },
    swarmHealth: new Map(),
    isDroneHostileTo: () => false,
    playerMountAngles: new Map(),
    droneMountAngles: new Map(),
    missileSim: { live: () => live },
    logger: stubLogger,
    serverLogEvent: () => {},
    sendSnapshot: (_c: Client, snap: SnapshotMessage) => { sent.push((snap.missiles ?? []).map((m) => m.ownerId)); },
  } as unknown as SnapshotBroadcasterDeps;
  const b = new SnapshotBroadcaster(deps);
  const reach = SpatialGrid.viewerReachFor(getShipKind('fighter').radius);
  b.interestWindows.note(VSID, Math.floor(pose.x / CELL_SIZE), Math.floor(pose.y / CELL_SIZE), reach);
  for (let i = 0; i < 6; i++) b.broadcast(false);
  expect(sent.length).toBeGreaterThan(0);
  return sent[sent.length - 1]!;
}

describe('shots from the dark A: missile owners on the wire', () => {
  it('a drone\'s missile goes as swarm-<eid>, a structure\'s too; a pilot\'s is unchanged', () => {
    expect(missileOwners(['swarm-drone-12', 'pstruct-3', 'pilot-1'])).toEqual(['swarm-42', 'swarm-77', 'pilot-1']);
  });
});
