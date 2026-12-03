/**
 * Living World P4c — the Contracts board (`GET /galaxy/contracts`).
 *
 * A pure builder over the live elites + the running world event, plus a
 * nullable process singleton (the `galaxyStatsProvider` pattern) that the
 * route reads. Null (Living World disabled / before boot) ⇒ an empty board.
 * Off the 60 Hz tick — a polled HTTP read, no netgate.
 */
import {
  ELITE_BOUNTY_CREDITS,
  MOTHERSHIP_BOUNTY_CREDITS,
  type Contract,
  type ContractsResponse,
} from '../../shared-types/contracts.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { WorldEventKind } from '../../shared-types/worldEvents.js';
import type { EliteSummary } from './EliteDirector.js';
import type { OpenBounty } from '../economy/BountyBoard.js';
import { GOOD_DEFS, type GoodId } from '../../shared-types/goods.js';

/** Contracts C5 — an open supply contract as the board shows it. */
export interface OpenSupply {
  id: string;
  good: GoodId;
  qty: number;
  price: number;
  sectorKey: string;
  /** The poster's display name, or null (shown as "a pilot"). */
  posterName: string | null;
  /** Wall-clock ms it lapses. */
  endsAtMs: number;
  /** Deals D4: a restricted deal shown because it is open to the viewer. */
  forYou?: boolean;
}

export interface ContractSources {
  elites(): readonly EliteSummary[];
  /** P4c-2 — open player bounties (grouped per target). Optional. */
  bounties?(): readonly OpenBounty[];
  /** Contracts C5 — open supply contracts (sealed sectors left out). Optional. */
  supply?(viewer: string | null): readonly OpenSupply[];
  activeEvent(): { kind: WorldEventKind; title: string; endsAtMs: number; sectorKey: string } | null;
}

const EVENT_DETAIL: Readonly<Record<WorldEventKind, string>> = {
  incursion: 'Destroy every raider — a reward cache drops',
  mothership: 'Destroy the carrier — its escorts flee',
  salvage: 'Rich loot pods, free to whoever gets there first',
};

/** Build the board (newest-first is irrelevant: elites, then the event). */
/** `viewer`: the signed-in player asking (deals D4), or null; restricted
 *  deals reach only the pilots they are open to. */
export function buildContracts(src: ContractSources | null, viewer: string | null = null): ContractsResponse {
  if (src === null) return { contracts: [] };
  const contracts: Contract[] = [];
  for (const e of src.elites()) {
    contracts.push({
      id: `elite:${e.id}`,
      kind: 'elite',
      title: e.name,
      detail: `${getShipKind(e.kind).displayName} elite`,
      sectorKey: e.sectorKey,
      rewardCredits: ELITE_BOUNTY_CREDITS,
      endsAtMs: null,
    });
  }
  const ev = src.activeEvent();
  if (ev !== null) {
    contracts.push({
      id: `event:${ev.kind}:${ev.sectorKey}`,
      kind: 'event',
      title: ev.title,
      detail: EVENT_DETAIL[ev.kind],
      sectorKey: ev.sectorKey,
      rewardCredits: ev.kind === 'mothership' ? MOTHERSHIP_BOUNTY_CREDITS : null,
      endsAtMs: ev.endsAtMs,
    });
  }
  for (const b of src.bounties?.() ?? []) {
    contracts.push({
      id: `player:${b.target}`,
      kind: 'player',
      title: `Wanted: ${b.targetName}`,
      detail: 'Destroy their active ship to collect',
      sectorKey: b.lastSector ?? '',
      rewardCredits: b.credits,
      endsAtMs: null,
    });
  }
  for (const s of src.supply?.(viewer) ?? []) {
    contracts.push({
      id: `supply:${s.id}`,
      kind: 'supply',
      title: `Wanted: ${s.qty} ${GOOD_DEFS[s.good].displayName}`,
      detail: `${s.price}¢ each at ${s.posterName ?? 'a pilot'}'s Freight Dock${s.forYou === true ? ' · a deal for you' : ''}`.slice(0, 120),
      sectorKey: s.sectorKey,
      rewardCredits: s.qty * s.price,
      endsAtMs: s.endsAtMs,
    });
  }
  return { contracts };
}

let provider: ContractSources | null = null;

export function setContractsProvider(p: ContractSources | null): void {
  provider = p;
}

export function getContractsProvider(): ContractSources | null {
  return provider;
}
