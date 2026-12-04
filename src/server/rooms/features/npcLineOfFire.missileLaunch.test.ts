/**
 * Missile storm (battle-missile-storm, 2026-12-03): AI missile frigates
 * launched cruise missiles into a sister frigate parked ahead of them. Drives
 * the REAL AiFireResolver through the REAL NpcLineOfFire and LineOfFireGate
 * (the room's wiring: `lineOfFireBlocked` -> `droneLineBlocked`), with a fake
 * room around them: a frigate at the origin, nose +y, its sister ahead, and
 * its target a parked (lingering) hull 50 km up the y axis, as the battle
 * room's fleet hulls are.
 *
 * Two holes let the launch through: the target line was never checked for a
 * lingering-hull target (its pose is in neither `shipPoseCache` nor the swarm
 * registry, so `droneLineBlocked` returned "clear"), and nothing checked the
 * stretch a missile flies down its rack heading before it can turn.
 */
import { describe, expect, it } from 'vitest';
import { AiFireResolver } from '../AiFireResolver.js';
import { NpcLineOfFire, type NpcLineOfFireHost } from './npcLineOfFire.js';
import { mountWorldOrigin } from '../mountGeometry.js';
import { rayHitsSphere } from '../../../core/combat/Weapons.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import { getWeapon, type MissileWeaponDef } from '../../../core/combat/WeaponCatalogue.js';
import { missileLaunchStretch } from '../../../core/combat/missileFlight.js';
import { SAB_TOTAL_BYTES, SLOT_X_OFF, SLOT_Y_OFF, SLOT_ANGLE_OFF, slotBase } from '../../../shared-types/sabLayout.js';
import type { ShipState } from '../schema/SectorState.js';

const FRIGATE = getShipKind('missile-frigate');
const RACKS = FRIGATE.mounts.filter((m) => m.weaponId === 'cruise-missile');
const TARGET_Y = 50_000;

interface Rec { id: string; slot: number; kind: number; shipKind: string; radius: number; entityId: number }

function rig(opts: { sister: { x: number; y: number } | null; targetId?: string }) {
  const sab = new Float32Array(new ArrayBuffer(SAB_TOTAL_BYTES));
  const put = (slot: number, x: number, y: number, a = 0) => {
    const b = slotBase(slot);
    sab[b + SLOT_X_OFF] = x; sab[b + SLOT_Y_OFF] = y; sab[b + SLOT_ANGLE_OFF] = a;
  };
  const recs: Rec[] = [{ id: 'f1', slot: 1, kind: 1, shipKind: 'missile-frigate', radius: FRIGATE.radius, entityId: 1 }];
  put(1, 0, 0);
  if (opts.sister) { recs.push({ id: 'f2', slot: 2, kind: 1, shipKind: 'missile-frigate', radius: FRIGATE.radius, entityId: 2 }); put(2, opts.sister.x, opts.sister.y); }
  // The target: a parked hull the pilot owns (a battle room `fleet` hull).
  put(3, 0, TARGET_Y);
  const bsShip = { alive: true, kind: 'battleship', playerId: 'p1', shipInstanceId: 'bs' } as unknown as ShipState;
  let version = 0;
  const registry = {
    get: (id: string) => recs.find((r) => r.id === id) ?? null,
    all: () => recs,
    get version() { return version; },
  };
  let tick = 1000;
  const host = {
    swarmRegistry: registry,
    structureRegistry: { get: () => undefined },
    relationCtx: {},
    npcSideParty: {},
    sabF32: () => sab,
    serverTick: () => tick,
    now: () => tick * 16,
    playerToSlot: () => new Map(),
    lingeringSlots: new Map([['bs', 3]]),
    shipPoseCache: new Map(),
    ships: () => ({ get: (sid: string) => (sid === 'bs' ? bsShip : undefined) }),
    getActiveShip: () => undefined,
    playerHitscanDist: () => null,
    swarmRayHit: (rec: Rec, fx: number, fy: number, dx: number, dy: number, max: number, cx: number, cy: number) =>
      rayHitsSphere(fx, fy, dx, dy, max, cx, cy, rec.radius),
    noteBlocked: () => {},
    lineHold: () => { throw new Error('unused'); },
    wingmen: () => { throw new Error('unused'); },
  } as unknown as NpcLineOfFireHost;
  const lof = new NpcLineOfFire(host);
  const lastFire = new Map<string, number>();
  let launched = 0;
  const resolver = new AiFireResolver({
    lineOfFireBlocked: (id, targetId, fx, fy, dx, dy, max) => lof.droneLineBlocked(id, targetId, fx, fy, dx, dy, max),
    lastFireClientTick: lastFire,
    swarmEntitySnapshot: (id) => {
      const r = registry.get(id);
      if (!r) return null;
      const b = slotBase(r.slot);
      return { id, x: sab[b + SLOT_X_OFF]!, y: sab[b + SLOT_Y_OFF]!, vx: 0, vy: 0, angle: sab[b + SLOT_ANGLE_OFF]!, angvel: 0 };
    },
    swarmRegistry: registry,
    resolveSlotMounts: () => RACKS,
    mountWorldOrigin,
    droneMountAngles: new Map(),
    playerToSlot: new Map(),
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    playerHitscanDist: () => null,
    applyDamage: () => {},
    broadcast: () => {},
    spawnServerProjectile: () => {},
    spawnServerMissile: () => { launched++; return launched; },
  });
  const targetId = opts.targetId ?? 'bs';
  return {
    fire: () => { resolver.resolve('f1', 0, 1, tick, targetId); tick += 1; },
    launched: () => launched,
    lastFire,
    moveSister: (x: number, y: number) => { put(2, x, y); version++; },
    lof,
  };
}

describe('AI missile frigate holds its launch while a sister is on the missile path', () => {
  it('the launch stretch is derived from the missile (boost + turn), not a magic number', () => {
    const cruise = getWeapon('cruise-missile') as MissileWeaponDef;
    const s = missileLaunchStretch(cruise);
    // A quarter turn at 0.5 rad/s is ~3.1 s; boosting 150 -> 900 u/s over 3 s
    // then cruising: 3 x 525 + 0.14 x 900 ~ 1.7 km.
    expect(s).toBeGreaterThan(1500);
    expect(s).toBeLessThan(1900);
  });

  it('repro: a sister parked 400 u ahead on the launch path holds the salvo, and no cooldown is spent', () => {
    const r = rig({ sister: { x: 0, y: 400 } });
    r.fire();
    expect(r.launched(), 'missiles launched into the sister').toBe(0);
    expect(r.lastFire.has('f1'), 'cooldown not spent while held').toBe(false);
  });

  it('fires as soon as the sister moves off the path', () => {
    const r = rig({ sister: { x: 0, y: 400 } });
    r.fire();
    expect(r.launched()).toBe(0);
    r.moveSister(600, 400);
    r.fire();
    expect(r.launched()).toBe(RACKS.length);
  });

  it('a clear line fires', () => {
    const r = rig({ sister: null });
    r.fire();
    expect(r.launched()).toBe(RACKS.length);
  });

  it('a lingering-hull target is measured: a sister on the line beyond the launch stretch still holds', () => {
    const r = rig({ sister: { x: 0, y: 5000 } });
    r.fire();
    expect(r.launched()).toBe(0);
  });

  it('with no target pose the launch stretch alone holds; a sister beyond it does not', () => {
    const near = rig({ sister: { x: 0, y: 400 }, targetId: 'gone' });
    near.fire();
    expect(near.launched(), 'sister inside the launch stretch').toBe(0);
    const far = rig({ sister: { x: 0, y: 5000 }, targetId: 'gone' });
    far.fire();
    expect(far.launched(), 'sister well past the launch stretch').toBe(RACKS.length);
  });
});
