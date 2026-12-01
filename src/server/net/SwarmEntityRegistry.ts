/**
 * Authoritative registry for swarm entities. Maps a stable string id (used by
 * AI / bus events / snapshot ring) to a dense `u16 entityId` (used on the
 * wire) and to a SAB slot (used for physics state). Holds the last-broadcast
 * pose per entity so the encoder can produce delta packets without scanning
 * Rapier on its own.
 *
 * Entity IDs are u16 (0..65534) to keep the binary packet stride minimal.
 * A freed id is NOT handed out again at once: every holder of a swarm target
 * (fleet Targets, locks, AI pilots, the client mirror) names it
 * `swarm-<entityId>`, and a capital's wreck pieces register on the tick it
 * dies, so LIFO reuse moved those holders onto another ship's wreck piece.
 * Fresh ids come first; once they run out, the longest-freed id is reused.
 * Slots are 0..MAX_ENTITIES-1, allocated by the SectorRoom slot pool.
 */

import type { Vec2 } from '../../core/swarm/asteroidShape.js';
import type { AsteroidResourceId } from '../../shared-types/asteroidResources.js';

export type SwarmKind =
  | 0 /* asteroid */
  | 1 /* drone */
  | 2 /* structure (GEP P4) */
  | 3 /* scrap (scrap-on-death Phase 2a) */
  | 4 /* capital wreck piece (capital destruction S2a; on the wire since S2b) */;

/** A capital wreck piece (capital destruction S2a). Since S2b it rides the
 *  binary swarm wire (`SWARM_KIND_WRECK`, wire v5) with its `wreckId`; the
 *  geometry travels as the `wrecks[]` snapshot descriptor. Persistence still
 *  skips it (S2c). */
export const SWARM_KIND_WRECK = 4 as const;

/** Liveness predicate for wreck pieces (invariant #17 analogue): a swarm
 *  record that is a capital's wreck piece — terrain, not a ship. Loops that
 *  must skip or special-case it name this. */
export function isWreckPiece(rec: { kind: number }): boolean {
  return rec.kind === SWARM_KIND_WRECK;
}


/** A cut-field rock the clients cannot draw from the seed alone, so it rides
 *  the swarm wire by its key: awake (moving), or re-cut off its cut pose (C2
 *  deep sleep). Every other field rock stays off the wire. */
export function fieldRockOnWire(rec: { fieldAwake?: boolean; fieldMoved?: boolean }): boolean {
  return rec.fieldAwake === true || rec.fieldMoved === true;
}

/** A loot pod (the shared predicate): nobody's shot lands on it. */
export { isLootPod, isWeaponTransparent } from '../../shared-types/swarmWireFormat.js';

export interface SwarmEntityRecord {
  id: string;
  /** P2c — an asteroid's resource (rock / ice / crystal-veined); rides the
   *  shared subtype byte for kind 0. Absent ⇒ rock. */
  asteroidResource?: AsteroidResourceId;
  entityId: number;
  slot: number;
  kind: SwarmKind;
  /** Collision radius — shipped on the wire and used by the server hitscan path. */
  radius: number;
  /** Structures (kind 2, phase V): the NEAREST-QUARTER footprint's half
   *  extents (`structureHalfExtents`), for range shapes and the broadphase.
   *  Weapon hits use `hitParts`. */
  halfW?: number;
  halfH?: number;
  /** Structures: the weapon-hit parts, CCW polygons in the KIND frame, turned
   *  by the body's angle on the one polygon path (`wreckRayHit` /
   *  `wreckSweepHit`, `structureHitParts`). A gate's are its posts and towers
   *  (a shot through the open gap passes) then its door leaves, re-posed in
   *  place (`writeDoorLeafParts`); a plain kind's are its footprint box. */
  hitParts?: ReadonlyArray<ReadonlyArray<Vec2>>;
  /** Farthest `hitParts` reach from the centre (door travel included). */
  hitBound?: number;
  /** Polygon vertices in entity-local space, populated for kind=0 asteroids
   *  whose collider is a convex hull. Used by the polygon-aware hit resolver
   *  in `SectorRoom.handleFire`. The same array is the one passed to the
   *  physics worker at spawn time — single source of truth per asteroid. */
  vertices?: ReadonlyArray<Vec2>;
  /** Ship-kind id (e.g. 'fighter' / 'scout' / 'heavy'), only meaningful when
   *  `kind === 1` (drone). Asteroids carry no kind. Encoded on the wire as a
   *  u8 index into `SHIP_KINDS_LIST`; client renders the matching silhouette
   *  + colour. */
  shipKind?: string;
  /** Scrap-component index (scrap-on-death Phase 2a), only meaningful when
   *  `kind === 3` (scrap). Selects WHICH scrap group of the parent ship-kind
   *  (`shipKind` carries the parent id) this piece is — the index into
   *  `shipScrapGroups(parentKind)`. Encoded on the wire as the trailing u8 at
   *  `SWARM_REC_COMPONENT_INDEX_OFF`; absent / 0 for every other kind. */
  componentIndex?: number;
  /** Wreck pieces (kind 4): the wreck this piece belongs to (u16, the key of
   *  its `wrecks[]` snapshot descriptor). Encoded at `SWARM_REC_WRECK_ID_OFF`. */
  wreckId?: number;
  /** Asteroids (kind 0): the u16 shape seed (`asteroidShapeSeed(id)`), from
   *  the stable `id`, never `entityId`. Encoded at `SWARM_REC_SHAPE_SEED_OFF`. */
  shapeSeed?: number;
  /** Cut-field rock (macro terrain plan v2): every client cuts it from the
   *  field seed, so the swarm wire and the sector save skip it. */
  fieldRock?: boolean;
  /** A field rock's key (`rockKey`), for the wire once it is awake. */
  fieldKey?: number;
  /** A field rock a ship rammed: now a dynamic body, on the swarm wire
   *  (flag FIELD_ROCK + key) until its chunk unloads. Still never saved. */
  fieldAwake?: boolean;
  /** A field rock re-cut where it was left, off its cut pose (C2 deep sleep):
   *  a fixed body, but on the swarm wire by its key like an awake one, since
   *  every client cuts it at its cut pose (`fieldRockOnWire`). */
  fieldMoved?: boolean;
  /** A field rock's centre where the field cut it (angle 0): its rest frame,
   *  where its ore is sampled (`CutFieldSubsystem.oreAtCentre`, `oreAtRest`). */
  restX?: number;
  restY?: number;
  /** Wreck pieces (kind 4) and cut-field rocks (kind 0, `fieldRock`, when
   *  their outline split): the convex parts, body-local math-up, CCW. Weapon
   *  hits refine the bounding circle to these (the same parts the physics
   *  body is built from). Wreck-only rules test `isWreckPiece`, never this. */
  wreckParts?: ReadonlyArray<ReadonlyArray<Vec2>>;
  /** Finite mineable resource pool (WS-4 / R2.27), only set for `kind === 0`
   *  asteroids — seeded from the silhouette area at spawn (`asteroidResources`).
   *  A Miner draws this down via `drawAsteroidResources`; an exhausted asteroid
   *  (`resources <= 0`) stops yielding but stays a solid obstacle (combat NEVER
   *  touches it — only mining). `resourcesMax` is the seed value (for the
   *  inspector / a remaining-fraction readout). Server-side state; surfaced to
   *  the client on a JSON slice in WS-4 Phase 6 (no `SWARM_WIRE_VERSION` bump). */
  resources?: number;
  resourcesMax?: number;
  /** Living World P4a — a NAMED ELITE (kind 1 only): its display name and its
   *  boosted hull max (read via `droneMaxHealthOf`). Absent for ordinary NPCs. */
  elite?: { name: string; maxHealth: number; bounty: number };
  /** Last pose actually included in a swarm packet, for delta detection.
   *  v3 (2026-05-09 AI lockstep) adds `angvel` so the encoder ships when a
   *  drone's spin rate changes even if its position is steady — the client AI
   *  needs the live `self.angvel` to feed the same damping term the server's
   *  AI uses. Pre-v3 the field was missing from the wire and from the delta
   *  detector; the client's drone angvel free-ran and AI torque diverged. */
  lastBroadcast: { x: number; y: number; angle: number; angvel: number };
  /** Phase: shield — true while this drone's shield is 0 (hull exposed).
   *  Maintained by SectorRoom at the shield 0-cross/restore; the swarm
   *  encoder ORs it into recordFlags bit 1. */
  shieldDown: boolean;
  /** Last sleeping flag included in a swarm packet, for transition detection. */
  lastBroadcastSleeping: boolean;
  /** Tick when this entity was last shipped in a packet. Used by sweepers later. */
  lastBroadcastTick: number;
}

const QUANT_POS = 0.05;   // 5 cm
const QUANT_ANGLE = 0.005; // ~0.3°
const QUANT_ANGVEL = 0.05; // ~3°/s; below this drones spin slowly enough that one-tick lag is invisible

/**
 * Speed (u/s, taxicab) above which we skip the quantisation check entirely
 * and ship pose every tick. Below this we treat the entity as effectively
 * stationary — pose updates are gated by quantisation. This keeps the wire
 * idle while asteroids drift below sub-quant velocities, but a thrusting
 * drone stays smooth (no freeze-burst chunking).
 */
const MOVING_SPEED_TAXI = 0.5;

export class SwarmEntityRegistry {
  private readonly byId = new Map<string, SwarmEntityRecord>();
  private readonly byEntityId = new Map<number, SwarmEntityRecord>();
  /** Freed ids, oldest first (FIFO from `freeHead`). */
  private readonly freeEntityIds: number[] = [];
  private freeHead = 0;
  private nextEntityId = 0;
  /** Bumped on every register/unregister, so a per-tick cache (the
   *  projectile broadphase) can tell when membership changed mid-tick. */
  version = 0;

  /** `idLimit`: ids run 0..idLimit-1 (u16 wire; tests pass a small one). */
  constructor(private readonly idLimit = 65535) {}

  /** Allocate an entityId: a never-used one while any remain, else the
   *  longest-freed one (see the header: never the one just freed). */
  private allocEntityId(): number {
    if (this.nextEntityId < this.idLimit) return this.nextEntityId++;
    if (this.freeHead < this.freeEntityIds.length) {
      const id = this.freeEntityIds[this.freeHead++]!;
      if (this.freeHead > 1024 && this.freeHead * 2 > this.freeEntityIds.length) {
        const q = this.freeEntityIds;
        q.copyWithin(0, this.freeHead);
        q.length -= this.freeHead;
        this.freeHead = 0;
      }
      return id;
    }
    throw new Error('SwarmEntityRegistry: exhausted u16 entity id space');
  }

  register(id: string, slot: number, kind: SwarmKind, radius: number, x: number, y: number, angle: number): SwarmEntityRecord {
    if (this.byId.has(id)) {
      throw new Error(`SwarmEntityRegistry: id "${id}" already registered`);
    }
    const entityId = this.allocEntityId();
    const record: SwarmEntityRecord = {
      id,
      entityId,
      slot,
      kind,
      radius,
      lastBroadcast: { x, y, angle, angvel: 0 },
      shieldDown: false,
      lastBroadcastSleeping: false,
      lastBroadcastTick: -1,
    };
    this.byId.set(id, record);
    this.byEntityId.set(entityId, record);
    this.version++;
    return record;
  }

  unregister(id: string): SwarmEntityRecord | null {
    const rec = this.byId.get(id);
    if (!rec) return null;
    this.byId.delete(id);
    this.byEntityId.delete(rec.entityId);
    this.freeEntityIds.push(rec.entityId);
    this.version++;
    return rec;
  }

  get(id: string): SwarmEntityRecord | null {
    return this.byId.get(id) ?? null;
  }

  getByEntityId(entityId: number): SwarmEntityRecord | null {
    return this.byEntityId.get(entityId) ?? null;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  size(): number {
    return this.byId.size;
  }

  /** Visit every record in registration order with no iterator allocation
   *  (Map.forEach), for per-tick callers that pass a bound visitor (#14). */
  forEachRecord(visit: (rec: SwarmEntityRecord) => void): void {
    this.byId.forEach(visit);
  }

  /** Iterate all registered records in registration order. */
  *all(): IterableIterator<SwarmEntityRecord> {
    for (const rec of this.byId.values()) yield rec;
  }

  /**
   * Returns true if (x,y,angle) differs from `lastBroadcast` by more than the
   * quantisation epsilons OR if the entity is currently moving. The velocity
   * gate is the fix for Defect 2 in the 5c-stabilise plan: when a drone is
   * accelerating its per-tick deltas dip below the quantisation threshold for
   * 2-3 ticks at a time, then jump above; the client saw freeze-burst-freeze.
   * Below MOVING_SPEED_TAXI the entity is treated as stationary and the
   * quantisation gate suppresses chatter.
   */
  static poseChanged(
    rec: SwarmEntityRecord,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angvel: number,
  ): boolean {
    if (Math.abs(vx) + Math.abs(vy) > MOVING_SPEED_TAXI) return true;
    return (
      Math.abs(rec.lastBroadcast.x - x) >= QUANT_POS ||
      Math.abs(rec.lastBroadcast.y - y) >= QUANT_POS ||
      Math.abs(rec.lastBroadcast.angle - angle) >= QUANT_ANGLE ||
      Math.abs(rec.lastBroadcast.angvel - angvel) >= QUANT_ANGVEL
    );
  }
}

export const SWARM_MOVING_SPEED_TAXI = MOVING_SPEED_TAXI;
export const SWARM_QUANT_ANGVEL = QUANT_ANGVEL;
