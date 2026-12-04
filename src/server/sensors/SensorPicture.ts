/**
 * The per-SIDE sensor picture (sensors plan, slice S1a). Guide:
 * docs/architecture/sensors.md. Rule: `shared-types/sensors/spotting.ts`.
 *
 * Each beat the feed lists every entity once (`add`): its side, pose, hull
 * radius, signature and, for an eye, its eye and radar ranges. `run` then
 * decides, per (side, target), whether the side spotted the target this beat
 * and records the game time (and pose, S7d) it did. Reads (`stateOf`, `lastSeenAt`) are O(1)
 * and allocate nothing.
 *
 * Cost: eyes are bucket-sorted per side into coarse cells (`PICTURE_CELL`,
 * one sorted Float64Array, no hash maps). A target tests each cell of each
 * other side by its box first: a cell is skipped when it is beyond both its
 * widest eye and its longest radar reach, accepted whole when even its far
 * corner is inside its shortest radar reach, and only otherwise are its eyes
 * tested one by one. A fleet is a handful of cells, so the work is about
 * targets × sides × occupied cells, never every eye × every target.
 *
 * Memory (#14): typed arrays reused every beat. They grow (doubling) only
 * past their high-water mark, never per beat. Identity maps (`id → slot`,
 * `faction → side`) gain an entry only when a new entity or side appears.
 */
import { Rng, fnv1a32, fnvMixU32 } from '../../core/random/rng.js';
import { detectionRange } from '../../shared-types/sensors/sensorRanges.js';
import {
  contactState,
  edgeDistance,
  needsRoll,
  spotChance,
  spotOutcome,
  withinEye,
  SENSOR_GONE,
  SENSOR_SEEN,
  type SensorState,
} from '../../shared-types/sensors/spotting.js';
import { NO_ALLIANCES, type AllianceProvider } from '../../shared-types/relations.js';
import { spanAddCircle, spanBegin, spanEnd, type SightSpan } from '../../core/sensors/sightSpan.js';

/** Coarse cell (u) eyes are bucketed into: 8 swarm-grid cells (`CELL_SIZE`). */
export const PICTURE_CELL = 16_384;
/** Cell coords are clamped to ±CELL_HALF (10 bits): ±8.4 million u. */
const CELL_HALF = 512;
const CELL_SPAN = 1024;
/** Entity index field of a sort key (16 bits). */
const IDX_SPAN = 65_536;
const MAX_ENTITIES = IDX_SPAN;
const DICE_SALT = fnv1a32('sensor-dice');

/** What `stateOf` returns: a reused object, read it at once. */
export interface ContactRead {
  state: SensorState;
  /** Seconds of game time since the side last spotted it (0 while it is its own). */
  ageSec: number;
}

/** Work counters for the last beat (tests and the bench read them). */
export interface PictureStats {
  beats: number;
  entities: number;
  eyes: number;
  sides: number;
  cellTests: number;
  eyeTests: number;
  rolls: number;
}

function cellOf(v: number): number {
  const c = Math.floor(v / PICTURE_CELL);
  return c < -CELL_HALF ? -CELL_HALF : c > CELL_HALF - 1 ? CELL_HALF - 1 : c;
}

/** Visitor for `forEachContact` (a long-lived object: no closure per call). */
export interface ContactSink {
  contact(id: string, state: SensorState, ageSec: number): void;
}

export class SensorPicture {
  // ── identity (persists across beats) ──────────────────────────────────
  private readonly slotOf = new Map<string, number>();
  private slotIds: (string | undefined)[] = [];
  private freeSlots: number[] = [];
  private slotHigh = 0;
  private slotCap = 0;
  private slotHash = new Uint32Array(0);
  private slotSide = new Int32Array(0);
  /** Beat the slot was last listed in (a slot missing from a beat is freed). */
  private slotBeat = new Int32Array(0);
  private readonly sideOf = new Map<string, number>();
  private readonly sideNames: string[] = [];
  private sideHash = new Uint32Array(0);
  private sideCap = 0;
  /** [side * slotCap + slot]: game ms last spotted (NaN = never). */
  private lastSeen = new Float64Array(0);
  /** [side * slotCap + slot]: beat it was last spotted. */
  private seenBeat = new Int32Array(0);
  /** [side * slotCap + slot]: its pose on that beat (sensors S7d: the AI's
   *  last-known spot, the client's ghost). Written with `lastSeen`. */
  private lastX = new Float64Array(0);
  private lastY = new Float64Array(0);
  /** Slot → its entity index on the current beat (for a hold's pose). */
  private slotEnt = new Int32Array(0);

  // ── this beat's entities ──────────────────────────────────────────────
  private n = 0;
  private entCap = 0;
  private eSlot = new Int32Array(0);
  private eSide = new Int32Array(0);
  private eX = new Float64Array(0);
  private eY = new Float64Array(0);
  private eR = new Float64Array(0);
  private eSig = new Float64Array(0);
  private eEye = new Float64Array(0);
  private eRadar = new Float64Array(0);
  private nEyes = 0;

  // ── this beat's cells ─────────────────────────────────────────────────
  private keys = new Float64Array(0);
  private cX0 = new Float64Array(0);
  private cY0 = new Float64Array(0);
  private cStart = new Int32Array(0);
  private cEnd = new Int32Array(0);
  private cMaxEye = new Float64Array(0);
  private cMaxRadar = new Float64Array(0);
  private cMinRadar = new Float64Array(0);
  /** Eye entity indices in sorted (side, cell) order. */
  private order = new Int32Array(0);
  private sideCellStart = new Int32Array(0);
  private sideCellEnd = new Int32Array(0);

  private beatIndex = 0;
  /** Game ms of the last `run` (NaN before the first). */
  lastRunMs = NaN;
  private readonly rng = new Rng(0);
  private readonly read: ContactRead = { state: SENSOR_GONE, ageSec: 0 };
  readonly stats: PictureStats = { beats: 0, entities: 0, eyes: 0, sides: 0, cellTests: 0, eyeTests: 0, rolls: 0 };

  constructor(private readonly allies: AllianceProvider = NO_ALLIANCES) {
    this.growEntities(1024);
    this.growSlots(1024);
    this.growSides(8);
  }

  /** Start listing this beat's entities. */
  begin(): void {
    this.n = 0;
    this.nEyes = 0;
    this.beatIndex++;
  }

  /**
   * List one entity for this beat. `side` is its owner's faction (allies
   * share through the `AllianceProvider`). `eye` / `radar` are 0 for an
   * entity that is only a target (a blueprint, say).
   */
  add(id: string, side: string, x: number, y: number, radius: number, signature: number, eye: number, radar: number): void {
    if (this.n >= MAX_ENTITIES) return;
    if (this.n >= this.entCap) this.growEntities(this.entCap * 2);
    const s = this.sideIndex(side);
    const slot = this.slotIndex(id);
    if (this.slotBeat[slot] === this.beatIndex) return; // listed twice: keep the first
    this.slotBeat[slot] = this.beatIndex;
    this.slotSide[slot] = s;
    const i = this.n++;
    this.slotEnt[slot] = i;
    this.eSlot[i] = slot; this.eSide[i] = s;
    this.eX[i] = x; this.eY[i] = y; this.eR[i] = radius; this.eSig[i] = signature;
    this.eEye[i] = eye; this.eRadar[i] = radar;
    if (eye > 0 || radar > 0) this.nEyes++;
  }

  /** Decide this beat's picture at game time `nowMs`. */
  run(nowMs: number): void {
    const st = this.stats;
    st.beats++; st.entities = this.n; st.eyes = this.nEyes; st.sides = this.sideNames.length;
    st.cellTests = 0; st.eyeTests = 0; st.rolls = 0;
    this.lastRunMs = nowMs;
    this.releaseMissing();
    this.buildCells();
    const nSides = this.sideNames.length;
    for (let i = 0; i < this.n; i++) {
      const slot = this.eSlot[i]!;
      const own = this.eSide[i]!;
      for (let s = 0; s < nSides; s++) {
        let seen = s === own || this.allies.areAllied(this.sideNames[s]!, this.sideNames[own]!);
        if (!seen && this.sideCellEnd[s]! > this.sideCellStart[s]!) seen = this.spots(s, i);
        if (seen) this.stamp(s * this.slotCap + slot, nowMs, i);
      }
    }
    this.shareWithAllies(nSides, nowMs);
  }

  /**
   * Sensors S3a: a COMPLETED lock is a sensor. Mark `targetId` SEEN this
   * beat for `side` and its allies, as if an eye saw it. Call after `run`
   * (`SensorSubsystem.beat`). A target not listed this beat (dead, warping)
   * or a side with no entities is skipped. No allocation.
   */
  holdSeen(side: string, targetId: string): void {
    const s = this.sideOf.get(side);
    const slot = this.slotOf.get(targetId);
    if (s === undefined || slot === undefined || this.slotBeat[slot] !== this.beatIndex) return;
    for (let o = 0; o < this.sideNames.length; o++) {
      if (o !== s && !this.allies.areAllied(this.sideNames[o]!, side)) continue;
      this.stamp(o * this.slotCap + slot, this.lastRunMs, this.slotEnt[slot]!);
    }
  }

  /**
   * Sensors S9: a KNOWN target (a broadcasting main building,
   * `isBroadcastingBase`): mark `targetId` SEEN this beat for EVERY side.
   * Call after `run`. A target not listed this beat is skipped. No allocation.
   */
  holdKnown(targetId: string): void {
    const slot = this.slotOf.get(targetId);
    if (slot === undefined || this.slotBeat[slot] !== this.beatIndex) return;
    for (let o = 0; o < this.sideNames.length; o++) this.stamp(o * this.slotCap + slot, this.lastRunMs, this.slotEnt[slot]!);
  }

  /** Spotted this beat: the time, the beat and entity `i`'s pose. */
  private stamp(k: number, nowMs: number, i: number): void {
    this.lastSeen[k] = nowMs;
    this.seenBeat[k] = this.beatIndex;
    this.lastX[k] = this.eX[i]!;
    this.lastY[k] = this.eY[i]!;
  }

  /** The state of `targetId` in `side`'s picture, at game time `nowMs`.
   *  Returns a reused object (read it at once). */
  stateOf(side: string, targetId: string, nowMs: number): Readonly<ContactRead> {
    const r = this.read;
    const s = this.sideOf.get(side);
    const slot = this.slotOf.get(targetId);
    if (s === undefined || slot === undefined) { r.state = SENSOR_GONE; r.ageSec = 0; return r; }
    const k = s * this.slotCap + slot;
    const last = this.lastSeen[k]!;
    r.state = contactState(last, this.seenBeat[k] === this.beatIndex, nowMs);
    r.ageSec = last === last ? (nowMs - last) / 1000 : 0;
    if (r.state === SENSOR_SEEN && this.slotSide[slot] === s) r.ageSec = 0;
    return r;
  }

  /** Sensors S12: `a` is `b` or allied with it (one shared picture). */
  isFriend(a: string, b: string): boolean {
    return a === b || this.allies.areAllied(a, b);
  }

  /** Beats run so far: the picture changes only when this moves. */
  get beat(): number { return this.beatIndex; }

  /**
   * Visit every listed entity of OTHER sides (not `side`, not its allies)
   * that `side` SEES or sees FADING, at the time of the last beat (sensors
   * S1b: the wire list). GONE and never-seen entities are skipped. No
   * allocation.
   */
  forEachContact(side: string, sink: ContactSink): void {
    const s = this.sideOf.get(side);
    if (s === undefined) return;
    const nowMs = this.lastRunMs;
    for (let slot = 0; slot < this.slotHigh; slot++) {
      const id = this.slotIds[slot];
      if (id === undefined || this.slotBeat[slot] !== this.beatIndex) continue;
      const own = this.slotSide[slot]!;
      if (own === s || this.allies.areAllied(side, this.sideNames[own]!)) continue;
      const k = s * this.slotCap + slot;
      const last = this.lastSeen[k]!;
      const state = contactState(last, this.seenBeat[k] === this.beatIndex, nowMs);
      if (state === SENSOR_GONE) continue;
      sink.contact(id, state, state === SENSOR_SEEN ? 0 : (nowMs - last) / 1000);
    }
  }

  /** Sides seen so far (they never shrink); `sideName(i)` for i below it. */
  get sideCount(): number { return this.sideNames.length; }
  sideName(i: number): string { return this.sideNames[i]!; }

  /**
   * Sensors B2.1: does one of `side`'s own EYES (not radar, not allies) on
   * the last beat cover a hull of `radius` at (x, y)? The structure memory's
   * "the side sees the spot" test. Cell boxes first, then single eyes.
   * No allocation.
   */
  eyeCovers(side: string, x: number, y: number, radius: number): boolean {
    const s = this.sideOf.get(side);
    if (s === undefined) return false;
    for (let c = this.sideCellStart[s]!; c < this.sideCellEnd[s]!; c++) {
      const x0 = this.cX0[c]!, y0 = this.cY0[c]!, x1 = x0 + PICTURE_CELL, y1 = y0 + PICTURE_CELL;
      const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
      const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
      if (edgeDistance(Math.sqrt(dx * dx + dy * dy), radius) > this.cMaxEye[c]!) continue;
      for (let k = this.cStart[c]!; k < this.cEnd[c]!; k++) {
        const e = this.order[k]!;
        const ex = this.eX[e]! - x, ey = this.eY[e]! - y;
        if (withinEye(this.eEye[e]!, edgeDistance(Math.sqrt(ex * ex + ey * ey), radius))) return true;
      }
    }
    return false;
  }

  /**
   * Sensors B1b: does an eye of `side` OR of an ally (the picture shares
   * sightings with allies) cover a hull of `radius` at (x, y), as of the last
   * beat? The on-the-spot test for a point event (a blast, a wall hit, a warp)
   * and for a ship or structure not yet listed on a beat. No allocation.
   */
  sideEyeCovers(side: string, x: number, y: number, radius: number): boolean {
    if (this.eyeCovers(side, x, y, radius)) return true;
    for (let i = 0; i < this.sideNames.length; i++) {
      const o = this.sideNames[i]!;
      if (o !== side && this.allies.areAllied(side, o) && this.eyeCovers(o, x, y, radius)) return true;
    }
    return false;
  }

  /**
   * Shots from the dark D: the part of the segment (x0, y0) → (x1, y1) inside
   * the eyes of `side` and its allies at `radius` (the `sideEyeCovers` sight:
   * eye range + radius), into `out` (`core/sensors/sightSpan.ts`, the
   * client's clip geometry, #15); false when none is. Cells whose box is
   * beyond their widest eye + radius from the segment's box are skipped;
   * one quadratic per remaining eye. No allocation.
   */
  sideEyeClip(side: string, x0: number, y0: number, x1: number, y1: number, radius: number, out: SightSpan): boolean {
    const dx = x1 - x0, dy = y1 - y0;
    spanBegin(out);
    this.clipSide(this.sideOf.get(side), x0, y0, dx, dy, radius, out);
    for (let i = 0; i < this.sideNames.length; i++) {
      const o = this.sideNames[i]!;
      if (o !== side && this.allies.areAllied(side, o)) this.clipSide(i, x0, y0, dx, dy, radius, out);
    }
    return spanEnd(out, x0, y0, dx, dy);
  }

  private clipSide(s: number | undefined, x0: number, y0: number, dx: number, dy: number, radius: number, out: SightSpan): void {
    if (s === undefined) return;
    const bx0 = Math.min(x0, x0 + dx), bx1 = Math.max(x0, x0 + dx), by0 = Math.min(y0, y0 + dy), by1 = Math.max(y0, y0 + dy);
    for (let c = this.sideCellStart[s]!; c < this.sideCellEnd[s]!; c++) {
      const reach = this.cMaxEye[c]! + radius, cx0 = this.cX0[c]!, cy0 = this.cY0[c]!;
      if (cx0 - reach > bx1 || cx0 + PICTURE_CELL + reach < bx0 || cy0 - reach > by1 || cy0 + PICTURE_CELL + reach < by0) continue;
      for (let k = this.cStart[c]!; k < this.cEnd[c]!; k++) {
        const e = this.order[k]!;
        spanAddCircle(out, x0, y0, dx, dy, this.eX[e]!, this.eY[e]!, this.eEye[e]! + radius);
      }
    }
  }

  /** Game ms `side` last spotted `targetId`; NaN if never (or not listed). */
  lastSeenAt(side: string, targetId: string): number {
    const s = this.sideOf.get(side);
    const slot = this.slotOf.get(targetId);
    if (s === undefined || slot === undefined) return NaN;
    return this.lastSeen[s * this.slotCap + slot]!;
  }

  /**
   * Sensors S7d: where `side` last spotted `targetId` (its pose on that
   * beat, the client ghost's spot, #15), into `out`; false if never (or not
   * listed). Never the live pose. No allocation.
   */
  lastKnownInto(side: string, targetId: string, out: { x: number; y: number }): boolean {
    const s = this.sideOf.get(side);
    const slot = this.slotOf.get(targetId);
    if (s === undefined || slot === undefined) return false;
    const k = s * this.slotCap + slot;
    if (!(this.lastSeen[k]! === this.lastSeen[k]!)) return false;
    out.x = this.lastX[k]!;
    out.y = this.lastY[k]!;
    return true;
  }

  // ── the spotting pass ─────────────────────────────────────────────────

  /** Does side `s` spot entity `i` this beat? Certain inside an eye; held
   *  without a roll if the side saw it last beat and a radar still reaches it;
   *  else one die per (side, target) to acquire it (`spotOutcome`). */
  private spots(s: number, i: number): boolean {
    const tx = this.eX[i]!, ty = this.eY[i]!, tr = this.eR[i]!, sig = this.eSig[i]!;
    const st = this.stats;
    let radarHit = false;
    for (let c = this.sideCellStart[s]!; c < this.sideCellEnd[s]!; c++) {
      st.cellTests++;
      const x0 = this.cX0[c]!, y0 = this.cY0[c]!, x1 = x0 + PICTURE_CELL, y1 = y0 + PICTURE_CELL;
      const dx = tx < x0 ? x0 - tx : tx > x1 ? tx - x1 : 0;
      const dy = ty < y0 ? y0 - ty : ty > y1 ? ty - y1 : 0;
      const near = edgeDistance(Math.sqrt(dx * dx + dy * dy), tr);
      const eyeMaybe = near <= this.cMaxEye[c]!;
      if (!eyeMaybe) {
        if (radarHit || near > detectionRange(this.cMaxRadar[c]!, sig)) continue;
        const fx = Math.max(tx - x0, x1 - tx), fy = Math.max(ty - y0, y1 - ty);
        if (edgeDistance(Math.sqrt(fx * fx + fy * fy), tr) <= detectionRange(this.cMinRadar[c]!, sig)) { radarHit = true; continue; }
      }
      for (let k = this.cStart[c]!; k < this.cEnd[c]!; k++) {
        const e = this.order[k]!;
        st.eyeTests++;
        const ex = this.eX[e]! - tx, ey = this.eY[e]! - ty;
        const d = edgeDistance(Math.sqrt(ex * ex + ey * ey), tr);
        if (withinEye(this.eEye[e]!, d)) return true;
        if (!radarHit && d <= detectionRange(this.eRadar[e]!, sig)) radarHit = true;
      }
    }
    // Seen on the previous beat: the existing seenBeat column (no new map;
    // 0 = never, and beats count from 1).
    const prev = this.beatIndex - 1;
    const held = prev > 0 && this.seenBeat[s * this.slotCap + this.eSlot[i]!] === prev;
    let roll = 1;
    if (needsRoll(false, radarHit, held)) {
      st.rolls++;
      const seed = fnvMixU32(fnvMixU32(fnvMixU32(DICE_SALT, this.beatIndex), this.sideHash[s]!), this.slotHash[this.eSlot[i]!]!);
      roll = this.rng.reseed(seed).u32() / 4294967296;
    }
    return spotOutcome(false, radarHit, held, roll, spotChance(sig));
  }

  /** Allies share one picture: what either spotted this beat, both did. */
  private shareWithAllies(nSides: number, nowMs: number): void {
    for (let a = 0; a < nSides; a++) {
      for (let b = a + 1; b < nSides; b++) {
        if (!this.allies.areAllied(this.sideNames[a]!, this.sideNames[b]!)) continue;
        for (let slot = 0; slot < this.slotHigh; slot++) {
          const ka = a * this.slotCap + slot, kb = b * this.slotCap + slot;
          const sa = this.seenBeat[ka] === this.beatIndex, sb = this.seenBeat[kb] === this.beatIndex;
          if (sa === sb) continue;
          const k = sa ? kb : ka, from = sa ? ka : kb;
          this.lastSeen[k] = nowMs; this.seenBeat[k] = this.beatIndex;
          this.lastX[k] = this.lastX[from]!; this.lastY[k] = this.lastY[from]!;
        }
      }
    }
  }

  /** Bucket-sort the eyes by (side, coarse cell) and summarise each cell. */
  private buildCells(): void {
    const keys = this.keys;
    let m = 0;
    for (let i = 0; i < this.n; i++) {
      if (!(this.eEye[i]! > 0 || this.eRadar[i]! > 0)) continue;
      const cx = cellOf(this.eX[i]!) + CELL_HALF, cy = cellOf(this.eY[i]!) + CELL_HALF;
      keys[m++] = ((this.eSide[i]! * CELL_SPAN + cx) * CELL_SPAN + cy) * IDX_SPAN + i;
    }
    keys.fill(Infinity, m);
    keys.sort();
    const nSides = this.sideNames.length;
    this.sideCellStart.fill(0, 0, nSides);
    this.sideCellEnd.fill(0, 0, nSides);
    let cells = 0;
    let prevCell = -1;
    for (let k = 0; k < m; k++) {
      const key = keys[k]!;
      const i = key % IDX_SPAN;
      const cellKey = (key - i) / IDX_SPAN;
      this.order[k] = i;
      if (cellKey !== prevCell) {
        if (cells > 0) this.cEnd[cells - 1] = k;
        const c = cells++;
        const s = this.eSide[i]!;
        const cy = (cellKey % CELL_SPAN) - CELL_HALF;
        const cx = (Math.floor(cellKey / CELL_SPAN) % CELL_SPAN) - CELL_HALF;
        this.cX0[c] = cx * PICTURE_CELL; this.cY0[c] = cy * PICTURE_CELL;
        this.cStart[c] = k;
        this.cMaxEye[c] = 0; this.cMaxRadar[c] = 0; this.cMinRadar[c] = Infinity;
        if (this.sideCellEnd[s] === 0) this.sideCellStart[s] = c;
        this.sideCellEnd[s] = c + 1;
        prevCell = cellKey;
      }
      const c = cells - 1;
      const eye = this.eEye[i]!, radar = this.eRadar[i]!;
      if (eye > this.cMaxEye[c]!) this.cMaxEye[c] = eye;
      if (radar > this.cMaxRadar[c]!) this.cMaxRadar[c] = radar;
      if (radar < this.cMinRadar[c]!) this.cMinRadar[c] = radar;
    }
    if (cells > 0) this.cEnd[cells - 1] = m;
  }

  /** Free the slots of entities not listed this beat (dead, gone, warping):
   *  their column resets, so they come back GONE to everyone. */
  private releaseMissing(): void {
    for (let slot = 0; slot < this.slotHigh; slot++) {
      const id = this.slotIds[slot];
      if (id === undefined || this.slotBeat[slot] === this.beatIndex) continue;
      this.slotOf.delete(id);
      this.slotIds[slot] = undefined;
      this.freeSlots.push(slot);
      for (let s = 0; s < this.sideCap; s++) { this.lastSeen[s * this.slotCap + slot] = NaN; this.seenBeat[s * this.slotCap + slot] = 0; }
    }
  }

  // ── identity ──────────────────────────────────────────────────────────

  private sideIndex(name: string): number {
    let s = this.sideOf.get(name);
    if (s !== undefined) return s;
    s = this.sideNames.length;
    if (s >= this.sideCap) this.growSides(this.sideCap * 2);
    this.sideNames.push(name);
    this.sideOf.set(name, s);
    this.sideHash[s] = fnv1a32(name);
    return s;
  }

  private slotIndex(id: string): number {
    let slot = this.slotOf.get(id);
    if (slot !== undefined) return slot;
    slot = this.freeSlots.length > 0 ? this.freeSlots.pop()! : this.slotHigh++;
    if (slot >= this.slotCap) this.growSlots(this.slotCap * 2);
    this.slotOf.set(id, slot);
    this.slotIds[slot] = id;
    this.slotHash[slot] = fnv1a32(id);
    this.slotBeat[slot] = 0;
    for (let s = 0; s < this.sideCap; s++) { this.lastSeen[s * this.slotCap + slot] = NaN; this.seenBeat[s * this.slotCap + slot] = 0; }
    return slot;
  }

  // ── growth (high-water mark only) ─────────────────────────────────────

  private growEntities(cap: number): void {
    const c = Math.min(cap, MAX_ENTITIES);
    const f = (a: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => { const b = new Float64Array(c); b.set(a); return b; };
    const g = (a: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> => { const b = new Int32Array(c); b.set(a); return b; };
    this.eSlot = g(this.eSlot); this.eSide = g(this.eSide);
    this.eX = f(this.eX); this.eY = f(this.eY); this.eR = f(this.eR); this.eSig = f(this.eSig);
    this.eEye = f(this.eEye); this.eRadar = f(this.eRadar);
    this.keys = new Float64Array(c);
    this.order = new Int32Array(c);
    this.cStart = new Int32Array(c); this.cEnd = new Int32Array(c);
    this.cX0 = new Float64Array(c); this.cY0 = new Float64Array(c);
    this.cMaxEye = new Float64Array(c); this.cMaxRadar = new Float64Array(c); this.cMinRadar = new Float64Array(c);
    this.entCap = c;
  }

  private growSlots(cap: number): void {
    this.regrid(this.sideCap, cap);
    const h = new Uint32Array(cap); h.set(this.slotHash); this.slotHash = h;
    const sd = new Int32Array(cap); sd.set(this.slotSide); this.slotSide = sd;
    const b = new Int32Array(cap); b.set(this.slotBeat); this.slotBeat = b;
    const e = new Int32Array(cap); e.set(this.slotEnt); this.slotEnt = e;
    this.slotCap = cap;
  }

  private growSides(cap: number): void {
    this.regrid(cap, this.slotCap);
    const h = new Uint32Array(cap); h.set(this.sideHash); this.sideHash = h;
    this.sideCellStart = new Int32Array(cap);
    this.sideCellEnd = new Int32Array(cap);
    this.sideCap = cap;
  }

  /** Re-lay the [side × slot] tables for new capacities, keeping entries. */
  private regrid(sideCap: number, slotCap: number): void {
    const last = new Float64Array(sideCap * slotCap).fill(NaN);
    const beat = new Int32Array(sideCap * slotCap);
    const lx = new Float64Array(sideCap * slotCap), ly = new Float64Array(sideCap * slotCap);
    for (let s = 0; s < this.sideCap; s++) {
      for (let slot = 0; slot < this.slotCap; slot++) {
        const to = s * slotCap + slot, from = s * this.slotCap + slot;
        last[to] = this.lastSeen[from]!;
        beat[to] = this.seenBeat[from]!;
        lx[to] = this.lastX[from]!;
        ly[to] = this.lastY[from]!;
      }
    }
    this.lastSeen = last;
    this.seenBeat = beat;
    this.lastX = lx;
    this.lastY = ly;
  }
}
