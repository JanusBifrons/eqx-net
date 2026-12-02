/**
 * PDC redo, hits must be visible: the missile snapshot `hp` field. Two-sided
 * contract (#15): the SERVER writer (`MissileSimulation` → `SnapshotBroadcaster`
 * missiles slice) must carry a missile's hp, and the CLIENT reader
 * (`applyMissileSnapshot`) must turn a drop into a PDC hit spark. Fails when
 * either side drops `hp`. Real MissileSimulation, real broadcaster, real
 * client mirror.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client, ClientArray } from 'colyseus';
import type { Logger } from 'pino';
import type { MapSchema } from '@colyseus/schema';
import { Bus } from '../../src/core/events/Bus';
import { getWeapon, type MissileWeaponDef } from '../../src/core/combat/WeaponCatalogue';
import { MissileSimulation } from '../../src/server/rooms/MissileSimulation';
import { SnapshotBroadcaster, type SnapshotBroadcasterDeps } from '../../src/server/rooms/SnapshotBroadcaster';
import type { ShipState } from '../../src/server/rooms/schema/SectorState';
import type { SnapshotMessage } from '../../src/shared-types/messages';
import type { RenderMirror } from '../../src/core/contracts/IRenderer';
import { applyMissileSnapshot, clearMissileDetonations, resetMissileDisplayDelay } from '../../src/client/combat/MissileMirror';
import { resetSwarmDisplayDelay, resetSwarmTickClock } from '../../src/client/net/swarmInterpolation';

const CRUISE = getWeapon('cruise-missile') as MissileWeaponDef;
let tick = 100;

function makeSim(): MissileSimulation {
  return new MissileSimulation({
    sabF32: new Float32Array(1024), serverTick: () => tick, playerToSlot: [],
    getActiveShip: () => undefined, shipPoseCache: new Map(), lingeringSlots: new Map(), lingeringPoseCache: new Map(),
    swarmRegistry: { get: () => null, all: function* () { /* none */ } },
    applyDamage: () => {}, broadcastFired: () => {}, broadcastDetonated: () => {}, bus: new Bus(),
  } as unknown as ConstructorParameters<typeof MissileSimulation>[0]);
}

/** A broadcaster with one viewer at the origin; every sent snapshot's
 *  missiles slice is copied into `out` (the slice is reused scratch). */
function makeBroadcaster(sim: MissileSimulation, out: NonNullable<SnapshotMessage['missiles']>[]): SnapshotBroadcaster {
  const pid = 'viewer';
  const ships = new Map<string, ShipState>([[pid, {
    alive: true, isActive: true, shipInstanceId: `inst-${pid}`, playerId: pid, kind: 'fighter',
    level: 1, mounts: [], warp: 0, poseEpoch: 0, shield: 1,
  } as unknown as ShipState]]);
  const stubLogger = {
    debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, fatal: () => {}, trace: () => {}, silent: () => {},
    child: () => stubLogger,
  } as unknown as Logger;
  const deps = {
    serverTick: () => tick,
    sabU32: new Uint32Array(1024),
    clients: [{ sessionId: 's', socket: { bufferedAmount: 0 }, send: vi.fn(), leave: vi.fn() }] as unknown as ClientArray<Client>,
    sessionToPlayer: new Map([['s', pid]]),
    playerToSlot: new Map([[pid, 0]]),
    getActiveShip: (id: string) => ships.get(id),
    shipPoseCache: new Map([[pid, { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 }]]),
    lingeringSlots: new Map(), lingeringPoseCache: new Map(),
    shipsMap: ships as unknown as MapSchema<ShipState>,
    liveProjectiles: new Map(), boostingPlayers: new Set(), thrustingPlayers: new Set(),
    swarmRegistry: { getByEntityId: () => null, get: () => null },
    swarmHealth: new Map(), isDroneHostileTo: () => false, playerMountAngles: new Map(), droneMountAngles: new Map(),
    missileSim: sim,
    logger: stubLogger,
    serverLogEvent: () => {},
    sendSnapshot: (_c: Client, snap: SnapshotMessage) => {
      if (snap.missiles && snap.missiles.length > 0) out.push(snap.missiles.map((m) => ({ ...m })));
    },
  } as unknown as SnapshotBroadcasterDeps;
  return new SnapshotBroadcaster(deps);
}

/** Broadcast until a snapshot with missiles goes out; return its slice. */
function nextSlice(b: SnapshotBroadcaster, out: NonNullable<SnapshotMessage['missiles']>[]): NonNullable<SnapshotMessage['missiles']> {
  const n = out.length;
  for (let i = 0; i < 60 && out.length === n; i++) { tick++; b.broadcast(false); }
  expect(out.length, 'a snapshot with the missile went out').toBeGreaterThan(n);
  return out[out.length - 1]!;
}

afterEach(() => { resetMissileDisplayDelay(); resetSwarmTickClock(); resetSwarmDisplayDelay(); });

describe('missile hp: server snapshot -> client hit spark (#15)', () => {
  it('a non-lethal PDC hit on a cruise missile reaches the client as one spark', () => {
    expect(CRUISE.interceptHp).toBe(3);
    const sim = makeSim();
    const id = sim.spawn('shooter', 50, 0, 1, 0, CRUISE, () => false)!;
    expect(id).not.toBeNull();
    const out: NonNullable<SnapshotMessage['missiles']>[] = [];
    const b = makeBroadcaster(sim, out);
    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null, pendingMissileExplosions: [] };

    const before = nextSlice(b, out);
    expect(before[0]!.hp).toBe(3); // server side writes hp
    applyMissileSnapshot(before, mirror, tick, 1_000);
    expect(mirror.pendingMissileExplosions).toHaveLength(0);

    expect(sim.damageMissile(id, 1)).toBe(false); // one PDC round: hit, not killed
    const after = nextSlice(b, out);
    expect(after[0]!.hp).toBe(2);
    applyMissileSnapshot(after, mirror, tick, 1_050);
    expect(mirror.pendingMissileExplosions).toHaveLength(1);
    expect(mirror.pendingMissileExplosions![0]!.hit).toBe(true);
    expect(mirror.pendingMissileExplosions![0]!.x).toBeCloseTo(after[0]!.x, 6);
    clearMissileDetonations(mirror);
  });
});
