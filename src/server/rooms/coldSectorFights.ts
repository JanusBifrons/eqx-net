/**
 * Cold sectors C10c-2 — ships that attack each other on sight, parked in the
 * same unloaded sector, fight it out with the off-screen dice
 * (`resolveFight`; owner pick, 2026-11-29: dice for off-screen fights).
 *
 * The same rules a live room uses, read the same way:
 *  - sides come from the ship KIND (`allegianceOfKind` → `isOnSightHostile`),
 *    never an id;
 *  - each ship starts with the hull it was parked with (an elite's boosted
 *    max hull from its tag);
 *  - a destroyed ship leaves the park and its sector's bus says
 *    `ENTITY_DESTROYED`, the one death signal the directors listen for;
 *  - its hold spills where it died as one pod row: its HoldStore row (a
 *    hauler's cargo) plus its kind's loot roll (`rollHullLoot`), through the
 *    death coin flip (`rollDeathLoss`), in ONE group with the row's delete.
 * A ship that flees or falls back keeps its hull and stays parked.
 *
 * D3 (owner pick, 2026-11-30: fights take time): a fight is paced over game
 * time with `pacedFightMs` (the S6c pacing): each loss lands at its
 * round's time, so a director hears of it then, not at the first shot.
 *
 * Every parked ship takes part (D2): squad hunters and robots, haulers,
 * elites, world-event ships, patrols and flagship fleets. Each director
 * watches the stand-in buses, so it hears its own ship's death as it would in
 * a loaded room (an elite's kill notice, an event cleared, a fleet's escorts
 * breaking off). A patrol's owner is the room's patrol subsystem: a dead
 * patrol is simply missing when the room is rebuilt.
 *
 * Factions F6 R5 — a raider band's parked ships (its raid party, lying in
 * wait) fight the company convoy haulers parked there, as their brains would
 * in a loaded room (`raidHunt`'s prey: never the band's own cargo or
 * carriage): the same dice, the same spill.
 *
 * Lazy sectors S4 — a logged-off player's hull fights too, on the PLAYERS
 * side (owner, 2026-11-30: players aren't special). Its death deletes its
 * roster row, as a death in a loaded room does, so the rebuilt room's restore
 * skips it and its owner's next join is a fresh spawn.
 */
import { cloneHold, emptyHold, holdBestTier, isHoldEmpty, mergeInto, rollDeathLoss } from '../../core/cargo/hold.js';
import type { Bus } from '../../core/events/Bus.js';
import { fnv1a32, stream } from '../../core/random/rng.js';
import { isOnSightHostile, PLAYERS_SIDE, type AllegianceSide } from '../../shared-types/allegiances.js';
import { allegianceOfKind } from '../../shared-types/shipKinds.js';
import { podComponentIndex } from '../../shared-types/shipKinds/cargoPod.js';
import type { HoldRecord, HoldStore } from '../cargo/HoldStore.js';
import { rollHullLoot } from '../cargo/hullLoot.js';
import { LOOT_POD_TTL_MS } from '../cargo/LootSubsystem.js';
import { pacedFightMs, resolveFight, type FightShipInput } from '../livingworld/offscreenFight.js';
import { convoyHaulerFactions } from '../economy/convoyCarriers.js';
import { isCompanyFaction } from '../economy/factionTurn.js';
import { isRaiderBand } from '../../shared-types/factions.js';
import { parkedBot, parkedBots, takeParkedBot, type ParkedBot } from './coldBotPark.js';

/** Game timers, injectable for tests (default: game time). */
export interface ColdTimers {
  set(fn: () => void, ms: number): unknown;
  clear(t: unknown): void;
}

/** D3 — one fight, rolled up front and played out over game time: each loss
 *  lands at its round's time, the survivors' damage when it ends. */
export interface ColdFightPlan {
  endsAt: number;
  /** Losses in round order. */
  deaths: { at: number; id: string }[];
  /** Each ship's hull at the end (the dead ones too, unused). */
  hulls: Map<string, number>;
}

/** The next fight in `sectorKey`: the first on-sight-hostile pair of sides,
 *  resolved with the dice and paced (`pacedFightMs`) from `now`. Null when
 *  nothing there attacks anything on sight. No side effects. */
export function planColdFight(sectorKey: string, now: number): ColdFightPlan | null {
  const bySide = new Map<AllegianceSide, ParkedBot[]>();
  for (const b of parkedBots(sectorKey)) {
    const side: AllegianceSide = b.owner !== undefined ? PLAYERS_SIDE : allegianceOfKind(b.carry.kind);
    const list = bySide.get(side);
    if (list === undefined) bySide.set(side, [b]); else list.push(b);
  }
  const pair = raidPair(sectorKey) ?? hostilePair(bySide);
  if (pair === null) return null;
  const f = resolveFight(pair[0].map(input), pair[1].map(input), fnv1a32(`${sectorKey}:${now}`));
  const total = pacedFightMs(f.round);
  const perRound = total / Math.max(1, f.round);
  const deaths: { at: number; id: string }[] = [];
  const hulls = new Map<string, number>();
  for (const s of f.ships) {
    hulls.set(s.id, s.hull);
    if (s.state === 'destroyed') deaths.push({ at: now + Math.max(1, s.leftAtRound) * perRound, id: s.id });
  }
  deaths.sort((x, y) => x.at - y.at);
  return { endsAt: now + total, deaths, hulls };
}

/** D3 — a sector's dice fights, one at a time, on game time. `poke` starts
 *  the next fight when none is running; a fight that killed someone looks for
 *  the next one when it ends (a fight where everyone fled or held does not,
 *  until the next arrival pokes again). A ship that left mid-fight (a hop
 *  out, a rebuild) is skipped: it is no longer here to die or be hurt. */
export class ColdFights {
  private plan: ColdFightPlan | null = null;
  private timer: unknown = null;
  private retired = false;
  private anyDied = false;

  constructor(
    private readonly sectorKey: string,
    private readonly bus: Bus,
    private readonly holds: HoldStore,
    private readonly now: () => number,
    private readonly timers: ColdTimers,
    /** S4 — an owned hull died: its roster row goes (a loaded room's death;
     *  the boot passes the roster delete, `ColdSectorSummary.tradeWith`). */
    private readonly hullLost: (shipInstanceId: string) => void = () => {},
  ) {}

  /** A fight is being played out. */
  get fighting(): boolean { return this.plan !== null; }

  poke(): void {
    if (this.plan !== null || this.retired) return;
    this.plan = planColdFight(this.sectorKey, this.now());
    this.anyDied = false;
    this.arm();
  }

  /** The sector's rebuild started: the losses so far stand, the rest is the
   *  live room's to fight. */
  retire(): void {
    this.retired = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.plan = null;
  }

  private arm(): void {
    const p = this.plan;
    if (p === null) return;
    const next = p.deaths.length > 0 ? p.deaths[0]!.at : p.endsAt;
    this.timer = this.timers.set(() => this.step(), Math.max(0, next - this.now()));
  }

  private step(): void {
    this.timer = null;
    const p = this.plan;
    if (p === null || this.retired) return;
    const now = this.now();
    while (p.deaths.length > 0 && p.deaths[0]!.at <= now) {
      if (this.kill(p.deaths.shift()!.id, now)) this.anyDied = true;
    }
    if (now < p.endsAt) { this.arm(); return; }
    for (const [id, hull] of p.hulls) {
      const b = parkedBot(this.sectorKey, id);
      if (b !== undefined) b.carry.health = Math.max(1, Math.min(b.carry.health, hull));
    }
    this.plan = null;
    if (this.anyDied) this.poke();
  }

  private kill(id: string, now: number): boolean {
    const b = takeParkedBot(this.sectorKey, id);
    if (b === undefined) return false;
    spill(b, this.sectorKey, this.holds, now);
    if (b.owner !== undefined) this.hullLost(id);
    this.bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: id });
    return true;
  }
}

function input(b: ParkedBot): FightShipInput {
  return { id: b.botId, kind: b.carry.kind, hull: b.carry.health, ...(b.elite ? { maxHull: b.elite.maxHealth } : {}) };
}

/** F6 R5 — a raider band's parked ships and the company convoy haulers parked
 *  with them (the first band that has prey here), or null. */
function raidPair(sectorKey: string): [ParkedBot[], ParkedBot[]] | null {
  const bots = parkedBots(sectorKey);
  for (const r of bots) {
    const band = r.factionId;
    if (band === undefined || !isRaiderBand(band)) continue;
    const prey = bots.filter((b) => { const f = convoyHaulerFactions(b.botId); return f !== undefined && f.owner !== band && f.carrier !== band && isCompanyFaction(f.owner); });
    if (prey.length > 0) return [bots.filter((b) => b.factionId === band), prey];
  }
  return null;
}

function hostilePair(bySide: ReadonlyMap<AllegianceSide, ParkedBot[]>): [ParkedBot[], ParkedBot[]] | null {
  for (const [sa, a] of bySide) {
    for (const [sb, b] of bySide) {
      if (sa !== sb && isOnSightHostile(sa, sb)) return [a, b];
    }
  }
  return null;
}

/** The dead ship's hold, a pod row where it died, in one group. */
function spill(b: ParkedBot, sectorKey: string, holds: HoldStore, now: number): void {
  const row = holds.get(b.botId);
  const key = `${b.botId}:cold`;
  const hold = row !== undefined ? cloneHold(row.hold) : emptyHold();
  mergeInto(hold, rollHullLoot(key, b.carry.kind, false));
  const kept = rollDeathLoss(hold, stream(fnv1a32(`${key}:${now}`), 'death-loss'));
  const deletes = row !== undefined ? [b.botId] : [];
  if (isHoldEmpty(kept)) { holds.commit([], deletes, true); return; }
  const pod: HoldRecord = {
    holderUid: `pod-${b.botId}-${now}`, holderType: 'pod', ownerId: null, sectorKey,
    x: b.carry.x, y: b.carry.y, hold: kept, expiresAt: now + LOOT_POD_TTL_MS, look: podComponentIndex(0, holdBestTier(kept)),
  };
  holds.commit([pod], deletes, true);
}
