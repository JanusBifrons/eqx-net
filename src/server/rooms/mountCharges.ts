import { NOT_CHARGING } from '../../core/combat/mountCharge.js';

/**
 * THE per-mount charge store (plan step 6): for each AI ship, the server tick
 * each mount began charging, or `NOT_CHARGING`, indexed like the ship's slot
 * mounts (`resolveSlotMounts`). Capital turrets (`tickCapitalMounts`) and the
 * AI salvo path (`AiFireResolver`) both read and write it; the snapshot's
 * `drones[].chargingMask` / `chargeStartTick` read it. One Int32Array per
 * ship, made on its first charge and reused (#14); `forget` on removal (a
 * dead ship's charge never fires).
 */
export class MountCharges {
  readonly starts = new Map<string, Int32Array>();

  /** The ship's start array, made (all idle) on first use or a size change. */
  startsFor(droneId: string, n: number): Int32Array {
    let a = this.starts.get(droneId);
    if (!a || a.length !== n) { a = new Int32Array(n).fill(NOT_CHARGING); this.starts.set(droneId, a); }
    return a;
  }

  /** Bit i set ⇔ mount i is charging (or holding a completed charge).
   *  Mounts past bit 30 are not reported. */
  mask(droneId: string): number {
    const a = this.starts.get(droneId);
    if (a === undefined) return 0;
    let m = 0;
    for (let i = 0; i < a.length && i < 31; i++) if (a[i]! !== NOT_CHARGING) m |= 1 << i;
    return m;
  }

  /** The earliest start tick among the ship's charging mounts, or
   *  `NOT_CHARGING` when none charges. */
  startTick(droneId: string): number {
    const a = this.starts.get(droneId);
    if (a === undefined) return NOT_CHARGING;
    let t = NOT_CHARGING;
    for (let i = 0; i < a.length; i++) {
      const s = a[i]!;
      if (s !== NOT_CHARGING && (t === NOT_CHARGING || s < t)) t = s;
    }
    return t;
  }

  /**
   * Each charging mount's start as ticks after `base` (the earliest start,
   * `startTick`), one per set bit of `mask`, lowest bit first, into `out`
   * (length set). Returns false (and leaves `out` empty) when every
   * charging mount began on `base`: the snapshot then omits the offsets.
   * Clamped to u16. Alloc-free.
   */
  offsetsInto(droneId: string, base: number, out: number[]): boolean {
    out.length = 0;
    const a = this.starts.get(droneId);
    if (a === undefined) return false;
    let any = false;
    let k = 0;
    for (let i = 0; i < a.length && i < 31; i++) {
      const s = a[i]!;
      if (s === NOT_CHARGING) continue;
      let off = s - base;
      if (off < 0) off = 0;
      else if (off > 65_535) off = 65_535;
      if (off !== 0) any = true;
      out[k++] = off;
    }
    if (!any) out.length = 0;
    return any;
  }

  /** The ship left the world (death, eviction, shed): drop its charges. */
  forget(droneId: string): void {
    this.starts.delete(droneId);
  }

  /** The ship's key moved (an AI pilot took or gave back its controls): its
   *  charges go with it, so a charge in progress carries on. */
  moved(from: string, to: string): void {
    const a = this.starts.get(from);
    this.starts.delete(from);
    if (a !== undefined) this.starts.set(to, a);
    else this.starts.delete(to);
  }
}
