/**
 * Point-defence fire distribution (owner take 10: "PDCs are effective, they
 * should only let a few through"). A PD round is seconds in flight, so a gun
 * that streams at one missile until it dies wastes every round still in the
 * air at the kill. Instead each gun sends `PD_ROUNDS_PER_MISSILE` rounds at a
 * missile, marks it COVERED until those rounds have flown, and walks its
 * stream on to the next one; other guns on the hull rank a covered or held
 * missile as farther (`PD_SHARED_COST`). A missile that outlives its cover is
 * fair game again. Per-hull scratch is built once per hull (#14).
 */
import { PD_SHARED_COST } from '../../core/combat/pointDefence.js';

/** Rounds a PD gun sends at one missile before moving on. */
export const PD_ROUNDS_PER_MISSILE = 14;
/** Ticks a covered missile stays covered after its rounds' flight time. */
const COVER_SLACK_TICKS = 6;

interface HullCover { shots: Int16Array; shotAt: Array<string | null>; coverId: Array<string | null>; until: Int32Array }

export class PdCover {
  private readonly hulls = new Map<string, HullCover>();

  private of(hull: string, n: number): HullCover {
    let c = this.hulls.get(hull);
    if (c === undefined || c.shots.length !== n) {
      c = { shots: new Int16Array(n), shotAt: new Array<string | null>(n).fill(null), coverId: new Array<string | null>(n).fill(null), until: new Int32Array(n) };
      this.hulls.set(hull, c);
    }
    return c;
  }

  /** Squared-distance weight for gun `self` of `hull` picking `id`: another
   *  gun holds it (`per`), or any gun (itself too) covers it: it ranks farther. */
  cost(hull: string, per: ReadonlyArray<string | null>, self: number, id: string, tick: number): number {
    const c = this.hulls.get(hull);
    for (let k = 0; k < per.length; k++) {
      // Its own cover counts too: it has sent its batch, so it moves on.
      if (k !== self && per[k] === id) return PD_SHARED_COST;
      if (c !== undefined && c.coverId[k] === id && tick < c.until[k]!) return PD_SHARED_COST;
    }
    return 1;
  }

  /** Gun `i` of `hull` (n guns) fired at `id`, `flightSec` from it. True ⇔
   *  its batch is out: it covers `id` and should let go of it. */
  shot(hull: string, n: number, i: number, id: string, flightSec: number, tick: number): boolean {
    const c = this.of(hull, n);
    if (c.shotAt[i] !== id) { c.shotAt[i] = id; c.shots[i] = 0; }
    if (++c.shots[i]! < PD_ROUNDS_PER_MISSILE) return false;
    c.shots[i] = 0;
    c.shotAt[i] = null;
    c.coverId[i] = id;
    c.until[i] = tick + Math.ceil(flightSec * 60) + COVER_SLACK_TICKS;
    return true;
  }

  forget(hull: string): void { this.hulls.delete(hull); }
}
