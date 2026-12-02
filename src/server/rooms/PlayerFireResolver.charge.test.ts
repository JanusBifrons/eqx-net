import { describe, it, expect } from 'vitest';
import { PlayerFireResolver, type PlayerFireResolverDeps } from './PlayerFireResolver.js';
import { MountCharges } from './WeaponMountTicker.js';
import { getShipKind, type ShipKind } from '../../shared-types/shipKinds.js';
import { resolveSlotMounts } from '../../shared-types/shipKinds/slots.js';
import { getWeapon } from '../../core/combat/WeaponCatalogue.js';
import { NOT_CHARGING } from '../../core/combat/mountCharge.js';
import type { ShipState } from './schema/SectorState.js';
import type { Client } from 'colyseus';
import { FIRE_HOLD_REASONS } from '../../shared-types/fireHold.js';

/**
 * Smoke-test bug (rail-charge-pilots): a rail battleship flown by a player,
 * or by a fleet AI pilot, fired its railgun the moment it bore: no 6 s
 * charge. Owner rules: one tap starts the charge; when full it fires by
 * itself as soon as the mount bears on the locked target; letting go or
 * losing bearing never cancels it; energy and reload are spent at the shot.
 */
const KIND = 'battleship-rail';
const CHARGE = getWeapon(getShipKind(KIND).mounts!.find((m) => m.id === 'main-1')!.weaponId).chargeTicks ?? 0;

function harness(): {
  fire: (tick: number, shot: string) => void;
  hull: (tick: number) => boolean;
  release: (tick: number) => void;
  bearing: Set<string>;
  fired: string[];
  ship: ShipState;
  charges: MountCharges;
  resolver: PlayerFireResolver;
} {
  const kind = getShipKind(KIND);
  const ship = { kind: KIND, alive: true, energy: 10_000, statAlloc: {}, mounts: [] } as unknown as ShipState;
  const fired: string[] = [];
  const bearing = new Set<string>();
  const charges = new MountCharges();
  let now = 100;
  const pose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 } as never;
  const deps: PlayerFireResolverDeps = {
    sabF32: new Float32Array(0),
    serverTick: () => now,
    sessionToPlayer: new Map([['sess', 'p1']]),
    getActiveShip: (pid) => (pid === 'p1' ? ship : undefined),
    lingeringShip: (sid) => (sid === 'hull1' ? ship : undefined),
    lastFireClientTick: new Map(),
    fireAllowed: () => true,
    mountFireHold: (_p, mountId) => (bearing.has(mountId) ? 0 : 4),
    mountCharges: charges,
    snapshotRing: { getPoseAt: () => ({ x: 0, y: 0, vx: 0, vy: 0, angle: 0 }) },
    shipPoseCache: new Map([['p1', pose]]),
    playerToSlot: new Map<string, number>(),
    lingeringSlots: new Map([['hull1', 0]]),
    lingeringPoseCache: new Map([['hull1', pose]]),
    swarmRegistry: { get: () => null, all: () => [] },
    playerMountAngles: new Map(),
    resolveSlotMounts: (k: ShipKind, slotId?: string) => resolveSlotMounts(k, slotId),
    resolveInstanceMounts: () => kind.mounts ?? [],
    resolveInstanceFireMounts: (_s, slotId) => resolveSlotMounts(kind, slotId),
    mountWorldOrigin: (x, y) => ({ x, y }),
    playerHitscanDist: () => null,
    spawnServerProjectile: () => {},
    spawnServerMissile: () => null,
    applyDamage: () => {},
    broadcast: () => {},
    serverLogEvent: (tag, data) => { if (tag === 'fire_received') fired.push(String(data.mountId)); },
    logger: { warn: () => {}, info: () => {} } as never,
    malformed: { record: () => {} },
  };
  const resolver = new PlayerFireResolver(deps);
  const client = { sessionId: 'sess', send: () => {} } as unknown as Client;
  return {
    fire: (tick, shot) => {
      now = tick;
      resolver.resolve(client, { type: 'fire', tick, clientShotId: shot, weapon: 'hitscan', dirAngle: 0, slotId: 'main' });
    },
    hull: (tick) => { now = tick; return resolver.fireHull('hull1', ship, 'main'); },
    release: (tick) => { now = tick; resolver.releaseCharges(); },
    bearing, fired, ship, charges, resolver,
  };
}

const reason = (h: ReturnType<typeof harness>, id: string): string | undefined => {
  const e = h.resolver.fireHolds.of(id, 'main');
  return e === undefined ? undefined : FIRE_HOLD_REASONS[e.code];
};

describe('PlayerFireResolver — a pilot\'s railgun charges before it fires', () => {
  it('one tap: no slug for the charge, then exactly one, by itself', () => {
    expect(CHARGE).toBeGreaterThan(300);
    const h = harness();
    h.bearing.add('main-1');
    const energy = h.ship.energy;
    h.fire(100, 'tap');
    expect(h.fired).toEqual([]);
    expect(reason(h, 'p1')).toBe('charging');
    expect(h.ship.energy).toBe(energy); // energy is spent at the shot
    for (let t = 101; t < 100 + CHARGE; t++) h.release(t);
    expect(h.fired).toEqual([]);
    h.release(100 + CHARGE);
    expect(h.fired).toEqual(['main-1']);
    expect(h.ship.energy).toBeLessThan(energy);
    for (let t = 101 + CHARGE; t < 160 + CHARGE; t++) h.release(t);
    expect(h.fired).toEqual(['main-1']); // no second shot, no new charge
  });

  it('holding fire does not shorten the charge or fire twice', () => {
    const h = harness();
    h.bearing.add('main-1');
    for (let t = 100; t <= 120 + CHARGE; t++) { h.fire(t, `s${t}`); h.release(t); }
    expect(h.fired).toEqual(['main-1']);
  });

  it('a full charge waits for bearing, then fires the moment the gun bears', () => {
    const h = harness();
    h.bearing.add('main-1');
    h.fire(100, 'tap');
    h.bearing.delete('main-1'); // lost bearing mid-charge: no cancel
    for (let t = 101; t <= 200 + CHARGE; t++) h.release(t);
    expect(h.fired).toEqual([]);
    expect(h.charges.starts.get('p1')![0]).not.toBe(NOT_CHARGING);
    h.bearing.add('main-1');
    h.release(201 + CHARGE);
    expect(h.fired).toEqual(['main-1']);
    expect(h.charges.mask('p1')).toBe(0);
  });
});

describe('PlayerFireResolver — a fleet hull\'s railgun charges before it fires', () => {
  it('fireHull every tick: no slug for the charge, then exactly one', () => {
    const h = harness();
    h.bearing.add('main-1');
    let shots = 0;
    for (let t = 100; t < 100 + CHARGE; t++) { if (h.hull(t)) shots++; h.release(t); }
    expect(h.fired).toEqual([]);
    expect(shots).toBe(0);
    expect(reason(h, 'hull1')).toBe('charging');
    for (let t = 100 + CHARGE; t <= 160 + CHARGE; t++) { if (h.hull(t)) shots++; h.release(t); }
    expect(h.fired).toEqual(['main-1']);
    expect(shots).toBe(1);
  });
});

describe('MountCharges.moved — an AI takeover keeps the charge', () => {
  it('moves the start array to the new key', () => {
    const c = new MountCharges();
    c.startsFor('p1', 3)[0] = 50;
    c.moved('p1', 'hull1');
    expect(c.starts.has('p1')).toBe(false);
    expect(c.startTick('hull1')).toBe(50);
  });
});
