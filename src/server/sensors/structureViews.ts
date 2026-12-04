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
 *
 * Sensors B1c (same views, same beat): SHIP rows (`state.ships`) too. A
 * client holds its own ships' rows, its side's, and another side's while the
 * B1 verdict sends that ship (`hidesShip`: SEEN or FADING, allied, or inside
 * an eye on the spot for one the beat did not list). `ensure` also keeps the
 * hull the player flies in its view on every snapshot (a hull taken over
 * between beats), `shipRowCreated` puts a new row (a join or arrival) into
 * every view that may see it at once, and `sync` walks the rows per client.
 * A row of the client's own player is never removed. Guide:
 * docs/architecture/sensors.md "B1c ship rows per side".
 */
import { StateView } from '@colyseus/schema';
import { parseOwner } from '../../shared-types/relations.js';
import type { ShipState, StructureState } from '../rooms/schema/SectorState.js';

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
  /** B1c: the room's `state.ships` map (absent: ship rows are not filtered). */
  shipRows?(): ShipRows;
  /** B1c: is ship row `key` hidden from `side` (B1's verdict, `hidesHull`)?
   *  Only asked for another side's row. */
  hidesShip?(side: string, key: string, row: ShipState): boolean;
  /** B1c: the row of the hull player `playerId` flies, if any. */
  activeShipOf?(playerId: string): ShipState | undefined;
}

/** `state.ships` as the bookkeeping walks it (a `MapSchema<ShipState>`). */
export interface ShipRows {
  forEach(cb: (row: ShipState, key: string) => void): void;
}

export class StructureViews {
  /** Rows added to / removed from views by the last `sync` (counting tests, perf). */
  added = 0;
  removed = 0;
  /** B1c: ship rows added to / removed from views since the last `sync` began. */
  shipsAdded = 0;
  shipsRemoved = 0;
  private readonly sideOfClient = new WeakMap<StateView, string>();
  private readonly ownerSide = new Map<string, string>();
  /** B1c: the ship walk's current view, side, player and flown hull (`fillShip`, bound once, #14). */
  private fView: StateView | null = null;
  private fSide = '';
  private fPid = '';
  private fOwn: ShipState | undefined = undefined;

  constructor(private readonly h: StructureViewHost) {}

  /** `client`'s view, built and filled for `playerId`'s side on first use. */
  ensure(client: ViewClient, playerId: string): StateView {
    const side = this.sideOfOwner(playerId); // cached: no parse per snapshot (#14)
    let view = client.view;
    if (view === undefined || this.sideOfClient.get(view) !== side) {
      if (view === undefined) { view = new StateView(); client.view = view; }
      this.sideOfClient.set(view, side);
      this.fill(view, side, playerId);
    }
    // B1c: the hull the player flies is always in its view (taken over since the beat).
    const own = this.h.activeShipOf?.(playerId);
    if (own !== undefined && !view.has(own)) { view.add(own); this.shipsAdded++; }
    return view;
  }

  /** B1c: a new ship row `row` (key `key`): into every view that may see it, at once. */
  shipRowCreated(row: ShipState, key: string): void {
    if (this.h.shipRows === undefined) return;
    for (const c of this.h.clients()) {
      const v = c.view;
      if (v === undefined || v.has(row)) continue;
      const side = this.sideOfClient.get(v);
      const pid = this.h.playerOf(c.sessionId);
      if (side === undefined || pid === undefined) continue;
      if (this.shipKnown(row, key, side, pid, undefined)) { v.add(row); this.shipsAdded++; }
    }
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
    this.shipsAdded = 0;
    this.shipsRemoved = 0;
    for (const c of this.h.clients()) {
      const pid = this.h.playerOf(c.sessionId);
      if (pid === undefined) continue;
      const v = c.view;
      if (v === undefined || this.sideOfClient.get(v) !== this.sideOfOwner(pid)) { this.ensure(c, pid); continue; }
      this.fill(v, this.sideOfClient.get(v)!, pid);
    }
  }

  /** Add the rows `side` (client player `pid`) may know to `view`, remove the rest. */
  private fill(view: StateView, side: string, pid: string): void {
    this.fillStructures(view, side);
    const ships = this.h.shipRows?.();
    if (ships === undefined) return;
    this.fView = view; this.fSide = side; this.fPid = pid; this.fOwn = this.h.activeShipOf?.(pid);
    ships.forEach(this.fillShip);
    this.fView = null; this.fOwn = undefined;
  }

  /** B1c: one ship row against the current walk's view (bound once). */
  private readonly fillShip = (row: ShipState, key: string): void => {
    const view = this.fView!;
    const known = this.shipKnown(row, key, this.fSide, this.fPid, this.fOwn);
    const held = view.has(row);
    if (known && !held) { view.add(row); this.shipsAdded++; }
    else if (!known && held) { view.remove(row); this.shipsRemoved++; }
  };

  /** B1c: may a client of `side` (player `pid`, flying `own`) hold ship row `row`? */
  private shipKnown(row: ShipState, key: string, side: string, pid: string, own: ShipState | undefined): boolean {
    if (row.playerId === pid || row === own) return true; // your own: never hidden from you
    if (this.sideOfOwner(row.playerId !== '' ? row.playerId : key) === side) return true;
    return this.h.hidesShip?.(side, key, row) === false;
  }

  private fillStructures(view: StateView, side: string): void {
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
    if (s === undefined) {
      if (this.ownerSide.size >= 4096) this.ownerSide.clear(); // bounded (ship keys of ownerless hulls)
      s = parseOwner(owner).faction; this.ownerSide.set(owner, s);
    }
    return s;
  }
}
