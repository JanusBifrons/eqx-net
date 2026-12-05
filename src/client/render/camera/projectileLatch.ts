/**
 * Projectile latch for the `followProjectile` camera shot
 * (docs/architecture/cinematic-camera.md "Projectile follow").
 *
 * Reads the DRAWN shell poses `ShellSalvoStore.place` writes into
 * `mirror.projectiles` (event entries, game space) — never the salvo records,
 * so the camera rides what is on screen (#12). The renderer has no display
 * tick, so "a new shell" means one not already in flight when the cue armed:
 * `arm` remembers the matching ids in flight, `latch` returns the first
 * matching id it has not seen. Alloc-free once warm (#14): the seen list is a
 * fixed array of existing id strings.
 */
import type { ProjectileRenderState } from '@core/contracts/IRenderer';
import type { MutablePoint } from './CameraDirector';

/** In-flight shells of one shooter remembered at arm time; more are ignored. */
export const LATCH_SEEN_CAP = 64;

export class ProjectileLatch {
  private readonly seen: string[] = new Array<string>(LATCH_SEEN_CAP).fill('');
  private seenLen = 0;

  /** Remember every shell of `owner` (and `weapon`) already in flight. */
  arm(projectiles: ReadonlyMap<string, ProjectileRenderState> | undefined, owner: string, weapon: string | undefined): void {
    this.seenLen = 0;
    if (!projectiles) return;
    for (const [id, p] of projectiles) {
      if (this.seenLen >= LATCH_SEEN_CAP) break;
      if (matches(p, owner, weapon)) this.seen[this.seenLen++] = id;
    }
  }

  /** The first shell of `owner` (and `weapon`) not in flight at `arm`, or null. */
  latch(projectiles: ReadonlyMap<string, ProjectileRenderState> | undefined, owner: string, weapon: string | undefined): string | null {
    if (!projectiles) return null;
    for (const [id, p] of projectiles) {
      if (matches(p, owner, weapon) && !this.wasSeen(id)) return id;
    }
    return null;
  }

  private wasSeen(id: string): boolean {
    for (let i = 0; i < this.seenLen; i++) if (this.seen[i] === id) return true;
    return false;
  }
}

function matches(p: ProjectileRenderState, owner: string, weapon: string | undefined): boolean {
  return p.event === true && p.isGhost !== true && p.ownerId === owner && (weapon === undefined || p.weaponId === weapon);
}

/**
 * The drawn pose of event shell `id` in PIXI space (Y down) into `out`, and
 * its velocity in pixi units per ms into `vel`. False once it is gone (hit,
 * miss or never drawn).
 */
export function projectilePixiPose(
  projectiles: ReadonlyMap<string, ProjectileRenderState> | undefined,
  id: string,
  out: MutablePoint,
  vel: MutablePoint,
): boolean {
  const p = projectiles?.get(id);
  if (p === undefined || p.event !== true) return false;
  out.x = p.x;
  out.y = -p.y;
  vel.x = p.vx / 1000;
  vel.y = -p.vy / 1000;
  return true;
}
