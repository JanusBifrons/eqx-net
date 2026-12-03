/**
 * Factions plan F2a — an NPC faction's money. Tolls and convoy cuts pay in,
 * and a faction can now pay out (refused if short). The whole list is saved
 * as one `economy_state` row, on a timer (`TradeDirector`), never per coin.
 *
 * Starting funds: a fresh galaxy (no saved row) gives each power enough for a
 * full garrison and one fleet, and every other faction a small float, so the
 * first lost ship can be replaced before any income arrives.
 */
import { REGION_POWER_IDS, npcFactions, type FactionDef } from '../../shared-types/factions.js';

/** A power's opening funds: a fleet (flagship + escorts) and its garrisons. */
export const POWER_STARTING_FUNDS = 100_000;
/** Every other NPC faction's opening float (a company's garrison fighters). */
export const FACTION_STARTING_FUNDS = 5_000;

/** Wild sides (drones, robots, the Ancients) own nothing and keep no money. */
export function earnsMoney(f: Pick<FactionDef, 'kind'>): boolean {
  return f.kind !== 'swarm' && f.kind !== 'ancient';
}

/** Opening funds by faction, for a galaxy with no saved treasuries. */
export function startingFunds(): Map<string, number> {
  const out = new Map<string, number>();
  const powers: ReadonlySet<string> = new Set(REGION_POWER_IDS);
  for (const f of npcFactions()) {
    if (!earnsMoney(f)) continue;
    out.set(f.id, powers.has(f.id) ? POWER_STARTING_FUNDS : FACTION_STARTING_FUNDS);
  }
  return out;
}

export class FactionTreasuries {
  private readonly bank = new Map<string, number>();
  private dirty = false;
  /** A saved row existed at boot: the galaxy already has its money. */
  private hadRow = false;

  hydrate(json: string | null | undefined): void {
    if (!json) return;
    this.hadRow = true;
    try {
      const t = JSON.parse(json) as Record<string, number>;
      for (const [f, v] of Object.entries(t)) if (typeof v === 'number' && Number.isFinite(v) && v > 0) this.bank.set(f, v);
    } catch { /* corrupt row: start empty */ }
  }

  /** Opening funds, only when no treasuries row was ever saved. */
  seedIfNew(funds: ReadonlyMap<string, number>): boolean {
    if (this.hadRow) return false;
    this.hadRow = true;
    for (const [f, v] of funds) if (v > 0) this.bank.set(f, (this.bank.get(f) ?? 0) + v);
    this.dirty = true;
    return true;
  }

  get(faction: string): number {
    return this.bank.get(faction) ?? 0;
  }

  credit(faction: string, n: number): void {
    if (!(n > 0) || !Number.isFinite(n)) return;
    this.bank.set(faction, this.get(faction) + n);
    this.dirty = true;
  }

  /** Pays `n` out; false (and nothing taken) when the faction is short. */
  spend(faction: string, n: number): boolean {
    if (!(n >= 0) || !Number.isFinite(n)) return false;
    const have = this.get(faction);
    if (have < n) return false;
    if (n === 0) return true;
    this.bank.set(faction, have - n);
    this.dirty = true;
    return true;
  }

  /** Every faction's money (readouts and saving). */
  snapshot(): Record<string, number> {
    const all: Record<string, number> = {};
    for (const [f, v] of this.bank) all[f] = v;
    return all;
  }

  /** The row to save if anything changed since the last call, else null. */
  takeDirty(): string | null {
    if (!this.dirty) return null;
    this.dirty = false;
    return JSON.stringify(this.snapshot());
  }
}
