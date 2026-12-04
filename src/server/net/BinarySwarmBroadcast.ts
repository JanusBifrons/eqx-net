/**
 * Binary swarm broadcast — encodes the swarm subset of SAB into a fixed-stride
 * binary packet and ships it via `client.send('swarm', buf)`. Bypasses
 * Colyseus MapSchema entirely so 500-entity broadcasts don't pay the schema
 * patch cost.
 *
 * Phase 5c is broadcast-all (every entity to every client every tick or as a
 * delta). The Interest Grid in 5d narrows that to a per-client subset.
 *
 * Source of truth for poses is the SAB written by the physics worker. The
 * registry only stores per-record metadata (id, kind, last-broadcast pose,
 * sleeping bit) — never the live position.
 */
import {
  SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF, SLOT_ANGLE_OFF, SLOT_ANGVEL_OFF, SLOT_FLAGS_OFF,
  FLAG_SLEEPING, slotBase, MAX_ENTITIES, SEQLOCK_IDX, TICK_IDX,
} from '../../shared-types/sabLayout.js';
import {
  SWARM_HEADER_BYTES, SWARM_RECORD_BYTES,
  SWARM_REC_ANGVEL_OFF,
  SWARM_REC_RADIUS_OFF,
  SWARM_REC_SHIP_KIND_OFF,
  SWARM_REC_COMPONENT_INDEX_OFF,
  SWARM_REC_WRECK_ID_OFF,
  SWARM_FLAG_FULL,
  SWARM_RECORD_FLAG_SLEEPING,
  SWARM_RECORD_FLAG_SHIELD_DOWN,
  SWARM_RECORD_FLAG_FIELD_ROCK,
  SWARM_WIRE_VERSION,
  swarmPacketSize,
} from '../../shared-types/swarmWireFormat.js';
import { shipKindToIndex, isShipKindId } from '../../shared-types/shipKinds.js';
import { asteroidResourceIndex } from '../../shared-types/asteroidResources.js';
import { structureKindToIndex, isStructureKindId } from '../../shared-types/structureKinds.js';
import { SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE, SWARM_KIND_SCRAP, SWARM_KIND_WRECK } from '../../shared-types/swarmWireFormat.js';
import { SwarmEntityRegistry, fieldRockOnWire, type SwarmEntityRecord } from './SwarmEntityRegistry.js';
import { STRUCTURE_OUT_OF_INTEREST_FULL_EVERY } from '../../shared-types/structureStateWire.js';
import type { SwarmStructureFilter } from '../sensors/sideStructureView.js';

/** Tick cadence at which a full snapshot is forced regardless of changes. */
const FULL_SNAPSHOT_INTERVAL_TICKS = 60;

/**
 * How often out-of-interest entities still get shipped to a given client. At
 * 60 Hz this is once every 100 ms, plenty for a sprite living at the edge of
 * vision that the client is barely looking at.
 */
const DECIMATION_TICKS = 6;

/**
 * Pre-allocated single packet buffer, sized for the worst case of every
 * registered entity in one packet. 24 bytes/record × 1024 + 8-byte header
 * fits in one buffer; the encoder reuses it every tick.
 */
export class BinarySwarmBroadcast {
  private readonly buf: ArrayBuffer;
  private readonly view: DataView;
  private readonly bufU8: Uint8Array;

  constructor() {
    const cap = swarmPacketSize(MAX_ENTITIES);
    this.buf = new ArrayBuffer(cap);
    this.view = new DataView(this.buf);
    this.bufU8 = new Uint8Array(this.buf);
  }

  /**
   * Encode a packet for the given registry, optionally filtered by per-client
   * interest. Returns a `Uint8Array` view onto the internal buffer truncated
   * to the packet's actual size, or `null` if there's nothing worth shipping
   * this tick.
   *
   * Phase 5d adds the `inInterest` parameter — a set of dense u16 entity ids
   * the client wants at full fidelity (the 9-cell window from `SpatialGrid`).
   * Out-of-interest entities are still shipped every `DECIMATION_TICKS` so
   * the client has a stale-but-present pose if the local ship suddenly moves
   * toward them. Pass `undefined` to disable filtering (broadcast-all, the
   * Phase 5c path before the grid was wired).
   *
   * **Important**: when filtering is enabled, the encoder no longer mutates
   * `rec.lastBroadcast*` from a single shared encode pass — different clients
   * see different last-broadcast frames depending on their interest window.
   * The bookkeeping is therefore *only* updated based on what was actually
   * shipped to *this* client. To keep delta detection conservative and
   * correct, the per-client encoder writes are based on a passed-in
   * "lastBroadcast" snapshot that tracks per-(client, entity) state. For now
   * (Phase 5d) we keep the registry-level last-broadcast as a lower-bound
   * heuristic shared across clients — entities are slightly more likely to
   * be re-shipped on a delta than strictly necessary, but it's safe.
   *
   * Mutates each shipped record's `lastBroadcast` / `lastBroadcastSleeping` /
   * `lastBroadcastTick` so subsequent calls produce correct deltas.
   */
  encode(
    registry: SwarmEntityRegistry,
    sabF32: Float32Array,
    sabU32: Uint32Array,
    serverTick: number,
    inInterest?: Set<number>,
    /** The physics tick the SAB poses stand for (`sabPoseTick`), written as
     *  the packet's tick: the client stamps samples by it. Absent ⇒ `serverTick`. */
    poseTick?: number,
    /** Sensors B2.4 (sensors rooms only): the recipient side's structure
     *  filter (B1: ship drones too). One it hides is left out; one it revealed this beat
     *  rides every decimation tick. Absent ⇒ unchanged, byte for byte. */
    structures?: SwarmStructureFilter,
  ): Uint8Array | null {
    if (registry.size() === 0) return null;

    const isFullSnapshot = serverTick % FULL_SNAPSHOT_INTERVAL_TICKS === 0;
    // A2 — sleeping, out-of-interest STRUCTURES ride only every Nth full refresh.
    const structureFullThisFrame = isFullSnapshot &&
      Math.floor(serverTick / FULL_SNAPSHOT_INTERVAL_TICKS) % STRUCTURE_OUT_OF_INTEREST_FULL_EVERY === 0;
    const decimationTickThisFrame = serverTick % DECIMATION_TICKS === 0;
    let count = 0;
    let writeOffset = SWARM_HEADER_BYTES;

    for (const rec of registry.all()) {
      // Cut-field rocks: every client cuts them from the field seed itself;
      // only one they can't (awake, or left off its cut pose) rides the wire,
      // by its key.
      if (rec.fieldRock === true && !fieldRockOnWire(rec)) continue;
      let revealed = false;
      if (structures !== undefined && (rec.kind === SWARM_KIND_STRUCTURE || rec.kind === SWARM_KIND_DRONE)) { // B1: ship drones too
        if (structures.hides(rec.entityId, rec.id)) continue;
        revealed = decimationTickThisFrame && structures.revealed(rec.entityId);
      }
      const fieldKey = rec.fieldRock === true && rec.fieldKey !== undefined ? rec.fieldKey : -1;
      const base = slotBase(rec.slot);
      const x = sabF32[base + SLOT_X_OFF]!;
      const y = sabF32[base + SLOT_Y_OFF]!;
      const angle = sabF32[base + SLOT_ANGLE_OFF]!;
      const flagsWord = sabU32[base + SLOT_FLAGS_OFF]!;
      const sleeping = (flagsWord & FLAG_SLEEPING) !== 0;

      const vx = sabF32[base + SLOT_VX_OFF]!;
      const vy = sabF32[base + SLOT_VY_OFF]!;
      const angvel = sabF32[base + SLOT_ANGVEL_OFF]!;

      const sleepChanged = sleeping !== rec.lastBroadcastSleeping;
      const poseChanged = SwarmEntityRegistry.poseChanged(rec, x, y, angle, vx, vy, angvel);

      // Phase 5d interest filtering. Entities outside the per-client window
      // still ship at decimated cadence so the client has a recent-enough
      // pose if its window suddenly shifts (e.g. fast travel, teleport).
      const inInterestForThisClient = !inInterest || inInterest.has(rec.entityId);
      const decimatedShip = !inInterestForThisClient && decimationTickThisFrame;

      // Sleeping entities drop out entirely on subsequent ticks unless they
      // wake. The transition tick (sleeping became true) still ships once so
      // the client can freeze interpolation at the final pose.
      //
      // Decimated ships are UNCONDITIONAL on the decimation tick (not gated
      // by poseChanged). Reason: rec.lastBroadcast is shared across all
      // clients, so an entity that just shipped to client A would look
      // "unchanged" to the encoder when it gets to client B — but B may have
      // never seen any pose for that entity at all if it's been out of
      // interest. Shipping unconditionally bounds wire cost trivially
      // (entities × clients × 24 B / DECIMATION_TICKS) and removes a class
      // of subtle "stale pose" bugs around interest-window crossings.
      let include = false;
      if (revealed) {
        include = true;
      } else if (isFullSnapshot) {
        include = rec.kind !== SWARM_KIND_STRUCTURE || !sleeping || inInterestForThisClient || structureFullThisFrame || sleepChanged;
      } else if (sleepChanged) {
        include = true;
      } else if (sleeping) {
        include = false; // already shipped on transition; stay quiet
      } else if (inInterestForThisClient) {
        include = poseChanged;
      } else if (decimatedShip) {
        include = true;
      } else {
        include = false;
      }

      if (!include) continue;

      // Per-record header.
      this.view.setUint16(writeOffset + 0, rec.entityId, true);
      this.view.setUint8(writeOffset + 2, rec.kind);
      let recFlags = sleeping ? SWARM_RECORD_FLAG_SLEEPING : 0;
      if (rec.shieldDown) recFlags |= SWARM_RECORD_FLAG_SHIELD_DOWN;
      if (fieldKey >= 0) recFlags |= SWARM_RECORD_FLAG_FIELD_ROCK;
      this.view.setUint8(writeOffset + 3, recFlags);
      this.view.setFloat32(writeOffset + 4, x, true);
      this.view.setFloat32(writeOffset + 8, y, true);
      this.view.setFloat32(writeOffset + 12, sleeping ? 0 : vx, true);
      this.view.setFloat32(writeOffset + 16, sleeping ? 0 : vy, true);
      this.view.setFloat32(writeOffset + 20, angle, true);
      // v3 (2026-05-09 AI lockstep): angvel is required so the client AI's
      // damping term `1.5·ω` matches the server's. Sleeping packets zero ω
      // alongside vx/vy so the client doesn't keep spinning a body the server
      // says is at rest.
      this.view.setFloat32(writeOffset + SWARM_REC_ANGVEL_OFF, sleeping ? 0 : angvel, true);
      this.view.setFloat32(writeOffset + SWARM_REC_RADIUS_OFF, rec.radius, true);
      // Trailing byte: the shared subtype index. For a DRONE it's the
      // ship-kind index into SHIP_KINDS_LIST; for a STRUCTURE it's the
      // structure-kind index into STRUCTURE_KINDS_LIST; for a SCRAP piece it's
      // the PARENT ship-kind index into SHIP_KINDS_LIST (the composite the
      // scrap broke off of). The byte is shared — the client decoder demuxes
      // on `kind`. Asteroids write 0 (the decoder ignores the byte for kind=0).
      let shipKindIdx = 0;
      if (rec.kind === SWARM_KIND_DRONE && rec.shipKind && isShipKindId(rec.shipKind)) {
        shipKindIdx = shipKindToIndex(rec.shipKind);
      } else if (rec.kind === SWARM_KIND_STRUCTURE && rec.shipKind && isStructureKindId(rec.shipKind)) {
        shipKindIdx = structureKindToIndex(rec.shipKind);
      } else if ((rec.kind === SWARM_KIND_SCRAP || rec.kind === SWARM_KIND_WRECK) && rec.shipKind && isShipKindId(rec.shipKind)) {
        shipKindIdx = shipKindToIndex(rec.shipKind);
      } else if (rec.kind === 0 && rec.asteroidResource !== undefined) {
        // P2c — an asteroid's resource kind (rock = 0 is the default byte).
        shipKindIdx = asteroidResourceIndex(rec.asteroidResource);
      }
      // v7: an awake field rock's key fills +32/+33/+34 instead.
      // (`rockKey` packing: chunk-x byte, chunk-y byte, index u16; the
      // decoder's `fieldRockKeyFromWire` reverses it.)
      if (fieldKey >= 0) {
        this.view.setUint8(writeOffset + SWARM_REC_SHIP_KIND_OFF, (fieldKey >>> 24) & 0xff);
        this.view.setUint8(writeOffset + SWARM_REC_COMPONENT_INDEX_OFF, (fieldKey >>> 16) & 0xff);
        this.view.setUint16(writeOffset + SWARM_REC_WRECK_ID_OFF, fieldKey & 0xffff, true);
      } else {
        this.view.setUint8(writeOffset + SWARM_REC_SHIP_KIND_OFF, shipKindIdx);
        // v4: componentIndex — which scrap group of the parent ship-kind this
        // piece is. Meaningful ONLY for kind=scrap; 0 for every other record.
        this.view.setUint8(writeOffset + SWARM_REC_COMPONENT_INDEX_OFF, rec.componentIndex ?? 0);
        // v5: the wreck a wreck piece belongs to (capital destruction S2b);
        // v6: an asteroid's shape seed (macro terrain 1a); 0 otherwise.
        this.view.setUint16(
          writeOffset + SWARM_REC_WRECK_ID_OFF,
          rec.kind === SWARM_KIND_WRECK ? (rec.wreckId ?? 0) : rec.kind === 0 ? (rec.shapeSeed ?? 0) : 0,
          true,
        );
      }
      writeOffset += SWARM_RECORD_BYTES;

      // Update bookkeeping so future deltas are computed against this pose.
      rec.lastBroadcast.x = x;
      rec.lastBroadcast.y = y;
      rec.lastBroadcast.angle = angle;
      rec.lastBroadcast.angvel = sleeping ? 0 : angvel;
      rec.lastBroadcastSleeping = sleeping;
      rec.lastBroadcastTick = serverTick;
      count++;
    }

    if (count === 0) return null;

    // Header.
    this.view.setUint8(0, SWARM_WIRE_VERSION);
    this.view.setUint8(1, isFullSnapshot ? SWARM_FLAG_FULL : 0);
    this.view.setUint16(2, count, true);
    this.view.setUint32(4, (poseTick ?? serverTick) >>> 0, true);

    return this.bufU8.subarray(0, writeOffset);
  }
}

/**
 * The physics tick the SAB poses currently stand for. The room and the
 * physics worker run separate 60 Hz loops; the room's `serverTick` is read at
 * the top of its update, and the worker may publish the next step before the
 * encoder reads the poses (the fleet-melee residual pop: 8.7 % of packets
 * repeated a tick, 8.4 % skipped one, and the repeats carried the NEXT step's
 * poses). Read right before encoding, waiting out a write in progress (the
 * seqlock is odd only for the worker's short publish).
 */
export function sabPoseTick(sabU32: Uint32Array, fallback: number): number {
  for (let i = 0; i < 10_000; i++) {
    const seq = Atomics.load(sabU32, SEQLOCK_IDX);
    if ((seq & 1) !== 0) continue;
    const tick = Atomics.load(sabU32, TICK_IDX);
    if (Atomics.load(sabU32, SEQLOCK_IDX) === seq) return tick > 0 ? tick : fallback;
  }
  return fallback;
}

export type SwarmEncoder = BinarySwarmBroadcast;
export type { SwarmEntityRecord };
