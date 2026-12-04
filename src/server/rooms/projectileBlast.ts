/**
 * A blast shell's burst (coastal defences: the 80 cm siege shell), split out
 * of `ProjectilePipeline` (size cap). Every ship, drone, structure and
 * lingering hull within the blast, except the firer and the target the shell
 * struck directly (it already took the full hit), takes `shellBlastDamage` by
 * its distance from the centre, measured to its edge.
 *
 * Swarm records are gathered BEFORE any damage: a kill can add a record (a
 * plate's blueprint put back on the spot, `leavePlateBlueprint`), and a live
 * Map walk visits it, hits it, kills it and gets another, forever (the room
 * hung; trailer B6, 2026-12-04). Rare (one siege shell every two minutes);
 * the gathered lists are reused (#14).
 */
import { getWeapon } from '../../core/combat/WeaponCatalogue.js';
import { shipSplashRadius } from '../../core/combat/shipHitShape.js';
import { shellBlastDamage } from '../../shared-types/shellBlast.js';
import { GLOBAL_SHIP_TUNING } from '../../shared-types/shipScale/lookup.js';
import { SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import type { ProjectilePipelineDeps, ProjectileRecord } from './ProjectilePipeline.js';

type BlastDeps = Pick<ProjectilePipelineDeps,
  'applyDamage' | 'playerToSlot' | 'getActiveShip' | 'shipPoseCache' | 'swarmRegistry' | 'lingeringSlots' | 'lingeringShip' | 'sabF32' | 'onBlast'>;

export class ShellBlast {
  private readonly ids: string[] = [];
  private readonly xyr: number[] = [];

  constructor(private readonly deps: () => BlastDeps) {}

  /** Burst `proj` at (x, y); returns the blast radius (0: a plain shell, no-op). */
  burst(proj: ProjectileRecord, x: number, y: number, directId: string | null): number {
    const w = getWeapon(proj.weaponId);
    const splash = w.mode === 'projectile' ? w.splash : undefined;
    if (splash === undefined) return 0;
    const d = this.deps();
    const R = splash.radius;
    const hurt = (id: string, cx: number, cy: number, r: number): void => {
      if (id === proj.ownerId || id === directId) return;
      const dist = Math.max(0, Math.hypot(cx - x, cy - y) - r);
      const dmg = shellBlastDamage(proj.damage, dist, R, splash.falloffMin);
      if (dmg > 0) d.applyDamage(id, proj.ownerId, dmg, x, y, undefined, undefined, proj.weaponId);
    };
    for (const [pid] of d.playerToSlot) {
      const ship = d.getActiveShip(pid);
      if (!ship || !ship.alive) continue;
      const pose = d.shipPoseCache.get(pid);
      // Every ship's edge is its own size (#18), player or NPC alike.
      if (pose) hurt(pid, pose.x, pose.y, shipSplashRadius(ship.kind));
    }
    const ids = this.ids, xyr = this.xyr;
    ids.length = 0; xyr.length = 0;
    for (const rec of d.swarmRegistry.all()) {
      if (rec.kind !== 1 && rec.kind !== 2) continue; // ships and structures; rocks shrug it off
      const b = slotBase(rec.slot);
      const r = rec.halfW !== undefined && rec.halfH !== undefined
        ? Math.min(rec.halfW, rec.halfH)
        : rec.kind === 1 && rec.shipKind ? shipSplashRadius(rec.shipKind) : rec.radius;
      ids.push(rec.id); xyr.push(d.sabF32[b + SLOT_X_OFF]!, d.sabF32[b + SLOT_Y_OFF]!, r);
    }
    for (let i = 0; i < ids.length; i++) hurt(ids[i]!, xyr[3 * i]!, xyr[3 * i + 1]!, xyr[3 * i + 2]!);
    for (const [shipInstanceId, slot] of d.lingeringSlots) {
      const b = slotBase(slot);
      const lship = d.lingeringShip?.(shipInstanceId);
      hurt(shipInstanceId, d.sabF32[b + SLOT_X_OFF]!, d.sabF32[b + SLOT_Y_OFF]!,
        lship !== undefined ? shipSplashRadius(lship.kind) : GLOBAL_SHIP_TUNING.hitRadius);
    }
    d.onBlast?.(x, y, R);
    return R;
  }
}
