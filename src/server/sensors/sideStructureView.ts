/**
 * Sensors B2.4: which structures a side may be SENT live (sensors rooms
 * only). Guide: docs/architecture/sensors.md "B2.4 per-side structure swarm".
 *
 * A side gets a structure's live data (its binary swarm record, its
 * `structureTargets` triple and its `structureMountAngles` run) only while the
 * structure is its own or an ally's, or the side SEES it or has it FADING on
 * the last beat. Anything else is left out: the client draws it from its
 * B2.3 memory (stale) or not at all (never seen).
 *
 * Cost shape: the verdict is decided once per side per beat (lazily, by the
 * side's first recipient after the beat) into a per-side byte table indexed
 * by swarm entityId; the per-client, per-tick swarm encode reads one byte per
 * structure record. The snapshot slices are cut once per side per snapshot
 * round (cached by the broadcaster's round stamp and the source array) into
 * reused arrays shared by every recipient on that side. No allocation once
 * warm (#14); the beat rebuild walks the structure registry (an iterator a
 * beat, as the sensor beat itself).
 *
 * A structure placed (or an id met) since the last beat has no verdict yet:
 * it is decided on the spot by the same rule (owner, then the picture), a
 * rare path.
 */
import { parseOwner, NO_ALLIANCES, type AllianceProvider } from '../../shared-types/relations.js';
import { SENSOR_GONE, type SensorState } from '../../shared-types/sensors/spotting.js';
import { STRUCTURE_TARGET_NONE, STRUCTURE_TARGET_STRIDE } from '../../shared-types/structureStateWire.js';
import { BEAM_LINK_TRACTOR, TRACTOR_LINK_STRIDE, type BeamLinks } from '../../shared-types/beamLinksWire.js';

/** Verdict bytes (0 = no verdict this beat). */
const V_NONE = 0;
const V_SHOW = 1;
const V_HIDE = 2;
/** Shown, and hidden (or unknown) on the side's previous verdict: resend. */
const V_REVEALED = 3;
/** B2.6: hidden, and the side remembers it (B2.1 memory): its destroy is still sent. */
const V_HIDE_KNOWN = 4;

const isHide = (b: number): boolean => b === V_HIDE || b === V_HIDE_KNOWN;

/** What the swarm encoder asks per structure record (B2.4). */
export interface SwarmStructureFilter {
  /** Leave structure `id` (swarm `entityId`) out of this recipient's packet. */
  hides(entityId: number, id: string): boolean;
  /** It turned visible for the side on the current beat: send it on every
   *  decimation tick of that beat, so a client that never had it (or had a
   *  stale one) gets it at once, whatever the sleep / interest cadence. */
  revealed(entityId: number): boolean;
}

/** The snapshot's per-structure slices, cut for one side (B2.4). */
export interface StructureSliceFilter {
  targets(src: BeamLinks | undefined, stamp: number): BeamLinks | undefined;
  mountAngles(src: number[] | undefined, stamp: number): number[] | undefined;
  /** B2.6: leave out a per-tick projectile whose owner (`ownerId`) is a
   *  structure hidden from this side. */
  hidesShooter(ownerId: string): boolean;
}

/** A structure as the registry lists it. */
export interface ViewStructure { id: string; owner: string }

/** What the views read from the room (via `SensorSubsystem`). */
export interface SideViewHost {
  /** The picture's beat counter (the verdict is rebuilt when it moves). */
  beat(): number;
  /** `side`'s state of picture id `id` at the last beat's time. */
  stateOf(side: string, id: string): SensorState;
  structures(): Iterable<ViewStructure>;
  /** Structure id → its swarm entityId (undefined: no swarm record yet). */
  entityIdOf(id: string): number | undefined;
  /** Swarm entityId → record id (the slices carry entity ids only). */
  idOfEntity(entityId: number): string | undefined;
  /** A structure's owner by id (rare path: no verdict yet); undefined = not a structure. */
  ownerOf?(id: string): string | undefined;
  /** B2.6: a record id → its swarm entityId when it is a STRUCTURE, else -1. */
  structureEntityOf?(id: string): number;
  /** B2.6: does `side` remember structure `entityId` (its B2.1 memory, as of the last beat)? */
  remembers?(side: string, entityId: number): boolean;
}

/** Test-room hooks (testMode only, set by the room). */
export interface SideViewTestHooks {
  /** Netgate `sensors-wall` (B2.5): send NO other-side structure live,
   *  seen or not, so a side only ever has it from its B2.3 memory. Lets a
   *  ship touch a structure its side remembers but is not sent. */
  hideLive: boolean;
}

const NO_TEST_HOOKS: SideViewTestHooks = Object.freeze({ hideLive: false });

export class SideStructureView implements SwarmStructureFilter, StructureSliceFilter {
  private verdict = new Uint8Array(256);
  /** Entity ids holding a verdict (reset on the next rebuild). */
  private touched = new Int32Array(64);
  private spare = new Int32Array(64);
  private nTouched = 0;
  builtBeat = -1;
  private readonly cutTargets: BeamLinks = [];
  private readonly cutAngles: number[] = [];
  private targetsStamp = NaN;
  private targetsSrc: BeamLinks | undefined = undefined;
  private targetsOut: BeamLinks | undefined = undefined;
  private anglesStamp = NaN;
  private anglesSrc: number[] | undefined = undefined;
  private anglesOut: number[] | undefined = undefined;
  /** Work counters (tests and the cost note read them). */
  readonly stats = { rebuilds: 0, structures: 0, fallbacks: 0, cuts: 0 };

  constructor(
    readonly side: string,
    private readonly h: SideViewHost,
    private readonly allies: AllianceProvider = NO_ALLIANCES,
    private readonly test: SideViewTestHooks = NO_TEST_HOOKS,
  ) {}

  /** Own or allied structure: always sent. */
  private friendly(owner: string): boolean {
    const f = parseOwner(owner).faction;
    return f === this.side || this.allies.areAllied(this.side, f);
  }

  private visible(id: string, owner: string): boolean {
    return this.friendly(owner) || (!this.test.hideLive && this.h.stateOf(this.side, id) !== SENSOR_GONE);
  }

  /** Decide every structure for the current beat (once per side per beat). */
  rebuild(beat: number): void {
    this.builtBeat = beat;
    this.stats.rebuilds++;
    // Mark the old verdicts stale (high bit): a reveal reads them, and any
    // still flagged after the walk belong to structures gone since.
    const old = this.touched, nOld = this.nTouched;
    for (let i = 0; i < nOld; i++) this.verdict[old[i]!] = this.verdict[old[i]!]! | 0x80;
    let n = 0;
    let out: Int32Array<ArrayBuffer> = this.spare;
    for (const s of this.h.structures()) {
      const eid = this.h.entityIdOf(s.id);
      if (eid === undefined) continue;
      this.ensure(eid);
      const v = this.verdict;
      const prev = (v[eid]! & 0x80) !== 0 ? v[eid]! & 0x7f : V_NONE;
      const show = this.visible(s.id, s.owner);
      // A reveal: hidden before, or never decided and not friendly (the
      // on-the-spot rule hid it until now).
      const wasHidden = isHide(prev) || (prev === V_NONE && !this.friendly(s.owner));
      v[eid] = show ? (wasHidden ? V_REVEALED : V_SHOW) : this.h.remembers?.(this.side, eid) === true ? V_HIDE_KNOWN : V_HIDE;
      if (n >= out.length) out = this.spare = grow(out);
      out[n++] = eid;
    }
    for (let i = 0; i < nOld; i++) if ((this.verdict[old[i]!]! & 0x80) !== 0) this.verdict[old[i]!] = V_NONE;
    this.spare = old;
    this.touched = out;
    this.nTouched = n;
    this.stats.structures = n;
  }

  hides(entityId: number, id: string): boolean {
    const b = entityId < this.verdict.length ? this.verdict[entityId]! : V_NONE;
    if (b !== V_NONE) return isHide(b);
    return this.decideNow(id);
  }

  revealed(entityId: number): boolean {
    return entityId < this.verdict.length && this.verdict[entityId] === V_REVEALED;
  }

  /** No verdict yet (new since the beat): the same rule, on the spot. */
  private decideNow(id: string): boolean {
    this.stats.fallbacks++;
    const owner = this.h.ownerOf?.(id);
    if (owner === undefined) return false; // not a structure we know: unchanged
    return !this.visible(id, owner);
  }

  /** B2.6 events (`SideEventGate`): is structure `entityId` hidden from this
   *  side? One byte read (the rare no-verdict path decides on the spot). */
  hidesEntity(entityId: number): boolean {
    const b = entityId < this.verdict.length ? this.verdict[entityId]! : V_NONE;
    if (b !== V_NONE) return isHide(b);
    const id = this.h.idOfEntity(entityId);
    return id !== undefined && this.decideNow(id);
  }

  hidesShooter(ownerId: string): boolean {
    const eid = this.h.structureEntityOf?.(ownerId) ?? -1;
    return eid >= 0 && this.hidesEntity(eid);
  }

  /** B2.6: is structure `entityId`'s destroy withheld from this side? Hidden
   *  AND not remembered (a remembered one's death still reaches the side;
   *  its stale image stays until the B2.3 list drops it). One byte read. */
  hidesDeath(entityId: number): boolean {
    const b = entityId < this.verdict.length ? this.verdict[entityId]! : V_NONE;
    if (b !== V_NONE) return b === V_HIDE;
    return this.hidesEntity(entityId); // placed since the beat: never remembered
  }

  /** `structureTargets` for this side: a hidden structure's triple is left
   *  out, and a target that is a structure the side may not see reads "no
   *  target"; ship tractor links pass as they are. */
  targets(src: BeamLinks | undefined, stamp: number): BeamLinks | undefined {
    if (src === undefined) return undefined;
    if (stamp === this.targetsStamp && src === this.targetsSrc) return this.targetsOut;
    this.targetsStamp = stamp; this.targetsSrc = src; this.stats.cuts++;
    const out = this.cutTargets;
    let n = 0, i = 0;
    while (i < src.length) {
      const head = src[i]!;
      if (head === BEAM_LINK_TRACTOR) {
        for (let k = 0; k < TRACTOR_LINK_STRIDE; k++) out[n++] = src[i + k]!;
        i += TRACTOR_LINK_STRIDE;
        continue;
      }
      if (typeof head === 'number' && !this.hidesEntity(head)) {
        out[n++] = head;
        out[n++] = this.maskTarget(src[i + 1]!);
        out[n++] = this.maskTarget(src[i + 2]!);
      }
      i += STRUCTURE_TARGET_STRIDE;
    }
    out.length = n;
    this.targetsOut = n > 0 ? out : undefined;
    return this.targetsOut;
  }

  private maskTarget(t: number | string): number | string {
    return typeof t === 'number' && t >= 0 && this.hidesEntity(t) ? STRUCTURE_TARGET_NONE : t;
  }

  /** `structureMountAngles` for this side: a hidden structure's run is left out. */
  mountAngles(src: number[] | undefined, stamp: number): number[] | undefined {
    if (src === undefined) return undefined;
    if (stamp === this.anglesStamp && src === this.anglesSrc) return this.anglesOut;
    this.anglesStamp = stamp; this.anglesSrc = src; this.stats.cuts++;
    const out = this.cutAngles;
    let n = 0, i = 0;
    while (i + 1 < src.length) {
      const count = src[i + 1]!;
      if (!this.hidesEntity(src[i]!)) for (let k = 0; k < 2 + count; k++) out[n++] = src[i + k]!;
      i += 2 + count;
    }
    out.length = n;
    this.anglesOut = n > 0 ? out : undefined;
    return this.anglesOut;
  }

  private ensure(eid: number): void {
    if (eid < this.verdict.length) return;
    let cap = this.verdict.length;
    while (cap <= eid) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.verdict);
    this.verdict = next;
  }
}

function grow(a: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> {
  const next = new Int32Array(a.length * 2);
  next.set(a);
  return next;
}

/** Every side's view, made on first use (sides never shrink). */
export class SideStructureViews {
  private readonly views = new Map<string, SideStructureView>();

  /** Test-room hooks, shared by every side's view (testMode only). */
  readonly test: SideViewTestHooks = { hideLive: false };

  constructor(private readonly h: SideViewHost, private readonly allies: AllianceProvider = NO_ALLIANCES) {}

  /** `side`'s view, decided for the current beat. */
  forSide(side: string): SideStructureView {
    let v = this.views.get(side);
    if (v === undefined) { v = new SideStructureView(side, this.h, this.allies, this.test); this.views.set(side, v); }
    const beat = this.h.beat();
    if (v.builtBeat !== beat) v.rebuild(beat);
    return v;
  }

  /** Recipient playing as `playerId`: its side's view. */
  forPlayer(playerId: string): SideStructureView {
    return this.forSide(parseOwner(playerId).faction);
  }
}
