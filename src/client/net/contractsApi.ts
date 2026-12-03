/**
 * Contracts HTTP read (Living World P4c). zod-validated (invariant #3): a
 * malformed or failed response yields null, never a crash or a fake board.
 */
import { ContractsResponseSchema, type Contract } from '../../shared-types/contracts.js';
import { loadToken } from '../auth/tokenStorage.js';

export async function fetchContracts(): Promise<Contract[] | null> {
  try {
    // Deals D4: signed in, the board also lists the restricted deals open to you.
    const token = loadToken();
    const res = token ? await fetch('/galaxy/contracts', { headers: { Authorization: `Bearer ${token}` } }) : await fetch('/galaxy/contracts');
    if (!res.ok) return null;
    const parsed = ContractsResponseSchema.safeParse(await res.json());
    return parsed.success ? parsed.data.contracts : null;
  } catch {
    return null;
  }
}

/** "4:05" — time left until `endsAtMs` (never negative); "23h 5m" past an hour
 *  (supply contracts run for hours). */
export function formatTimeLeft(endsAtMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((endsAtMs - nowMs) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The reward line: "300¢ bounty", "Loot", or a supply contract's "up to 2,000¢"
 *  (paid per unit delivered). */
export function formatReward(c: Pick<Contract, 'rewardCredits'> & Partial<Pick<Contract, 'kind'>>): string {
  if (c.rewardCredits === null) return 'Loot';
  const n = c.rewardCredits.toLocaleString('en-US');
  return c.kind === 'supply' ? `up to ${n}¢` : `${n}¢ bounty`;
}
