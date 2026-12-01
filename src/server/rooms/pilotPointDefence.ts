/**
 * Point defence on a pilot's hull (plan ordnance 1b): the PDC crews fire on
 * their own, whatever the pilot locks or fires, with no button. The targeting,
 * the 0.3 s lock, the burst gate and the aim are the capitals' one PD pass
 * (`WeaponMountTicker.tickCapitalMounts` with `pdOnly`); this is only that
 * pass's trigger for a hull the swarm registry doesn't hold (an AI hull fires
 * through `AiFireResolver.fireMount`). One round leaves the mount's barrel
 * (hull angle + base + slewed angle + the weapon's spread) through the
 * weapon's own `resolveFire`, owned by the hull's id, and costs the weapon's
 * `energyCost` from the ship's pool (a short pool refuses: the caller keeps
 * its reload). Alloc-free (#14).
 */
import type { WeaponFireContext, WeaponFireSink } from '../../core/combat/weapons/Weapon.js';
import { getWeaponObject } from '../../core/combat/weapons/index.js';
import { getWeapon, type WeaponId } from '../../core/combat/WeaponCatalogue.js';
import { canAfford, spendEnergy } from '../../core/combat/Energy.js';
import { weaponSpreadAngle } from '../../core/combat/pointDefence.js';
import { shipShotMuzzle } from '../../core/combat/muzzle.js';
import type { ShipKind, WeaponMount } from '../../shared-types/shipKinds.js';
import type { ShipState } from './schema/SectorState.js';

/** `ProjectilePipeline.spawn` as the room exposes it. */
export type SpawnRound = (
  ownerId: string, x: number, y: number, vx: number, vy: number,
  damage: number, radius: number, maxTicks: number, weaponId: WeaponId,
) => void;

export class PilotPdFire implements WeaponFireSink {
  private readonly ctx: WeaponFireContext = {
    fromX: 0, fromY: 0, dirX: 0, dirY: 1, shooterVx: 0, shooterVy: 0, mountId: '', rangeMul: 1,
  };
  private owner = '';
  /** Shot counter for `weaponSpreadAngle` (deterministic dispersion). */
  private seq = 0;

  constructor(private readonly spawn: SpawnRound) {}

  /** Fire `mount` of hull `ownerId` from pose `from` (velocity vx, vy) at
   *  its slewed `angle`. False ⇔ the pool can't pay. */
  fire(
    ownerId: string, ship: ShipState, kind: ShipKind, mount: WeaponMount, angle: number,
    from: { readonly x: number; readonly y: number; readonly angle: number }, vx: number, vy: number,
  ): boolean {
    const w = getWeapon(mount.weaponId);
    if (!canAfford(ship.energy, w.energyCost)) return false;
    ship.energy = spendEnergy(ship.energy, w.energyCost);
    const cosA = Math.cos(from.angle), sinA = Math.sin(from.angle);
    const a = from.angle + mount.baseAngle + angle + weaponSpreadAngle(w, this.seq++);
    const dx = -Math.sin(a), dy = Math.cos(a);
    const muzzle = shipShotMuzzle(kind, mount);
    const c = this.ctx;
    c.fromX = from.x + (mount.localX * cosA - mount.localY * sinA) + dx * muzzle;
    c.fromY = from.y + (mount.localX * sinA + mount.localY * cosA) + dy * muzzle;
    c.dirX = dx; c.dirY = dy;
    c.shooterVx = vx; c.shooterVy = vy;
    c.mountId = mount.id;
    this.owner = ownerId;
    getWeaponObject(mount.weaponId).resolveFire(c, this);
    return true;
  }

  spawnProjectile(
    ctx: WeaponFireContext, vx: number, vy: number, damage: number, radius: number, maxTicks: number, weaponId: WeaponId,
  ): void {
    this.spawn(this.owner, ctx.fromX, ctx.fromY, vx, vy, damage, radius, maxTicks, weaponId);
  }

  // Point defence is a projectile weapon: no beam, missile or tractor here.
  hitscan(): void { /* not a PD mode */ }
  spawnMissile(): void { /* not a PD mode */ }
  tractor(): void { /* not a PD mode */ }
}
