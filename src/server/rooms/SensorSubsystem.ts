/**
 * Sensors S1a: the room side of the per-SIDE sensor picture. Once per
 * `SENSOR_BEAT_MS` of GAME time (#20, armed on the room's `gameClock`, so it
 * follows the sector's speed and stops while the sector sleeps) it lists
 * every eye and target into the `SensorPicture` and runs it.
 * Guide: docs/architecture/sensors.md.
 *
 * Sides reuse the faction model the control meter counts by
 * (`sectorLiveCounts.ts`): a pilot hull (active or lingering, so a player's
 * AI wingmen too) → `parseOwner(playerId).faction`; an NPC drone → its patrol
 * faction, else its kind's allegiance; a structure → `parseOwner(owner).faction`.
 *
 * Off unless the room's `sensors` switch is on (`sensorsOnFor`): a room with
 * it off never arms the beat, and `beat()` returns at once.
 */
import { isLingeringHull, isPilotedActive } from '../../core/entity/shipLiveness.js';
import { parseOwner, type AllianceProvider } from '../../shared-types/relations.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { shipSenses, structureSenses, type KindSenses } from '../../core/sensors/kindSenses.js';
import { BeatShips } from '../sensors/beatShips.js';
import { allegianceOfKind } from '../../shared-types/shipKinds.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE } from '../../shared-types/swarmWireFormat.js';
import type { SwarmEntityRegistry } from '../net/SwarmEntityRegistry.js';
import type { StructureRegistry } from '../structures/StructureRegistry.js';
import { SensorPicture } from '../sensors/SensorPicture.js';
import { SensorWireCache } from '../sensors/sensorWireCache.js';
import { SideFadingList } from '../sensors/sideFadingList.js';
import type { AiFadingList } from '../../core/contracts/IAiBehaviour.js';
import { PLAYERS_SIDE } from '../../shared-types/allegiances.js';
import { SideStructureMemory, type RememberedVisitor } from '../sensors/sideStructureMemory.js';
import { BaseClusters, type BaseClusterRec } from '../sensors/baseClusters.js';
import { SideMemoryWireCache } from '../sensors/sideMemoryWireCache.js';
import { SideStructureViews, hullPictureId, type SideStructureView } from '../sensors/sideStructureView.js';
import type { StructureMemoryWire } from '../../shared-types/sensors/structureMemoryWire.js';
import type { SensorWire } from '../../shared-types/sensors/sensorWire.js';
import { isSealedSectorKey } from './sealedSectors.js';
import { isContactLockKind } from '../../core/combat/lockState.js';
import { canLockState } from '../../shared-types/sensors/lockGate.js';
import { swarmLockId } from './lockSalvage.js';
import { StructureViews, type StructureViewHost, type ViewClient } from '../sensors/structureViews.js';
import { swarmWireEntityId } from '../sensors/sideStructureView.js';
import type { StructureMemo } from '../../shared-types/sensors/structureMemory.js';
import { isBroadcastingBase } from '../../shared-types/sensors/baseBroadcast.js';
import { sectorSideCounts, type SideKnowledge, type SideSectorCounts } from '../sensors/sideCounts.js';
import type { EyeCircles } from '../../core/sensors/placementSight.js';

import { SENSOR_FADING, SENSOR_SEEN } from '../../shared-types/sensors/spotting.js';
import { SHOT_SIGHT_MARGIN_U } from '../../shared-types/sensors/shotSight.js';
export { SENSOR_BEAT_MS } from '../../shared-types/sensors/spotting.js';
export { SideEventGate } from '../sensors/sideEventGate.js';

/** The `sensors` room switch: on for the sandbox and the battle rooms only
 *  (the sealed sectors) until the feature is tuned for the real galaxy. */
export function sensorsOnFor(sectorKey: string | null | undefined): boolean {
  return isSealedSectorKey(sectorKey);
}

/** The room's switch from its create options: `sensorsOnFor`, or a test room that opts in (netgate sensors-wall, B2.5). */
export function sensorsRoomOn(o: { sectorKey?: string | null; testMode?: boolean; sensors?: boolean }): boolean {
  return sensorsOnFor(o.sectorKey) || (o.testMode === true && o.sensors === true);
}

/** The welcome flag (#15/#16): the client learns the room's switch at join. */
export type SensorsWelcomeFields = { sensors?: true };
const SENSORS_WELCOME: SensorsWelcomeFields = Object.freeze({ sensors: true as const });
const NO_SENSORS_WELCOME: SensorsWelcomeFields = Object.freeze({});
const NO_MEMORY_WELCOME: { snsMem?: StructureMemoryWire } = Object.freeze({});

/** A pilot hull's liveness slice and identity (ShipState satisfies it). */
export interface SensorShipView {
  alive: boolean;
  isActive: boolean;
  playerId: string;
  kind: string;
}

/** What the subsystem reads from the room; getters read the live field. */
export interface SensorHost {
  /** Active pilots: playerId → SAB slot. */
  playerToSlot(): ReadonlyMap<string, number>;
  getActiveShip(playerId: string): SensorShipView | undefined;
  /** Lingering hulls (parked pilots, AI wingmen): ship key → SAB slot. */
  lingeringSlots(): ReadonlyMap<string, number>;
  ship(shipKey: string): SensorShipView | undefined;
  swarmRegistry: Pick<SwarmEntityRegistry, 'all' | 'get' | 'getByEntityId'>;
  structureRegistry: Pick<StructureRegistry, 'all'> & Partial<Pick<StructureRegistry, 'get'>>; // records carry `broadcastOff` (S9)
  /** An NPC drone's patrol faction, if it flies for one. */
  patrolFactionOf(droneId: string): string | undefined;
  sabF32(): Float32Array;
  /** Warp (TRAVELLING): a pilot or NPC on its run neither sees nor is seen. */
  isTravelling(id: string): boolean;
  now(): number;
  /** Sensors S3a/S3b: visit every COMPLETED lock: each is a sensor for its
   *  locker's side. Player and wingman machines by lock key (`locked`); AI
   *  pilots and ship / structure turrets by target id (`lockedOn`). */
  lockedTargets?(visitor: LockedVisitor): void;
  /** Sensors S3b: pilot `id`'s spectate-parked hull key (listed under it
   *  above), while the pilot has no active hull; else undefined. Turrets and
   *  AI pilot locks name that hull by the pilot's id. */
  parkedHullOf?(id: string): string | undefined;
  /** Sensors B2.1: a structure's current hull points (undefined = undamaged),
   *  for the side memory's remembered state. */
  structureHealth?(id: string): number | undefined;
  /** Sensors B2.6: an owner's display name as the structure rows carry it
   *  (cached per owner), for the remembered record; absent = ''. */
  ownerName?(owner: string): string;
}

/** `SensorHost.lockedTargets` visitor (the subsystem itself: no closure per beat).
 *  `locked`: a player's lock key (`s:<n>` / `p:<id>`), side = `parseOwner(lockerId)`.
 *  `lockedOn`: a picture id (drone, structure, pilot hull), side = `sideOf(lockerId)`. */
export interface LockedVisitor {
  locked(lockerId: string, key: string): void;
  lockedOn(lockerId: string, targetId: string): void;
}

/** Per-kind senses live in core (#15: the client's Command-view fog reads them too); re-exported here. */
export { shipSenses, structureSenses, type KindSenses };

export class SensorSubsystem implements LockedVisitor, SideKnowledge {
  readonly picture: SensorPicture;
  /** Sensors S10: each owner's structures as one far-seen cluster. */
  readonly clusters = new BaseClusters();
  private readonly wire: SensorWireCache;
  /** Sensors S7f: each hunting side's FADING ships, once per side per beat. */
  readonly fading: SideFadingList;
  private readonly memory: SideStructureMemory;
  /** Sensors B2.3: each side's remembered list on the wire (`snsMem`). */
  readonly memoryWire: SideMemoryWireCache;
  /** Sensors B2.4: per side, which structures it is sent live (swarm, aim). */
  readonly structureViews: SideStructureViews;
  private readonly shipCache = new Map<string, KindSenses>();
  private readonly structureCache = new Map<string, KindSenses>();
  /** Sensors B1: the ships listed on the last beat (the side views walk it). */
  readonly beatShips = new BeatShips();
  /** Sensors S9: this beat's broadcasting main buildings (reused, #14). */
  private readonly known: string[] = [];
  /** `p:<id>` lock key → picture id `<id>` (no slice per lock step, #14). */
  private readonly hullIds = new Map<string, string>();
  /** Sensors B2.2: per-client structure-row views (the room sets it when its state is view-tagged). */
  views: StructureViews | null = null;
  /** Sensors B1d: `side`'s memory has just learned of the death of remembered
   *  structure `entityId` (the room hands it to `SideEventGate.deathLearned`). */
  deathLearned: ((side: string, entityId: number) => void) | null = null;
  private readonly allies: AllianceProvider | undefined;

  /** `enabled`: the room switch (`sensorsOnFor`), set once at `onCreate`. */
  constructor(private readonly h: SensorHost, public enabled = false, allies?: AllianceProvider) {
    this.picture = new SensorPicture(allies);
    this.allies = allies;
    this.wire = new SensorWireCache(this.picture, h.swarmRegistry, this.clusters);
    this.fading = new SideFadingList(this.picture, {
      shipOf: (id, out) => {
        const r = h.swarmRegistry.get(id);
        if (r != null) {
          if (r.kind !== SWARM_KIND_DRONE) return false;
          out.allegiance = allegianceOfKind(r.shipKind); out.ownerId = null; // as `AiSwarmView.allegiance`
          return true;
        }
        const ship = h.getActiveShip(id) ?? h.ship(id);
        if (ship === undefined) return false;
        out.allegiance = PLAYERS_SIDE; out.ownerId = ship.playerId || id;
        return true;
      },
    });
    this.memory = new SideStructureMemory(this.picture, {
      swarmOf: (id) => h.swarmRegistry.get(id),
      sabF32: () => h.sabF32(),
      structureHealth: h.structureHealth === undefined ? undefined : (id) => h.structureHealth!(id),
      ownerName: h.ownerName === undefined ? undefined : (o) => h.ownerName!(o),
      learnedDeath: (side, eid) => this.deathLearned?.(side, eid), // B1d
    }, allies);
    const mem = this.memory, pic = this.picture;
    this.memoryWire = new SideMemoryWireCache({
      beat: () => pic.beat, stampOf: (side) => mem.stampOf(side), forEachRemembered: (side, v) => mem.forEachRemembered(side, v),
    });
    const reg = h.structureRegistry;
    this.structureViews = new SideStructureViews({
      beat: () => pic.beat,
      stateOf: (side, id) => pic.stateOf(side, id, pic.lastRunMs).state,
      structures: () => reg.all(),
      entityIdOf: (id) => h.swarmRegistry.get(id)?.entityId,
      idOfEntity: (eid) => h.swarmRegistry.getByEntityId(eid)?.id,
      ownerOf: reg.get === undefined ? undefined : (id) => reg.get!(id)?.owner,
      remembers: (side, eid) => mem.remembers(side, eid),
      structureEntityOf: (id) => { const r = h.swarmRegistry.get(id); return r != null && r.kind === SWARM_KIND_STRUCTURE ? r.entityId : -1; },
      // Sensors B1: ships.
      ships: () => this.beatShips,
      swarmEntityOf: (id) => { const r = h.swarmRegistry.get(id); return r != null && (r.kind === SWARM_KIND_STRUCTURE || r.kind === SWARM_KIND_DRONE) ? r.entityId : -1; },
      droneSideOf: (id) => { const r = h.swarmRegistry.get(id); return r != null && r.kind === SWARM_KIND_DRONE ? (h.patrolFactionOf(id) ?? allegianceOfKind(r.shipKind)) : undefined; },
      hullOf: (id) => h.getActiveShip(id) ?? h.ship(id),
      inEyeNow: (side, id) => this.inEyeNow(side, id), // B1b: on the spot
      shotSight: (side, x, y) => pic.sideEyeCovers(side, x, y, SHOT_SIGHT_MARGIN_U), // shots from the dark C
      shotClip: (side, x0, y0, x1, y1, out) => pic.sideEyeClip(side, x0, y0, x1, y1, SHOT_SIGHT_MARGIN_U, out), // D
    }, allies);
  }

  /** Set the room switch at `onCreate`. `hideLiveStructures` is a
   *  testMode-only hook (netgate `sensors-wall`, B2.5): no other-side
   *  structure is sent live, so every one reaches a side only through its
   *  remembered list. */
  configure(enabled: boolean, hideLiveStructures = false): void {
    this.enabled = enabled;
    this.structureViews.test.hideLive = enabled && hideLiveStructures;
  }

  /** Sensors B2.1: visit `side`'s remembered enemy structures (swarm
   *  entityId, last-seen record). Off: none. No allocation. */
  forEachRemembered(side: string, visitor: RememberedVisitor): void {
    this.memory.forEachRemembered(side, visitor);
  }

  /** Sensors B2.1: how many enemy structures `side` remembers. */
  rememberedCount(side: string): number {
    return this.memory.rememberedCount(side);
  }

  /** Sensors S1b: the snapshot's `sns` for `client` (playing as
   *  `playerId`): its side's full list on its first snapshot after each
   *  beat, else undefined. Off ⇒ always undefined (the wire is unchanged).
   *  B2.2: also builds the client's structure-row view on its first snapshot
   *  (B1c: and keeps the hull it flies in it, every snapshot). */
  wireFor(client: ViewClient, playerId: string): SensorWire | undefined {
    if (!this.enabled) return undefined;
    this.views?.ensure(client, playerId);
    return this.wire.wireFor(client, playerId);
  }

  /** Sensors B2.2: per-client structure-row views over the room's rows and
   *  clients; the structures and the side rule (SEEN or FADING) are ours.
   *  B1c: ship rows too (`ships`), by B1's per-side verdict (`hidesHull`). */
  attachViews(room: Pick<StructureViewHost, 'rows' | 'clients' | 'playerOf' | 'shipRows' | 'activeShipOf' | 'mineRows' | 'mines' | 'owners'>): void {
    const sv = this.structureViews;
    this.views = new StructureViews({
      rows: room.rows, clients: room.clients, playerOf: room.playerOf,
      structures: () => this.h.structureRegistry.all(),
      sees: (side, id) => this.sideSees(side, id),
      shipRows: room.shipRows, activeShipOf: room.activeShipOf,
      hidesShip: (side, key, row) => sv.forSide(side).hidesHull(hullPictureId(key, row), row.playerId || key),
      // B1d: mine rows (a mine's spot inside an eye of the side) and owner entries (memory owners too).
      mineRows: room.mineRows, mines: room.mines, owners: room.owners,
      eyeCovers: (side, x, y) => this.picture.sideEyeCovers(side, x, y, 0),
      forEachRememberedOwner: (side, visit) => { this.ownerVisit = visit; this.memory.forEachRemembered(side, this.rememberedOwner); this.ownerVisit = null; },
    });
  }

  /** B1d: `forEachRememberedOwner`'s memory visitor (bound once, #14). */
  private ownerVisit: ((owner: string) => void) | null = null;
  private readonly rememberedOwner = (memo: Readonly<StructureMemo>): void => { this.ownerVisit!(memo.owner); };

  /**
   * Sensors B1d: does `side` see point-event subject `id` (a structure or
   * drone record id, a `swarm-<n>` wire id, a pilot id or a hull key) with
   * its EYES, not by radar alone? Its own or an ally's: always; another
   * side's: only while its live pose is inside an eye of the side or an ally
   * (`inEyeNow`). A point event's spot follows the side's eyes, never its
   * radar (`SideEventGate.pointEvent`). O(1) lookups plus one cell walk.
   */
  pointSubjectSeen(side: string, id: string): boolean {
    const wire = swarmWireEntityId(id);
    const rid = wire >= 0 ? this.h.swarmRegistry.getByEntityId(wire)?.id : id;
    if (rid === undefined) return false;
    const st = this.h.structureRegistry.get?.(rid);
    const own = st !== undefined ? parseOwner(st.owner).faction : this.sideOf(rid);
    if (own === side || this.allies?.areAllied(side, own) === true) return true;
    return this.inEyeNow(side, rid);
  }

  /** Sensors B2.2 / B1c: a client has joined as `playerId`: build its view
   *  now, so the full state it is sent holds its own ship and side's rows. */
  joined(client: ViewClient, playerId: string | undefined): void {
    if (this.enabled && playerId !== undefined) this.views?.ensure(client, playerId);
  }

  /** Sensors B2.3: the snapshot's `snsMem` for `client`: its side's FULL
   *  remembered list, on the same snapshot as `sns`. Off ⇒ always undefined. */
  memoryWireFor(client: object, playerId: string): StructureMemoryWire | undefined {
    return this.enabled ? this.memoryWire.wireFor(client, playerId) : undefined;
  }

  /** Sensors B2.3: the joiner's side list for the welcome (#16). Off, or
   *  before the first beat: no field. */
  memoryWelcome(playerId: string): { snsMem?: StructureMemoryWire } {
    const w = this.enabled ? this.memoryWire.welcomeFor(playerId) : undefined;
    return w === undefined ? NO_MEMORY_WELCOME : { snsMem: w };
  }

  /** Sensors B2.4: the structure filter for a recipient playing as
   *  `playerId` (swarm records, `structureTargets`, `structureMountAngles`).
   *  Off ⇒ undefined: every stream is unchanged, byte for byte. */
  structureViewFor(playerId: string | undefined): SideStructureView | undefined {
    return this.enabled ? this.structureViews.forPlayer(playerId ?? '') : undefined;
  }

  /**
   * Sensors S12: this room's galaxy-map counts as `side` knows them
   * (`sectorSideCounts`); `NO_SIDE` for a viewer who is not logged in.
   * Switch off: null (the feed keeps the shared counts). Feed cadence only.
   */
  sideCounts(side: string): SideSectorCounts | null {
    return this.enabled ? sectorSideCounts(this.h, this, side) : null;
  }

  /** `SideKnowledge`: `side` is `owner` or allied with it. */
  isFriend(side: string, owner: string): boolean {
    return this.picture.isFriend(side, owner);
  }

  /** `SideKnowledge`: `side` SEES or sees FADING picture id `id`. */
  sees(side: string, id: string): boolean {
    return this.sideSees(side, id);
  }

  /** The welcome fields for this room's switch. */
  welcome(): SensorsWelcomeFields {
    return this.enabled ? SENSORS_WELCOME : NO_SENSORS_WELCOME;
  }

  /** One beat: list every eye and target, then decide the picture. */
  beat(): void {
    if (!this.enabled) return;
    const p = this.picture;
    const f = this.h.sabF32();
    p.begin();
    this.beatShips.begin();
    // Pilot hulls are not in the swarm registry or grid: walk them here.
    // ACTIVE hulls (isPilotedActive), skipping TRAVELLING ones.
    for (const [pid, slot] of this.h.playerToSlot()) {
      const ship = this.h.getActiveShip(pid);
      if (ship === undefined || !isPilotedActive(ship) || this.h.isTravelling(pid)) continue;
      this.addShip(pid, parseOwner(ship.playerId || pid).faction, ship.kind, f, slot, -1);
    }
    // LINGERING hulls (isLingeringHull): parked pilots and AI wingmen, on
    // their owner's side.
    for (const [key, slot] of this.h.lingeringSlots()) {
      const ship = this.h.ship(key);
      if (ship === undefined || !isLingeringHull(ship) || this.h.isTravelling(key)) continue;
      this.addShip(key, parseOwner(ship.playerId || key).faction, ship.kind, f, slot, -1);
    }
    // NPC drones: a registry record is live (evicted on death); warping
    // (TRAVELLING) bots are skipped.
    for (const rec of this.h.swarmRegistry.all()) {
      if (rec.kind !== SWARM_KIND_DRONE || this.h.isTravelling(rec.id)) continue;
      const side = this.h.patrolFactionOf(rec.id) ?? allegianceOfKind(rec.shipKind);
      this.addShip(rec.id, side, rec.shipKind ?? '', f, rec.slot, rec.entityId);
    }
    // Structures: registry membership = standing. A blueprint is a target
    // but no eye (nothing built to see with). S10: each also joins its
    // owner's cluster, listed after as one more target (sum of signatures).
    // B2.1: the same loop lists them for the side memory.
    this.clusters.begin();
    const known = this.known;
    known.length = 0;
    const mem = this.memory;
    mem.begin();
    for (const rec of this.h.structureRegistry.all()) {
      if (isBroadcastingBase(rec.kind, rec.broadcastOff)) known.push(rec.id);
      let s = this.structureCache.get(rec.kind);
      if (s === undefined) { s = structureSenses(rec.kind); this.structureCache.set(rec.kind, s); }
      const live = rec.isConstructed;
      const side = parseOwner(rec.owner).faction;
      p.add(rec.id, side, rec.x, rec.y, rec.radius, s.sig, live ? s.eye : 0, live ? s.radar : 0);
      this.clusters.add(rec.owner, rec.x, rec.y, rec.radius, s.sig);
      mem.note(rec, side);
    }
    this.clusters.finish(this.listCluster);
    const now = this.h.now();
    p.run(now);
    // Sensors S9: a broadcasting main building is KNOWN: SEEN by every side.
    for (let i = 0; i < known.length; i++) p.holdKnown(known[i]!);
    // Sensors S3a: a completed lock keeps its target SEEN for the locker's side.
    this.h.lockedTargets?.(this);
    // Sensors B2.1: each side's memory of enemy structures, from the final picture.
    mem.update(now);
    // B2.2: each client's structure rows follow the new picture.
    this.views?.sync();
  }

  /** Sensors S10: list one base cluster as a target (no eye, no radar). Bound once. */
  private readonly listCluster = (c: BaseClusterRec): void => {
    const b = c.box;
    this.picture.add(c.id, parseOwner(c.owner).faction, b.centreX, b.centreY, b.radius, b.signature, 0, 0);
  };

  /** `LockedVisitor`: one completed lock, a sensor for `lockerId`'s side. */
  locked(lockerId: string, key: string): void {
    const id = this.pictureIdOf(key);
    if (id !== null) this.picture.holdSeen(parseOwner(lockerId).faction, id);
  }

  /** `LockedVisitor` (S3b): an AI or turret lock on picture id `targetId`. */
  lockedOn(lockerId: string, targetId: string): void {
    this.picture.holdSeen(this.sideOf(lockerId), this.contactIdOf(targetId));
  }

  /** A turret / AI-pilot target id → its picture id: a spectate-parked
   *  pilot's id → its hull key (as `beat` lists it); anything else as is. */
  private contactIdOf(targetId: string): string {
    return this.h.parkedHullOf?.(targetId) ?? targetId;
  }

  /**
   * Sensors S3b: the side a locker sees for, as `beat` lists it: an NPC
   * drone → its patrol faction, else its kind's allegiance; a pilot hull
   * (by mirror key) → its owner's faction; anything else (a playerId, a
   * structure's owner string) → `parseOwner(id).faction`. O(1), no allocation.
   */
  sideOf(lockerId: string): string {
    const rec = this.h.swarmRegistry.get(lockerId);
    if (rec?.kind === SWARM_KIND_DRONE) return this.h.patrolFactionOf(lockerId) ?? allegianceOfKind(rec.shipKind);
    const ship = this.h.ship(lockerId);
    return parseOwner(ship !== undefined ? ship.playerId || lockerId : lockerId).faction;
  }

  /** Sensors S3b: does `side` SEE or see FADING picture id `targetId`
   *  (`canLockState`)? Callers check `enabled` first (switch off: always). */
  sideSees(side: string, targetId: string): boolean {
    return canLockState(this.picture.stateOf(side, targetId, this.h.now()).state);
  }

  /**
   * Sensors S3b (#19): `lockTrackable` for an AI pilot or a turret, by
   * picture id (a drone or structure record id, a pilot's id or hull key):
   * may `lockerId` start, or keep building, a lock on it? Switch off: always.
   * Callers skip non-contacts (missiles), which are never on a picture.
   */
  trackableOn(lockerId: string, targetId: string): boolean {
    return !this.enabled || this.sideSees(this.sideOf(lockerId), this.contactIdOf(targetId));
  }

  /**
   * Sensors S7a (#19): may AI pilot `observerId` (a drone id, a pilot id or an
   * AI-flown hull key) pick, chase or fight picture id `targetId`? Only while
   * its side SEES it now. FADING does not count: the brain steers on the
   * target's LIVE pose and has no last-known spot, so a FADING ghost would tell
   * it where the ship really is (a lock still builds through FADING,
   * `trackableOn`). S7d: the brain chases a FADING one only through
   * `aiLastKnown`'s spot. Switch off: always. O(1), no allocation.
   */
  aiSees(observerId: string, targetId: string): boolean {
    return !this.enabled || this.picture.stateOf(this.sideOf(observerId), targetId, this.h.now()).state === SENSOR_SEEN;
  }

  /**
   * Sensors S7d: while AI pilot `observerId`'s side sees picture id
   * `targetId` FADING, where it last SAW it (the pose on that beat, the
   * client ghost's spot, #15), into `out`. Never the live pose. False when
   * SEEN (the brain fights the live contact), GONE, never seen, or the switch
   * is off. S7f: `orGone` also answers GONE while the slot is listed (an
   * attack order's one sweep; dead or warped ships are not). O(1), no allocation.
   */
  aiLastKnown(observerId: string, targetId: string, out: { x: number; y: number }, orGone = false): boolean {
    if (!this.enabled) return false;
    const side = this.sideOf(observerId), id = this.contactIdOf(targetId);
    const st = this.picture.stateOf(side, id, this.h.now()).state;
    return (st === SENSOR_FADING || (orGone && st !== SENSOR_SEEN)) && this.picture.lastKnownInto(side, id, out);
  }

  /**
   * Sensors S7f: AI pilot `observerId`'s side's FADING ships with their
   * last-seen spots (`SideFadingList`: built on the side's first ask of a
   * beat, so only sides with a hunter pay). Undefined with the switch off.
   */
  aiFadingContacts(observerId: string): AiFadingList | undefined {
    return this.enabled ? this.fading.listFor(this.sideOf(observerId)) : undefined;
  }

  /**
   * Sensors S3a (#19): may `lockerId` start, or keep building, a lock on
   * `key`? Its side must SEE or see FADING the target (`canLockState`, the
   * client's predicate too, #15). Switch off, or neutral terrain (never on a
   * picture): always. The shared `stepLock` reads it as `trackable`.
   */
  lockTrackable(lockerId: string, key: string): boolean {
    if (!this.enabled) return true;
    const id = this.pictureIdOf(key);
    return id === null || this.sideSees(parseOwner(lockerId).faction, id);
  }

  /** Sensors S4: picture id `id`'s live position (a drone, an active pilot
   *  by pid, a lingering hull by key) from the SAB, into `out`; false when
   *  it has no slot. O(1), no allocation. */
  positionOf(id: string, out: { x: number; y: number }): boolean {
    const rec = this.h.swarmRegistry.get(id);
    const slot = rec != null ? rec.slot : (this.h.playerToSlot().get(id) ?? this.h.lingeringSlots().get(id));
    if (slot === undefined) return false;
    const f = this.h.sabF32(), b = slotBase(slot);
    out.x = f[b + SLOT_X_OFF]!; out.y = f[b + SLOT_Y_OFF]!;
    return true;
  }

  /**
   * Sensors B1b: is `id` (a structure or drone record id, a pilot id or a
   * hull key) inside an eye of `side` or an ally, at its LIVE pose, against
   * the last beat's eyes? The on-the-spot verdict of a ship or structure the
   * beat did not list (spawned, placed or arrived since). O(1) lookups plus
   * the picture's cell walk; no allocation.
   */
  inEyeNow(side: string, id: string): boolean {
    const st = this.h.structureRegistry.get?.(id);
    if (st !== undefined) return this.picture.sideEyeCovers(side, st.x, st.y, st.radius);
    if (!this.positionOf(id, this.pos)) return false;
    const rec = this.h.swarmRegistry.get(id);
    const kind = rec != null ? rec.shipKind ?? '' : (this.h.getActiveShip(id) ?? this.h.ship(id))?.kind ?? '';
    let s = this.shipCache.get(kind);
    if (s === undefined) { s = shipSenses(kind); this.shipCache.set(kind, s); }
    return this.picture.sideEyeCovers(side, this.pos.x, this.pos.y, s.sig);
  }

  private readonly pos = { x: 0, y: 0 };

  /**
   * Sensors S11b: list `owner`'s own eyes into `into` for the placement rule
   * (`core/sensors/placementSight.ts`), live now, not at the last beat, so the
   * client ghost (`placementSightFor`, the same set from its mirror) agrees
   * (#15): the owner's ACTIVE hull and LINGERING hulls (#17: TRAVELLING ones
   * skipped, as `beat`), and their BUILT structures, at the picture's eye
   * ranges. Only the owner's own (no allies: the client has no ally carrier).
   * Returns false when the switch is off (no sight rule). No allocation
   * beyond the registry's iterator, once per placement message.
   */
  listOwnerEyes(owner: string, into: EyeCircles): boolean {
    if (!this.enabled) return false;
    into.reset();
    const f = this.h.sabF32();
    const slot = this.h.playerToSlot().get(owner);
    const ship = slot === undefined ? undefined : this.h.getActiveShip(owner);
    if (ship !== undefined && isPilotedActive(ship) && !this.h.isTravelling(owner)) this.addEye(into, ship.kind, f, slot!);
    this.eyeOwner = owner; this.eyeInto = into; this.eyeF = f;
    this.h.lingeringSlots().forEach(this.lingeringEye);
    this.eyeInto = null;
    for (const rec of this.h.structureRegistry.all()) {
      if (rec.owner !== owner || !rec.isConstructed) continue;
      let s = this.structureCache.get(rec.kind);
      if (s === undefined) { s = structureSenses(rec.kind); this.structureCache.set(rec.kind, s); }
      into.add(rec.x, rec.y, s.eye);
    }
    return true;
  }

  private eyeOwner = '';
  private eyeInto: EyeCircles | null = null;
  private eyeF: Float32Array = new Float32Array(0);
  /** `listOwnerEyes`' LINGERING visitor (bound once, #14). */
  private readonly lingeringEye = (slot: number, key: string): void => {
    const ship = this.h.ship(key);
    if (ship === undefined || !isLingeringHull(ship) || this.h.isTravelling(key)) return;
    if ((ship.playerId || key) !== this.eyeOwner) return;
    this.addEye(this.eyeInto!, ship.kind, this.eyeF, slot);
  };

  private addEye(into: EyeCircles, kindId: string, f: Float32Array, slot: number): void {
    let s = this.shipCache.get(kindId);
    if (s === undefined) { s = shipSenses(kindId); this.shipCache.set(kindId, s); }
    const b = slotBase(slot);
    into.add(f[b + SLOT_X_OFF]!, f[b + SLOT_Y_OFF]!, s.eye);
  }

  /** A lock key's picture id:`s:<n>` → its drone or structure record id;
   *  `p:<id>` → the hull's mirror key. Null: terrain or unknown (not sensed). */
  private pictureIdOf(key: string): string | null {
    const n = swarmLockId(key);
    if (n >= 0) {
      const rec = this.h.swarmRegistry.getByEntityId(n);
      return rec !== null && isContactLockKind(rec.kind) ? rec.id : null;
    }
    if (key.charCodeAt(0) !== 112 /* p */ || key.charCodeAt(1) !== 58 /* : */) return null;
    let id = this.hullIds.get(key);
    if (id === undefined) {
      if (this.hullIds.size > 512) this.hullIds.clear();
      id = key.slice(2);
      this.hullIds.set(key, id);
    }
    return id;
  }

  private addShip(id: string, side: string, kindId: string, f: Float32Array, slot: number, entityId: number): void {
    let s = this.shipCache.get(kindId);
    if (s === undefined) { s = shipSenses(kindId); this.shipCache.set(kindId, s); }
    this.beatShips.add(id, side, entityId); // B1: the side views decide each ship once per beat
    const b = slotBase(slot);
    this.picture.add(id, side, f[b + SLOT_X_OFF]!, f[b + SLOT_Y_OFF]!, s.sig, s.sig, s.eye, s.radar);
  }
}
