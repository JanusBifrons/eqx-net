/**
 * Teleporters (plan soft-leaping-truffle v4, T1–T3): capacitors, pairing,
 * firing rules, the jump cycle and the swap. One instance per SectorRoom.
 *
 *  - CHARGE: spare grid power left after the batteries fill tops up each
 *    paired teleporter's capacitor to the charge its jump needs
 *    (`jumpCharge(distance)`; distance is all that matters: in-sector the pad
 *    distance, across sectors the hop count).
 *  - FIRE: a pad fires when its owner presses Fire or one of its rules is met
 *    (when charged / when loaded / when a ship boards), if it is charged and
 *    both pads are idle.
 *  - CYCLE: both pads arm, close, seal, swap and open together; the end that
 *    fired drives the cycle (for both rooms, T3) and spends its charge at the
 *    swap.
 *  - PULSE (1 Hz): goods that just arrived unload into base storage, then a
 *    "keep loaded" rule tops the pad back up.
 *
 * A partner is a LINK: a teleporter in this room, or (T3) in another
 * sector's room, reached through `remoteFind`.
 *
 * ALIEN GATES (v4 A) are teleporters too, with three differences: they cost
 * nothing (no capacitor, no grid), their cycle runs at
 * `ALIEN_GATE_CYCLE_SCALE`, and they fire on a timetable (every
 * `ALIEN_GATE_INTERVAL_MS`, at a per-pair offset), driven by the end in the
 * lower sector key so the twins fire once, together. They carry ships only.
 */
import {
  ALIEN_GATE_CYCLE_SCALE,
  ALIEN_GATE_INTERVAL_MS,
  alienGateOffsetMs,
  isAlienGateKind,
  isFreeTeleporterKind,
  isPadChamberKind,
  isTeleporterKind,
  jumpCharge,
  jumpDistance,
  nextAlienGateJumpMs,
  PAD_SPECS,
  pairReachOk,
  TELEPORT_HOP_DISTANCE_U,
  TP_GALAXY_MIN_CHARGE_MS,
  TP_PHASE,
  type TeleportRules,
} from '../../shared-types/teleport.js';
import { DEFAULT_TELEPORT_RULES } from '../../shared-types/teleport.js';
import { holdWeight } from '../../core/cargo/hold.js';
import { armCycle, rulesSayFire, stepCycle, trackBoarding, type CycleDoors, type CycleState } from '../../core/structures/teleportCycle.js';
import type { DoorSegment } from '../../core/structures/doorMotion.js';
import type { PadDoorDriver } from './padDoorDriver.js';
import type { StorageService } from '../cargo/StorageService.js';
import type { ColdPadEnd } from '../cargo/tradeNetwork.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import type { Logger } from 'pino';
import { ALIEN_GATE_OWNER, alienGateCandidates, type AlienGateSite } from '../../core/galaxy/alienGates.js';
import { SECTOR_PLAYABLE_HALF_EXTENT } from '../../shared-types/sectorBounds.js';
import { SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import type { SwarmEntityRecord, SwarmEntityRegistry } from '../net/SwarmEntityRegistry.js';
import type { AlienGateGuard } from './AlienGateGuard.js';
import type { StructurePlacementSubsystem } from './StructurePlacementSubsystem.js';
import { warmColdTwin } from './teleportTwins.js';
import { cancelLockOn, lockOnStep } from './galaxyJumpLock.js';
import { getTeleportBroker } from '../teleport/TeleportBroker.js';
export { findAlienTwin, findLinkTwin, type GateTwinHost } from './teleportTwins.js';
export { seedPocketPads } from './pocketPadSeed.js';

/** What a jump asks of its far end's subsystem. */
export type PartnerEnd = Pick<TeleporterSubsystem, 'busy' | 'setPhase' | 'settleToll' | 'doorsShut' | 'doorsStalled' | 'changed'>;

/** Cold sectors D4 — an unloaded sector's pad: nothing runs there, its cycle
 *  is the near end's alone. */
const COLD_END: PartnerEnd = {
  busy: () => false, setPhase: () => {}, settleToll: () => {},
  doorsShut: () => true, doorsStalled: () => false, changed: () => {},
};

/** A teleporter's partner, local or in another sector's room. */
export interface PartnerLink {
  rec: StructureRecord;
  sys: PartnerEnd;
  /** 0 in the same sector; the hop count across sectors. */
  hops: number;
  remote: boolean;
  /** D4 — the partner is a cargo pad in an unloaded sector. */
  cold?: ColdPadEnd;
}

export interface TeleporterHooks {
  registry: StructureRegistry;
  storage: StorageService;
  sectorKey(): string | null;
  /** Built and on a powered grid. */
  isPowered(rec: StructureRecord): boolean;
  /** Phase speed-up for tests (1 = real time). */
  cycleScale(): number;
  /** How many ships sit on this pad now (for "when a ship boards"). */
  shipsOnPad(rec: StructureRecord): number;
  /** A teleporter's state changed (room state must be re-synced). */
  onChanged(): void;
  /** T2 — move the ships on the two pads at an in-sector swap. */
  onSwapShips?(a: StructureRecord, b: StructureRecord): void;
  /** T3 — a cross-sector swap: trade the pad holds and send the riders both ways. */
  onSwapRemote?(a: StructureRecord, link: PartnerLink): void;
  /** T3 — a teleporter in another sector (null when unknown or gone). */
  remoteFind?(sectorKey: string, uid: string): { rec: StructureRecord; sys: TeleporterSubsystem } | null;
  /** T3 — hops from this sector to another (Infinity when unreachable). */
  hopsTo?(sectorKey: string): number;
  /** D4 — a cargo pad in an unloaded sector (null when that sector is live,
   *  sealed off, or has no such pad). */
  coldFind?(sectorKey: string, uid: string): ColdPadEnd | null;
  /** v4 A — the twin of an alien gate, in its neighbour's room (null until
   *  that room is up). */
  findAlienTwin?(rec: StructureRecord): { sectorKey: string; uid: string } | null;
  /** v4 H — the other end of an NPC transit link (null until its room is up). */
  findLinkTwin?(rec: StructureRecord): { sectorKey: string; uid: string } | null;
  /** T4 — a pad armed: offer its toll to the riders on it. */
  onArmed?(rec: StructureRecord): void;
  /** T4 — the swap is now: settle the pad's toll (payers ride free; dodgers
   *  lose standing or become hostile). */
  onTollSettle?(rec: StructureRecord): void;
  /** T2 — the iris spans (solid only while SEALED) and the closing push. */
  spawnIris?(rec: StructureRecord): void;
  setIrisActive?(rec: StructureRecord, active: boolean): void;
  removeIris?(rec: StructureRecord): void;
  setPadField?(rec: StructureRecord, active: boolean): void;
  /** Redesign T2 — the chamber pads' blast doors (`padDoors.ts`). */
  padDoors?: PadDoorDriver;
}

const EMPTY_GOODS: Readonly<Record<string, number>> = Object.freeze({});

export class TeleporterSubsystem {
  private readonly cycle: CycleState = { phase: TP_PHASE.IDLE, phaseEndsAtMs: 0 };
  /** Reused door input for `stepCycle` (chamber pads). */
  private readonly doors: CycleDoors = { shut: false, stalled: false };
  /** R5 — this room's pads in a cycle (any phase but IDLE): they hold the room awake. */
  private readonly inCycle = new Set<StructureRecord>();

  constructor(private readonly h: TeleporterHooks) {}

  here(): string {
    return this.h.sectorKey() ?? '';
  }

  /** This room's sector key ('' for an engineering room). */
  sectorKeyHere(): string {
    return this.here();
  }

  /** R5 — a jump fired here is in flight to `sectorKey` (another sector). */
  jumpsTo(sectorKey: string): boolean {
    for (const r of this.inCycle) if (r.tpInitiator === true && r.tpPartner?.sectorKey === sectorKey && sectorKey !== this.here()) return true;
    return false;
  }

  /** R5 — a jump keeps this sector awake: one of its pads is in a cycle, or a
   *  jump from another sector is locking on to it (SectorSleep `canSleep`). */
  holdsSectorAwake(): boolean {
    return this.inCycle.size > 0 || getTeleportBroker().isJumpTarget(this.here());
  }

  /** The partner when it is in THIS sector and still exists. */
  partnerOf(rec: StructureRecord): StructureRecord | null {
    const p = rec.tpPartner;
    if (p === undefined || p.sectorKey !== this.here()) return null;
    return this.byUid(p.uid);
  }

  /** A built teleporter in this room by structure uid. */
  byUid(uid: string): StructureRecord | null {
    for (const r of this.h.registry.all()) if (r.uid === uid && isTeleporterKind(r.kind)) return r;
    return null;
  }

  /** The partner, local or remote, with its subsystem and hop count. */
  link(rec: StructureRecord): PartnerLink | null {
    const p = rec.tpPartner;
    if (p === undefined) return null;
    if (p.sectorKey === this.here()) {
      const r = this.byUid(p.uid);
      return r ? { rec: r, sys: this, hops: 0, remote: false } : null;
    }
    let found: { rec: StructureRecord; sys: PartnerEnd; cold?: ColdPadEnd } | null = this.h.remoteFind?.(p.sectorKey, p.uid) ?? null;
    if (found === null && !isFreeTeleporterKind(rec.kind)) {
      const cold = this.h.coldFind?.(p.sectorKey, p.uid) ?? null;
      if (cold !== null) found = { rec: cold.rec, sys: COLD_END, cold };
    }
    if (found === null) return null;
    const hops = this.h.hopsTo?.(p.sectorKey) ?? Infinity;
    return Number.isFinite(hops) ? { ...found, hops, remote: true } : null;
  }

  /** The charge this teleporter's jump needs (0 when unpaired or unreachable,
   *  and always 0 for an alien gate: they are free). */
  required(rec: StructureRecord): number {
    if (isFreeTeleporterKind(rec.kind)) return 0;
    const l = this.link(rec);
    if (l === null) return this.coldRequired(rec);
    return jumpCharge(jumpDistance(l.hops, rec.x, rec.y, l.rec.x, l.rec.y));
  }

  /** R5 — a far end in a cold sector still has a known price (hops only), so
   *  the pad charges and can fire, and the press loads that sector. */
  private coldRequired(rec: StructureRecord): number {
    const p = rec.tpPartner;
    if (p === undefined || p.sectorKey === this.here() || !getTeleportBroker().hasColdTeleporter(p.sectorKey, p.uid)) return 0;
    const hops = this.h.hopsTo?.(p.sectorKey) ?? Infinity;
    return Number.isFinite(hops) && hops > 0 ? jumpCharge(hops * TELEPORT_HOP_DISTANCE_U) : 0;
  }

  isCharged(rec: StructureRecord): boolean {
    if (isFreeTeleporterKind(rec.kind)) return true;
    const req = this.required(rec);
    return req > 0 && (rec.tpCharge ?? 0) >= req;
  }

  /** Grid hook: share `spare` power among the component's paired, built,
   *  not-yet-full teleporters. Returns how much was used. */
  chargeCapacitors(members: readonly string[], spare: number): number {
    let count = 0;
    for (const id of members) {
      const r = this.h.registry.get(id);
      if (r && this.wantsCharge(r)) count++;
    }
    if (count === 0) return 0;
    const share = spare / count;
    let used = 0;
    for (const id of members) {
      const r = this.h.registry.get(id);
      if (!r || !this.wantsCharge(r)) continue;
      const need = this.required(r) - (r.tpCharge ?? 0);
      const add = Math.min(need, share);
      r.tpCharge = (r.tpCharge ?? 0) + add;
      used += add;
    }
    return used;
  }

  private wantsCharge(r: StructureRecord): boolean {
    return isTeleporterKind(r.kind) && !isFreeTeleporterKind(r.kind) && r.isConstructed && (r.tpCharge ?? 0) < this.required(r);
  }

  /** Pair with one of the same owner's teleporters, here or (T3) in another
   *  sector's room (`otherSys`). `consented` (T4): both owners agreed, so the
   *  two may belong to different owners. Roles R1: the pads' reach must fit
   *  (`pairReachOk`; a handler words the refusal first). */
  pair(a: StructureRecord, b: StructureRecord, otherSys: TeleporterSubsystem = this, consented = false): boolean {
    if (a === b || !isTeleporterKind(a.kind) || !isTeleporterKind(b.kind)) return false;
    if (!consented && a.owner !== b.owner) return false;
    if (a.uid === undefined || b.uid === undefined) return false;
    if (!pairReachOk(a.kind, b.kind, otherSys.here() === this.here())) return false;
    if (this.busy(a) || otherSys.busy(b)) return false;
    this.unpair(a);
    otherSys.unpair(b);
    a.tpPartner = { sectorKey: otherSys.here(), uid: b.uid };
    b.tpPartner = { sectorKey: this.here(), uid: a.uid };
    this.h.onChanged();
    if (otherSys !== this) otherSys.changed();
    return true;
  }

  unpair(a: StructureRecord): void {
    const l = this.link(a);
    if (l !== null && l.rec.tpPartner?.uid === a.uid) {
      if (l.sys instanceof TeleporterSubsystem) l.sys.clearPartner(l.rec); // D4: a cold end keeps its record
      if (l.sys !== this) l.sys.changed();
    }
    this.clearPartner(a);
    this.h.onChanged();
  }

  /** Re-sync room state (called by another room's subsystem). */
  changed(): void {
    this.h.onChanged();
  }

  private clearPartner(r: StructureRecord): void {
    delete r.tpPartner;
    r.tpPhase = TP_PHASE.IDLE;
    r.tpInitiator = false;
    delete r.tpLockOn;
    this.inCycle.delete(r);
    this.applyPhaseEffects(r);
  }

  busy(r: StructureRecord): boolean {
    return (r.tpPhase ?? TP_PHASE.IDLE) !== TP_PHASE.IDLE;
  }

  setRules(rec: StructureRecord, rules: TeleportRules): void {
    rec.tpRules = { ...rules };
    this.h.onChanged();
  }

  /** Set a teleporter's phase from the cycle (its own room's side effects). */
  setPhase(r: StructureRecord, phase: TeleportPhaseValue, endsAtMs: number): void {
    r.tpPhase = phase;
    r.tpPhaseEndsAtMs = endsAtMs;
    if (phase === TP_PHASE.IDLE) this.inCycle.delete(r); else this.inCycle.add(r);
    this.applyPhaseEffects(r);
    if (phase === TP_PHASE.ARMED) this.h.onArmed?.(r);
    this.h.onChanged();
  }

  /** T4 — settle this room's pad's toll (called for both ends at the swap). */
  settleToll(r: StructureRecord): void {
    this.h.onTollSettle?.(r);
  }

  /** Fire now (Manual, or a rule). Needs a present, idle partner, power and charge. */
  fire(rec: StructureRecord, nowMs: number): boolean {
    const l = this.link(rec);
    // Cold sectors C7: a player aboard builds a cold far side (D4: an empty
    // cargo pad jumps to it unloaded, `swapAcross`).
    const aboard = this.h.shipsOnPad(rec);
    if (l === null || l.cold !== undefined) warmColdTwin(rec, this.here(), aboard);
    // R5: with riders the far sector loads first, so a cold stand-in never joins; the pad locks on.
    const joined = l !== null && (l.cold === undefined || aboard === 0) ? l : null;
    const free = isFreeTeleporterKind(rec.kind); // alien gates + transit pads: no grid, no charge
    // R5: a built pad whose far end is in a cold sector arms anyway and locks on while it loads.
    if (l === null && (free || this.coldRequired(rec) === 0)) return false;
    if (this.busy(rec) || (joined !== null && joined.sys.busy(joined.rec))) return false;
    if (!rec.isConstructed || (!free && (!this.h.isPowered(rec) || !this.isCharged(rec)))) return false;
    const scale = this.scaleFor(rec);
    armCycle(this.cycle, nowMs, scale);
    const far = rec.tpPartner?.sectorKey ?? '';
    if (far !== this.here()) {
      // R5: between sectors the charge is its own row; the far room wakes now.
      this.cycle.phaseEndsAtMs = nowMs + TP_GALAXY_MIN_CHARGE_MS * scale;
      rec.tpArmedAtMs = nowMs;
      getTeleportBroker().wake(far);
    }
    rec.tpInitiator = true;
    this.setPhase(rec, this.cycle.phase, this.cycle.phaseEndsAtMs);
    if (joined !== null) {
      joined.rec.tpInitiator = false;
      joined.sys.setPhase(joined.rec, this.cycle.phase, this.cycle.phaseEndsAtMs);
    }
    return true;
  }

  /** T2 — the physical side of a phase: the closing push while CLOSING, the
   *  solid iris while SEALED (the Ancients' gate), neither otherwise. A
   *  chamber pad's blast doors shut for CLOSING and SEALED and reopen after
   *  (redesign T2; its iris is gone, the leaves are the barrier). */
  private applyPhaseEffects(r: StructureRecord): void {
    const p = r.tpPhase ?? TP_PHASE.IDLE;
    this.h.setPadField?.(r, p === TP_PHASE.CLOSING);
    this.h.setIrisActive?.(r, p === TP_PHASE.SEALED);
    this.h.padDoors?.drive(r, !doorsShutFor(p));
  }

  /** Redesign T2 — this pad's doors are fully shut (true for a pad with no
   *  doors, so the Ancients' gate never waits). */
  doorsShut(r: StructureRecord): boolean {
    return !isPadChamberKind(r.kind) || this.h.padDoors === undefined || this.h.padDoors.shut(r);
  }

  /** Redesign T2 — this pad's doors cannot move (no power) and are not shut. */
  doorsStalled(r: StructureRecord): boolean {
    return this.h.padDoors?.stalled(r) ?? false;
  }

  /** Redesign T2 — a chamber's door segment for its row (undefined: open). */
  padDoorSeg(id: string): Readonly<DoorSegment> | undefined {
    return this.h.padDoors?.segFor(id);
  }

  /** ~10 Hz: run cycles (driven by the initiator) and check the rules. */
  update(nowMs: number): void {
    for (const rec of this.h.registry.all()) {
      if (!isTeleporterKind(rec.kind) || !rec.isConstructed) continue;
      if (rec.tpIrisSpawned !== true) {
        this.h.spawnIris?.(rec);
        rec.tpIrisSpawned = true;
      }
      // Redesign T2: keep the doors heading for their phase's pose (a power
      // change mid-travel re-segments; a re-segment re-syncs the row).
      if (isPadChamberKind(rec.kind) && this.h.padDoors?.drive(rec, !doorsShutFor(rec.tpPhase ?? TP_PHASE.IDLE)) === true) this.h.onChanged();
      const busy = this.busy(rec);
      // "When a ship boards": arrivals and riders are not boarders (the test cycleScale shortens the dwell too).
      if (!isAlienGateKind(rec.kind)) trackBoarding(rec, this.h.shipsOnPad(rec), busy, nowMs);
      if (busy) {
        if (rec.tpInitiator === true) this.advance(rec, nowMs);
        continue;
      }
      if (isAlienGateKind(rec.kind)) {
        this.alienTimetable(rec, nowMs);
        continue;
      }
      // v4 H — an NPC transit teleporter finds its partner by link id
      // (`findLinkTwin` applies the reach rule, teleporter roles R4).
      if (rec.npcLink !== undefined && rec.tpPartner === undefined) {
        const twin = this.h.findLinkTwin?.(rec) ?? null;
        if (twin === null) continue;
        rec.tpPartner = twin;
        this.h.onChanged();
      }
      const rules = rec.tpRules ?? DEFAULT_TELEPORT_RULES;
      if (!rules.whenCharged && !rules.shipBoards && rules.loaded === null) continue;
      const pad = rec.padHold;
      const fireNow = rulesSayFire(rules, {
        charged: this.isCharged(rec) && (isFreeTeleporterKind(rec.kind) || this.h.isPowered(rec)),
        boardedForMs: rec.tpBoardedSinceMs === undefined ? 0 : (nowMs - rec.tpBoardedSinceMs) / this.h.cycleScale(),
        padGoods: pad?.goods ?? EMPTY_GOODS,
        padWeight: pad === undefined ? 0 : holdWeight(pad),
      });
      if (fireNow) this.fire(rec, nowMs);
    }
  }

  /** Cycle speed for this pad: alien gates run quicker than built ones. */
  private scaleFor(rec: StructureRecord): number {
    return isAlienGateKind(rec.kind) ? this.h.cycleScale() * ALIEN_GATE_CYCLE_SCALE : this.h.cycleScale();
  }

  /** An idle alien gate: fire when its timetable says so. Only the end in
   *  the lower sector key fires (its twin then runs the same cycle). The
   *  test speed-up (`cycleScale`) shortens the interval too. */
  private alienTimetable(rec: StructureRecord, nowMs: number): void {
    if (rec.tpPartner === undefined) {
      const twin = this.h.findAlienTwin?.(rec) ?? null;
      if (twin === null) { warmColdTwin(rec, this.here(), this.h.shipsOnPad(rec)); return; }
      rec.tpPartner = twin;
      this.h.onChanged();
    }
    const p = rec.tpPartner;
    const here = this.here();
    const interval = ALIEN_GATE_INTERVAL_MS * this.h.cycleScale();
    const offset = alienGateOffsetMs(here, p.sectorKey) * this.h.cycleScale();
    if (rec.tpNextJumpMs === undefined) {
      rec.tpNextJumpMs = nextAlienGateJumpMs(nowMs, offset, interval);
      return;
    }
    if (nowMs < rec.tpNextJumpMs) return;
    rec.tpNextJumpMs = nextAlienGateJumpMs(nowMs, offset, interval);
    if (here < p.sectorKey) this.fire(rec, nowMs); else if (this.link(rec) === null) warmColdTwin(rec, here, this.h.shipsOnPad(rec));
  }

  /** When this alien gate next jumps (ms since epoch), if known. */
  nextJumpAt(rec: StructureRecord): number | undefined {
    return rec.tpNextJumpMs;
  }

  private advance(a: StructureRecord, nowMs: number): void {
    const l = this.link(a);
    this.cycle.phase = a.tpPhase ?? TP_PHASE.IDLE;
    this.cycle.phaseEndsAtMs = a.tpPhaseEndsAtMs ?? nowMs;
    const far = a.tpPartner?.sectorKey;
    if (this.cycle.phase === TP_PHASE.ARMED && far !== undefined && far !== this.here()) {
      // R5: a jump between sectors charges on until the far sector is up.
      const step = lockOnStep(this, a, l, far, nowMs, this.scaleFor(a), this.h.shipsOnPad(a));
      if (step === 'cancel') cancelLockOn(this, a, l, far);
      if (step !== 'go') return;
    }
    if (l === null) {
      // The partner vanished mid-cycle: stand down.
      a.tpInitiator = false;
      this.setPhase(a, TP_PHASE.IDLE, 0);
      return;
    }
    const before = this.cycle.phase;
    let doors: CycleDoors | undefined;
    if (isPadChamberKind(a.kind) && this.h.padDoors !== undefined) {
      // Redesign T2: CLOSING waits for both ends' doors; a stalled end cancels.
      doors = this.doors;
      doors.shut = this.doorsShut(a) && l.sys.doorsShut(l.rec);
      doors.stalled = this.doorsStalled(a) || l.sys.doorsStalled(l.rec);
    }
    const ev = stepCycle(this.cycle, nowMs, this.scaleFor(a), doors);
    if (this.cycle.phase === before) return;
    if (ev === 'swap') {
      const req = this.required(a);
      if ((a.tpCharge ?? 0) >= req) {
        a.tpCharge = (a.tpCharge ?? 0) - req;
        this.settleToll(a);
        l.sys.settleToll(l.rec);
        if (l.remote) {
          this.h.onSwapRemote?.(a, l);
        } else {
          this.h.storage.padSwap(a, l.rec);
          this.h.onSwapShips?.(a, l.rec);
        }
        a.tpArrived = true;
        l.rec.tpArrived = true;
      }
    }
    this.setPhase(a, this.cycle.phase, this.cycle.phaseEndsAtMs);
    l.sys.setPhase(l.rec, this.cycle.phase, this.cycle.phaseEndsAtMs);
    if (ev === 'done') a.tpInitiator = false;
  }

  /** 1 Hz: unload arrivals into storage, then top a "keep loaded" pad up. */
  pulse(): void {
    for (const rec of this.h.registry.all()) {
      if (!isTeleporterKind(rec.kind) || !rec.isConstructed || this.busy(rec)) continue;
      if (isFreeTeleporterKind(rec.kind)) continue; // ships only: no pad hold
      if (rec.tpArrived === true) {
        this.h.storage.padUnload(rec);
        rec.tpArrived = false;
      }
      const keep = rec.tpRules?.keepLoaded;
      if (keep) {
        const have = rec.padHold?.goods[keep.good] ?? 0;
        if (have < keep.qty) this.h.storage.padLoad(rec, keep.good, keep.qty - have, PAD_SPECS[rec.kind].padCapacity);
      }
    }
  }

  /** A teleporter left the world: its partner (here or elsewhere) is unpaired. */
  onRemoved(rec: StructureRecord): void {
    if (!isTeleporterKind(rec.kind)) return;
    this.inCycle.delete(rec);
    if (rec.tpIrisSpawned === true) this.h.removeIris?.(rec);
    this.h.padDoors?.remove(rec.id);
    const l = this.link(rec);
    if (l !== null && l.rec.tpPartner?.uid === rec.uid) {
      if (l.sys instanceof TeleporterSubsystem) l.sys.clearPartner(l.rec); // D4: a cold end keeps its record
      l.sys.changed();
    }
  }
}

type TeleportPhaseValue = 0 | 1 | 2 | 3 | 4;

/** Redesign T2 — a chamber's doors are shut while CLOSING and SEALED. */
function doorsShutFor(phase: number): boolean {
  return phase === TP_PHASE.CLOSING || phase === TP_PHASE.SEALED;
}

// ── Boot seeding of NPC teleporters (moved verbatim from SectorRoom) ───────

/** What the alien-gate and pocket-pad seeders need from the room; getters
 *  read fields the room assigns in `onCreate`. Built once on the room
 *  (`npcSeedHost`). */
export interface NpcGateSeedHost {
  readonly structureRegistry: StructureRegistry;
  readonly swarmRegistry: Pick<SwarmEntityRegistry, 'all'>;
  readonly gateGuard: Pick<AlienGateGuard, 'addGate'>;
  readonly logger: Pick<Logger, 'warn'>;
  sabF32(): Float32Array;
  structurePlacement(): Pick<StructurePlacementSubsystem, 'place' | 'remove'>;
  teleporters(): Pick<TeleporterSubsystem, 'pair'>;
  swarmHealth(): Pick<Map<string, number>, 'delete'>;
  evictSwarmEntity(rec: SwarmEntityRecord, opts: { broadcast: boolean; emitDestroyed: boolean }): void;
  rebuildStructuresSlice(): void;
}

/**
 * v4 A — seed this sector's alien gates: one per neighbour, near the edge
 * facing it, built and invulnerable (no hull pool; `applyDamage` turns a hit
 * into a disable). Runs AFTER the NPC bases, so a gate takes the nearest
 * free spot to its ideal site (`alienGateCandidates`); asteroids under it are
 * cleared quietly. It remembers its neighbour, and the teleporter subsystem
 * finds the twin across the border through the broker the first time it
 * needs it (`findAlienTwin`). Not persisted (NPC-owned): every boot
 * regenerates them.
 */
export function seedAlienGates(h: NpcGateSeedHost, sectorKey: string, sites: readonly AlienGateSite[]): void {
  const half = getStructureKind('alien_gate').footprint.w / 2;
  for (const site of sites) {
    let placed: string | null = null;
    for (const c of alienGateCandidates(site, half, SECTOR_PLAYABLE_HALF_EXTENT)) {
      let blocked = false;
      for (const r of h.structureRegistry.all()) {
        if (Math.abs(r.x - c.x) < half + (r.halfW ?? r.radius) && Math.abs(r.y - c.y) < half + (r.halfH ?? r.radius)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (const rec of [...h.swarmRegistry.all()]) { // TODO: alloc-debt (boot only)
        if (rec.kind !== 0) continue;
        const b = slotBase(rec.slot);
        const dx = Math.abs(h.sabF32()[b + SLOT_X_OFF]! - c.x);
        const dy = Math.abs(h.sabF32()[b + SLOT_Y_OFF]! - c.y);
        if (dx < half + rec.radius && dy < half + rec.radius) h.evictSwarmEntity(rec, { broadcast: false, emitDestroyed: false });
      }
      placed = h.structurePlacement().place(ALIEN_GATE_OWNER, 'alien_gate', c.x, c.y, { skipAutoConnect: true });
      if (placed !== null) break;
    }
    if (placed === null) {
      h.logger.warn({ sectorKey, neighbour: site.neighbour }, 'alien gate: no free spot; gate skipped');
      continue;
    }
    const rec = h.structureRegistry.get(placed)!;
    rec.isConstructed = true;
    rec.constructionProgress = rec.constructionCost;
    rec.alienNeighbour = site.neighbour;
    h.swarmHealth().delete(placed);
    h.gateGuard.addGate(rec);
  }
  h.rebuildStructuresSlice();
}

