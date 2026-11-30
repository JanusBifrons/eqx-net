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
 * Only ships whose directors watch the stand-in buses take part: squad
 * hunters and robots (`isSquadBotId`) and trade/convoy haulers. Elites,
 * events, patrols and flagships sit fights out until their directors do.
 */
import { cloneHold, emptyHold, holdBestTier, isHoldEmpty, mergeInto, rollDeathLoss } from '../../core/cargo/hold.js';
import type { Bus } from '../../core/events/Bus.js';
import { fnv1a32, stream } from '../../core/random/rng.js';
import { isOnSightHostile, type NpcAllegianceId } from '../../shared-types/allegiances.js';
import { allegianceOfKind } from '../../shared-types/shipKinds.js';
import { podComponentIndex } from '../../shared-types/shipKinds/cargoPod.js';
import type { HoldRecord, HoldStore } from '../cargo/HoldStore.js';
import { rollHullLoot } from '../cargo/hullLoot.js';
import { LOOT_POD_TTL_MS } from '../cargo/LootSubsystem.js';
import { isHaulerId, isSquadBotId } from '../livingworld/directorBotIds.js';
import { resolveFight, type FightShipInput } from '../livingworld/offscreenFight.js';
import { parkedBots, takeParkedBot, type ParkedBot } from './coldBotPark.js';

function fights(b: ParkedBot): boolean {
  return b.elite === undefined && (isSquadBotId(b.botId) || isHaulerId(b.botId));
}

/** Settle every on-sight-hostile pair of sides parked in `sectorKey`, one
 *  fight per pair. Returns the ids destroyed. */
export function settleColdFights(sectorKey: string, bus: Bus, holds: HoldStore, now: number): string[] {
  const dead: string[] = [];
  for (let guard = 0; guard < 16; guard++) {
    const bySide = new Map<NpcAllegianceId, ParkedBot[]>();
    for (const b of parkedBots(sectorKey)) {
      if (!fights(b)) continue;
      const side = allegianceOfKind(b.carry.kind);
      const list = bySide.get(side);
      if (list === undefined) bySide.set(side, [b]); else list.push(b);
    }
    const pair = hostilePair(bySide);
    if (pair === null) break;
    const [a, b] = pair;
    const seed = fnv1a32(`${sectorKey}:${now}:${guard}`);
    const f = resolveFight(a.map(input), b.map(input), seed);
    const byId = new Map<string, ParkedBot>();
    for (const p of [...a, ...b]) byId.set(p.botId, p);
    let anyDied = false;
    for (const s of f.ships) {
      const p = byId.get(s.id)!;
      if (s.state !== 'destroyed') { p.carry.health = Math.max(1, s.hull); continue; }
      anyDied = true;
      takeParkedBot(sectorKey, s.id);
      spill(p, sectorKey, holds, now);
      dead.push(s.id);
      bus.emit('ENTITY_DESTROYED', { type: 'ENTITY_DESTROYED', entityId: s.id });
    }
    // Nobody died (both sides fled or held): the fight is over for now.
    if (!anyDied) break;
  }
  return dead;
}

function input(b: ParkedBot): FightShipInput {
  return { id: b.botId, kind: b.carry.kind, hull: b.carry.health, ...(b.elite ? { maxHull: b.elite.maxHealth } : {}) };
}

function hostilePair(bySide: ReadonlyMap<NpcAllegianceId, ParkedBot[]>): [ParkedBot[], ParkedBot[]] | null {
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
