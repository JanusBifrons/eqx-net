/**
 * Room → TradeDirector back-channel (plan peppy-jumping-pinwheel P2). A
 * cycle-safe singleton (the `incomingPlayerSink` pattern): rooms forward trade
 * messages and economy-relevant combat events here; null when the economy is
 * not running (tests, kill switch) ⇒ every call site is a no-op.
 */
import type { z } from 'zod';
import type { AcceptOfferSchema, SendGiftSchema } from '../../shared-types/economy.js';
import type { GoodId } from '../../shared-types/goods.js';
import type { TradeRoom } from './TradeDirector.js';
import { defaultFactionPolicy, type FactionLookClaim, type FactionPolicy, type PlayerPolicyWire } from '../../shared-types/factions.js';
import type { StandingQuery } from '../../shared-types/relations.js';
import type { PersistOp } from '../../core/contracts/IPersistenceSink.js';

export type AcceptOfferMsg = z.infer<typeof AcceptOfferSchema>;
export type SendGiftMsg = z.infer<typeof SendGiftSchema>;

/** A request's immediate verdict (the room relays it as a `trade_notice`). */
export interface TradeVerdict {
  ok: boolean;
  dealId: string | null;
  message: string;
}

export interface TradeSink {
  /** `networkUid` is resolved by the room from the message's storage entityId
   *  (owner-checked there). */
  acceptOffer(playerId: string, sectorKey: string, networkUid: string, msg: AcceptOfferMsg): TradeVerdict;
  cancelDeal(playerId: string, dealId: string): TradeVerdict;
  sendGift(playerId: string, sectorKey: string, networkUid: string, msg: SendGiftMsg): TradeVerdict;
  /** A trade hauler took a hit. `attackerPlayerId` is the player responsible
   *  (directly or via their structures), or null for an NPC attacker. */
  onHaulerDamaged(haulerId: string, attackerPlayerId: string | null): void;
  /** A player damaged a robot — standing drops (ends any truce). Throttled inside. */
  onRobotDamaged(attackerPlayerId: string): void;
  /** Economy v2 W6 — the player's standing with traders (blueprint prices). */
  traderRep?(playerId: string): number;
  /** Factions F1 — faction `from`'s view of faction `to` (−100..100; a
   *  player's faction id is their player id). Hot-path safe (Map lookups). */
  standing?(from: string, to: string): number;
  /** F3 — move `from`'s view of `to` (standing events: hits, break-ins). */
  adjustStanding?(from: string, to: string, delta: number): void;
  /** F3 — a faction's policy (a player's own settings, else the default).
   *  Hot-path safe (one Map lookup). */
  policyOf?(faction: string): FactionPolicy;
  /** F3 — a player edits their own faction's policy. */
  setPlayerPolicy?(playerId: string, policy: PlayerPolicyWire): void;
  /** A player claims a unique ship look (colour slot + sigil); persisted on success. */
  claimFactionLook?(playerId: string, colorSlot: number, sigil: number): FactionLookClaim;
  /** T4 — remembered teleporter-toll answers, by owner faction. */
  tollPref?(playerId: string, faction: string): 'always' | 'never' | undefined;
  setTollPref?(playerId: string, faction: string, pref: 'always' | 'never'): void;
  /** Join flow — free capital launches left, and spending one. */
  freeLaunches?(playerId: string): number;
  spendFreeLaunch?(playerId: string): boolean;
  /** T4 — an NPC faction collects a toll. */
  creditFaction?(faction: string, credits: number): void;
  /** Factions F2a — a faction pays from its treasury; false (nothing taken) if short. */
  spendFaction?(faction: string, credits: number): boolean;
  /** Factions C0 — a treasury move (credit > 0, spend < 0) applied in memory and
   *  returned as an op for the caller's atomic group; null if nothing moved. */
  factionOp?(faction: string, delta: number): PersistOp | null;
  /** Robot reputation ≥ ROBOT_TRUCE_AT. Hot-path safe (one Map lookup). */
  robotTruce(playerId: string): boolean;
  /** Drone-reputation wave spacing multiplier (≥ 1). */
  waveIntervalFactor(playerId: string): number;
  /** T4 — what an NPC Freight Dock charges (`buy`) and pays (`sell`) this
   *  pilot per unit of `good` in `sectorKey`'s region; null when traders
   *  refuse to deal with them. The same quote as the trade board. */
  dockQuote(playerId: string, sectorKey: string | null, good: GoodId): { buy: number; sell: number } | null;
  /** T4 — the pilot's remaining hourly trade volume (credits of value). */
  volumeLeft(playerId: string): number;
  /** T4 — a settled dock trade moves the market and counts toward volume. */
  recordDockFill(playerId: string, good: GoodId, qty: number, side: 'buy' | 'sell', value: number): void;
  /** testMode rooms that opt into trade (showcase / E2E) join at onCreate. */
  registerRoom(sectorKey: string, room: TradeRoom): void;
  unregisterRoom(sectorKey: string, room: TradeRoom): void;
}

let _sink: TradeSink | null = null;

export function setTradeSink(sink: TradeSink | null): void {
  _sink = sink;
}

export function getTradeSink(): TradeSink | null {
  return _sink;
}

/** Factions F1 — the standing web, read through the sink (the economy store
 *  owns it). No sink (tests, Living World off) reads as 0. */
export const SINK_STANDING: StandingQuery = { of: (from, to) => _sink?.standing?.(from, to) ?? 0 };
/** F3 — a faction's policy, read through the sink (players' own settings live
 *  in the economy store). No sink ⇒ the catalogue defaults. */
export const sinkPolicyOf = (faction: string): FactionPolicy => _sink?.policyOf?.(faction) ?? defaultFactionPolicy(faction);
