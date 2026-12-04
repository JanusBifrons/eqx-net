/**
 * Sensors S10: a base seen from far away is ONE blip with a size class.
 * ONE shared source (#15) for the server picture (`server/sensors/baseClusters.ts`)
 * and the client table (`SensorContactTable.bases` / `baseMemory`).
 * Guide: docs/architecture/sensors.md "S10 base blips".
 *
 *  - A base cluster = every structure of one OWNER string: an NPC base is
 *    `npc:<faction>:<baseId>` (one per base), an ownerless base
 *    `unowned:<baseId>`, a player's structures their playerId
 *    (`relations.ts` `parseOwner`; the same owner key hostility and grid
 *    links already use).
 *  - Its signature is the SUM of its members' signatures (`structureSenses`
 *    sig = hull radius), so a base is spotted from much further than any one
 *    of its buildings. Its pose is the centre of the box round its members'
 *    hulls, its radius that box's half diagonal (the spotting edge distance).
 *  - Size class (`baseSizeClass`) by signature over a fighter's.
 *
 * Wire (rides `sns`, `sensorWire.ts`): when a side knows any enemy cluster,
 * ONE trailing array is appended after the `[id, code]` pairs:
 * `[owner, code, x, y, size, owner, code, x, y, size, ...]` (x, y rounded).
 * A pre-S10 reader walks pairs while `i + 1 < length`, so the odd trailing
 * element is skipped (reader-first safe). Pure, allocation-free.
 */
import { REFERENCE_SIGNATURE } from './sensorRanges.js';

/** Picture id prefix of a base cluster (server only: never on the wire). */
export const BASE_CLUSTER_ID_PREFIX = 'base:';

/** Size classes, as small integers (wire). */
export const BASE_SIZE_SMALL = 0;
export const BASE_SIZE_MEDIUM = 1;
export const BASE_SIZE_LARGE = 2;
export const BASE_SIZE_HUGE = 3;
/** Player-facing words, by size class. */
export const BASE_SIZE_LABELS: readonly string[] = Object.freeze(['small', 'medium', 'large', 'huge']);

/** Upper bounds (signature ÷ a fighter's) of small, medium and large. A
 *  Capital HQ alone (~78) is small; a dozen production buildings large. */
export const BASE_SIZE_BOUNDS: readonly number[] = Object.freeze([100, 300, 1000]);

/** The size class of a cluster of total `signature`. */
export function baseSizeClass(signature: number): number {
  const s = signature / REFERENCE_SIGNATURE;
  const b = BASE_SIZE_BOUNDS;
  return s < b[0]! ? BASE_SIZE_SMALL : s < b[1]! ? BASE_SIZE_MEDIUM : s < b[2]! ? BASE_SIZE_LARGE : BASE_SIZE_HUGE;
}

/** Fields per blip in the trailing wire array. */
export const BASE_BLIP_STRIDE = 5;
/** The trailing wire array: `[owner, code, x, y, size, ...]`. */
export type BaseBlipWire = Array<number | string>;

/** Running sum of one cluster's members (reset per beat; no allocation). */
export class BaseClusterBox {
  n = 0;
  signature = 0;
  private x0 = 0;
  private y0 = 0;
  private x1 = 0;
  private y1 = 0;

  reset(): void {
    this.n = 0; this.signature = 0;
    this.x0 = 0; this.y0 = 0; this.x1 = 0; this.y1 = 0;
  }

  /** One member: centre, hull radius, signature. */
  add(x: number, y: number, radius: number, signature: number): void {
    const ax = x - radius, ay = y - radius, bx = x + radius, by = y + radius;
    if (this.n === 0) { this.x0 = ax; this.y0 = ay; this.x1 = bx; this.y1 = by; }
    else {
      if (ax < this.x0) this.x0 = ax;
      if (ay < this.y0) this.y0 = ay;
      if (bx > this.x1) this.x1 = bx;
      if (by > this.y1) this.y1 = by;
    }
    this.n++;
    this.signature += signature;
  }

  get centreX(): number { return (this.x0 + this.x1) / 2; }
  get centreY(): number { return (this.y0 + this.y1) / 2; }
  /** Half the box diagonal: every member hull is inside this circle. */
  get radius(): number {
    const w = this.x1 - this.x0, h = this.y1 - this.y0;
    return Math.sqrt(w * w + h * h) / 2;
  }
}
