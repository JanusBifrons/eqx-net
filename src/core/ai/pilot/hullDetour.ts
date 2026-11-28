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
import { MOVE_DETOUR_CLEAR_MUL, MOVE_DETOUR_INTEREST_SHAPE, MOVE_DETOUR_LOOK_S } from '../hostileDroneTuning.js';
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
    if (ships !== undefined && ships.count > 0) this.scan(self, gx, gy, ux, uy, look, ships, DETOUR_SHIP_K, self.id);
    if (debris !== undefined && debris.count > 0) this.scan(self, gx, gy, ux, uy, look, debris, DETOUR_DEBRIS_K, undefined);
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

  /** Write every candidate's disc into the danger map; mark `blocked` when one
   *  crosses the straight leg (unit (ux, uy), `look` long). A disc holding the
   *  goal itself is skipped: the ship was sent there (the dodge still guards). */
  private scan(self: AiEntity, gx: number, gy: number, ux: number, uy: number, look: number, q: IAiNeighbourQuery, k: number, excludeId: string | undefined): void {
    const idx = this.idx;
    const reach = look + this.radius + (q.maxRadius ?? 0);
    const n = q.queryNeighbours(self.x, self.y, reach, k, idx, excludeId);
    for (let j = 0; j < n; j++) {
      const i = idx[j]!;
      const px = q.xAt(i) - self.x, py = q.yAt(i) - self.y;
      const clear = hullClearance(this.radius, q.radiusAt(i), this.shieldPad) * MOVE_DETOUR_CLEAR_MUL;
      const along = px * ux + py * uy;
      const perp = px * uy - py * ux;
      const ex = px - gx, ey = py - gy;
      if (ex * ex + ey * ey <= clear * clear) continue; // sits on the goal
      addDangerFromDisc(this.maps, px, py, clear, look, 1);
      if (Math.abs(perp) >= clear) continue;
      const tIn = along - Math.sqrt(clear * clear - perp * perp);
      if (along > 0 && tIn < look) this.blocked = true;
    }
  }
}
