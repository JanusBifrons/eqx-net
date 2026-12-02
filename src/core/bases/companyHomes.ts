/**
 * Company homes (factions plan F1, owner 2026-12-02: "about one in three",
 * "each sector should always have stuff going on"). Each minor company has a
 * home sector in its region, spread out so the region's open ground is shared
 * between many small local companies, and a neutral sector's bases go to the
 * companies living nearest it. Pure and deterministic: no random stream, just
 * the map.
 *
 * Homes are chosen by farthest-point spreading over the region's open
 * (unheld) sectors: the first is the open sector farthest from the region's
 * heart, each next one the open sector farthest from every home so far (ties
 * to the lower key). Companies take homes in table order.
 */
import { minorFactionsOf, type FactionDef, type FactionId, type MinorSpecialty } from '../../shared-types/factions.js';
import { GALAXY_SECTORS, getSector, type GalaxySector } from '../galaxy/galaxy.js';
import { isNeutralSector, regionHeart } from '../galaxy/control.js';
import { hexDistance } from '../hex/hex.js';

let HOMES: Map<FactionId, string> | null = null;

function hexGap(a: GalaxySector, b: GalaxySector): number {
  return hexDistance(a.hex.q, a.hex.r, b.hex.q, b.hex.r);
}

function buildHomes(): Map<FactionId, string> {
  const out = new Map<FactionId, string>();
  const regions = new Set(GALAXY_SECTORS.map((s) => s.region));
  for (const region of regions) {
    const open = GALAXY_SECTORS.filter((s) => s.region === region && isNeutralSector(s.key)).sort((a, b) => (a.key < b.key ? -1 : 1));
    const companies = minorFactionsOf(region);
    if (open.length === 0 || companies.length === 0) continue;
    const heart = getSector(regionHeart(region))!;
    // Nearest-home distance per open sector, seeded by the heart.
    const near = open.map((s) => hexGap(s, heart));
    for (const c of companies) {
      let best = -1;
      for (let i = 0; i < open.length; i++) if (best < 0 || near[i]! > near[best]!) best = i;
      const home = open[best]!;
      out.set(c.id, home.key);
      for (let i = 0; i < open.length; i++) near[i] = Math.min(near[i]!, hexGap(open[i]!, home));
    }
  }
  return out;
}

/** A company's home sector key, or undefined (not a company, or a region with
 *  no open ground: the core). */
export function companyHome(id: FactionId): string | undefined {
  HOMES ??= buildHomes();
  return HOMES.get(id);
}

/**
 * The companies of `sectorKey`'s region living nearest it, nearest first (ties
 * to the lower id), at most `n`; only those with a home. `specialty` keeps
 * only that kind.
 */
export function nearbyCompanies(sectorKey: string, n: number, specialty?: MinorSpecialty): FactionDef[] {
  const here = getSector(sectorKey);
  if (here === undefined) return [];
  const ranked: Array<[FactionDef, number]> = [];
  for (const c of minorFactionsOf(here.region)) {
    if (specialty !== undefined && c.specialty !== specialty) continue;
    const home = companyHome(c.id);
    if (home === undefined) continue;
    ranked.push([c, hexGap(here, getSector(home)!)]);
  }
  ranked.sort((a, b) => a[1] - b[1] || (a[0].id < b[0].id ? -1 : 1));
  return ranked.slice(0, n).map((r) => r[0]);
}
