/**
 * Sensors S1b: a side's picture on the wire. ONE shared source for the
 * server encoder (`src/server/sensors/sensorWireCache.ts`) and the client
 * table (`SensorContactTable`, below) (#15). Guide:
 * docs/architecture/sensors.md "On the wire".
 *
 * Shape (`SnapshotMessage.sns`): flat pairs `[id, code, id, code, ...]`, the
 * recipient side's FULL list of non-own contacts that are SEEN or FADING.
 * Anything absent is GONE (or never seen). `id` is a swarm entityId (number:
 * drones and structures, as the binary swarm channel names them) or a pilot
 * hull's mirror key (string: playerId while flown, shipInstanceId while
 * parked or AI-flown). `code` 0 = SEEN; 1..40 = FADING, age
 * `(code - 1) / SENSOR_AGE_STEPS` game seconds (#20).
 *
 * The full list rides one snapshot per recipient per sensor beat (1 Hz of
 * game time), so a late joiner has it on its first snapshot (#16) and a lost
 * one is repaired by the next beat. Absent = no change.
 *
 * Sensors S10: base blips ride the same list as ONE trailing array after the
 * pairs, `[owner, code, x, y, size, ...]` (`baseCluster.ts`); a pre-S10
 * reader walks pairs while `i + 1 < length` and never reaches it.
 */
import { FADE_SECONDS, SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN, type SensorState } from './spotting.js';
import { SensorGhosts } from './sensorGhosts.js';
import { StructureMemory } from './structureMemory.js';
import { adoptStructureMemory } from './structureMemoryWire.js';
import { BaseBlipMemory } from './baseBlipMemory.js';
import { BASE_BLIP_STRIDE, type BaseBlipWire } from './baseCluster.js';

/** FADING age steps per game second on the wire (0.25 s). */
export const SENSOR_AGE_STEPS = 4;
/** Highest FADING code (age just under `FADE_SECONDS`). */
export const SENSOR_MAX_FADE_CODE = FADE_SECONDS * SENSOR_AGE_STEPS;
/** No code: the contact is GONE and is not sent. */
export const SENSOR_NO_CODE = -1;

/** The wire list: `[id, code, ...]` pairs, then (S10) at most one trailing
 *  base-blip array. */
export type SensorWire = Array<number | string | BaseBlipWire>;

/** Code for a contact in `state`, `ageSec` game seconds since last seen. */
export function encodeContactCode(state: SensorState, ageSec: number): number {
  if (state === SENSOR_SEEN) return 0;
  if (state !== SENSOR_FADING) return SENSOR_NO_CODE;
  const step = Math.floor((ageSec > 0 ? ageSec : 0) * SENSOR_AGE_STEPS);
  return 1 + (step < SENSOR_MAX_FADE_CODE - 1 ? step : SENSOR_MAX_FADE_CODE - 1);
}

/** The state a received code stands for. */
export function codeState(code: number | undefined): SensorState {
  if (code === 0) return SENSOR_SEEN;
  return code !== undefined && code >= 1 && code <= SENSOR_MAX_FADE_CODE ? SENSOR_FADING : SENSOR_GONE;
}

/** A received code that means FADING (S2 ghost bookkeeping). */
export function isFadingCode(code: number): boolean {
  return code >= 1 && code <= SENSOR_MAX_FADE_CODE;
}

/** The FADING age (game seconds) a code carries; 0 for SEEN. */
export function codeAgeSec(code: number): number {
  return code >= 1 ? (code - 1) / SENSOR_AGE_STEPS : 0;
}

/**
 * The client's copy of its side's picture (one per connection, on the render
 * mirror next to `localLockedBy`). `apply` replaces it with a received list;
 * reads are O(1). `now` is the client's GAME clock (#20), so a FADING age
 * counts up at the sector's speed between beats.
 */
/** Each table's game clock, kept off the instance (structured clone). */
const CLOCKS = new WeakMap<SensorContactTable, () => number>();

export class SensorContactTable {
  /** Swarm entityId → code. */
  readonly swarm = new Map<number, number>();
  /** Pilot hull mirror key → code. */
  readonly ships = new Map<string, number>();
  /** Game ms the current list arrived; NaN before the first. */
  receivedAt = NaN;
  /** S2: `elapsedSec()` as of this frame (`tick`), a plain field so the
   *  worker renderer's structured clone of the mirror can read it. */
  elapsed = 0;
  /** S2: where each FADING contact was last seen (`freezeSensorGhosts`). */
  readonly ghosts = new SensorGhosts();
  /** S8: what each enemy structure looked like when last SEEN (`rememberStructures`). */
  readonly memory = new StructureMemory();
  /** B2.3: true once the server's side memory (`snsMem`) has been adopted:
   *  `memory` is then the server's list and the client stops deriving it. */
  memoryFromServer = false;
  /** S10: cluster owner → code, the base blips on the current list. */
  readonly bases = new Map<string, number>();
  /** S10: where each base blip was last known (kept after it leaves the list). */
  readonly baseMemory = new BaseBlipMemory();

  constructor(now: () => number) {
    // Not an own field: the table rides the render mirror to the desktop
    // worker renderer by structured clone, which cannot copy a function.
    CLOCKS.set(this, now);
  }

  private now(): number {
    return CLOCKS.get(this)!();
  }

  /** Once a frame: refresh `elapsed`. */
  tick(): void {
    this.elapsed = this.elapsedSec();
  }

  /** Take a received list (absent = no change). */
  apply(wire: SensorWire | undefined): void {
    if (!Array.isArray(wire)) return; // absent (no change) or malformed: snapshots have no zod schema
    this.swarm.clear();
    this.ships.clear();
    this.bases.clear();
    for (let i = 0; i + 1 < wire.length; i += 2) {
      const id = wire[i]!, code = wire[i + 1];
      if (typeof code !== 'number') continue;
      if (typeof id === 'number') this.swarm.set(id, code);
      else if (typeof id === 'string') this.ships.set(id, code);
    }
    this.receivedAt = this.now();
    const tail = wire.length % 2 === 1 ? wire[wire.length - 1] : undefined;
    if (Array.isArray(tail)) this.applyBlips(tail, this.receivedAt);
  }

  /** S10: the trailing base-blip array. */
  private applyBlips(b: BaseBlipWire, nowMs: number): void {
    for (let i = 0; i + BASE_BLIP_STRIDE <= b.length; i += BASE_BLIP_STRIDE) {
      const owner = b[i], code = b[i + 1], x = b[i + 2], y = b[i + 3], size = b[i + 4];
      if (typeof owner !== 'string' || typeof code !== 'number' || typeof x !== 'number' || typeof y !== 'number' || typeof size !== 'number') continue;
      const state = codeState(code);
      if (state === SENSOR_GONE) continue;
      this.bases.set(owner, code);
      this.baseMemory.note(owner, state, codeAgeSec(code), x, y, size, nowMs);
    }
  }

  /** B2.3: take the server's remembered list (absent or malformed = no change). */
  adoptMemory(wire: unknown): void {
    if (adoptStructureMemory(this.memory, wire)) this.memoryFromServer = true;
  }

  /** Forget everything (a new room). */
  reset(): void {
    this.memoryFromServer = false;
    this.swarm.clear();
    this.ships.clear();
    this.receivedAt = NaN;
    this.elapsed = 0;
    this.ghosts.clear();
    this.memory.clear();
    this.bases.clear();
    this.baseMemory.clear();
  }

  /** Game seconds since the current list arrived (0 before any). */
  elapsedSec(): number {
    const at = this.receivedAt;
    if (!(at === at)) return 0;
    const d = (this.now() - at) / 1000;
    return d > 0 ? d : 0;
  }
}
