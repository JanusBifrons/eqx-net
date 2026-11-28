/**
 * Hull avoidance (ramming is a real weapon since #558, so an accidental ram
 * hurts both ships). Any ship or debris piece whose closest approach on the
 * current velocities passes inside `hullClearance` (both shield bubbles + a
 * radius), sooner than the time I need to turn the nose sideways at my turn
 * rate and slide clear with my thrust (× `AVOID_SAFETY`, + `AVOID_LATENCY_S`),
 * makes me dodge: nose to the side away from it, thrust and boost. All from
 * the kind's own handling and size, so it follows a retuned ship.
 *
 * Debris (`AiWorldView.debris`: wreck pieces, drifting field rocks) is solid
 * terrain steered round by the same rule; one already inside the clearance
 * with no real closing speed (riding on the bubble) is a collision now.
 *
 * Travel legs (`travel`: a Move, a flock leg; combat leaves it off) add the
 * rules of the road (plan steering-and-formations S5): a pilot much smaller
 * than me (`YIELD_SIZE_FRAC`) yields, so I hold my line; a capital (torque
 * turner, too slow to slide clear) crossing another gives way by braking
 * (`brake`) when the other is on its right and stands on when it is on its
 * left; head-on, both dodge right as before. Only a pilot under way yields or
 * is braked for: a stopped one is flown round.
 *
 * One per brain (it latches the dodge side). Allocation-free (#14).
 */
import type { AiEntity, IAiNeighbourQuery } from '../contracts/IAiBehaviour.js';
import type { PilotHandling } from './virtualPilot.js';
import { hullClearance } from './tactics/manoeuvre.js';

const AVOID_SAFETY = 1.3;
const AVOID_LATENCY_S = 0.1;
/** Look this many seconds of closing ahead for a ship to avoid. */
const AVOID_LOOK_S = 3;
/** The dodge side (left / right of the closing velocity) is latched for the
 *  running manoeuvre, and freed once no dodge has been flown for this long
 *  (ticks, 1 s). Picked afresh each tick, it flipped as the two ships slid
 *  across each other's closest-approach point: the turn key flapped at full
 *  rate nose to nose (filmed Robot Orb, 2026-11-14). */
const AVOID_SIDE_IDLE_TICKS = 60;
/** Ships read per check (nearest first). */
const SHIP_AVOID_K = 8;
/** Debris pieces read per check (nearest first): a ship flying through a
 *  fresh break-up has a dozen pieces round it, and the nearest few are the
 *  ones it can hit next. */
const DEBRIS_AVOID_K = 4;
/** Travel legs: a pilot whose hull radius is under this fraction of mine
 *  yields to me (a fighter round a battleship); I hold my line. */
const YIELD_SIZE_FRAC = 0.5;
/** Travel legs, capitals: a ship nearer my nose than this (cos of the angle
 *  off it) and flying back at me is head-on (dodge right), else crossing. */
const HEAD_ON_COS = 0.87;
/** Travel legs, capitals: the other's course within this (cos, 45°) of my
 *  nose is the same way (formation flying: neither gives way), not crossing.
 *  At 30° wingmates fanning out to their slots sat on the edge and braked
 *  each other to a crawl (ownedShipsGroupMove); a real crossing is ~90°. */
const SAME_WAY_COS = 0.7;

export class HullAvoid {
  /** The dodge direction from the last check that found one (unit). */
  x = 0;
  y = 0;
  /** True when the dodge is to brake on my line, not slide (a capital giving way). */
  brake = false;
  /** Latched dodge side: +1 left of the closing velocity, −1 right, 0 free. */
  private side = 0;
  /** Tick of the last dodge (frees the latch after `AVOID_SIDE_IDLE_TICKS`). */
  private lastTick = 0;
  /** Scan scratch: soonest collision this check and its side. */
  private bestT = Infinity;
  private bestSide = 0;
  /** This check holds a dodge begun last tick until the course clears. */
  private hold = false;
  private bestBrake = false;
  private readonly idx = new Int32Array(SHIP_AVOID_K);

  /** Free the latched side (a new manoeuvre). */
  resetSide(): void { this.side = 0; }

  /**
   * The most urgent hull (`ships`, may be absent) or debris piece on a
   * collision course with me. True ⇒ dodge along (`x`, `y`): away from where
   * it will pass, or, dead head-on, to my right of the relative velocity,
   * which is the other ship's left of its own, so the two dodge apart. The
   * side is latched for the running manoeuvre. `sticky`: a dodge flown last
   * tick goes on while anything still passes inside the clearance, however
   * far off (a leg toward a goal past a rock: let go early, it steers
   * straight back in); combat leaves it off. `travel`: the rules of the road
   * (file header); `brake` then says whether to brake instead of slide.
   */
  check(self: AiEntity, h: PilotHandling, radius: number, shieldPad: number, accel: number, tick: number,
    ships: IAiNeighbourQuery | undefined, debris: IAiNeighbourQuery | undefined, sticky = false, travel = false): boolean {
    if (accel <= 0) return false;
    this.hold = sticky && tick - this.lastTick <= 1;
    const reach = AVOID_LOOK_S * (Math.hypot(self.vx, self.vy) + h.cruiseSpeed) + 4 * radius;
    if (this.side !== 0 && tick - this.lastTick > AVOID_SIDE_IDLE_TICKS) this.side = 0;
    this.bestT = Infinity;
    this.bestSide = 0;
    this.bestBrake = false;
    if (ships !== undefined) {
      // By hull surface: a battleship's side can be close while its centre
      // is kilometres off, and nearest-by-centre fills the list with
      // wingmates first (owner report + live take 2026-11-28).
      const n = ships.queryNeighbours(self.x, self.y, reach, SHIP_AVOID_K, this.idx, self.id, true);
      this.scan(self, h, radius, shieldPad, ships, n, accel, false, travel);
    }
    if (debris !== undefined && debris.count > 0) {
      const n = debris.queryNeighbours(self.x, self.y, reach, DEBRIS_AVOID_K, this.idx);
      // Contact timing on travel legs too, or a ship timed to contact
      // outranks a piece timed to its centre and the piece is flown into.
      this.scan(self, h, radius, shieldPad, debris, n, accel, true, travel);
    }
    if (this.bestT === Infinity) return false;
    if (this.bestSide !== 0) this.side = this.bestSide;
    this.brake = this.bestBrake;
    this.lastTick = tick;
    return true;
  }

  /** One source's candidates (entries `idx[0..n)` of `q`): keeps the soonest
   *  collision in `bestT` and its dodge in (`x`, `y`). */
  private scan(self: AiEntity, h: PilotHandling, r: number, shieldPad: number, q: IAiNeighbourQuery, n: number, accel: number, isDebris: boolean, travel: boolean): void {
    const idx = this.idx;
    const fx = -Math.sin(self.angle);
    const fy = Math.cos(self.angle);
    const minW2 = 0.01 * h.cruiseSpeed * h.cruiseSpeed;
    for (let k = 0; k < n; k++) {
      const i = idx[k]!;
      // The rules of the road are for ships; debris only gets contact timing.
      const rules = travel && !isDebris;
      // Only a flown ship UNDER WAY can give way: one parked on its slot holds
      // still, so it is flown round like a wreck (a group Move flew into its
      // settled wingmates and braked behind them, ownedShipsGroupMove).
      const ovx = q.vxAt(i);
      const ovy = q.vyAt(i);
      const pilot = rules && q.isPilotAt(i) && ovx * ovx + ovy * ovy >= minW2;
      // Much smaller than me and flown: it yields, I hold my line.
      if (pilot && q.radiusAt(i) < YIELD_SIZE_FRAC * r) continue;
      // A capital (a few hundredths of a rad/s) can't slide clear: a sideways
      // dodge swings its nose off the goal for most of a minute. It gives way
      // only to ships under way (below); a parked ship, wreck or rock is the
      // detour's (`pilot/hullDetour.ts`), which plans with its turn radius.
      if (h.torqueTurn && !pilot) continue;
      const px = q.xAt(i) - self.x;
      const py = q.yAt(i) - self.y;
      // Shields up, ships collide as their bubbles (hull radius + shield
      // pad, cede4a25), so clear both bubbles: the neighbour's pad is taken
      // as mine (the grid carries only its hull radius; a pad follows the
      // size class). On hull radii alone a passing pair aimed ~60 u apart at
      // the 2x default, inside the ~80 u the bubbles touch at: two fighters
      // boosting through a head-on pass grazed in 3 of 8 duels (dogfight
      // x8, 2026-11-14, once the doubled pool kept both boosting 6 s in).
      const clear = hullClearance(r, q.radiusAt(i), shieldPad);
      const wx = ovx - self.vx;
      const wy = ovy - self.vy;
      const w2 = wx * wx + wy * wy;
      const p2 = px * px + py * py;
      if (isDebris && p2 < clear * clear && (w2 < minW2 || px * wx + py * wy >= 0)) {
        // Riding on (or drifting off) the bubble: slide off it now, to the
        // side of my own velocity away from the piece (straight away from it
        // when all but stopped). Most urgent: t = 0.
        if (this.bestT <= 0) continue;
        const sp2 = self.vx * self.vx + self.vy * self.vy;
        let dx: number;
        let dy: number;
        if (sp2 > minW2) {
          const sl = Math.sqrt(sp2);
          // Left of my velocity is (−vy, vx); the piece on my left ⇒ go right.
          const side = -self.vy * px + self.vx * py > 0 ? -1 : 1;
          dx = (-self.vy / sl) * side;
          dy = (self.vx / sl) * side;
        } else {
          const pl = Math.sqrt(p2);
          if (pl < 1e-6) continue;
          dx = -px / pl;
          dy = -py / pl;
        }
        this.bestT = 0;
        this.bestSide = 0;
        this.bestBrake = false;
        this.x = dx;
        this.y = dy;
        continue;
      }
      if (w2 < minW2) continue;
      const t = -(px * wx + py * wy) / w2;
      if (t <= 0) continue;
      const mx = px + wx * t;
      const my = py + wy * t;
      const miss = Math.hypot(mx, my);
      if (miss >= clear) continue;
      // Time to CONTACT, not to the closest pass of the centres: past a
      // battleship's 2.9 km disc the hulls meet seconds before the centres
      // are nearest, and a fighter timed on the centres dodged too late
      // (crossing Moves, plan steering-and-formations S5). Travel only: the
      // signed-off dogfight keeps its centre timing (runOpen tests).
      const wl = Math.sqrt(w2);
      const inT = travel ? t - Math.sqrt(clear * clear - miss * miss) / wl : t;
      const tc = inT > 0 ? inT : 0;
      if (tc >= this.bestT) continue;
      let brake = false;
      if (pilot && h.torqueTurn) {
        // Already inside its bubble: braking can't open the gap (a stopped
        // capital braked for good beside a wingmate on the next slot).
        if (tc <= 0) continue;
        const pl = Math.sqrt(p2);
        const ahead = pl > 0 ? (fx * px + fy * py) / pl : 1;
        const headOn = ahead > HEAD_ON_COS && fx * ovx + fy * ovy < 0;
        const ol = Math.sqrt(ovx * ovx + ovy * ovy);
        // Same way (wingmates on one Move): formation flying, no one brakes;
        // braking for a wingmate abreast or ahead stopped a whole group Move
        // and lost the race to slots packed inside hull contact.
        if (!headOn && (fx * ovx + fy * ovy) / ol > SAME_WAY_COS) continue;
        if (!headOn) {
          // Crossing. Left of my nose is (−fy, fx): a flown ship there of my
          // size or smaller gives way to me; on my right, or bigger, I brake.
          const onLeft = -fy * px + fx * py > 0;
          if (pilot && onLeft && q.radiusAt(i) <= r) continue;
          brake = true;
        }
      }
      // Away from where it passes (−m, square to w), as a side of w: +1 its
      // left (−wy, wx), −1 its right; dead head-on, the right. A latched
      // side wins.
      let side = this.side;
      if (side === 0) side = miss > 0.05 * clear && wy * mx - wx * my > 0 ? 1 : -1;
      const dx = (-wy / wl) * side;
      const dy = (wx / wl) * side;
      const c = fx * dx + fy * dy;
      const turn = Math.acos(c > 1 ? 1 : c < -1 ? -1 : c) / Math.max(h.maxAngvel, 1e-3);
      const need = AVOID_SAFETY * (turn + Math.sqrt((2 * (clear - miss)) / accel)) + AVOID_LATENCY_S;
      if (tc > need && !this.hold) continue;
      this.bestT = tc;
      this.bestSide = brake ? 0 : side;
      this.bestBrake = brake;
      this.x = dx;
      this.y = dy;
    }
  }
}
