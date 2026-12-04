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
 *
 * Sensors B1d (same views, same beat): MINE rows (`state.mines`) and the
 * OWNER rows (`structureOwnerRows`, a sensors room's owner table). A client
 * holds its own side's mines, and another side's mine while its side sees the
 * mine's LAYER (SEEN or FADING, the structure rule: the field goes with the
 * base) or one of its (or an ally's) eyes covers the mine's spot (the B1b
 * point rule). It holds the owner entry of every owner a row in its view names
 * (structure, mine, ship), of its own player, and of every structure in its
 * side's memory list; nothing else. Guide: "B1d leftovers per side".
 */
import { StateView } from '@colyseus/schema';
import { parseOwner } from '../../shared-types/relations.js';
import type { MineState, ShipState, StructureState } from '../rooms/schema/SectorState.js';
import type { ViewOwners } from '../rooms/structureOwnerTable.js';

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
  /** B1d: the room's `state.mines` map (absent: mine rows are not filtered). */
  mineRows?(): { get(key: string): MineState | undefined };
  /** B1d: the laid mines by id (the row key). */
  mines?(): { forEach(cb: (m: ViewMine, key: string) => void): void; get(key: string): ViewMine | undefined };
  /** B1d: does an eye of `side` or an ally cover (x, y) on the last beat? Absent: never. */
  eyeCovers?(side: string, x: number, y: number): boolean;
  /** B1d: the owner table (absent, or no rows: owner entries are not filtered). */
  owners?(): ViewOwners;
  /** B1d: visit the owner of each structure in `side`'s memory list. */
  forEachRememberedOwner?(side: string, visit: (owner: string) => void): void;
}

/** B1d: one laid mine as the bookkeeping reads it (a `MineRecord`). */
export interface ViewMine {
  readonly owner: string;
  /** The layer's structure record id (its picture id). */
  readonly layerId: string;
  readonly x: number;
  readonly y: number;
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
  /** B1d: mine and owner rows added to / removed from views since the last `sync` began. */
  minesAdded = 0;
  minesRemoved = 0;
  ownersAdded = 0;
  ownersRemoved = 0;
  private readonly sideOfClient = new WeakMap<StateView, string>();
  private readonly ownerSide = new Map<string, string>();
  /** B1c: the ship walk's current view, side, player and flown hull (`fillShip`, bound once, #14). */
  private fView: StateView | null = null;
  private fSide = '';
  private fPid = '';
  private fOwn: ShipState | undefined = undefined;
  /** B1d: the walk's owner table and mine rows; owner index → stamp of the walk that wants it. */
  private fOwners: ViewOwners | undefined = undefined;
  private fMineRows: { get(key: string): MineState | undefined } | undefined = undefined;
  private want = new Int32Array(16);
  private wantStamp = 0;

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
      if (this.shipKnown(row, key, side, pid, undefined)) { v.add(row); this.shipsAdded++; this.addOwner(v, row.playerId); }
    }
  }

  /** B1d: a newly laid mine's row `row` (key `key`): into every view that may see it, at once. */
  mineRowCreated(row: MineState, key: string): void {
    const m = this.h.mines?.().get(key);
    if (m === undefined) return;
    for (const c of this.h.clients()) {
      const v = c.view;
      if (v === undefined || v.has(row)) continue;
      const side = this.sideOfClient.get(v);
      if (side === undefined || !this.mineKnown(m, side)) continue;
      v.add(row); this.minesAdded++;
      this.addOwner(v, m.owner);
    }
  }

  /** A new row `st` of a structure owned by `owner`: into its side's views at once. */
  rowCreated(st: StructureState, owner: string): void {
    const side = this.sideOfOwner(owner);
    for (const c of this.h.clients()) {
      const v = c.view;
      if (v !== undefined && this.sideOfClient.get(v) === side && !v.has(st)) { v.add(st); this.addOwner(v, owner); }
    }
  }

  /** One beat: every client's view to its side's current picture. */
  sync(): void {
    this.added = 0;
    this.removed = 0;
    this.shipsAdded = 0;
    this.shipsRemoved = 0;
    this.minesAdded = 0; this.minesRemoved = 0;
    this.ownersAdded = 0; this.ownersRemoved = 0;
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
    const owners = this.h.owners?.();
    this.fOwners = owners !== undefined && owners.count() > 0 && owners.rowAt(0) !== undefined ? owners : undefined;
    if (this.fOwners !== undefined) { this.wantStamp++; this.markOwner(pid); }
    this.fView = view; this.fSide = side; this.fPid = pid;
    this.fillStructures(view, side);
    const ships = this.h.shipRows?.();
    if (ships !== undefined) {
      this.fOwn = this.h.activeShipOf?.(pid);
      ships.forEach(this.fillShip);
      this.fOwn = undefined;
    }
    const mineRows = this.h.mineRows?.();
    if (mineRows !== undefined) {
      this.fMineRows = mineRows;
      this.h.mines?.().forEach(this.fillMine);
      this.fMineRows = undefined;
    }
    if (this.fOwners !== undefined) {
      this.h.forEachRememberedOwner?.(side, this.markOwner);
      this.fillOwners(view, this.fOwners);
      this.fOwners = undefined;
    }
    this.fView = null;
  }

  /** B1d: may a client of `side` hold mine `m`'s row? Own side, its layer known, or its spot in an eye. */
  private mineKnown(m: ViewMine, side: string): boolean {
    return this.sideOfOwner(m.owner) === side || this.h.sees(side, m.layerId) || this.h.eyeCovers?.(side, m.x, m.y) === true;
  }

  /** B1d: one mine against the current walk's view (bound once). */
  private readonly fillMine = (m: ViewMine, key: string): void => {
    const row = this.fMineRows!.get(key);
    if (row === undefined) return;
    const view = this.fView!;
    const known = this.mineKnown(m, this.fSide);
    const held = view.has(row);
    if (known && !held) { view.add(row); this.minesAdded++; }
    else if (!known && held) { view.remove(row); this.minesRemoved++; }
    if (known) this.markIdx(row.ownerIdx ?? 0);
  };

  /** B1d: the walk wants owner `owner`'s entry (bound once; the memory visitor too). */
  private readonly markOwner = (owner: string): void => {
    const i = this.fOwners?.indexOf(owner);
    if (i !== undefined) this.markIdx(i);
  };

  private markIdx(i: number): void {
    if (this.fOwners === undefined) return;
    if (i >= this.want.length) { const g = new Int32Array(Math.max(i + 1, this.want.length * 2)); g.set(this.want); this.want = g; }
    this.want[i] = this.wantStamp;
  }

  /** B1d: add the owner entries the walk wants to `view`, remove the rest. */
  private fillOwners(view: StateView, owners: ViewOwners): void {
    const n = owners.count(), stamp = this.wantStamp, want = this.want;
    for (let i = 0; i < n; i++) {
      const row = owners.rowAt(i);
      if (row === undefined) continue;
      const wanted = i < want.length && want[i] === stamp;
      const held = view.has(row);
      if (wanted && !held) { view.add(row); this.ownersAdded++; }
      else if (!wanted && held) { view.remove(row); this.ownersRemoved++; }
    }
  }

  /** B1d: a row that joined `view` between beats brings its owner's entry. */
  private addOwner(view: StateView, owner: string): void {
    if (owner === '') return;
    const t = this.h.owners?.();
    const i = t?.indexOf(owner);
    const row = i === undefined ? undefined : t!.rowAt(i);
    if (row !== undefined && !view.has(row)) { view.add(row); this.ownersAdded++; }
  }

  /** B1c: one ship row against the current walk's view (bound once). */
  private readonly fillShip = (row: ShipState, key: string): void => {
    const view = this.fView!;
    const known = this.shipKnown(row, key, this.fSide, this.fPid, this.fOwn);
    const held = view.has(row);
    if (known && !held) { view.add(row); this.shipsAdded++; }
    else if (!known && held) { view.remove(row); this.shipsRemoved++; }
    if (known && this.fOwners !== undefined && row.playerId !== '') this.markOwner(row.playerId);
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
      if (known) this.markIdx(st.ownerIdx ?? 0);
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
