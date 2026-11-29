/**
 * Fly-to detour round hulls (owner report 2026-11-28: "a fighter moved left
 * to right crashes into the side of a battleship in its way"). The shared
 * fly-to (`pilot/moveTo.ts`) asks this first: when a ship or debris piece's
 * clearance disc (`hullClearance` × `MOVE_DETOUR_CLEAR_MUL`) crosses the
 * straight leg within the lookahead, it picks a heading round it on the same
 * context maps and resolver combat steering uses (`contextSteering.ts`):
 * interest toward the goal, danger on every heading whose ray meets a disc
 * (`addDangerFromDisc`). The heading turns back toward the goal as soon as the
 * leg is clear, so the ship flies a tangent round the hull instead of the old
 * last-moment swerve and straight back in. `HullAvoid` stays the last-moment
 * net for anything closing fast.
 *
 * Built once per brain; allocation-free (#14).
 */
import type { AiEntity, IAiNeighbourQuery } from '../../contracts/IAiBehaviour.js';
import {
  CONTEXT_SLOTS, addDangerFromDisc, addInterestToward, slotDirX, slotDirY, clearContextMaps, createContextMaps, makeContextOutput, resolveContext,
  type ContextMaps, type ContextSteerOutput,
} from '../contextSteering.js';
import { MOVE_DETOUR_CLEAR_MUL, MOVE_DETOUR_INTEREST_SHAPE, MOVE_DETOUR_LOOK_S, MOVE_DETOUR_STATIC_FRAC } from '../hostileDroneTuning.js';
import { hullClearance } from '../tactics/manoeuvre.js';

/** Danger 1 on every heading strictly on `side` of the goal line (unit (ux, uy);
 *  +1 left, −1 right): the latched detour never swaps sides mid-pass. */
function maskSide(m: ContextMaps, ux: number, uy: number, side: number): void {
  const danger = m.danger;
  for (let i = 0; i < CONTEXT_SLOTS; i++) {
    const c = ux * slotDirY(i) - uy * slotDirX(i);
    if (c * side > 1e-6 && danger[i]! < 1) danger[i] = 1;
  }
}

/** Ships / debris pieces read per check (nearest centres first). */
const DETOUR_SHIP_K = 8;
const DETOUR_DEBRIS_K = 4;

export class HullDetour {
  /** Out (when `plan` is true): the unit heading to fly. */
  dirX = 0;
  dirY = 0;
  /** Out (when `clearSlot` is true): the slot moved clear of a hull. */
  slotX = 0;
  slotY = 0;
  private readonly maps: ContextMaps = createContextMaps();
  private readonly out: ContextSteerOutput = makeContextOutput();
  private readonly idx = new Int32Array(DETOUR_SHIP_K);
  private blocked = false;
  /** Latched side round the hull: +1 left of the goal line, −1 right, 0 free.
   *  Picked afresh each tick, a hull dead ahead flipped the choice as the ship
   *  drifted across the line, and a slow-turning hull only wobbled and braked. */
  private side = 0;

  constructor(private readonly radius: number, private readonly shieldPad: number) {}

  /**
   * True ⇒ a hull blocks the straight leg to (tx, ty) within the lookahead;
   * fly (`dirX`, `dirY`). `cruise`: the ship's cruise (sets the lookahead),
   * `turnRadius`: added to it so a slow-turning hull starts round early.
   */
  plan(self: AiEntity, tx: number, ty: number, cruise: number, turnRadius: number,
    ships: IAiNeighbourQuery | undefined, debris: IAiNeighbourQuery | undefined): boolean {
    const gx = tx - self.x, gy = ty - self.y;
    const goalDist = Math.hypot(gx, gy);
    if (goalDist < 1e-6) return false;
    const look = Math.min(goalDist, MOVE_DETOUR_LOOK_S * Math.max(Math.hypot(self.vx, self.vy), cruise) + turnRadius);
    const ux = gx / goalDist, uy = gy / goalDist;
    this.blocked = false;
    clearContextMaps(this.maps);
    const still = MOVE_DETOUR_STATIC_FRAC * cruise;
    if (ships !== undefined && ships.count > 0) this.scan(self, gx, gy, ux, uy, look, ships, DETOUR_SHIP_K, self.id, still * still);
    if (debris !== undefined && debris.count > 0) this.scan(self, gx, gy, ux, uy, look, debris, DETOUR_DEBRIS_K, undefined, Infinity);
    if (!this.blocked) { this.side = 0; return false; }
    addInterestToward(this.maps, gx, gy, 1, MOVE_DETOUR_INTEREST_SHAPE);
    if (this.side !== 0) maskSide(this.maps, ux, uy, -this.side);
    const o = resolveContext(this.maps, this.out);
    if (this.side === 0) {
      const c = ux * o.dirY - uy * o.dirX;
      this.side = c >= 0 ? 1 : -1;
    }
    this.dirX = o.dirX;
    this.dirY = o.dirY;
    return true;
  }

  /**
   * A formation slot inside a parked hull (a wedge slot swept across the
   * owner's battleship, move-round-ship): `plan` skips a hull holding the
   * goal (the ship was sent there), so the follower flew into it. True ⇒
   * (`slotX`, `slotY`) is (tx, ty) moved out along the ray from that hull's
   * centre to the blocking clearance (contact × `MOVE_DETOUR_CLEAR_MUL`); the
   * leg to it is then rounded as any other. Only still hulls count, as in `plan`.
   */
  clearSlot(self: AiEntity, tx: number, ty: number, cruise: number, ships: IAiNeighbourQuery | undefined): boolean {
    if (ships === undefined || ships.count === 0) return false;
    const idx = this.idx, still = MOVE_DETOUR_STATIC_FRAC * cruise, still2 = still * still;
    const n = ships.queryNeighbours(tx, ty, this.radius + 2 * this.shieldPad, DETOUR_SHIP_K, idx, self.id, true);
    for (let j = 0; j < n; j++) {
      const i = idx[j]!;
      const vx = ships.vxAt(i), vy = ships.vyAt(i);
      if (vx * vx + vy * vy > still2) continue;
      const cx = ships.xAt(i), cy = ships.yAt(i);
      const contact = this.radius + ships.radiusAt(i) + 2 * this.shieldPad;
      let dx = tx - cx, dy = ty - cy, dl = Math.hypot(dx, dy);
      if (dl >= contact) continue;
      if (dl < 1e-6) { dx = self.x - cx; dy = self.y - cy; dl = Math.hypot(dx, dy); if (dl < 1e-6) { dx = 1; dy = 0; dl = 1; } }
      const r = contact * MOVE_DETOUR_CLEAR_MUL;
      this.slotX = cx + (dx / dl) * r;
      this.slotY = cy + (dy / dl) * r;
      return true;
    }
    return false;
  }

  /** Write every candidate's disc into the danger map; mark `blocked` when one
   *  crosses the straight leg (unit (ux, uy), `look` long). A disc holding the
   *  goal shrinks to halfway between hull contact and the goal, so a ship sent
   *  to the slot beside a parked one goes round it, not through it (group
   *  Move: slots 2.2 r apart sat inside the 4.4 r disc, so it was dropped and
   *  the centre ship shoved its neighbour off its slot); a goal within hull
   *  contact skips it (the ship was sent there; the dodge still guards).
   *  So is anything moving faster than `still2` (speed²): moving ground is the
   *  dodge's (`MOVE_DETOUR_STATIC_FRAC`). */
  private scan(self: AiEntity, gx: number, gy: number, ux: number, uy: number, look: number, q: IAiNeighbourQuery, k: number, excludeId: string | undefined, still2: number): void {
    const idx = this.idx;
    // Nearest by hull surface: in a crowded wing the K nearest CENTRES are
    // all wingmates and a capital beside me never makes the list (live
    // take, move-round-ship 2026-11-28).
    const n = q.queryNeighbours(self.x, self.y, look + this.radius, k, idx, excludeId, true);
    for (let j = 0; j < n; j++) {
      const i = idx[j]!;
      const vx = q.vxAt(i), vy = q.vyAt(i);
      if (vx * vx + vy * vy > still2) continue;
      const px = q.xAt(i) - self.x, py = q.yAt(i) - self.y;
      let clear = hullClearance(this.radius, q.radiusAt(i), this.shieldPad) * MOVE_DETOUR_CLEAR_MUL;
      const along = px * ux + py * uy;
      const perp = px * uy - py * ux;
      const ex = px - gx, ey = py - gy;
      const eg2 = ex * ex + ey * ey;
      const contact = this.radius + q.radiusAt(i) + 2 * this.shieldPad;
      if (eg2 <= clear * clear) {
        const eg = Math.sqrt(eg2);
        if (eg <= contact) continue; // sits on the goal
        clear = 0.5 * (contact + eg);
      }
      addDangerFromDisc(this.maps, px, py, clear, look, 1);
      // Blocked only when the leg comes near CONTACT; the wide disc only
      // shapes the way round (two destroyers' disc is 3.6 r: a parked
      // wingmate 1.6 r clear of the leg turned a group Move ship off its
      // slot, 2026-11-28).
      const block = Math.min(clear, contact * MOVE_DETOUR_CLEAR_MUL);
      if (Math.abs(perp) >= block) continue;
      const tIn = along - Math.sqrt(block * block - perp * perp);
      if (along > 0 && tIn < look) this.blocked = true;
    }
  }
}
