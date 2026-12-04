/**
 * Factions F6 R4 — the raider bands' moves. A band with no party out looks
 * for a company convoy on its way to a sector within `RAID_REACH_HOPS` of its
 * hideout, a border sector (`isChokepoint`, a neck between regions) first
 * (R8 measured: convoys jump straight to their stop, and few stops are
 * border sectors, so border-only never fired), and sends a party
 * of `RAID_PARTY_SIZE` gunships out of the hideout's stock to lie in wait
 * there (`RaidParties.launchFromStock`: only from a loaded hideout; nothing
 * from nowhere). Convoys cross between sectors on a timer (`hopMs` a hop), so
 * a party can't beat the convoy it saw; it waits at that sector for the
 * company haulers that come and go there (the hit is R5) and, when nothing
 * has come for `RAID_HOLD_MS`, flies home empty. Home again, the party
 * unloads into the hideout's storage and its ships go back into stock (R6
 * `standDown`; a cold hideout: it waits, docked, until someone loads it).
 *
 * Turn cadence only (every few minutes per band), never a hot loop.
 */
import { isChokepoint } from '../../core/bases/transitNetwork.js';
import { RAID_START_CRATES } from '../bases/garrisonStock.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { hopDistance } from '../livingworld/population.js';
import type { RaidHunt, RaidParties } from '../livingworld/raidParties.js';
import { isCompanyFaction, raidersOnly, type FactionMove } from './factionTurn.js';

/** How far (galaxy hops) a band ranges from its hideout. */
export const RAID_REACH_HOPS = 8;
/** Gunships in one raid party (a new hideout starts with one party's crates). */
export const RAID_PARTY_SIZE = RAID_START_CRATES;
/** The hull a raid party flies (the raid yard's `build_gunship`). */
export const RAID_HULL: ShipKindId = 'gunship';
/** How long a party lies in wait at its sector before it gives up and goes home (game ms). */
export const RAID_HOLD_MS = 10 * 60_000;
/** After sending a party out, a band waits this long before it sends another. */
export const RAID_MOVE_COOLDOWN_MS = 15 * 60_000;

/** What the raid move reads of a convoy (`ConvoyDirector.active()`). */
export interface RaidConvoy {
  id: string;
  phase: string;
  owner: string;
  carrier: string;
  toSector: string;
  arriveAtMs: number;
}

/**
 * The sector `band` (hideout in `home`) should lie in wait at: the stop a
 * company convoy is on its way to, a border sector first, then the nearest
 * (soonest first on a tie), or null. Never its own sector, nor a convoy the
 * band itself owns or carries (its own loot on the way to a buyer). Pure.
 */
export function pickRaidSector(band: string, home: string, convoys: readonly RaidConvoy[]): string | null {
  let best: { sector: string; neck: boolean; hops: number; at: number } | null = null;
  for (const c of convoys) {
    if (c.phase !== 'transit' || c.owner === band || c.carrier === band) continue;
    if (!isCompanyFaction(c.owner) || c.toSector === home) continue;
    const hops = hopDistance(home, c.toSector);
    if (hops > RAID_REACH_HOPS) continue;
    const neck = isChokepoint(c.toSector);
    const better = best === null || (neck !== best.neck ? neck : hops < best.hops || (hops === best.hops && c.arriveAtMs < best.at));
    if (better) best = { sector: c.toSector, neck, hops, at: c.arriveAtMs };
  }
  return best?.sector ?? null;
}

export interface RaidMoveDeps {
  parties(): RaidParties | null;
  convoys(): readonly RaidConvoy[];
  /** The band's hideout sector (`raiderHideouts`). */
  hideoutOf(band: string): string | undefined;
}

/** The two raider moves: send a party out (`raid`), and bring it home /
 *  stand it down (`raid-home`). */
export function raidMoves(d: RaidMoveDeps): { raid: FactionMove; home: FactionMove } {
  const target = (band: string): { home: string; sector: string } | null => {
    const home = d.hideoutOf(band);
    if (home === undefined) return null;
    const sector = pickRaidSector(band, home, d.convoys());
    return sector === null ? null : { home, sector };
  };
  const raid = raidersOnly({
    id: 'raid',
    cooldownMs: RAID_MOVE_COOLDOWN_MS,
    canDo: (l) => { const p = d.parties(); return p !== null && p.partyOf(l.faction) === undefined && target(l.faction) !== null; },
    act: (l) => {
      const p = d.parties(), t = target(l.faction);
      return p !== null && t !== null && p.launchFromStock(l.faction, t.home, RAID_HULL, RAID_PARTY_SIZE, t.sector);
    },
  });
  const due = (band: string, nowMs: number): 'stand-down' | 'recall' | null => {
    const party = d.parties()?.partyOf(band);
    if (party === undefined) return null;
    if (party.phase === 'docked') return 'stand-down';
    if (party.phase === 'hold' && nowMs - (party.heldAtMs ?? nowMs) >= RAID_HOLD_MS) return 'recall';
    return null;
  };
  const home = raidersOnly({
    id: 'raid-home',
    canDo: (l) => due(l.faction, l.nowMs) !== null,
    act: (l) => {
      const p = d.parties();
      const what = due(l.faction, l.nowMs);
      if (p === null || what === null) return false;
      if (what === 'recall') return p.recall(l.faction);
      return p.standDown(l.faction);
    },
  });
  return { raid, home };
}

/** What the hunt reads of a convoy in a sector (`ConvoyDirector.active()`). */
export interface HuntConvoy { haulerId: string; inSector: string | null; owner: string; carrier: string }

/** F6 R5 — a band's prey in a sector: the haulers of company convoys there
 *  (never its own cargo or carriage). Control cadence. */
export function raidHunt(convoys: () => readonly HuntConvoy[] | null): RaidHunt {
  return {
    preyIn: (sectorKey, band) => (convoys() ?? [])
      .filter((c) => c.inSector === sectorKey && c.owner !== band && c.carrier !== band && isCompanyFaction(c.owner))
      .map((c) => c.haulerId),
  };
}
