/**
 * Shells as events, slice 1 (docs/architecture/shell-events.md §2–§5): the
 * server side that turns event shells (`ProjectilePipeline` with
 * `shellEvents`) into `shell_salvo` / `shell_end` messages, the join backlog
 * and the snapshot keyframe.
 *
 * Who receives a shell (§3), decided per shell and per viewer:
 *  1. the viewer fired it, or is its target (`g`);
 *  2. its remaining path (now → `shellPathEndTick`) crosses the viewer's view
 *     square (`shellViewHalfExtent` of the hull they fly);
 *  3. its owner is a wide entity in the viewer's interest (today's rule).
 * Sensors rooms: a shooter hidden from the viewer's side sends nothing,
 * except (shots from the dark, slice C) a shell that is now inside the side's
 * eyes plus `SHOT_SIGHT_MARGIN_U` with its path in the view square: it is
 * sent RE-BASED and masked (`t` = now, `x`/`y` = its pose now, `n` = ticks
 * left, `o` = `HIDDEN_SHOOTER`, no `g`), never at its fire tick, so the
 * fire-tick origin (the muzzle) never reaches that viewer. Its keyframes are
 * re-based the same way.
 * New shells are tested at fire time; unsent live shells are re-tested every
 * `SHELL_RETEST_TICKS` against the viewer's current pose. `shell_end` reaches
 * every viewer that was sent the shell. A miss sends nothing.
 *
 * A pass-through kill (the railgun, `onEnd(…, continues)`) is a `shell_end`
 * tuple with `continues: 1` and does NOT retire the shell: it stays live, so
 * re-tests, keyframes and the join payload keep describing it (#16).
 *
 * Slice 1 runs BESIDE the per-tick `projectiles[]` path; the client ignores
 * these until slice 2. Steady state allocates nothing (#14): shell records,
 * message objects and tuples are pooled; per-viewer state is a slot index
 * into fixed-size typed arrays on each record.
 */
import {
  shellPathEndTick, shellPoseAt, shellSegmentInView, type ShellPoseMut,
} from '../../core/combat/shellFlight.js';
import {
  SHELL_KEY_PER_SNAPSHOT, SHELL_KEY_PERIOD_TICKS, SHELL_RETEST_TICKS,
  type NavalWeaponId, type ShellEnd, type ShellEndTuple, type ShellKeyRecord,
  type ShellSalvo, type ShellTuple,
} from '../../shared-types/messages/shellEvents.js';
import type { Client } from 'colyseus';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { shellViewHalfExtent } from '../../shared-types/shipScale/tuning.js';
import type { ProjectileRecord } from './ProjectilePipeline.js';
import { HIDDEN_SHOOTER } from '../../shared-types/sensors/shotSight.js';

/** Most viewers a room tracks for shell events. A viewer past the cap gets
 *  no events (it still has the per-tick shells while those exist). */
export const SHELL_MAX_VIEWERS = 128;
const SALVO_MAX_SHELLS = 64;
const END_MAX = 256;

/** The viewer as the hub sees it; the room fills one reused object. */
export interface ShellViewer {
  sessionId: string;
  playerId: string;
  /** Ship pose. */
  x: number;
  y: number;
  /** Half-extent of the viewer's widest view (`shellViewHalfExtent`). */
  half: number;
}

export interface ShellEventHubDeps {
  serverTick: () => number;
  /** The owner as the client knows it (`swarm-<eid>` for a drone). */
  wireOwnerId: (ownerId: string) => string;
  /** Rule 3: the owner is a wide entity in this viewer's interest. */
  ownerWideInView: (ownerId: string, sessionId: string) => boolean;
  /** The firer's locked target (a playerId), when it has one. */
  fireTargetOf?: (ownerId: string) => string | undefined;
  /** Call `fn` once per connected viewer with a pose. */
  forEachViewer: (fn: (v: ShellViewer) => void) => void;
  send: (sessionId: string, type: 'shell_salvo' | 'shell_end', msg: ShellSalvo | ShellEnd) => void;
  /** Sensors B2.6: the owner's swarm entityId when it is a structure (B1: or
   *  a drone; sensors rooms only), else -1; read once per shell at spawn. */
  structureEntityOf?: (ownerId: string) => number;
  /** Sensors B2.6: is structure (B1: or drone) `entityId` hidden from `playerId`'s side? */
  hidesStructureFor?: (entityId: number, playerId: string) => boolean;
  /** Sensors B1: is pilot hull `ownerId` hidden from `playerId`'s side? (Shooters with no entityId.) */
  hidesHullFor?: (ownerId: string, playerId: string) => boolean;
  /** Shots from the dark C: is (x, y) inside an eye of `playerId`'s side
   *  (or an ally) plus `SHOT_SIGHT_MARGIN_U`? Absent: a hidden shooter's
   *  shell is never sent. */
  shotInSightFor?: (playerId: string, x: number, y: number) => boolean;
}

/** `eligible` verdicts. */
const NO = 0;
const SEND = 1;
/** A hidden shooter's shell in the viewer's sight: re-based and masked. */
const MASKED = 2;

class ShellInfo {
  id = '';
  idx = -1;
  salvo = 0;
  owner = '';
  ownerWire = '';
  /** Sensors B2.6: the owner's structure entityId, -1 when not a structure. */
  structEid = -1;
  w: NavalWeaponId = 'naval_s';
  t = 0;
  n = 1;
  g: string | undefined = undefined;
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  /** 1 once this viewer slot was sent the shell. */
  readonly sent = new Uint8Array(SHELL_MAX_VIEWERS);
  /** Tick this viewer slot last got it (salvo or keyframe). */
  readonly keyTick = new Int32Array(SHELL_MAX_VIEWERS);
  /** 1 once this viewer slot was sent it re-based and masked (slice C). */
  readonly masked = new Uint8Array(SHELL_MAX_VIEWERS);
  ended = false;
  silent = false;
  endTick = 0;
  endX = 0;
  endY = 0;
  endR = 0;
}

type MutSalvo = { -readonly [K in keyof ShellSalvo]: ShellSalvo[K] };

/** One pass-through hit waiting for the flush (pooled). */
class PassHit {
  info: ShellInfo | null = null;
  tick = 0;
  x = 0;
  y = 0;
  r = 0;
}

export class ShellEventHub {
  private readonly byId = new Map<string, ShellInfo>();
  private readonly live: ShellInfo[] = [];
  private liveCount = 0;
  private readonly pool: ShellInfo[] = [];
  private readonly fresh: ShellInfo[] = [];
  private freshCount = 0;
  private readonly ended: ShellInfo[] = [];
  private endedCount = 0;
  /** Pass-through hits since the last flush (pooled; the shells stay live). */
  private readonly passes: PassHit[] = [];
  private passCount = 0;

  private readonly slots = new Map<string, number>();
  private readonly freeSlots: number[] = [];
  private nextSlot = 0;
  private readonly keyCursor = new Int32Array(SHELL_MAX_VIEWERS);

  private salvoCounter = 0;
  private lastOwner = '';
  private lastWeapon = '';
  private lastTick = -1;

  // Pooled outgoing messages (Colyseus encodes synchronously in send()).
  private readonly salvoMsg: MutSalvo = { type: 'shell_salvo', s: 0, o: '', w: 'naval_s', t: 0, n: 1, sh: [] };
  private readonly salvoMsgG: MutSalvo = { type: 'shell_salvo', s: 0, o: '', w: 'naval_s', t: 0, n: 1, g: '', sh: [] };
  private readonly shTuples: ShellTuple[] = [];
  private readonly endMsg: { type: 'shell_end'; e: ShellEndTuple[] } = { type: 'shell_end', e: [] };
  private readonly endTuples: ShellEndTuple[] = [];
  /** Pooled 6-element pass-through tuples (`continues: 1`). */
  private readonly passTuples: ShellEndTuple[] = [];
  private readonly pose: ShellPoseMut = { x: 0, y: 0 };
  private readonly poseEnd: ShellPoseMut = { x: 0, y: 0 };

  // Per-flush state read by the bound viewer callback.
  private flushTick = 0;
  private flushRetest = false;
  private readonly visitViewer = (v: ShellViewer): void => { this.flushViewer(v); };

  /** Messages sent in the last flush (a count, for tests and budgets). */
  sentSalvos = 0;
  sentEnds = 0;

  constructor(private readonly deps: ShellEventHubDeps) {}

  /** Live event shells (diagnostic). */
  size(): number { return this.liveCount; }

  // ── Pipeline hooks ──────────────────────────────────────────────────────

  onSpawn(projId: string, rec: ProjectileRecord): void {
    const info = this.pool.pop() ?? new ShellInfo();
    info.id = projId;
    info.owner = rec.ownerId;
    info.ownerWire = this.deps.wireOwnerId(rec.ownerId);
    info.structEid = this.deps.structureEntityOf?.(rec.ownerId) ?? -1;
    info.w = rec.weaponId as NavalWeaponId;
    info.t = rec.birthTick;
    info.n = rec.maxTicks;
    info.g = this.deps.fireTargetOf?.(rec.ownerId);
    info.x = rec.ox ?? rec.x;
    info.y = rec.oy ?? rec.y;
    info.vx = rec.vx;
    info.vy = rec.vy;
    info.sent.fill(0);
    info.keyTick.fill(0);
    info.masked.fill(0);
    info.ended = false;
    info.silent = false;
    // One salvo per firer per gun per tick: consecutive spawns share an id.
    if (rec.ownerId !== this.lastOwner || rec.weaponId !== this.lastWeapon || rec.birthTick !== this.lastTick) {
      this.salvoCounter++;
      this.lastOwner = rec.ownerId;
      this.lastWeapon = rec.weaponId;
      this.lastTick = rec.birthTick;
    }
    info.salvo = this.salvoCounter;
    info.idx = this.liveCount;
    this.live[this.liveCount++] = info;
    this.byId.set(projId, info);
    this.fresh[this.freshCount++] = info;
  }

  onEnd(projId: string, tick: number, x: number, y: number, blastRadius: number, continues = false): void {
    const info = this.byId.get(projId);
    if (!info) return;
    if (continues) {
      // A pass-through kill: report the hit, keep the shell live.
      let p = this.passes[this.passCount];
      if (p === undefined) { p = new PassHit(); this.passes[this.passCount] = p; }
      this.passCount++;
      p.info = info; p.tick = tick; p.x = x; p.y = y; p.r = blastRadius;
      return;
    }
    info.endTick = tick;
    info.endX = x;
    info.endY = y;
    info.endR = blastRadius;
    this.retire(info, false);
  }

  onExpire(projId: string): void {
    const info = this.byId.get(projId);
    if (info) this.retire(info, true);
  }

  private retire(info: ShellInfo, silent: boolean): void {
    info.ended = true;
    info.silent = silent;
    this.byId.delete(info.id);
    // Swap-remove from the live list.
    const last = this.live[--this.liveCount]!;
    this.live[info.idx] = last;
    last.idx = info.idx;
    this.live[this.liveCount] = undefined as unknown as ShellInfo;
    info.idx = -1;
    this.ended[this.endedCount++] = info;
  }

  // ── Viewers ─────────────────────────────────────────────────────────────

  private slotOf(sessionId: string): number {
    let s = this.slots.get(sessionId);
    if (s !== undefined) return s;
    s = this.freeSlots.pop() ?? (this.nextSlot < SHELL_MAX_VIEWERS ? this.nextSlot++ : -1);
    if (s < 0) return -1;
    this.slots.set(sessionId, s);
    this.keyCursor[s] = 0;
    return s;
  }

  /** A viewer left: free its slot and forget what it was sent. */
  forgetViewer(sessionId: string): void {
    const s = this.slots.get(sessionId);
    if (s === undefined) return;
    this.slots.delete(sessionId);
    for (let i = 0; i < this.liveCount; i++) {
      const info = this.live[i]!;
      info.sent[s] = 0;
      info.keyTick[s] = 0;
      info.masked[s] = 0;
    }
    this.freeSlots.push(s);
  }

  /** §3: does this viewer get this shell, judged from tick `now`? */
  private eligible(info: ShellInfo, v: ShellViewer, now: number): number {
    if (info.owner === v.playerId) return SEND;
    // Sensors B2.6: a hidden turret's shell reaches no one on that side, its
    // target included (the hit still shows: the `damage` event is never held
    // without a shell). A later re-test sends it once the turret is seen, or
    // (slice C) re-based and masked once the shell is in the side's sight.
    if (info.structEid >= 0 ? this.deps.hidesStructureFor?.(info.structEid, v.playerId) === true : this.deps.hidesHullFor?.(info.owner, v.playerId) === true) return this.maskedEligible(info, v, now); // B1: ships too
    if (info.g !== undefined && info.g === v.playerId) return SEND;
    const end = shellPathEndTick(info.t, info.n);
    if (now < end) {
      const from = now > info.t ? now : info.t;
      shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, from, this.pose);
      shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, end, this.poseEnd);
      if (shellSegmentInView(this.pose.x, this.pose.y, this.poseEnd.x, this.poseEnd.y, v.x, v.y, v.half)) return SEND;
    }
    return this.deps.ownerWideInView(info.owner, v.sessionId) ? SEND : NO;
  }

  /** Slice C: a hidden shooter's shell, judged at `now`: MASKED when it has
   *  left the muzzle (`now` past its fire tick), has a tick of flight left,
   *  is inside the side's sight and its remaining path crosses the view. */
  private maskedEligible(info: ShellInfo, v: ShellViewer, now: number): number {
    const sight = this.deps.shotInSightFor;
    if (sight === undefined || now <= info.t || shellLeft(info, now) < 1) return NO;
    shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, now, this.pose);
    if (!sight(v.playerId, this.pose.x, this.pose.y)) return NO;
    shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, shellPathEndTick(info.t, info.n), this.poseEnd);
    return shellSegmentInView(this.pose.x, this.pose.y, this.poseEnd.x, this.poseEnd.y, v.x, v.y, v.half) ? MASKED : NO;
  }

  // ── Flush (once per room update) ────────────────────────────────────────

  /** Send this tick's salvos and ends, and run the 1 Hz re-test. */
  flush(): void {
    const tick = this.deps.serverTick();
    const retest = this.liveCount > 0 && tick % SHELL_RETEST_TICKS === 0;
    this.sentSalvos = 0;
    this.sentEnds = 0;
    if (this.freshCount === 0 && this.endedCount === 0 && this.passCount === 0 && !retest) return;
    this.flushTick = tick;
    this.flushRetest = retest;
    this.deps.forEachViewer(this.visitViewer);
    for (let i = 0; i < this.freshCount; i++) this.fresh[i] = undefined as unknown as ShellInfo;
    this.freshCount = 0;
    for (let i = 0; i < this.passCount; i++) this.passes[i]!.info = null;
    this.passCount = 0;
    for (let i = 0; i < this.endedCount; i++) {
      const info = this.ended[i]!;
      this.ended[i] = undefined as unknown as ShellInfo;
      this.pool.push(info);
    }
    this.endedCount = 0;
  }

  private flushViewer(v: ShellViewer): void {
    const slot = this.slotOf(v.sessionId);
    if (slot < 0) return;
    const now = this.flushTick;
    // 1. New salvos (judged at fire time). An ended-this-tick shell is still
    //    sent, so its shell_end below has something to end.
    this.sendGroup(v, slot, this.fresh, this.freshCount, true, now);
    // 2. The re-test: live shells this viewer hasn't been sent.
    if (this.flushRetest) this.sendGroup(v, slot, this.live, this.liveCount, false, now);
    // 3. Hits of shells this viewer has: pass-through hits first (a shell
    //    that passed through and then ended this flush lists both, in order).
    if (this.endedCount > 0 || this.passCount > 0) {
      const e = this.endMsg.e;
      let k = 0;
      for (let i = 0; i < this.passCount; i++) {
        const p = this.passes[i]!;
        if (p.info === null || p.info.sent[slot] !== 1) continue;
        let tup = this.passTuples[k];
        if (!tup) { tup = ['', 0, 0, 0, 0, 1]; this.passTuples[k] = tup; }
        tup[0] = p.info.id; tup[1] = p.tick; tup[2] = p.x; tup[3] = p.y; tup[4] = p.r;
        e[k++] = tup;
        if (k === END_MAX) { e.length = k; this.deps.send(v.sessionId, 'shell_end', this.endMsg); this.sentEnds++; k = 0; }
      }
      for (let i = 0; i < this.endedCount; i++) {
        const info = this.ended[i]!;
        if (info.silent || info.sent[slot] !== 1) continue;
        let tup = this.endTuples[k];
        if (!tup) { tup = ['', 0, 0, 0, 0]; this.endTuples[k] = tup; }
        tup[0] = info.id; tup[1] = info.endTick; tup[2] = info.endX; tup[3] = info.endY; tup[4] = info.endR;
        e[k++] = tup;
        if (k === END_MAX) { e.length = k; this.deps.send(v.sessionId, 'shell_end', this.endMsg); this.sentEnds++; k = 0; }
      }
      if (k > 0) { e.length = k; this.deps.send(v.sessionId, 'shell_end', this.endMsg); this.sentEnds++; }
    }
  }

  /** Send the eligible, not-yet-sent shells of `list` as salvo messages,
   *  splitting where the salvo id changes. */
  private sendGroup(v: ShellViewer, slot: number, list: ShellInfo[], count: number, atFire: boolean, now: number): void {
    let msg: MutSalvo | null = null;
    let msgMasked = false;
    let k = 0;
    for (let i = 0; i < count; i++) {
      const info = list[i]!;
      if (info.sent[slot] === 1) continue;
      const verdict = this.eligible(info, v, atFire ? info.t : now);
      if (verdict === NO) continue;
      const masked = verdict === MASKED;
      if (msg !== null && (msg.s !== info.salvo || k === SALVO_MAX_SHELLS || masked !== msgMasked)) {
        this.sendSalvo(v.sessionId, msg, k);
        msg = null;
        k = 0;
      }
      if (msg === null) {
        msgMasked = masked;
        msg = info.g !== undefined && !masked ? this.salvoMsgG : this.salvoMsg;
        msg.s = info.salvo;
        msg.o = masked ? HIDDEN_SHOOTER : info.ownerWire;
        msg.w = info.w;
        msg.t = masked ? now : info.t;
        msg.n = masked ? shellLeft(info, now) : info.n;
        if (info.g !== undefined && !masked) msg.g = info.g;
      }
      let tup = this.shTuples[k];
      if (!tup) { tup = ['', 0, 0, 0, 0]; this.shTuples[k] = tup; }
      if (masked) shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, now, this.pose);
      tup[0] = info.id; tup[1] = masked ? this.pose.x : info.x; tup[2] = masked ? this.pose.y : info.y; tup[3] = info.vx; tup[4] = info.vy;
      msg.sh[k++] = tup;
      info.sent[slot] = 1;
      info.masked[slot] = masked ? 1 : 0;
      info.keyTick[slot] = now;
    }
    if (msg !== null && k > 0) this.sendSalvo(v.sessionId, msg, k);
  }

  private sendSalvo(sessionId: string, msg: MutSalvo, k: number): void {
    // Both pooled messages share the tuple pool; `sh` is per message object.
    msg.sh.length = k;
    this.deps.send(sessionId, 'shell_salvo', msg);
    this.sentSalvos++;
  }

  // ── Keyframe (§5) ───────────────────────────────────────────────────────

  /**
   * Fill `out` with up to `SHELL_KEY_PER_SNAPSHOT` keyframe records for this
   * viewer: shells it was sent whose last salvo/keyframe is at least
   * `SHELL_KEY_PERIOD_TICKS` old, round-robin from a per-viewer cursor.
   * Returns the count; `out` keeps its slot objects (pooled).
   */
  keyframeFor(sessionId: string, out: ShellKeyRecord[]): number {
    const slot = this.slots.get(sessionId);
    if (slot === undefined || this.liveCount === 0) return 0;
    const now = this.deps.serverTick();
    let k = 0;
    const n = this.liveCount;
    let i = this.keyCursor[slot]! % n;
    for (let seen = 0; seen < n && k < SHELL_KEY_PER_SNAPSHOT; seen++, i = (i + 1) % n) {
      const info = this.live[i]!;
      if (info.sent[slot] !== 1 || now - info.keyTick[slot]! < SHELL_KEY_PERIOD_TICKS) continue;
      const masked = info.masked[slot] === 1;
      if (masked && shellLeft(info, now) < 1) continue; // at its end: nothing to re-base
      let rec = out[k];
      if (!rec) { rec = ['', 0, '', 'naval_s', 0, 1, 0, 0, 0, 0]; out[k] = rec; }
      rec[0] = info.id; rec[1] = info.salvo; rec[2] = info.ownerWire; rec[3] = info.w;
      rec[4] = info.t; rec[5] = info.n; rec[6] = info.x; rec[7] = info.y; rec[8] = info.vx; rec[9] = info.vy;
      if (masked) {
        // Slice C: re-based and masked, as its salvo was (never the origin).
        shellPoseAt(info.x, info.y, info.vx, info.vy, info.t, now, this.pose);
        rec[2] = HIDDEN_SHOOTER; rec[4] = now; rec[5] = shellLeft(info, now); rec[6] = this.pose.x; rec[7] = this.pose.y;
      }
      info.keyTick[slot] = now;
      k++;
    }
    this.keyCursor[slot] = i;
    return k;
  }

  // ── Join (§5) ───────────────────────────────────────────────────────────

  /**
   * The welcome's `shellsInFlight` for a joining viewer: every live shell it
   * should see, grouped by salvo, marked sent. Allocates (join, not the tick).
   * Undefined when there is nothing to send.
   */
  joinPayload(v: ShellViewer): ShellSalvo[] | undefined {
    const slot = this.slotOf(v.sessionId);
    if (slot < 0 || this.liveCount === 0) return undefined;
    const now = this.deps.serverTick();
    const out: ShellSalvo[] = [];
    let cur: ShellSalvo | null = null;
    for (let i = 0; i < this.liveCount; i++) {
      const info = this.live[i]!;
      // A masked (slice C) shell waits for the 1 Hz re-test: the join sends plain shells only.
      if (info.sent[slot] === 1 || this.eligible(info, v, now) !== SEND) continue;
      if (cur === null || cur.s !== info.salvo || cur.sh.length === SALVO_MAX_SHELLS) {
        cur = { type: 'shell_salvo', s: info.salvo, o: info.ownerWire, w: info.w, t: info.t, n: info.n, sh: [] };
        if (info.g !== undefined) cur.g = info.g;
        out.push(cur);
      }
      cur.sh.push([info.id, info.x, info.y, info.vx, info.vy]);
      info.sent[slot] = 1;
      info.keyTick[slot] = now;
    }
    return out.length > 0 ? out : undefined;
  }
}

/** Slice C: ticks of flight left at `now` (the re-based `n`, so the path
 *  still ends at `shellPathEndTick(t, n)`); below 1 = nothing to re-base. */
function shellLeft(info: ShellInfo, now: number): number {
  return info.t + info.n - now;
}

/** What `createRoomShellHub` reads from the room (getters for fields the
 *  room assigns in `onCreate` or may replace). */
export interface RoomShellHubHost {
  serverTick: () => number;
  snapshotBroadcaster: () => {
    wireOwnerId: (ownerId: string) => string;
    ownerWideInInterest: (ownerId: string, sessionId: string) => boolean;
  };
  clients: () => Iterable<Client>;
  sessionToPlayer: () => ReadonlyMap<string, string>;
  shipPoseCache: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  getActiveShip: (playerId: string) => { readonly kind: string | null | undefined } | undefined;
  /** The swarm broadcast's viewer centre (a spectator's camera view, a warp
   *  run's interest point), or null to centre on the hull. The same hook as
   *  `SwarmBroadcasterDeps.interestPointOf`, so shells and snapshots agree. */
  interestPointOf: (playerId: string) => { readonly x: number; readonly y: number; readonly half?: number } | null;
  /** The room's one reused viewer object. */
  shellViewer: ShellViewer;
  /** Sensors B2.6 (`ShellEventHubDeps`); absent = every shell as before. */
  structureEntityOf?: (ownerId: string) => number;
  hidesStructureFor?: (entityId: number, playerId: string) => boolean;
  hidesHullFor?: (ownerId: string, playerId: string) => boolean;
  shotInSightFor?: (playerId: string, x: number, y: number) => boolean;
}

/** Shells as events (shell-events.md): the hub that routes event shells to
 *  viewers. Every room builds one (slice 4). */
export function createRoomShellHub(host: RoomShellHubHost): ShellEventHub {
  let current: Client | null = null;
  const v = host.shellViewer;
  return new ShellEventHub({
    serverTick: () => host.serverTick(),
    wireOwnerId: (ownerId) => host.snapshotBroadcaster().wireOwnerId(ownerId),
    ownerWideInView: (ownerId, sessionId) => host.snapshotBroadcaster().ownerWideInInterest(ownerId, sessionId),
    forEachViewer: (fn) => {
      const sessionToPlayer = host.sessionToPlayer();
      for (const client of host.clients()) {
        const pid = sessionToPlayer.get(client.sessionId);
        if (!pid) continue;
        // The view (or warp point) first, as the swarm broadcast does; a
        // spectator's view never narrows below the default hull's view.
        const ip = host.interestPointOf(pid);
        const pose = ip ?? host.shipPoseCache.get(pid);
        if (!pose) continue;
        v.sessionId = client.sessionId;
        v.playerId = pid;
        v.x = pose.x;
        v.y = pose.y;
        const hullHalf = shellViewHalfExtent(getShipKind(host.getActiveShip(pid)?.kind ?? null));
        v.half = ip !== null && ip.half !== undefined && ip.half > hullHalf ? ip.half : hullHalf;
        current = client;
        fn(v);
      }
      current = null;
    },
    send: (sessionId, type, msg) => {
      if (current !== null && current.sessionId === sessionId) current.send(type, msg);
    },
    structureEntityOf: host.structureEntityOf,
    hidesStructureFor: host.hidesStructureFor,
    hidesHullFor: host.hidesHullFor,
    shotInSightFor: host.shotInSightFor,
  });
}
