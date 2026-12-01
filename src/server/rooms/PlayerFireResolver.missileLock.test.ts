import { describe, it, expect } from 'vitest';
import { PlayerFireResolver, type PlayerFireResolverDeps } from './PlayerFireResolver.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import type { ShipState } from './schema/SectorState.js';
import type { Client } from 'colyseus';

/**
 * Missiles follow the pilot's lock (lock-to-fire #19): a missile mount's
 * launch hands its group's LOCKED target (`missileLockTarget`, by the firing
 * mount's id) to `spawnServerMissile`, so MissileSimulation homes on it instead
 * of the nearest hostile. Hand-rolled mocks (PlayerFireResolver.damageMul.test.ts).
 */
function makeResolver(lockFor: ((pid: string, mountId: string) => string | null) | undefined) {
  const fighter = getShipKind('fighter');
  const mounts = fighter.mounts.map((m) => ({ ...m, weaponId: 'heat-seeker' as const }));
  const ship = { kind: 'fighter', alive: true, energy: 1000, statAlloc: {}, mounts: [] } as unknown as ShipState;
  const spawned: Array<{ owner: string; lock: string | null | undefined }> = [];
  const asked: Array<[string, string]> = [];
  const deps: PlayerFireResolverDeps = {
    sabF32: new Float32Array(0),
    serverTick: () => 100,
    sessionToPlayer: new Map([['sess', 'p1']]),
    getActiveShip: (pid) => (pid === 'p1' ? ship : undefined),
    lastFireClientTick: new Map(),
    snapshotRing: { getPoseAt: () => ({ x: 0, y: 0, vx: 0, vy: 0, angle: 0 }) },
    shipPoseCache: new Map([['p1', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 } as never]]),
    playerToSlot: new Map<string, number>(),
    lingeringSlots: new Map(),
    lingeringPoseCache: new Map(),
    swarmRegistry: { get: () => null, all: () => [] },
    playerMountAngles: new Map(),
    resolveSlotMounts: (kind: ShipKind) => kind.mounts,
    resolveInstanceMounts: () => mounts,
    resolveInstanceFireMounts: () => mounts,
    mountWorldOrigin: (x, y) => ({ x, y }),
    playerHitscanDist: () => null,
    spawnServerProjectile: () => {},
    spawnServerMissile: (owner, _x, _y, _dx, _dy, _def, lock) => { spawned.push({ owner, lock }); return 1; },
    applyDamage: () => {},
    broadcast: () => {},
    serverLogEvent: () => {},
    logger: { warn: () => {}, info: () => {} } as never,
    ...(lockFor ? { missileLockTarget: (pid: string, mountId: string) => { asked.push([pid, mountId]); return lockFor(pid, mountId); } } : {}),
  };
  const resolver = new PlayerFireResolver(deps);
  const client = { sessionId: 'sess', send: () => {} } as unknown as Client;
  const fire = () => resolver.resolve(client, { type: 'fire', tick: 100, clientShotId: 's1', weapon: 'heat-seeker', dirAngle: 0 });
  return { fire, spawned, asked, mounts };
}

describe('PlayerFireResolver — a missile launches on its group lock', () => {
  it('passes the firing mount\'s locked target to the missile spawn', () => {
    const { fire, spawned, asked, mounts } = makeResolver(() => 'swarm-locked');
    fire();
    expect(spawned.length).toBeGreaterThan(0);
    for (const s of spawned) expect(s).toEqual({ owner: 'p1', lock: 'swarm-locked' });
    expect(asked[0]).toEqual(['p1', mounts[0]!.id]);
  });

  it('no lock source ⇒ null (the nearest-hostile pick)', () => {
    const { fire, spawned } = makeResolver(undefined);
    fire();
    expect(spawned.length).toBeGreaterThan(0);
    for (const s of spawned) expect(s.lock).toBeNull();
  });
});
