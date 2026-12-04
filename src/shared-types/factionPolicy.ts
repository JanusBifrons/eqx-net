/**
 * A faction's policy (how it treats others by standing) and a player's
 * editable policy as sent on the wire (factions F3). Re-exported from
 * `factions.ts`; split out to keep that file under its size cap.
 */
import { z } from 'zod';
import { REP_MAX as STANDING_MAX, REP_MIN as STANDING_MIN } from './economy.js';

/**
 * How a faction treats others by standing (its view of them). Infinite
 * thresholds mean "never by standing alone". F3 lets a player edit their own.
 */
export interface FactionPolicy {
  /** Its turrets and patrols treat anyone it views below this as hostile. */
  readonly hostileBelow: number;
  /** Anyone it views above this is allied (gates, cargo, teleporters admit allies). */
  readonly alliedAbove: number;
  /** It refuses new trade with anyone it views below this. */
  readonly refuseTradeBelow: number;
  /** How far standing moves its prices: ±swing at ±100. */
  readonly priceSwing: number;
  /** Percent it takes of a supply-contract delivery in a sector it holds
   *  (contracts C4; out of the seller's pay, no cap). */
  readonly contractCut: number;
}

/** The NPC powers' fixed cut of supply contracts in sectors they hold (C4). */
export const NPC_CONTRACT_CUT_PCT = 5;

export const DEFAULT_FACTION_POLICY: FactionPolicy = Object.freeze({
  hostileBelow: -Infinity,
  alliedAbove: Infinity,
  refuseTradeBelow: -Infinity,
  priceSwing: 0,
  contractCut: 0,
});

/** True when the policy can change a relation (a cheap gate for hot paths). */
export function policyActsOnStanding(p: FactionPolicy): boolean {
  return p.hostileBelow !== -Infinity || p.alliedAbove !== Infinity;
}

// ── A player's own policy (F3) ──────────────────────────────────────────────

/**
 * The editable part of a player's policy, as sent on the wire. `null` = off
 * (JSON has no Infinity). Turrets fire on anyone the player views below
 * `hostileBelow`; anyone above `alliedAbove` counts as an ally.
 */
export const PlayerPolicyWireSchema = z
  .object({
    hostileBelow: z.number().min(STANDING_MIN).max(0).nullable(),
    alliedAbove: z.number().min(0).max(STANDING_MAX).nullable(),
    /** Contracts C4: your cut (%) of supply contracts in sectors you hold. */
    contractCut: z.number().int().min(0).max(100).optional(),
  })
  .strict();
export type PlayerPolicyWire = z.infer<typeof PlayerPolicyWireSchema>;

export const PLAYER_POLICY_OFF: PlayerPolicyWire = Object.freeze({ hostileBelow: null, alliedAbove: null });

/** The full policy a player's wire settings mean (trade fields stay default). */
export function policyFromWire(w: PlayerPolicyWire): FactionPolicy {
  return {
    ...DEFAULT_FACTION_POLICY,
    hostileBelow: w.hostileBelow ?? -Infinity,
    alliedAbove: w.alliedAbove ?? Infinity,
    contractCut: w.contractCut ?? 0,
  };
}
