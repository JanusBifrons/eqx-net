/**
 * Sensors S10: the base clusters of one beat, the server half of
 * `shared-types/sensors/baseCluster.ts` (#15). Guide:
 * docs/architecture/sensors.md "S10 base blips".
 *
 * `SensorSubsystem.beat` feeds every structure it lists as a target into
 * `add` (grouped by OWNER string, the key hostility and grid links use), then
 * lists each cluster on the `SensorPicture` as one more target (no eye, no
 * radar) under `base:<owner>`, signature = the sum of its members'. The
 * picture's own spot rules and dice (S1a) decide which sides know it; the
 * wire cache turns a known cluster into a blip (`blipOf`).
 *
 * Records persist per owner (one map entry and one id string per base, made
 * when the base first appears); a cluster with no members this beat is
 * dropped. Nothing is allocated per beat once a base exists (#14).
 */
import { BASE_CLUSTER_ID_PREFIX, BaseClusterBox, baseSizeClass } from '../../shared-types/sensors/baseCluster.js';

/** One owner's cluster this beat. */
export interface BaseClusterRec {
  readonly owner: string;
  /** Picture id: `base:<owner>`. */
  readonly id: string;
  readonly box: BaseClusterBox;
  /** Beat stamp of the last `add` (a stale record is dropped). */
  beat: number;
  /** Size class of this beat's signature (`baseSizeClass`). */
  size: number;
}

export class BaseClusters {
  private readonly byOwner = new Map<string, BaseClusterRec>();
  private readonly byId = new Map<string, BaseClusterRec>();
  private stamp = 0;

  /** Start a beat. */
  begin(): void {
    this.stamp++;
  }

  /** One structure of `owner` (centre, hull radius, signature). */
  add(owner: string, x: number, y: number, radius: number, signature: number): void {
    let c = this.byOwner.get(owner);
    if (c === undefined) {
      c = { owner, id: BASE_CLUSTER_ID_PREFIX + owner, box: new BaseClusterBox(), beat: 0, size: 0 };
      this.byOwner.set(owner, c);
      this.byId.set(c.id, c);
    }
    if (c.beat !== this.stamp) { c.beat = this.stamp; c.box.reset(); }
    c.box.add(x, y, radius, signature);
  }

  /** Close the beat: drop owners with no structure left, size the rest, and
   *  hand each live cluster to `visit` (the picture feed). */
  finish(visit: (c: BaseClusterRec) => void): void {
    for (const c of this.byOwner.values()) {
      if (c.beat !== this.stamp) {
        this.byOwner.delete(c.owner);
        this.byId.delete(c.id);
        continue;
      }
      c.size = baseSizeClass(c.box.signature);
      visit(c);
    }
  }

  /** The cluster behind picture id `id`, or undefined (not a cluster). */
  blipOf(id: string): BaseClusterRec | undefined {
    return this.byId.get(id);
  }

  /** Live clusters (tests). */
  get size(): number { return this.byOwner.size; }
}
