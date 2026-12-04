/**
 * Sensors B1d: the `destroy` of a structure a side REMEMBERS but cannot see,
 * held until that side's memory learns of the death (B2.1's rule: once one of
 * its own eyes covers the remembered hull), then sent to that side's clients.
 * Before B1d it reached the side at once, telling the client of a death its
 * picture had not learned of. A side that never saw the structure gets nothing
 * (`SideEventGate`). Guide: docs/architecture/sensors.md "B1d leftovers per
 * side".
 *
 * The held message names the dead structure only: the shooter is blanked
 * (`shooterId: ''`), as the side did not see the kill. Records are pooled;
 * at most `MAX_HELD` deaths are held (the oldest is dropped past that: a side
 * that never looks again would otherwise keep it forever).
 */
import type { DestroyEvent } from '../../shared-types/messages.js';

/** Deaths held at once (bound; the oldest goes first). */
export const MAX_HELD = 256;

interface Held { msg: DestroyEvent; sides: string[] }

export class DeferredDeaths {
  private readonly held = new Map<number, Held>();
  private readonly pool: Held[] = [];

  get size(): number { return this.held.size; }

  /** Hold structure `entityId`'s death `msg` for `side` (once per side). */
  hold(entityId: number, msg: DestroyEvent, side: string): void {
    let d = this.held.get(entityId);
    if (d === undefined) {
      if (this.held.size >= MAX_HELD) this.drop(this.held.keys().next().value!); // rare: past the bound only
      d = this.pool.pop() ?? { msg: { type: 'destroy', targetId: '', shooterId: '' }, sides: [] };
      d.msg.targetId = msg.targetId;
      d.msg.shooterId = '';
      if (msg.vaporised === true) d.msg.vaporised = true; else delete d.msg.vaporised;
      this.held.set(entityId, d);
    }
    if (!d.sides.includes(side)) d.sides.push(side);
  }

  /** `side` has learned of `entityId`'s death: `send` its held message (if
   *  any) at once (the record is reused after), and forget it for the side. */
  learned(side: string, entityId: number, send: (msg: DestroyEvent) => void): boolean {
    const d = this.held.get(entityId);
    if (d === undefined) return false;
    const i = d.sides.indexOf(side);
    if (i < 0) return false;
    d.sides[i] = d.sides[d.sides.length - 1]!;
    d.sides.length--;
    send(d.msg);
    if (d.sides.length === 0) this.drop(entityId);
    return true;
  }

  private drop(entityId: number): void {
    const d = this.held.get(entityId);
    if (d === undefined) return;
    this.held.delete(entityId);
    d.sides.length = 0;
    this.pool.push(d);
  }
}
