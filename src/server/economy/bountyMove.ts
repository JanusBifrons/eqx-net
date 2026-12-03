/**
 * Factions F5 C7 — the bounty move. A company whose convoys a pilot hit in
 * the last `RAID_MEMORY_MS` (the goods' owner remembers them, C5) puts a
 * bounty on that pilot, paid from its treasury (C6, the one bounty board):
 * `bountyAmount` of its treasury, rounded, between `COMPANY_BOUNTY_MIN` and
 * `COMPANY_BOUNTY_MAX`. Latest raider first; a pilot the board refuses (too
 * low a level, already wanted by it, a claim cool-down) is forgotten for this
 * raid, so the company does not try again every turn. Everyone hears of it
 * (the board's `bounty` world notice, to every loaded room).
 */
import { pvpBountyCost } from '../../shared-types/contracts.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';
import type { BountyBoard, BountyRoom } from './BountyBoard.js';
import { companiesOnly, type FactionMove } from './factionTurn.js';

/** How long a company remembers a raid on its convoys (game ms). */
export const RAID_MEMORY_MS = 60 * 60_000;
/** After posting a bounty, a company waits this long to post another. */
export const BOUNTY_MOVE_COOLDOWN_MS = 20 * 60_000;
export const COMPANY_BOUNTY_MIN = 500;
export const COMPANY_BOUNTY_MAX = 5_000;
/** Share of its treasury a company puts on a raider's head. */
export const COMPANY_BOUNTY_SHARE = 0.1;

/** What a company with `treasury` puts on a raider (credits, 100s). */
export function bountyAmount(treasury: number): number {
  const raw = Math.round((treasury * COMPANY_BOUNTY_SHARE) / 100) * 100;
  return Math.min(COMPANY_BOUNTY_MAX, Math.max(COMPANY_BOUNTY_MIN, raw));
}

export interface BountyMoveDeps {
  board(): BountyBoard | null;
  /** Pilots who hit the company's convoys since `sinceMs`, latest first. */
  raiders(company: string, sinceMs: number): string[];
  forget(company: string, pilot: string): void;
  /** Take `n` from the company's treasury as an op for the board's group. */
  spend(company: string, n: number): PersistOp | null;
  nameOf(company: string): string;
  /** Where the notice goes (every loaded room). */
  room: BountyRoom;
}

export function bountyMove(d: BountyMoveDeps): FactionMove {
  const affordable = (treasury: number): boolean => treasury >= pvpBountyCost(bountyAmount(treasury));
  return companiesOnly({
    id: 'bounty',
    cooldownMs: BOUNTY_MOVE_COOLDOWN_MS,
    canDo: (l) => d.board() !== null && affordable(l.treasury) && d.raiders(l.faction, l.nowMs - RAID_MEMORY_MS).length > 0,
    act: (l) => {
      const board = d.board();
      if (board === null || !affordable(l.treasury)) return false;
      const amount = bountyAmount(l.treasury);
      for (const pilot of d.raiders(l.faction, l.nowMs - RAID_MEMORY_MS)) {
        d.forget(l.faction, pilot);
        const v = board.placeForFaction(d.room, l.faction, d.nameOf(l.faction), pilot, amount, 'for raiding its convoys', (n) => d.spend(l.faction, n));
        if (v.ok) return true;
      }
      return false;
    },
  });
}
