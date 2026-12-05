/**
 * Sensors B2.5: a remembered structure the server hides (no swarm record, no
 * row) keeps a prediction body at its remembered pose; a never-seen one has
 * none; seen again, the same body moves to the live pose (never two); switch
 * off, nothing changes. Guide: docs/architecture/sensors.md "B2.5 prediction
 * for hidden structures + netgate".
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import { PhysicsWorld } from '@core/physics/World';
import { BLUEPRINT_COLLISION_GROUPS } from '@core/physics/collisionGroups';
import { SensorContactTable } from '@shared-types/sensors/sensorWire';
import { ClientEntityFactory } from '../entity/ClientEntityFactory.js';
import type { ClientSpawnCtx } from '../entity/IClientEntityLeaf.js';
import type { PredictionStepCtx } from './predictionStepCtx.js';
import { syncSwarmIntoPredWorld } from './predWorldSync.js';
import { rememberedBodyStats } from './rememberedStructureBodies.js';

const KIND = 'reactor';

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

/** One remembered entry: [id, kind, x, y, angle, radius, built, buildPct, hpPct, seenStamp]. */
const memo = (id: number, x: number, y: number, built = 1): Array<number | string> => [id, KIND, x, y, 0.5, 647, built, 1, 1, 2];

function swarmEntry(x: number, y: number): SwarmRenderState {
  return {
    x, y, vx: 0, vy: 0, angle: 0.5, angvel: 0, prevX: x, prevY: y, prevAngle: 0.5, prevArrivalMs: 0, latestArrivalMs: 0,
    poseRing: [], ringHead: 0, radius: 647, kind: 2, shipKind: KIND, sleeping: true, lastUpdateTick: 0,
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

describe('sensors B2.5: prediction bodies for remembered structures', () => {
  it('one body per remembered structure, at its remembered pose; none for a never-seen one', () => {
    const f = fakeWorld();
    const { c, table } = harness(f.w);
    // The server knows four enemy structures; the side remembers three of
    // them (11 is far outside the streaming radius) and never saw id 13.
    table.adoptMemory([5, ...memo(10, 0, 900), ...memo(12, -1200, 0), ...memo(11, 90_000, 0)]);
    for (let i = 0; i < 4; i++) syncSwarmIntoPredWorld(c);
    expect([...f.bodies.keys()].sort()).toEqual(['swarm-10', 'swarm-12']);
    expect(f.n.spawns).toBe(2); // never re-spawned per sync
    expect(f.bodies.get('swarm-10')).toMatchObject({ x: 0, y: 900, angle: 0.5 });
    expect(f.bodies.has('swarm-13')).toBe(false);
    expect(c.predSwarmKeys.has('swarm-10')).toBe(true);
    expect(c.clientSpawnCtx.rememberedFacts).toBeUndefined();
  });

  it('seen again: the swarm record takes the same body to the live pose, never a second', () => {
    const f = fakeWorld();
    const { c, mirror, table } = harness(f.w);
    table.adoptMemory([5, ...memo(10, 0, 900)]);
    syncSwarmIntoPredWorld(c);
    expect(f.n.spawns).toBe(1);
    const live = rememberedBodyStats().live;
    mirror.swarm!.set(10, swarmEntry(40, 950)); // revealed: the record arrives (memo refreshed a beat later)
    syncSwarmIntoPredWorld(c);
    syncSwarmIntoPredWorld(c);
    expect(f.bodies.size).toBe(1);
    expect(f.n.spawns).toBe(1);
    expect(f.n.despawns).toBe(0);
    expect(f.bodies.get('swarm-10')).toMatchObject({ x: 40, y: 950 });
    expect(rememberedBodyStats().live - live).toBe(2); // the remembered pass left it to the swarm pass
  });

  it('forgotten (death learned, captured): the body is swept', () => {
    const f = fakeWorld();
    const { c, table } = harness(f.w);
    table.adoptMemory([5, ...memo(10, 0, 900), ...memo(12, -1200, 0)]);
    syncSwarmIntoPredWorld(c);
    table.adoptMemory([6, ...memo(12, -1200, 0)]);
    syncSwarmIntoPredWorld(c);
    expect([...f.bodies.keys()]).toEqual(['swarm-12']);
    expect(c.predSwarmKeys.has('swarm-10')).toBe(false);
  });

  it('a remembered blueprint (not built) is a ghost body, a built one solid', () => {
    const f = fakeWorld();
    const { c, table } = harness(f.w);
    table.adoptMemory([5, ...memo(10, 0, 900, 0), ...memo(12, -1200, 0, 1)]);
    syncSwarmIntoPredWorld(c);
    expect(f.bodies.get('swarm-10')!.groups).toBe(BLUEPRINT_COLLISION_GROUPS);
    expect(f.bodies.get('swarm-12')!.groups).toBeUndefined();
  });

  it('switch off (or no server list): no body from memory, the swarm path as before', () => {
    for (const [sensors, adopt] of [[false, true], [true, false]] as const) {
      const f = fakeWorld();
      const { c, mirror, table } = harness(f.w, sensors);
      if (adopt) table.adoptMemory([5, ...memo(10, 0, 900)]);
      else Object.assign(table.memory.take(10), { kind: KIND, x: 0, y: 900, radius: 647, built: true }); // no list: an S8-derived memo only
      mirror.swarm!.set(12, swarmEntry(-1200, 0));
      syncSwarmIntoPredWorld(c);
      expect([...f.bodies.keys()]).toEqual(['swarm-12']);
    }
  });
});

describe('sensors B2.5: ramming a remembered, hidden structure is predicted', () => {
  let live: PhysicsWorld;
  let remembered: PhysicsWorld;
  let unseen: PhysicsWorld;
  beforeAll(async () => {
    live = await PhysicsWorld.create();
    remembered = await PhysicsWorld.create();
    unseen = await PhysicsWorld.create();
  });

  it('the body from memory stops the ship exactly as the live one; with none it flies through', () => {
    // `live`: the structure's swarm record (the pre-B2.4 path, the server's
    // twin). `remembered`: no record, only the B2.3 list. `unseen`: neither.
    const y = 1200;
    const a = harness(live);
    a.mirror.swarm!.set(10, { ...swarmEntry(0, y), angle: 0 } as SwarmRenderState);
    syncSwarmIntoPredWorld(a.c);
    const b = harness(remembered);
    b.table.adoptMemory([5, 10, KIND, 0, y, 0, 647, 1, 1, 1, 2]);
    syncSwarmIntoPredWorld(b.c);
    const u = harness(unseen);
    syncSwarmIntoPredWorld(u.c);
    expect(live.hasShip('swarm-10') && remembered.hasShip('swarm-10')).toBe(true);
    expect(unseen.hasShip('swarm-10')).toBe(false);

    for (const w of [live, remembered, unseen]) w.spawnShip('me', 0, 0);
    let drift = 0;
    let unseenDrift = 0;
    for (let i = 0; i < 300; i++) {
      for (const w of [live, remembered, unseen]) {
        w.applyInput('me', { thrust: true, turnLeft: false, turnRight: false });
        w.tick(1 / 60);
      }
      const s = live.getShipState('me')!;
      const r = remembered.getShipState('me')!;
      const n = unseen.getShipState('me')!;
      drift = Math.max(drift, Math.hypot(s.x - r.x, s.y - r.y));
      unseenDrift = Math.max(unseenDrift, Math.hypot(s.x - n.x, s.y - n.y));
    }
    // The live ship really hit (it never got past the structure's middle).
    expect(live.getShipState('me')!.y).toBeLessThan(y);
    expect(drift, 'remembered body = live body: no correction').toBeLessThan(0.05);
    expect(unseenDrift, 'never seen: no body, the ship mispredicts (accepted)').toBeGreaterThan(50);
  });
});
