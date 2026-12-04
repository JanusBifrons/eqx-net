/**
 * A2 (plan soft-leaping-truffle v2) — room-state `structures` (join payload +
 * delta patches) into `mirror.structures`, in place. Built once by
 * `ColyseusClient`; `syncStructures` calls `sync()` each snapshot. Callbacks
 * are bound once and nothing is allocated once every row exists (#14).
 *
 * Only CHANGED rows are decoded. The schema decoder's change feed
 * (`decoder.triggerChanges`, the hook colyseus.js's own `getStateCallbacks`
 * uses) names every instance a patch touched; a row is re-decoded when it (or
 * its `connTo` / `connSock` / `rigArms` array) is in that set, when it is new or replaced,
 * when its swarm kind changed (the rig clip needs it), or when the owner
 * tables changed. With no change feed (no schema serializer) every row is
 * decoded every sync, as before. Every row is still walked each sync, so the
 * mirror converges from room state alone (#16).
 */
import type { DeckPlatesMirror, RenderMirror, StructureRenderState } from '@core/contracts/IRenderer';
import type { StructureStateView } from '../../../shared-types/structureStateWire.js';
import { SWARM_KIND_STRUCTURE } from '../../../shared-types/swarmWireFormat.js';
import { decodeStructureState, emptyStructureRow } from '../structureStateDecode.js';
import { PlateSet } from '../../../core/hex/plateSet.js';

type StrMap = { forEach(cb: (v: string, k: string) => void): void };

/** The slice of `room.state` this sync reads. */
export interface StructureRoomState {
  structures?: { size: number; forEach(cb: (v: StructureStateView, k: string) => void): void };
  structureOwners?: StrMap;
  structureOwnerNames?: StrMap;
  /** Sensors B1d: a sensors room's owner table (index → { id, name }), per
   *  client view; the string tables above stay empty there. */
  structureOwnerRows?: { forEach(cb: (v: OwnerRowView, k: string) => void): void };
}

/** Sensors B1d: one owner entry (the server's `StructureOwnerState`). */
interface OwnerRowView { readonly id: string; readonly name: string }

/** The schema decoder's change hook (`@colyseus/schema` `Decoder`). */
type ChangeFeed = (changes: ReadonlyArray<{ readonly ref: unknown }>) => void;
interface DecoderHook { triggerChanges?: ChangeFeed }

/** The slice of the Colyseus room this sync reads. */
export interface StructureRoom { readonly state?: unknown }

const NO_ROWS: Map<number, StructureRenderState> = new Map();

export class StructureRowSync {
  /** Base platforms — the derived plate set, the same core module the server
   *  registry keeps (#15): refreshed as rows decode (owner / kind / pose) and
   *  leave. Read it; never write it. */
  readonly plates = new PlateSet<number>();
  /** entityId → generation last seen in room state (stale sweep). */
  private readonly gen = new Map<number, number>();
  private genN = 0;
  /** Sensors B2.2: structures whose row left while the side remembers them
   *  (the server hid the row): their pose entry is kept until the row comes
   *  back or the memory drops them. */
  private readonly held = new Set<number>();
  private map: Map<number, StructureRenderState> | null = null;
  /** entityId → the room-state row instance last decoded into its mirror row. */
  private readonly decodedRow = new Map<number, StructureStateView>();
  /** entityId → the swarm kind that decode used (rig clips need it). */
  private readonly decodedKind = new Map<number, string | undefined>();
  /** Schema instances touched by a patch since the last sync. */
  private readonly dirty = new Set<unknown>();
  /** Decode every row this sync (no change feed, or it was just (re)hooked). */
  private all = true;
  private decoder: DecoderHook | null = null;
  private hook: ChangeFeed | null = null;
  private lastMap: Map<number, StructureRenderState> | null = null;
  /** The plate-set version last written to `mirror.deckPlates`. */
  private deckPlatesVersion = -1;
  /** Writes one plate into `mirror.deckPlates` (bound once, #14). */
  private readonly writePlate = (_owner: string, i: number, j: number): void => {
    const dp = this.mirror.deckPlates!;
    const n = dp.count;
    if (2 * n + 2 > dp.ij.length) {
      // Grows on a plate-set change only (never per frame): double capacity.
      const grown = new Int32Array(dp.ij.length * 2);
      grown.set(dp.ij);
      dp.ij = grown;
    }
    dp.ij[2 * n] = i;
    dp.ij[2 * n + 1] = j;
    dp.count = n + 1;
  };

  constructor(
    private readonly mirror: RenderMirror,
    /** Interned owner tables (index → id / name), shared with `MineSync`. */
    private readonly owners: { ids: string[]; names: string[] },
  ) {}

  private readonly readOwner = (v: string, k: string): void => { this.owners.ids[Number(k)] = v; };
  private readonly readOwnerName = (v: string, k: string): void => { this.owners.names[Number(k)] = v; };
  /** Sensors B1d: an owner row; a changed one re-decodes every row (as a table change). */
  private readonly readOwnerRow = (v: OwnerRowView, k: string): void => {
    const i = Number(k);
    if (this.dirty.has(v) || this.owners.ids[i] !== v.id || this.owners.names[i] !== v.name) this.all = true;
    this.owners.ids[i] = v.id; this.owners.names[i] = v.name;
  };

  private readonly markDirty: ChangeFeed = (changes) => {
    for (let i = 0; i < changes.length; i++) this.dirty.add(changes[i]!.ref);
  };

  /** Hook the room's schema decoder (once per decoder). False ⇒ no feed. */
  private watch(room: StructureRoom): boolean {
    const dec = (room as { serializer?: { decoder?: DecoderHook } }).serializer?.decoder;
    if (!dec) {
      this.decoder = null;
      this.hook = null;
      return false;
    }
    if (dec === this.decoder && dec.triggerChanges === this.hook) return true;
    // New decoder, or someone replaced our hook: we may have missed changes.
    const prev = dec.triggerChanges;
    const mark = this.markDirty;
    // Chains any existing hook (colyseus.js state callbacks); built once per decoder.
    this.hook = prev ? (c) => { mark(c); prev(c); } : mark;
    dec.triggerChanges = this.hook;
    this.decoder = dec;
    this.dirty.clear();
    this.all = true;
    return true;
  }

  /** Decode one room-state row into its mirror row in place (changed rows only). */
  private readonly decodeRow = (v: StructureStateView, key: string): void => {
    const id = Number(key);
    const map = this.map!;
    let row = map.get(id);
    let fresh = false;
    if (!row) {
      row = emptyStructureRow();
      map.set(id, row);
      fresh = true;
    }
    const kind = this.mirror.swarm?.get(id)?.shipKind;
    const d = this.dirty;
    if (
      fresh || this.all || this.decodedRow.get(id) !== v || this.decodedKind.get(id) !== kind ||
      d.has(v) || d.has(v.connTo) || (v.connSock !== undefined && d.has(v.connSock)) ||
      (v.rigArms !== undefined && d.has(v.rigArms))
    ) {
      decodeStructureState(v, this.owners, row, kind);
      const sw = this.mirror.swarm?.get(id);
      this.plates.upsert(id, row.owner ?? '', kind, sw?.x ?? 0, sw?.y ?? 0);
      this.decodedRow.set(id, v);
      this.decodedKind.set(id, kind);
    }
    // Snapshot cosmetics are refilled after this pass (beam links, angles).
    row.turretTargetId = undefined;
    row.turretTargetPlayerId = undefined;
    row.miningTargetId = undefined;
    // Coastal defences — refilled from this snapshot's angles (empty = at rest).
    if (row.mountAngles) row.mountAngles.length = 0;
    this.gen.set(id, this.genN);
  };

  /** Mirror `state.structures` into `mirror.structures`; a row gone from room
   *  state is gone (with its pose entry: room state owns a structure's
   *  lifetime, the binary full refresh never sweeps structures). Sensors
   *  B2.2: a row the side still remembers was hidden, not removed: its pose
   *  entry stays until the row returns or the memory drops it. */
  sync(room: StructureRoom | null | undefined): void {
    this.syncRows(room);
    this.syncDeckPlates();
  }

  /**
   * Base platforms: copy the plate set into `mirror.deckPlates` (the same
   * mirror channel as the rows) when it changed (every room is a deck room).
   * An unchanged sync writes nothing.
   */
  private syncDeckPlates(): void {
    if (this.plates.version === this.deckPlatesVersion) return;
    this.deckPlatesVersion = this.plates.version;
    let dp: DeckPlatesMirror | undefined = this.mirror.deckPlates;
    if (!dp) { dp = { version: 0, count: 0, ij: new Int32Array(32) }; this.mirror.deckPlates = dp; }
    dp.version++;
    dp.count = 0;
    this.plates.forEachOwnerPlate(this.writePlate);
  }

  private syncRows(room: StructureRoom | null | undefined): void {
    const state = room?.state as StructureRoomState | undefined;
    const rows = state?.structures;
    if (!room || !this.watch(room)) this.all = true;
    // Owner names feed every row's `ownerName`: a table change re-decodes all.
    if (state?.structureOwners && this.dirty.has(state.structureOwners)) this.all = true;
    if (state?.structureOwnerNames && this.dirty.has(state.structureOwnerNames)) this.all = true;
    // Owners are few (one per base): re-read the tables each sync (no alloc —
    // writes into persistent arrays).
    state?.structureOwners?.forEach(this.readOwner);
    state?.structureOwnerNames?.forEach(this.readOwnerName);
    state?.structureOwnerRows?.forEach(this.readOwnerRow);
    if (!rows || rows.size === 0) {
      if (this.mirror.structures && this.mirror.structures.size > 0) this.mirror.structures.clear();
      this.gen.clear();
      this.decodedRow.clear();
      this.decodedKind.clear();
      this.dirty.clear();
      this.plates.clear();
      if (this.held.size > 0) this.sweepHeld(NO_ROWS);
      return;
    }
    let map = this.mirror.structures;
    if (!map) { map = new Map(); this.mirror.structures = map; }
    if (map !== this.lastMap) this.all = true; // a replaced mirror map holds none of our rows
    this.lastMap = map;
    this.map = map;
    this.genN++;
    rows.forEach(this.decodeRow);
    this.dirty.clear();
    this.all = false;
    for (const [id, g] of this.gen) {
      if (g === this.genN) continue;
      this.gen.delete(id);
      this.decodedRow.delete(id);
      this.decodedKind.delete(id);
      this.plates.remove(id);
      map.delete(id);
      if (this.remembered(id)) this.held.add(id); // hidden, not dead (B2.2)
      else this.dropPose(id);
    }
    if (this.held.size > 0) this.sweepHeld(map);
  }

  /** Sensors B2.2: does the side remember structure `id` (a stale image)? In a
   *  sensors room the server hides the rows a side cannot see, and a hidden row
   *  arrives as the same delete as a death; only the memory (B2.3) or the death
   *  path says it is gone. */
  private remembered(id: number): boolean {
    return this.mirror.sensors === true && this.mirror.sensorContacts?.memory.structures.has(id) === true;
  }

  /** A held pose entry goes when its row is back (it is live) or the memory
   *  drops the structure (a death the side learned of). */
  private sweepHeld(map: Map<number, StructureRenderState>): void {
    for (const id of this.held) {
      if (map.has(id)) this.held.delete(id);
      else if (!this.remembered(id)) { this.held.delete(id); this.dropPose(id); }
    }
  }

  private dropPose(id: number): void {
    const sw = this.mirror.swarm?.get(id);
    if (sw && sw.kind === SWARM_KIND_STRUCTURE) this.mirror.swarm!.delete(id);
  }
}
