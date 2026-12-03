/**
 * Sensors B2.2 (StateView trial): each client of a `sensors` room holds, in
 * its Colyseus `StateView`, exactly the structure rows (`state.structures`)
 * its side may know: its own side's, and another side's while the side's
 * picture has it SEEN or FADING (`canLockState`, the lock rule). GONE rows
 * leave the view, so the server stops sending a base the side cannot see.
 * Guide: docs/architecture/sensors.md "B2.2 StateView trial".
 *
 * Only a room whose state is `SensorsSectorState` (the `structures` map is
 * view-tagged) builds one; any other room has no views at all (unchanged).
 *
 * When rows move:
 *  - `ensure(client, playerId)`: a client's first sight (snapshot path or a
 *    beat) builds its view and fills it at once, so a joiner has its rows on
 *    the next patch.
 *  - `rowCreated`: a new row goes straight into its own side's views (a
 *    blueprint you place is in your grid state on the next patch).
 *  - `sync()`, once per sensor beat after the picture runs: add and remove
 *    rows per client to match the new picture.
 * A destroyed structure's row is deleted from the map by the room as before;
 * Colyseus sends that delete only to the views that held it.
 *
 * Cost: one pass over clients × structures per beat, one O(1) picture read
 * per (client, foreign structure); `view.add` / `view.remove` only on a
 * change (Colyseus allocates a small change record each). Owner → side is
 * cached (owner strings are interned per base).
 */
import { StateView } from '@colyseus/schema';
import { parseOwner } from '../../shared-types/relations.js';
import type { StructureState } from '../rooms/schema/SectorState.js';

/** A connected client as the view bookkeeping needs it (a Colyseus `Client`). */
export interface ViewClient {
  readonly sessionId: string;
  view?: StateView;
}

/** One structure as the bookkeeping reads it (a `StructureRecord`). */
export interface ViewStructure {
  readonly id: string;
  readonly owner: string;
  readonly stateKey?: string;
}

export interface StructureViewHost {
  /** The room's `state.structures` map. */
  rows(): { get(key: string): StructureState | undefined };
  structures(): Iterable<ViewStructure>;
  clients(): Iterable<ViewClient>;
  /** A session's playerId (undefined before it joined). */
  playerOf(sessionId: string): string | undefined;
  /** Does `side` see picture id `id` (SEEN or FADING)? */
  sees(side: string, id: string): boolean;
}

export class StructureViews {
  /** Rows added to / removed from views by the last `sync` (counting tests, perf). */
  added = 0;
  removed = 0;
  private readonly sideOfClient = new WeakMap<StateView, string>();
  private readonly ownerSide = new Map<string, string>();

  constructor(private readonly h: StructureViewHost) {}

  /** `client`'s view, built and filled for `playerId`'s side on first use. */
  ensure(client: ViewClient, playerId: string): StateView {
    const side = parseOwner(playerId).faction;
    let view = client.view;
    if (view !== undefined && this.sideOfClient.get(view) === side) return view;
    if (view === undefined) { view = new StateView(); client.view = view; }
    this.sideOfClient.set(view, side);
    this.fill(view, side);
    return view;
  }

  /** A new row `st` of a structure owned by `owner`: into its side's views at once. */
  rowCreated(st: StructureState, owner: string): void {
    const side = this.sideOfOwner(owner);
    for (const c of this.h.clients()) {
      const v = c.view;
      if (v !== undefined && this.sideOfClient.get(v) === side && !v.has(st)) v.add(st);
    }
  }

  /** One beat: every client's view to its side's current picture. */
  sync(): void {
    this.added = 0;
    this.removed = 0;
    for (const c of this.h.clients()) {
      const pid = this.h.playerOf(c.sessionId);
      if (pid === undefined) continue;
      const v = c.view;
      if (v === undefined || this.sideOfClient.get(v) !== parseOwner(pid).faction) { this.ensure(c, pid); continue; }
      this.fill(v, this.sideOfClient.get(v)!);
    }
  }

  /** Add the rows `side` may know to `view`, remove the rest. */
  private fill(view: StateView, side: string): void {
    const rows = this.h.rows();
    for (const rec of this.h.structures()) {
      const key = rec.stateKey;
      if (key === undefined) continue;
      const st = rows.get(key);
      if (st === undefined) continue;
      const known = this.sideOfOwner(rec.owner) === side || this.h.sees(side, rec.id);
      const held = view.has(st);
      if (known && !held) { view.add(st); this.added++; }
      else if (!known && held) { view.remove(st); this.removed++; }
    }
  }

  private sideOfOwner(owner: string): string {
    let s = this.ownerSide.get(owner);
    if (s === undefined) { s = parseOwner(owner).faction; this.ownerSide.set(owner, s); }
    return s;
  }
}
