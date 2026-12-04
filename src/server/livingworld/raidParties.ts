/**
 * Factions F6 R2 — raid parties: a raider band's small fleet, owned by the
 * flagship director (the one director for faction-owned fleets; it ticks,
 * saves and loses these with its fleets). A party is a few ships of the band
 * (`factionId`: attributed, tinted and engaging like any faction ship) that
 * flies sector by sector, gate to gate, to a goal and back home.
 *
 * Unlike a power fleet, a party has no capital and no elite tag, and its ships
 * KEEP their ids when they cross a sector: a ship's hold (the loot it scooped)
 * is keyed by its id in the one HoldStore, so it rides along, as a convoy
 * hauler's cargo does. Ships never appear from nowhere: a party launches where
 * its ships stand (the hideout yard, R3) and arrives in each sector at the
 * gate it came through.
 *
 * Phases: `out` (flying to the goal) → `hold` (there; the raid steps take
 * over) → `home` (recalled) → `docked` (at home; unloaded and stood down by
 * the raid move). Control cadence only, never the 60 Hz tick.
 */
import { sectorSites, warpDropPoint, type SectorSite } from '../../core/galaxy/sectorSites.js';
import { cargoCapacityForMaxHealth } from '../../shared-types/goods.js';
import { getShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import { serverLogEvent } from '../debug/ServerEventLog.js';
import { FLAGSHIP_BOT_ID_PREFIX } from './directorBotIds.js';
import type { BotCarry } from './botTypes.js';
import type { SpecialsRoom } from './LivingWorldRoom.js';
import { nextHopToward } from './population.js';
import { lootRunPick, type LootPrey } from './lootRun.js';

/** Every raid-party ship id starts with this (a flagship-director id, so the
 *  room classifies it as an AI ship, never a pilot, and never sheds it). */
export const RAID_PARTY_ID_PREFIX = `${FLAGSHIP_BOT_ID_PREFIX}raid-`;

/** F6 R5 — a party ship this full (of its hold) has its load: the party goes home. */
export const RAID_RETURN_FRAC = 0.8;

/** F6 R5 — who a band may hunt in a sector: the company convoy haulers there
 *  (wired at boot from the convoy director; never its own cargo). */
export interface RaidHunt { preyIn(sectorKey: string, band: string): readonly string[] }

/** A ship this close to its gate (beyond the gate's own radius) crosses. */
export const PARTY_GATE_REACH = 1500;

export type RaidPartyPhase = 'out' | 'hold' | 'home' | 'docked';

/** One party as saved (and shown): its ships by id, where it is, where it goes. */
export interface RaidPartyState {
  band: string;
  /** `quality` set when the ship came out of the hideout's stock (F6 R3b): it is packed back at that quality. */
  ships: Array<{ id: string; kind: ShipKindId; quality?: number }>;
  sectorKey: string;
  home: string;
  goal: string;
  phase: RaidPartyPhase;
  /** F6 R4: when it reached its goal and began to lie in wait (game ms). */
  heldAtMs?: number;
  /** F6 R6b: where it left its hideout from (the raid yard's bay): home again, it flies back there to dock. */
  dockX?: number;
  dockY?: number;
  /** Where the lead ship last stood (a restore puts the party back there). */
  x: number;
  y: number;
}

interface Party extends RaidPartyState {
  /** In the world now (false after a restore until it is put back). */
  placed: boolean;
}

export class RaidParties {
  private readonly parties = new Map<string, Party>();
  private generation = 0;
  /** The last control tick's game time (F6 R4: stamps `heldAtMs`). */
  private nowMs = 0;
  /** F6 R5 — the prey source (null: nothing to hunt; the party just waits). */
  hunt: RaidHunt | null = null;

  constructor(
    private readonly rooms: ReadonlyMap<string, SpecialsRoom>,
    restore: readonly RaidPartyState[] = [],
  ) {
    for (const p of restore) this.parties.set(p.band, { ...p, ships: p.ships.map((s) => ({ ...s })), placed: false });
  }

  /** The band's party, if it has one out. */
  partyOf(band: string): Readonly<RaidPartyState> | undefined {
    return this.parties.get(band);
  }

  /** Every party (dev readout, galaxy view). */
  view(): RaidPartyState[] {
    return [...this.parties.values()].map(stateOf);
  }

  /**
   * Launch `band`'s party of `kinds` at (x, y) in `home` (where its ships
   * stand: the hideout yard), bound for `goal`. False (nothing spawned) when
   * the band already has a party out, the room is missing, or no ship fits.
   * `qualities` marks ships taken from the hideout's stock: one that doesn't
   * fit goes straight back into stock (never lost, never minted).
   */
  launch(band: string, home: string, kinds: readonly ShipKindId[], x: number, y: number, goal: string, qualities?: readonly number[]): boolean {
    const room = this.rooms.get(home);
    if (this.parties.has(band) || !room || kinds.length === 0) { if (room && qualities) for (let i = 0; i < kinds.length; i++) room.bankRaidHull?.(band, kinds[i]!, qualities[i]!); return false; }
    const gen = this.generation++;
    const ships: Party['ships'] = [];
    for (let i = 0; i < kinds.length; i++) {
      const id = `${RAID_PARTY_ID_PREFIX}${band}-${gen}-${i}`;
      const q = qualities?.[i];
      if (room.hasFreeSlot() && room.spawnLivingWorldBot({ botId: id, kind: kinds[i]!, x: x + i * 120, y, factionId: band })) ships.push({ id, kind: kinds[i]!, ...(q !== undefined ? { quality: q } : {}) });
      else if (q !== undefined) room.bankRaidHull?.(band, kinds[i]!, q);
    }
    if (ships.length === 0) return false;
    this.parties.set(band, { band, ships, sectorKey: home, home, goal, phase: home === goal ? 'hold' : 'out', x, y, dockX: x, dockY: y, placed: true, ...(home === goal ? { heldAtMs: this.nowMs } : {}) });
    serverLogEvent('raid_party_launched', { band, home, goal, ships: ships.length });
    return true;
  }

  /**
   * F6 R3b — launch `band`'s party of `n` `kind` ships out of its hideout's
   * stock in `home` (the hideout must be loaded: a live room with the
   * `takeRaidHulls` hook): the crates are taken all or none and the ships
   * leave from the raid yard's bay. False (nothing taken) otherwise.
   */
  launchFromStock(band: string, home: string, kind: ShipKindId, n: number, goal: string): boolean {
    const room = this.rooms.get(home);
    if (this.parties.has(band) || !room?.takeRaidHulls) return false;
    const take = room.takeRaidHulls(band, kind, n);
    if (take === null) return false;
    return this.launch(band, home, take.qualities.map(() => kind), take.x, take.y, goal, take.qualities);
  }

  /**
   * F6 R6 — stand a party down at home: unload every ship's hold into the
   * hideout's storage in one group (`unloadRaidHolds`), then its ships go
   * back into stock (`disband`). False (nothing done) unless it is docked at
   * a loaded hideout: a cold stand-in has no storage, so the party waits
   * (parked, its holds kept) until someone loads the hideout.
   */
  standDown(band: string): boolean {
    const p = this.parties.get(band);
    if (!p || p.phase !== 'docked' || p.sectorKey !== p.home || !p.placed) return false;
    const room = this.rooms.get(p.home);
    if (!room?.unloadRaidHolds?.(band, p.ships.map((s) => s.id))) return false;
    serverLogEvent('raid_party_unloaded', { band, ships: p.ships.length });
    this.disband(band);
    return true;
  }

  /** Send the party home (from wherever it is): it docks at its yard bay (`dockX`/`dockY`), not at the sector's gate. */
  recall(band: string): boolean {
    const p = this.parties.get(band);
    if (!p || p.phase === 'docked') return false;
    p.phase = p.sectorKey === p.home && p.dockX === undefined ? 'docked' : 'home';
    return true;
  }

  /** Stand the party down (it is home and unloaded): its ships leave the
   *  world; at home, a ship from stock is packed back into it (F6 R3b). */
  disband(band: string): Array<{ id: string; kind: ShipKindId; quality?: number }> {
    const p = this.parties.get(band);
    if (!p) return [];
    const room = this.rooms.get(p.sectorKey);
    if (p.placed) for (const s of p.ships) {
      if (room?.despawnLivingWorldBot(s.id) && p.sectorKey === p.home && s.quality !== undefined) room.bankRaidHull?.(band, s.kind, s.quality);
    }
    this.parties.delete(band);
    serverLogEvent('raid_party_disbanded', { band, ships: p.ships.length });
    return p.ships;
  }

  /** A party ship was destroyed (or fled): true when it was one of ours. */
  lost(id: string): boolean {
    if (!id.startsWith(RAID_PARTY_ID_PREFIX)) return false;
    for (const p of this.parties.values()) {
      const i = p.ships.findIndex((s) => s.id === id);
      if (i < 0) continue;
      p.ships.splice(i, 1);
      if (p.ships.length === 0) {
        this.parties.delete(p.band);
        serverLogEvent('raid_party_lost', { band: p.band, sectorKey: p.sectorKey });
      }
      return true;
    }
    return false;
  }

  /** Control tick: put restored parties back, fly the others a step. */
  tick(nowMs = this.nowMs): void {
    this.nowMs = nowMs;
    for (const p of this.parties.values()) {
      const room = this.rooms.get(p.sectorKey);
      if (!room) continue;
      if (!p.placed) { this.place(p, room); continue; }
      const lead = room.getBotPose(p.ships[0]!.id);
      if (!lead) continue;
      p.x = lead.x; p.y = lead.y;
      const dest = p.phase === 'out' ? p.goal : p.phase === 'home' ? p.home : null;
      if (dest === null) { if (p.phase === 'hold') this.huntStep(p, room); continue; }
      if (p.sectorKey === dest) { if (p.phase === 'home' && this.toDock(p, room, lead.x, lead.y)) continue; this.arrive(p); continue; }
      const next = nextHopToward(p.sectorKey, dest);
      const gate = next !== null ? sectorSites(p.sectorKey).find((s) => s.id === `gate:${next}`) : undefined;
      if (next === null || gate === undefined) continue;
      if (Math.hypot(lead.x - gate.x, lead.y - gate.y) <= gate.r + PARTY_GATE_REACH) { this.cross(p, room, next); continue; }
      for (const s of p.ships) {
        const pose = room.getBotPose(s.id);
        if (pose) travel(room, s.id, pose.x, pose.y, gate);
      }
    }
  }

  /** The abstract state to save (in the flagship director's row). */
  state(): RaidPartyState[] {
    return this.view();
  }

  /**
   * F6 R5 — lying in wait: each ship runs the shared loot run (`lootRunPick`,
   * the robot harvesters' step): scoop a pod (its kill spilled), else hunt
   * the nearest prey (`markHostile` on its brain: the band's ships treat
   * that hauler as fair game, its fire control does the rest). A ship with
   * its load, or a laden party with nothing left to scoop or hunt, sends the
   * party home with the loot.
   */
  private huntStep(p: Party, room: SpecialsRoom): void {
    const prey = this.hunt?.preyIn(p.sectorKey, p.band) ?? [];
    let laden = 0, full = false, busy = false;
    for (const s of p.ships) {
      const pose = room.getBotPose(s.id);
      if (!pose) continue;
      const carried = room.holdWeight?.(s.id) ?? 0;
      laden += carried;
      const run = lootRunPick(carried, cargoCapacityForMaxHealth(getShipKind(s.kind)), RAID_RETURN_FRAC,
        () => room.nearestLootPod?.(pose.x, pose.y) ?? null, () => nearestPrey(room, prey, pose.x, pose.y));
      if (run.go === 'home') full = true;
      else if (run.go === 'pod') { busy = true; goTo(room, s.id, pose.x, pose.y, run.at.x, run.at.y); }
      else if (run.go === 'prey') { busy = true; room.markBotHostileToShip?.(s.id, run.at.id); goTo(room, s.id, pose.x, pose.y, run.at.x, run.at.y); }
    }
    if (full || (laden > 0 && !busy)) {
      p.phase = 'home';
      serverLogEvent('raid_party_laden', { band: p.band, sectorKey: p.sectorKey, weight: laden });
    }
  }

  /** F6 R6b — home again: fly (far: warp) every ship to the yard bay it left
   *  from. True while the lead is still on its way; false at the bay, or for a
   *  party saved before it knew its bay (it docks where it is, as before). */
  private toDock(p: Party, room: SpecialsRoom, x: number, y: number): boolean {
    if (p.dockX === undefined || p.dockY === undefined) return false;
    if (Math.hypot(p.dockX - x, p.dockY - y) <= PARTY_DOCK_REACH) return false;
    for (const s of p.ships) {
      const pose = room.getBotPose(s.id);
      if (pose) goTo(room, s.id, pose.x, pose.y, p.dockX, p.dockY);
    }
    return true;
  }

  private arrive(p: Party): void {
    p.phase = p.phase === 'out' ? 'hold' : 'docked';
    if (p.phase === 'hold') p.heldAtMs = this.nowMs;
    serverLogEvent('raid_party_arrived', { band: p.band, sectorKey: p.sectorKey, phase: p.phase });
  }

  /** Put a restored party back where it stood; ships that don't fit are lost. */
  private place(p: Party, room: SpecialsRoom): void {
    const kept: Party['ships'] = [];
    for (let i = 0; i < p.ships.length; i++) {
      const s = p.ships[i]!;
      if (room.hasFreeSlot() && room.spawnLivingWorldBot({ botId: s.id, kind: s.kind, x: p.x + i * 120, y: p.y, factionId: p.band })) kept.push(s);
    }
    p.ships = kept;
    p.placed = true;
    if (kept.length === 0) this.parties.delete(p.band);
  }

  /** Cross to `toKey` through the gate, all or nothing: every ship leaves
   *  `from` and arrives at `toKey`'s gate back with the SAME id (its hold
   *  rides along). If the destination can't take them all, every ship goes
   *  back where it stood and the party tries again next tick. */
  private cross(p: Party, from: SpecialsRoom, toKey: string): void {
    const to = this.rooms.get(toKey);
    const arrival = sectorSites(toKey).find((s) => s.id === `gate:${p.sectorKey}`);
    if (!to || !arrival || !to.hasFreeSlot()) return;
    const carries: Array<BotCarry | null> = [];
    for (const s of p.ships) carries.push(from.despawnLivingWorldBot(s.id));
    let moved = 0;
    for (let i = 0; i < p.ships.length; i++) {
      const s = p.ships[i]!, c = carries[i];
      if (!c) continue;
      const a = (i / p.ships.length) * Math.PI * 2;
      if (!to.hasFreeSlot() || !to.spawnLivingWorldBot({ botId: s.id, kind: s.kind, x: arrival.x + Math.cos(a) * arrival.r, y: arrival.y + Math.sin(a) * arrival.r, health: c.health, factionId: p.band })) break;
      moved = i + 1;
    }
    if (moved < p.ships.length) {
      for (let i = 0; i < moved; i++) to.despawnLivingWorldBot(p.ships[i]!.id);
      for (let i = 0; i < p.ships.length; i++) {
        const s = p.ships[i]!, c = carries[i];
        if (c) from.spawnLivingWorldBot({ botId: s.id, kind: s.kind, x: c.x, y: c.y, health: c.health, factionId: p.band });
      }
      return;
    }
    serverLogEvent('raid_party_crossed', { band: p.band, from: p.sectorKey, to: toKey });
    p.sectorKey = toKey;
    p.x = arrival.x; p.y = arrival.y;
  }
}

/** A ship this far from its drop warps there (the fleets' own bot warp). */
export const PARTY_WARP_MIN = 5000;
/** F6 R6b: a party home within this of its yard bay has docked. */
export const PARTY_DOCK_REACH = PARTY_GATE_REACH;

/** Fly (or, when far, warp) one ship toward a gate's drop point, leaving a
 *  warp already under way alone, as the fleets move. */
function travel(room: SpecialsRoom, id: string, x: number, y: number, gate: SectorSite): void {
  const phase = room.botWarpPhase?.(id) ?? 0;
  if (phase === 1 || phase === 2) return;
  const drop = warpDropPoint(gate, x, y);
  if (Math.hypot(drop.x - x, drop.y - y) > PARTY_WARP_MIN) room.warpBot?.(id, drop.x, drop.y);
  room.setBotMoveTarget(id, drop.x, drop.y);
}

/** F6 R6b — fly a party ship to a point in its sector, warping when it is far
 *  (sectors are huge: prey or a pod across the sector is out of reach at
 *  cruise speed), leaving a warp already under way alone. */
function goTo(room: SpecialsRoom, id: string, x: number, y: number, tx: number, ty: number): void {
  const phase = room.botWarpPhase?.(id) ?? 0;
  if (phase === 1 || phase === 2) return;
  if (Math.hypot(tx - x, ty - y) > PARTY_WARP_MIN) room.warpBot?.(id, tx, ty);
  room.setBotMoveTarget(id, tx, ty);
}

/** The nearest of `ids` alive in `room`, or null. */
function nearestPrey(room: SpecialsRoom, ids: readonly string[], x: number, y: number): LootPrey | null {
  let best: LootPrey | null = null, bestD = Infinity;
  for (const id of ids) {
    const q = room.getBotPose(id);
    if (!q) continue;
    const d = Math.hypot(q.x - x, q.y - y);
    if (d < bestD) { bestD = d; best = { id, x: q.x, y: q.y }; }
  }
  return best;
}

function stateOf(p: RaidPartyState): RaidPartyState {
  return { band: p.band, ships: p.ships.map((s) => ({ ...s })), sectorKey: p.sectorKey, home: p.home, goal: p.goal, phase: p.phase, x: p.x, y: p.y, ...(p.heldAtMs !== undefined ? { heldAtMs: p.heldAtMs } : {}), ...(p.dockX !== undefined && p.dockY !== undefined ? { dockX: p.dockX, dockY: p.dockY } : {}) };
}
