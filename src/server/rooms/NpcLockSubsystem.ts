/**
 * NPC target locks on pilots (fire control). Locking goes both ways: an NPC
 * must LOCK a pilot before it may fire at them,
 * by the same rules a pilot locks with (`lockSeconds`: the NPC's sensor and
 * weapon tracking vs the pilot's size, crossing speed and range). The pilot
 * sees every lock building on them through the own-ship `lockedBy` snapshot
 * slice (#16).
 *
 * Every connected pilot is tracked (lock-to-fire is universal), so the step
 * is O(pilots × hostile NPCs) every 6 ticks. A drone fires at a pilot only
 * with a completed lock on that pilot (`fireBlocked`, keyed by the drone's AI
 * target). A capital's turrets each fire only with the capital's completed
 * lock on THEIR own target (`WeaponMountTicker.tickCapitalMounts`), so a
 * capital holds one lock per pilot it engages, built with whichever of its
 * gun sizes locks that pilot fastest (AA on a fighter, the main battery on a
 * capital). Every profile uses the same `lockSeconds` rule as a player ship
 * of that kind with that gun (owner 2026-11-13: "It's the same ship and the
 * same gun, so it gets the same lock"): a 16" gun locks a fighter slowly,
 * never impossibly.
 *
 * Steady state allocates nothing (#14): an entry and its wire row are created
 * when an NPC starts locking someone, then mutated in place; the per-step
 * sweep uses a generation stamp.
 *
 * The wire carries at most `LOCKED_BY_WIRE_ROWS` rows per pilot (owner
 * 2026-11-14): completed locks first, then nearest. `totalFor` counts every
 * locker (the snapshot's `lockedByN`), so the cost stays flat however many
 * hostiles lock on. The pick is an insertion into a reused top-N scratch.
 */
import { LOCK_TUNING, LOCKED_BY_WIRE_ROWS, sensorFor, signatureFor } from '../../shared-types/combat/lockProfile.js';
import { unseenLockFails } from '../../core/combat/lockState.js';
import { capLockSeconds, lockSeconds, pastLockRange, type LockInputs } from '../../core/combat/lockTime.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import { groupGeometry } from './LockSubsystem.js';
import { hasTurretFireControl, shipLockRange, mountsReachTarget, prepareRangeTarget, type MountRangeTarget, type RangeTargetPrep } from '../../core/combat/mountReach.js';
import type { WeaponMount } from '../../shared-types/shipKinds/types.js';

/** Wire row: who is locking the pilot. `t` = `s:<entityId>`, `s` 1 acquiring / 2 locked, `p` 0..100. */
export interface WireLockedBy { t: string; s: 1 | 2; p: number }

/** `angle`: hull heading (ship-angle convention), for the fire-range test
 *  (mount positions, hull polygon); absent = 0. `shieldUp`: a pilot hull's
 *  shield (its fire-range hit shape); absent = up. */
export interface NpcPose { x: number; y: number; vx: number; vy: number; angle?: number; shieldUp?: boolean }

export interface NpcLockDeps {
  /** Pilots to protect (every tracked player). */
  pilots(): Iterable<string>;
  /** The pilot's active ship pose + kind; false when they have none. */
  pilotPose(pilotId: string, out: NpcPose): ShipKind | null;
  /** Call `visit` for every NPC currently hostile to the pilot. */
  forEachHostileNpc(pilotId: string, visit: (npcId: string, entityId: number) => void): void;
  /** NPC pose + kind; null when gone. */
  npcPose(npcId: string, out: NpcPose): ShipKind | null;
  /** testMode `instantLock` on the pilot: every NPC lock on them completes
   *  the step it starts, whatever the size/tracking terms and distance. */
  instantLock?(pilotId: string): boolean;
  /** testMode `lockTimeCapS` (room option): no NPC lock takes longer than
   *  this many seconds inside lock range (0 = the first step). Undefined = off. */
  lockTimeCapS?(): number | undefined;
  /** "An NPC that is attacking stays hostile" (owner 2026-11-12): called every
   *  lock step while `npcId` is locking or holds a lock on `pilotId` AND the
   *  pilot is inside the NPC's FIRE range (any of its mounts reaches the
   *  pilot's hull). The room re-stamps that NPC's hostility to the pilot, so
   *  the 30 s decay runs from when the pilot leaves its fire range (a lock
   *  holds out to lock range, so the lock itself needn't end it). */
  refreshHostility?(npcId: string, pilotId: string): void;
  /** Sensors S3b (#19): `npcId`'s side SEES or sees FADING the pilot
   *  (`SensorSubsystem.trackableOn`, the shared `canLockState`). False:
   *  no lock starts, and one still building fails (`unseenLockFails`, the
   *  rule `stepLock` uses); a completed lock holds. Absent = always. */
  trackable?(npcId: string, pilotId: string): boolean;
}

interface Entry {
  npcId: string;
  progress: number; // 0..1
  locked: boolean;
  lostFor: number;
  gen: number;
  /** Squared distance to the pilot at its last lock step (wire ranking). */
  d2: number;
  wire: WireLockedBy;
}

/** Wire rank: a completed lock beats one still building; then the nearer. */
function outranks(a: Entry, b: Entry): boolean {
  return a.locked !== b.locked ? a.locked : a.d2 < b.d2;
}

interface PilotState {
  entries: Map<string, Entry>;
  wire: WireLockedBy[];
  /** Completed locks among `entries` (counted by `rebuildWire`). */
  lockedN: number;
}

interface Geo { refSize: number; tracking: number; reach: number; sensor: number; absRange: boolean }

const LOCK_DT = 0.1;
const NO_MOUNTS: ReadonlyArray<WeaponMount> = [];

export class NpcLockSubsystem {
  private readonly pilots = new Map<string, PilotState>();
  /** Lock profiles per kind: one for a drone (its whole loadout); one per
   *  mount size for a capital (each turret engages on its own). */
  private readonly geoByKind = new Map<string, Geo[]>();
  private readonly pilot: NpcPose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0 };
  private readonly npc: NpcPose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0 };
  /** The pilot as a fire-range target (refreshed per pilot; #14). */
  private readonly pilotTarget: { -readonly [K in keyof MountRangeTarget]: MountRangeTarget[K] } = { kindId: null, angle: 0, shieldUp: true, radius: 0 };
  private readonly inputs: LockInputs = {
    refSize: 1, tracking: 1, reach: 1, sensor: 1, pilotSpeed: 1, signature: 1, dx: 0, dy: 0, dvx: 0, dvy: 0,
  };
  private gen = 0;
  /** Top-N scratch for the wire pick (reused across pilots; #14). */
  private readonly top: Entry[] = [];
  // Per-step scratch for the visitor (no closure allocation per pilot).
  private curState: PilotState | null = null;
  private curPilotId = '';
  private curSignature = 1;
  /** The pilot's range shape (bound, circle), resolved once per pilot. */
  private readonly curPrep: RangeTargetPrep = { bound: 0, circle: 0 };
  private curInstant = false;
  private curCap: number | undefined = undefined;

  constructor(private readonly deps: NpcLockDeps) {}

  private geos(kind: ShipKind): Geo[] {
    let gs = this.geoByKind.get(kind.id);
    if (!gs) {
      const mounts = kind.mounts ?? [];
      const sensor = sensorFor(kind);
      gs = [];
      if (hasTurretFireControl(kind)) {
        const bySize = new Map<string, WeaponMount[]>();
        for (const m of mounts) {
          const k = m.size ?? 'none';
          const list = bySize.get(k);
          if (list) list.push(m); else bySize.set(k, [m]);
        }
        for (const ms of bySize.values()) gs.push({ ...groupGeometry(ms), sensor });
      } else {
        gs.push({ ...groupGeometry(mounts), sensor });
      }
      this.geoByKind.set(kind.id, gs);
    }
    return gs;
  }

  forget(pilotId: string): void {
    this.pilots.delete(pilotId);
  }

  /** An NPC left the world: drop every lock it held. */
  forgetNpc(npcId: string): void {
    for (const st of this.pilots.values()) {
      if (st.entries.delete(npcId)) this.rebuildWire(st);
    }
  }

  /** The pilot's wire rows: the top `LOCKED_BY_WIRE_ROWS` lockers (shared ref). */
  wireFor(pilotId: string): WireLockedBy[] | undefined {
    const st = this.pilots.get(pilotId);
    return st && st.wire.length > 0 ? st.wire : undefined;
  }

  /** Every NPC locking (or holding a lock on) the pilot, rows or not. */
  totalFor(pilotId: string): number {
    return this.pilots.get(pilotId)?.entries.size ?? 0;
  }

  /** How many of those hold a COMPLETED lock, rows or not. */
  lockedTotalFor(pilotId: string): number {
    return this.pilots.get(pilotId)?.lockedN ?? 0;
  }

  /** True when `npcId` holds a completed lock on `pilotId`. */
  isLocked(npcId: string, pilotId: string): boolean {
    return this.pilots.get(pilotId)?.entries.get(npcId)?.locked === true;
  }

  /**
   * Gate for an NPC drone shot at `targetId` (the drone's AI target): refused
   * when the target is a tracked pilot and `npcId` holds no COMPLETED lock on
   * them. Aim direction plays no part, so a lock on one pilot never licenses
   * a shot at another. Non-pilot targets (NPCs, structures, displaced hulls)
   * are not gated here.
   */
  fireBlocked(npcId: string, targetId: string): boolean {
    const st = this.pilots.get(targetId);
    if (st) return st.entries.get(npcId)?.locked !== true;
    // A pilot no step has seen yet: nobody holds a lock on them.
    return this.isPilot(targetId);
  }

  /** Sensors S3b: visit every COMPLETED NPC lock (a sensor for the NPC's
   *  side, `SensorSubsystem.lockedOn`). Once per sensor beat; no allocation
   *  beyond the map iterators. S4: `lockerKey` is its wire key (`s:<entityId>`). */
  forEachLocked(v: { lockedOn(lockerId: string, targetId: string, lockerKey: string): void }): void {
    for (const [pilotId, st] of this.pilots) {
      if (st.lockedN === 0) continue;
      for (const e of st.entries.values()) if (e.locked) v.lockedOn(e.npcId, pilotId, e.wire.t);
    }
  }

  private sees(npcId: string, pilotId: string): boolean {
    return this.deps.trackable?.(npcId, pilotId) !== false;
  }

  /** Advance every NPC lock by one lock step. Call every 6 server ticks. */
  step(): void {
    this.gen++;
    for (const pilotId of this.deps.pilots()) {
      let st = this.pilots.get(pilotId);
      if (!st) {
        st = { entries: new Map(), wire: [], lockedN: 0 };
        this.pilots.set(pilotId, st);
      }
      const kind = this.deps.pilotPose(pilotId, this.pilot);
      if (!kind) {
        if (st.entries.size > 0) { st.entries.clear(); st.wire.length = 0; st.lockedN = 0; }
        continue;
      }
      this.curState = st;
      this.curPilotId = pilotId;
      this.curSignature = signatureFor(kind);
      const pt = this.pilotTarget;
      pt.angle = this.pilot.angle ?? 0; pt.shieldUp = this.pilot.shieldUp !== false;
      pt.kindId = kind.id; pt.radius = 0;
      prepareRangeTarget(pt, this.curPrep);
      this.curInstant = this.deps.instantLock?.(pilotId) === true;
      this.curCap = this.deps.lockTimeCapS?.();
      this.deps.forEachHostileNpc(pilotId, this.visit);
      // Sweep: NPCs that stopped locking this step keep their progress for the
      // grace window, then drop.
      for (const [id, e] of st.entries) {
        if (e.gen === this.gen) continue;
        // Sensors S3b: one still building fails the moment the side loses it.
        if (unseenLockFails(e.locked, this.sees(id, pilotId))) { st.entries.delete(id); continue; }
        e.lostFor += LOCK_DT;
        if (e.lostFor > LOCK_TUNING.lostGraceSeconds) st.entries.delete(id);
      }
      // Re-ranked every step: locks complete and distances change.
      if (st.entries.size > 0 || st.wire.length > 0) this.rebuildWire(st);
    }
    // Pilots who left fire control.
    if (this.pilots.size > 0) {
      for (const id of this.pilots.keys()) if (!this.isPilot(id)) this.pilots.delete(id);
    }
  }

  private isPilot(id: string): boolean {
    for (const p of this.deps.pilots()) if (p === id) return true;
    return false;
  }

  private readonly visit = (npcId: string, entityId: number): void => {
    const st = this.curState!;
    // Sensors S3b (#19): no lock starts on, and none keeps building toward, a
    // pilot this NPC's side can't see (GONE); a completed lock holds.
    if (unseenLockFails(st.entries.get(npcId)?.locked === true, this.sees(npcId, this.curPilotId))) {
      st.entries.delete(npcId);
      return;
    }
    const kind = this.deps.npcPose(npcId, this.npc);
    if (!kind) return;
    const gs = this.geos(kind);
    const inp = this.inputs;
    inp.pilotSpeed = 1;
    inp.signature = this.curSignature;
    inp.dx = this.pilot.x - this.npc.x;
    inp.dy = this.pilot.y - this.npc.y;
    inp.dvx = this.pilot.vx - this.npc.vx;
    inp.dvy = this.pilot.vy - this.npc.vy;
    // Lock range (owner 2026-11-21, the same rule as a player, hull to hull):
    // the NPC's longest gun (`shipLockRange`). Past it no lock this step, not
    // even instantLock; a held lock breaks after the grace.
    inp.hullRadii = signatureFor(kind) + this.curSignature;
    inp.lockRange = shipLockRange(kind);
    if (pastLockRange(inp.dx, inp.dy, inp.hullRadii, inp.lockRange)) return;
    const d2 = inp.dx * inp.dx + inp.dy * inp.dy;
    // Inside lock range there is no reach gate. WHICH
    // profile builds the lock still follows reach, because a capital holds
    // ONE lock per pilot that every turret fires on: the fastest profile
    // whose guns may reach the pilot (a drone has one); with none in reach,
    // the longest-reach profile (the gun that reaches them first). Without
    // this a capital's AA (whose reach-share range term saturates past its
    // reach) would lock a far fighter in seconds and license the 16".
    let secs = Infinity;
    let farSecs = Infinity;
    let farReach = 0;
    let anyInReach = false;
    for (let i = 0; i < gs.length; i++) {
      const g = gs[i]!;
      if (g.reach <= 0) continue;
      inp.refSize = g.refSize;
      inp.tracking = g.tracking;
      inp.absRange = g.absRange;
      inp.reach = g.reach;
      inp.sensor = g.sensor;
      const s = capLockSeconds(lockSeconds(inp, LOCK_TUNING), inp, this.curCap);
      // `mayBeInReach` with the pilot's bound hoisted out of the pair loop.
      const r = g.reach * LOCK_TUNING.reachSlack + this.curPrep.bound;
      if (d2 <= r * r) {
        anyInReach = true;
        if (s < secs) secs = s;
      } else if (g.reach > farReach) {
        farReach = g.reach;
        farSecs = s;
      }
    }
    if (!anyInReach) secs = farSecs;
    if (this.curInstant && (anyInReach || farReach > 0)) secs = 0;
    let e = st.entries.get(npcId);
    if (!Number.isFinite(secs)) {
      // Can't track (or no gun): not locking this step (grace applies).
      return;
    }
    if (!e) {
      e = { npcId, progress: 0, locked: false, lostFor: 0, gen: 0, d2: 0, wire: { t: `s:${entityId}`, s: 1, p: 0 } };
      st.entries.set(npcId, e);
    }
    e.gen = this.gen;
    e.lostFor = 0;
    e.d2 = d2;
    if (!e.locked) {
      e.progress = secs === 0 ? 1 : Math.min(1, e.progress + LOCK_DT / Math.max(0.05, secs));
      if (e.progress >= 1) e.locked = true;
    }
    e.wire.s = e.locked ? 2 : 1;
    e.wire.p = Math.round(e.progress * 100);
    // Its own live lock keeps it hostile, but only while the pilot is inside
    // its FIRE range (lead call, 2026-11-14): a lock now holds at any
    // distance, so without this gate a far lock would keep it hostile
    // forever. Outside fire range the refresh stops and the 30 s decay runs.
    // The pilot's range shape is resolved once per pilot (`curPrep`).
    const refresh = this.deps.refreshHostility;
    if (refresh && mountsReachTarget(kind.mounts ?? NO_MOUNTS, this.npc.x, this.npc.y, this.npc.angle ?? 0,
      this.pilot.x, this.pilot.y, this.pilotTarget, 1, this.curPrep)) {
      refresh(npcId, this.curPilotId);
    }
  };

  /** The top `LOCKED_BY_WIRE_ROWS` entries by `outranks`, into `st.wire`. */
  private rebuildWire(st: PilotState): void {
    const top = this.top;
    let n = 0;
    let locked = 0;
    for (const e of st.entries.values()) {
      if (e.locked) locked++;
      if (n === LOCKED_BY_WIRE_ROWS && !outranks(e, top[n - 1]!)) continue;
      let i = n < LOCKED_BY_WIRE_ROWS ? n++ : n - 1;
      while (i > 0 && outranks(e, top[i - 1]!)) { top[i] = top[i - 1]!; i--; }
      top[i] = e;
    }
    st.lockedN = locked;
    const wire = st.wire;
    wire.length = n;
    for (let i = 0; i < n; i++) wire[i] = top[i]!.wire;
  }
}
