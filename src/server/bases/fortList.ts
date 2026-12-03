/**
 * Factions F4 M3 — the border forts the powers have built (`core/bases/
 * fortSites.ts` says where one may go). Kept apart from the galaxy's fixed
 * bases and only ever added to: a fort is never removed from the list (one
 * that falls stays a ruin, through the fallen-base record like any base), so
 * no planned base moves or disappears. When a sector's bases are seeded the
 * fort's plan entry is appended after the planned ones (`basePlansFor`), so it
 * is grown, saved and restored exactly like every other base.
 *
 * Saved as one `economy_state` row (`faction_forts`) on every add. One list
 * per server, installed at boot (`setFortList`); with none installed (tests,
 * engineering rooms) no sector has a fort.
 */
import { galaxyBasePlan, type GalaxyBasePlan } from '../../core/bases/galaxyBases.js';
import { fortPlan, fortRefusal } from '../../core/bases/fortSites.js';
import type { FactionId } from '../../shared-types/factions.js';
import { REGION_POWER_IDS } from '../../shared-types/factions.js';

/** The `economy_state` key the list is saved under. */
export const FORT_LIST_KEY = 'faction_forts';

export interface FortEntry {
  /** The power that built it. */
  owner: FactionId;
  /** Game time it was paid for. */
  builtAtMs: number;
}

const POWERS: ReadonlySet<string> = new Set(REGION_POWER_IDS);

export class FortList {
  private readonly forts = new Map<string, FortEntry>();

  constructor(private readonly deps: { restore?: string | null; save?(payloadJson: string): void } = {}) {
    if (!deps.restore) return;
    try {
      const t = JSON.parse(deps.restore) as Record<string, { owner?: unknown; builtAtMs?: unknown }>;
      for (const [k, v] of Object.entries(t)) {
        // A row the rules no longer allow (the map changed) is dropped rather
        // than squeezing a base into a sector with no room.
        if (typeof v?.owner === 'string' && POWERS.has(v.owner) && typeof v.builtAtMs === 'number' && fortRefusal(k, v.owner as FactionId) === null) {
          this.forts.set(k, { owner: v.owner as FactionId, builtAtMs: v.builtAtMs });
        }
      }
    } catch { /* corrupt row: no forts */ }
  }

  /** The fort in `sectorKey`, if one was built. */
  get(sectorKey: string): FortEntry | undefined {
    return this.forts.get(sectorKey);
  }

  /** Every fort `owner` has built, by sector key. */
  ownedBy(owner: string): string[] {
    const out: string[] = [];
    for (const [k, f] of this.forts) if (f.owner === owner) out.push(k);
    return out;
  }

  /** Record a new fort (saved at once). False when the sector already has
   *  one or the rules don't allow it there. */
  add(sectorKey: string, owner: FactionId, nowMs: number): boolean {
    if (this.forts.has(sectorKey) || fortRefusal(sectorKey, owner) !== null) return false;
    this.forts.set(sectorKey, { owner, builtAtMs: nowMs });
    this.deps.save?.(JSON.stringify(this.readout()));
    return true;
  }

  readout(): Record<string, FortEntry> {
    return Object.fromEntries(this.forts);
  }
}

let installed: FortList | null = null;

/** Boot installs the server's one list (null: no forts). */
export function setFortList(l: FortList | null): void {
  installed = l;
}

export function getFortList(): FortList | null {
  return installed;
}

/** A galaxy sector's base plans: its planned bases, then its fort if a power
 *  built one (appended last, so the planned ones never change). */
export function basePlansFor(sectorKey: string): GalaxyBasePlan[] {
  const plans = galaxyBasePlan(sectorKey);
  const fort = installed?.get(sectorKey);
  if (fort !== undefined) plans.push(fortPlan(sectorKey, fort.owner));
  return plans;
}
