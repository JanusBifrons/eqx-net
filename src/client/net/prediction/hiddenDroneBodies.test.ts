/**
 * Sensors B1: no prediction body for an NPC ship (swarm drone) this side
 * cannot see (fog HIDDEN: GONE on the side's picture, so the server stopped
 * sending it), at once rather than on the next full swarm packet; a SEEN or
 * FADING one keeps it (an unseen capital too has none, S9); switch off unchanged. No crash, no
 * stuck body. Guide: docs/architecture/sensors.md "B1 ships per side".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { ClientEntityFactory } from '../entity/ClientEntityFactory.js';
import type { ClientSpawnCtx } from '../entity/IClientEntityLeaf.js';
import type { PredictionStepCtx } from './predictionStepCtx.js';
import { syncSwarmIntoPredWorld } from './predWorldSync.js';

interface Body { x: number; y: number; angle: number; groups: number | undefined }

/** A recording predWorld: bodies by key, with spawn / despawn counts. */
function fakeWorld() {
  const bodies = new Map<string, Body>();
  const n = { spawns: 0, despawns: 0 };
  const w = {
    hasShip: (k: string) => bodies.has(k),
    spawnObstacle: (k: string, x: number, y: number, _r: number, _m: number, _v: unknown, _a: number, groups?: number) => {
      bodies.set(k, { x, y, angle: 0, groups }); n.spawns++;
    },
    despawnShip: (k: string) => { if (bodies.delete(k)) n.despawns++; },
    setShipState: (k: string, s: { x: number; y: number; angle: number }) => {
      const b = bodies.get(k); if (b) { b.x = s.x; b.y = s.y; b.angle = s.angle; }
    },
    lockBody: () => undefined, attachRig: () => undefined, setCollisionGroups: () => undefined,
    setHullExposed: () => undefined, setAngularDamping: () => undefined, setSleepSettle: () => undefined,
  };
  return { w, bodies, n };
}

function droneEntry(x: number, shipKind = 'fighter'): SwarmRenderState {
  return {
    x, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, prevX: x, prevY: 0, prevAngle: 0, prevArrivalMs: 0, latestArrivalMs: 0,
    poseRing: [], ringHead: 0, radius: 20, kind: 1, shipKind, sleeping: false, lastUpdateTick: 0,
  } as unknown as SwarmRenderState;
}

/** A PredictionStepCtx with just what the swarm sync reads. */
function harness(world: unknown, sensors = true) {
  const table = new SensorContactTable(() => 0);
  const mirror = {
    localPlayerId: 'me', sensors, sensorContacts: table,
    ships: new Map([['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }]]),
    swarm: new Map<number, SwarmRenderState>(),
    structures: new Map<number, unknown>(),
  } as unknown as RenderMirror;
  const spawnCtx = {
    predWorld: world, aiController: { register: () => undefined, unregister: () => undefined },
    entityId: 0, key: '', entry: undefined, registeredAiId: null,
  } as unknown as ClientSpawnCtx;
  const c = {
    mirror, predWorld: world,
    swarmSyncSeenScratch: new Set<string>(), swarmBodyKeyCache: new Map<number, string>(),
    clientSpawnCtx: spawnCtx, entityFactory: new ClientEntityFactory(), wrecks: { has: () => false },
    aiRegisteredIds: new Set<number>(), aiController: { unregister: () => undefined },
    predSwarmKeys: new Set<string>(), movingSwarmKeys: new Set<string>(),
    swarmAnchorScratch: { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 },
  } as unknown as PredictionStepCtx;
  return { c, mirror, table };
}

describe('sensors B1: drone prediction bodies follow what the side can see', () => {
  it('GONE: no body (swept); SEEN or FADING: body; an unseen capital none (S9); seen again: body back', () => {
    const f = fakeWorld();
    const { c, mirror, table } = harness(f.w);
    mirror.swarm!.set(1, droneEntry(100));
    mirror.swarm!.set(2, droneEntry(200));
    mirror.swarm!.set(3, droneEntry(300, 'battleship'));
    table.apply([1, 0, 2, 5]); // 1 SEEN, 2 FADING; 3 (a capital) not listed (GONE)
    syncSwarmIntoPredWorld(c);
    expect([...f.bodies.keys()].sort()).toEqual(['swarm-1', 'swarm-2']);
    table.apply([2, 5]); // 1 now GONE
    syncSwarmIntoPredWorld(c);
    expect(f.bodies.has('swarm-1')).toBe(false);
    expect(f.n.despawns).toBe(1);
    syncSwarmIntoPredWorld(c); // steady: nothing stuck, no re-spawn
    expect(f.bodies.has('swarm-1')).toBe(false);
    table.apply([1, 0, 2, 5]);
    syncSwarmIntoPredWorld(c);
    expect(f.bodies.has('swarm-1')).toBe(true);
  });

  it('switch off: every drone keeps its body', () => {
    const f = fakeWorld();
    const { c, mirror } = harness(f.w, false);
    mirror.swarm!.set(1, droneEntry(100));
    syncSwarmIntoPredWorld(c);
    expect(f.bodies.has('swarm-1')).toBe(true);
  });
});
