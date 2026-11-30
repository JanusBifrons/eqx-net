/**
 * A capital wreck's separating kicks, held for the crack delay
 * (`WRECK_CRACK_MS`) and then posted, all of one tick's in ONE worker
 * message so a wreck's pieces part on the same physics step. Split out of
 * `CapitalWreckSubsystem` (which owns one); story in
 * docs/architecture/capital-destruction.md "How pieces reach the worker".
 *
 * It also holds a railgun slug's cut that came over the tick's split budget
 * (owner 2026-11-30): kept in the piece's own frame and made on the next
 * tick, so a broadside's third bolt still cuts, one tick late.
 */
import type { CapitalWreckDeps } from './capitalWreckTypes.js';
import type { WeaponId } from '../../core/combat/WeaponCatalogue.js';

/** A slug cut held over the split budget: hit point and line in the piece's frame. */
interface PendingCut {
  id: string;
  dueTick: number;
  lx: number;
  ly: number;
  ldx: number;
  ldy: number;
  weaponId: WeaponId;
}

/** Makes a held cut on a live piece (world frame hit point and line). */
export type RunCut = (id: string, hitX: number, hitY: number, dirX: number, dirY: number, weaponId: WeaponId) => void;

/** A piece's separating kick, held until the wreck's crack delay ends. */
interface PendingKick {
  id: string;
  dueTick: number;
  /** Kick in the world frame at the death angle. */
  vx: number;
  vy: number;
  w: number;
  angle0: number;
}

export class WreckKickQueue {
  /** Kicks waiting for their tick (oldest first; compacted in place). */
  private readonly kicks: PendingKick[] = [];
  /** Slug cuts held over the split budget (oldest first). */
  private readonly cuts: PendingCut[] = [];
  /** Set by the owner: makes a held cut (`WreckResplitter.wornOut` with a cut). */
  runCut: RunCut | null = null;

  constructor(private readonly d: CapitalWreckDeps) {}

  /** Hold a slug cut on piece `id` (world hit point and line, the piece at
   *  `pose`) for the next tick. Once per held cut, so it may allocate. */
  pushCut(
    id: string, pose: { x: number; y: number; angle: number },
    hitX: number, hitY: number, dirX: number, dirY: number, weaponId: WeaponId,
  ): void {
    const c = Math.cos(-pose.angle);
    const s = Math.sin(-pose.angle);
    const rx = hitX - pose.x;
    const ry = hitY - pose.y;
    this.cuts.push({
      id, dueTick: this.d.serverTick() + 1, lx: rx * c - ry * s, ly: rx * s + ry * c,
      ldx: dirX * c - dirY * s, ldy: dirX * s + dirY * c, weaponId,
    });
  }

  /** Slug cuts still held. */
  get heldCuts(): number {
    return this.cuts.length;
  }

  /** Hold piece `id`'s kick (world frame at death angle `angle0`) until `dueTick`. */
  push(id: string, dueTick: number, vx: number, vy: number, w: number, angle0: number): void {
    this.kicks.push({ id, dueTick, vx, vy, w, angle0 });
  }

  /** Kicks still held. */
  get length(): number {
    return this.kicks.length;
  }

  /**
   * Per server tick: give each piece whose wreck's crack delay is over its
   * separating kick. The kick was built at the death angle; the piece has
   * turned with the hull since, so it is turned by the same amount. Kicks for
   * pieces already gone are dropped. The tick's kicks go in ONE worker
   * message (`beginBatch`). Alloc-free (#14): compacts in place.
   */
  tick(): void {
    if (this.kicks.length === 0 && this.cuts.length === 0) return;
    this.d.beginBatch?.();
    try {
      const now = this.d.serverTick();
      if (this.kicks.length > 0) this.kickDue(now);
      if (this.cuts.length > 0) this.cutDue(now);
    } finally {
      this.d.endBatch?.();
    }
  }

  /** Make each due held cut at the piece's pose now (a cut over budget
   *  again is held again by `runCut`, pushed past the entries read here).
   *  Cuts on pieces already gone are dropped. Compacts in place. */
  private cutDue(now: number): void {
    const q = this.cuts;
    const n = q.length;
    let w = 0;
    for (let r = 0; r < n; r++) {
      const e = q[r]!;
      if (e.dueTick > now) {
        q[w++] = e;
        continue;
      }
      const pose = this.d.piecePose?.(e.id) ?? null;
      if (pose === null || this.runCut === null) continue;
      const c = Math.cos(pose.angle);
      const s = Math.sin(pose.angle);
      this.runCut(
        e.id, pose.x + e.lx * c - e.ly * s, pose.y + e.lx * s + e.ly * c,
        e.ldx * c - e.ldy * s, e.ldx * s + e.ldy * c, e.weaponId,
      );
    }
    for (let r = n; r < q.length; r++) q[w++] = q[r]!;
    q.length = w;
  }

  private kickDue(now: number): void {
    const k = this.kicks;
    let w = 0;
    for (let r = 0; r < k.length; r++) {
      const e = k[r]!;
      if (e.dueTick > now) {
        k[w++] = e;
        continue;
      }
      const angle = this.d.pieceAngle(e.id);
      if (angle === null) continue;
      const da = angle - e.angle0;
      const c = Math.cos(da);
      const s = Math.sin(da);
      this.d.kickPiece(e.id, e.vx * c - e.vy * s, e.vx * s + e.vy * c, e.w);
    }
    k.length = w;
  }
}
