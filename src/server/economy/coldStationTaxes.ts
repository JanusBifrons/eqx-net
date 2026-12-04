/**
 * Factions plan F2c — empty sectors still earn. An unloaded sector's NPC
 * bases keep paying station taxes to their owner's treasury at the rate their
 * built habitat and tower modules pay when loaded (the rate is in the
 * sector's unload note, `SectorColdNote.taxes`), so a faction's income is the
 * same whether anyone is there or not. A player's modules are left out: they
 * pay only while stocked with goods, which the stand-in can't see.
 *
 * Ticked by the galaxy-wide Living World tick (game time); pays every
 * `COLD_TAX_PERIOD_MS` in whole credits, carrying the fraction. A sector that
 * just went cold starts its clock at the first tick (no back pay). Allocates
 * nothing per tick (#14).
 */
import { payStationTaxes, type StationTaxPayees } from './stationTaxes.js';

/** How often (game ms) the cold-sector stand-in pays its taxes. */
export const COLD_TAX_PERIOD_MS = 60_000;

/** One NPC owner's taxes in one cold sector. */
export interface ColdTax {
  readonly owner: string;
  /** Credits per game second. */
  readonly perSec: number;
  /** The unpaid fraction of a credit. */
  carry: number;
  /** Game time paid up to; -1 until the first tick. */
  paidAt: number;
}

/** The note's `[owner, credits/s]` rows as fresh tax records. */
export function coldTaxesOf(rows: ReadonlyArray<readonly [string, number]> | undefined): ColdTax[] {
  const out: ColdTax[] = [];
  if (rows) for (const [owner, perSec] of rows) if (perSec > 0) out.push({ owner, perSec, carry: 0, paidAt: -1 });
  return out;
}

export interface ColdTaxSector {
  readonly taxes: readonly ColdTax[];
}

export class ColdStationTaxes {
  private lastAt = -1;
  private now = 0;
  private readonly paySector = (s: ColdTaxSector, key: string): void => {
    const now = this.now;
    for (let i = 0; i < s.taxes.length; i++) {
      const t = s.taxes[i]!;
      if (t.paidAt < 0) { t.paidAt = now; continue; }
      const owed = t.carry + (t.perSec * (now - t.paidAt)) / 1000;
      t.paidAt = now;
      const whole = Math.floor(owed);
      t.carry = owed - whole;
      if (whole > 0) payStationTaxes(t.owner, whole, key, this.to);
    }
  };

  constructor(
    private readonly sectors: () => ReadonlyMap<string, ColdTaxSector>,
    private readonly to: StationTaxPayees,
    private readonly periodMs: number = COLD_TAX_PERIOD_MS,
  ) {}

  tick(now: number): void {
    if (this.lastAt >= 0 && now - this.lastAt < this.periodMs) return;
    this.lastAt = now;
    this.now = now;
    this.sectors().forEach(this.paySector);
  }
}
