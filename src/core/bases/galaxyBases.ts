/**
 * Several NPC bases per galaxy sector (plan soft-leaping-truffle v3, phase T:
 * "several bases per sector inside the sector budget"). Pure.
 *
 * Base 0 is exactly the sector's original base (seed = hash of the sector key,
 * id `b0`), so adding this changed no existing base. Up to two more may join
 * it, each with its own seed and a DIFFERENT role from the bases already there
 * (a mining outpost beside a trade hub trades; two mining outposts mostly
 * don't). Every base is its own owner (`npc:<faction>:<baseId>`), so each has its
 * own grid and they trade by convoy like bases in different sectors.
 *
 * A stronghold or citadel takes most of a sector, so it holds its sector
 * alone, and the extra bases are outposts or settlements (they fit beside
 * each other). The NPC total stays within `NPC_STRUCTURES_PER_SECTOR_MAX`, counted by each
 * tier's structure ceiling, so a sector never exceeds the measured budget.
 */
import { NPC_STRUCTURES_PER_SECTOR_MAX } from '../../shared-types/structureBudgets.js';
import { TIER_LEVEL_CAP, TIER_WEALTH, baseProfileFor, contextForSector, hashString, seededRandom, type BaseProfile } from './baseProfile.js';
import { TRANSIT_HUB_BASE_ID, buildTransitNetwork, routeHops, transitHubs, type TransitNetwork } from './transitNetwork.js';
import { TIER_MAX_STRUCTURES, expectedDraw, generatedCost } from './growBase.js';
import { powerShareCost } from './powerShareCost.js';
import { type StructureKindId } from '../../shared-types/structureKinds.js';
import { sectorController } from '../galaxy/control.js';
import { GALAXY_SECTORS, getSector, isEntrySector } from '../galaxy/galaxy.js';
import { regionHeart } from '../galaxy/control.js';
import { minorFactionsOf, type FactionId, type MinorSpecialty } from '../../shared-types/factions.js';
import { nearbyCompanies, raiderHideouts } from './companyHomes.js';
import type { BaseRole } from './baseProfile.js';

/** How many of the nearest companies may own a neutral sector's bases. */
const NEARBY_COMPANIES = 3;

/** Tiers too big to share a sector. */
export const BIG: ReadonlySet<string> = new Set(['stronghold', 'citadel']);

export interface GalaxyBasePlan {
  baseId: string;
  seed: number;
  profile: BaseProfile;
}

/** The minor specialty that fits a base role best. */
const ROLE_SPECIALTY: Readonly<Record<BaseRole, MinorSpecialty>> = {
  mining: 'mining',
  refinery: 'manufacturer',
  workshop: 'manufacturer',
  manufactory: 'manufacturer',
  assembly: 'manufacturer',
  trade: 'freight',
  colony: 'freight',
  transit: 'freight',
  military: 'militia',
};

/**
 * The owner faction of one planned base. `taken` holds owners already used in
 * this sector; they are much less likely to be picked again.
 */
export function chooseBaseOwner(sectorKey: string, role: BaseRole, rnd: () => number, taken: readonly FactionId[]): FactionId {
  const controller = sectorController(sectorKey);
  if (controller !== null) {
    // The Traders run a held sector's trade and transit hubs, except at its
    // heart: every base there is the power's (see `heartOwner`).
    const heart = regionHeart(getSector(sectorKey)!.region) === sectorKey;
    return !heart && (role === 'trade' || role === 'transit') ? 'traders' : controller;
  }
  const region = getSector(sectorKey)?.region ?? null;
  const weights: Array<[FactionId, number]> = [];
  if (region !== null) {
    // The companies living nearest (factions plan F1): many small local
    // companies share the region rather than three owning all of it.
    for (const m of nearbyCompanies(sectorKey, NEARBY_COMPANIES)) weights.push([m.id, m.specialty === ROLE_SPECIALTY[role] ? 4 : 1]);
    weights.push([region, 1.5]);
  }
  weights.push(['traders', role === 'trade' || role === 'transit' ? 4 : 0.5]);
  let total = 0;
  for (const w of weights) {
    if (taken.includes(w[0])) w[1] *= 0.15;
    total += w[1];
  }
  let t = rnd() * total;
  for (const [id, w] of weights) {
    t -= w;
    if (t < 0) return id;
  }
  return weights[weights.length - 1]![0];
}

/**
 * The NPC bases a galaxy sector holds, base 0 first, then (v4 H) its transit
 * hub if it has one; each base lists the transit links it ends. Deterministic.
 */
export function galaxyBasePlan(sectorKey: string): GalaxyBasePlan[] {
  const out = sectorBasePlan(sectorKey).map((b) => ({ ...b, profile: { ...b.profile } }));
  const net = transitNetwork();
  if (net.hubs.get(getSector(sectorKey)?.region ?? '') === sectorKey) {
    // Make room under the per-sector budget: drop extra bases, newest first.
    const hubTier = 'settlement' as const;
    let used = out.reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0);
    while (used + TIER_MAX_STRUCTURES[hubTier] > NPC_STRUCTURES_PER_SECTOR_MAX && out.length > 1) {
      used -= TIER_MAX_STRUCTURES[out.pop()!.profile.tier];
    }
    const seed = hashString(`${sectorKey}#${TRANSIT_HUB_BASE_ID}`);
    const [w0, w1] = TIER_WEALTH[hubTier];
    out.push({
      baseId: TRANSIT_HUB_BASE_ID,
      seed,
      profile: {
        tier: hubTier,
        role: 'transit',
        ownerFaction: chooseBaseOwner(sectorKey, 'transit', seededRandom(seed), []),
        wealth: Math.round((w0 + w1) / 2),
        levelCap: TIER_LEVEL_CAP[hubTier][0],
        // Open: anyone may fly onto its pads.
        fenced: false,
      },
    });
  }
  addMilitaryBase(sectorKey, out);
  addHeartLock(sectorKey, out);
  for (const b of out) {
    const mine = net.links.filter((l) => (l.a.sector === sectorKey && l.a.baseId === b.baseId) || (l.b.sector === sectorKey && l.b.baseId === b.baseId));
    if (mine.length > 0) b.profile = { ...b.profile, links: mine.map((l) => l.id) };
  }
  return out;
}

/**
 * Sector control (owner 2026-11-17: "NPC powers have locks? Yes, at their
 * hearts") — a region power's heart starts locked for it: one of the power's
 * own bases there (its garrison, else the first it owns) builds a real
 * Territory Lock, so the heart holds until that structure is destroyed, like
 * any player's lock. Other sectors (and the Traders, who have no heart) get
 * none. In place.
 */
function addHeartLock(sectorKey: string, out: GalaxyBasePlan[]): void {
  const region = getSector(sectorKey)?.region;
  const controller = sectorController(sectorKey);
  if (region === undefined || controller === null || regionHeart(region) !== sectorKey) return;
  const base = out.find((b) => b.baseId === MILITARY_BASE_ID && b.profile.ownerFaction === controller)
    ?? out.find((b) => b.profile.ownerFaction === controller);
  if (base !== undefined) base.profile = { ...base.profile, territoryLock: true };
}

/** v4 H2 — route length between two sectors riding the transit links
 *  (memoised per pair; the network never changes at run time). */
const ROUTES = new Map<string, number>();
export function transitRouteHops(from: string, to: string): number {
  const key = from < to ? `${from}|${to}` : `${to}|${from}`;
  let h = ROUTES.get(key);
  if (h === undefined) {
    h = routeHops(from, to, transitNetwork());
    ROUTES.set(key, h);
  }
  return h;
}

/** Kinds of military site: a power's heart garrison, a militia's edge
 *  outpost, or a raider band's hideout (factions plan F1). */
export type MilitarySite = 'heart' | 'edge' | 'hideout';

/** v4 M — the base id of a sector's military base. */
export const MILITARY_BASE_ID = 'mil';

/**
 * Where military bases go (v4 M): one at each region's heart (the region
 * power's garrison) and one militia outpost at the region's first neutral
 * entry sector by key (the galaxy edge, where raiders warp in), unless that
 * sector holds the region's transit hub. Each raider band's hideout is one
 * too (factions plan F1; `raiderHideouts`). Deterministic.
 */
export function militarySites(): ReadonlyMap<string, MilitarySite> {
  if (MILITARY !== null) return MILITARY;
  const out = new Map<string, MilitarySite>();
  const regions = [...new Set(GALAXY_SECTORS.map((s) => s.region))].sort();
  const hubs = transitHubs();
  for (const region of regions) {
    out.set(regionHeart(region), 'heart');
    const edge = GALAXY_SECTORS.filter((s) => s.region === region && isEntrySector(s.key) && sectorController(s.key) === null && hubs.get(region) !== s.key)
      .map((s) => s.key)
      .sort()[0];
    if (edge !== undefined) out.set(edge, 'edge');
  }
  // Hideouts never land on a heart (held), an entry sector or the hub.
  for (const home of raiderHideouts().values()) if (!out.has(home)) out.set(home, 'hideout');
  MILITARY = out;
  return out;
}
let MILITARY: Map<string, MilitarySite> | null = null;

/** A region heart's garrison owner: the power holding it (else the region's
 *  own faction). A power's heart base is always the power's, never the
 *  Traders' — the one exception to "the Traders run trade hubs in controlled
 *  sectors" (owner 2026-11-17: "hand hub to Crimson"). */
export function heartOwner(sectorKey: string): FactionId {
  return sectorController(sectorKey) ?? getSector(sectorKey)!.region;
}

/** Add the sector's military base, if it has one (in place). A heart's is
 *  the region power's; an edge outpost is a militia's (else the power's); a
 *  hideout is the raider band's living there. */
function addMilitaryBase(sectorKey: string, out: GalaxyBasePlan[]): void {
  const site = militarySites().get(sectorKey);
  if (site === undefined) return;
  // A stronghold or citadel holds its sector alone (it garrisons itself), so
  // at a heart it mounts the region's super-guns itself — and, like any
  // garrison there, it is the power's (never the Traders', even as a trade
  // hub), so the power has a base of its own to carry the heart's lock. Only
  // the owner changes: role, tier, size and layout stay as rolled.
  if (BIG.has(out[0]!.profile.tier)) {
    if (site === 'heart') out[0] = { ...out[0]!, profile: { ...withSuperGuns(out[0]!.profile), ownerFaction: heartOwner(sectorKey) } };
    return;
  }
  // A fence alone is ~20 structures, so a garrison needs room for its guns:
  // a stronghold beside a small base 0, else a settlement (it must still fit).
  const tier = site === 'heart' && out[0]!.profile.tier === 'outpost' ? ('stronghold' as const) : ('settlement' as const);
  let used = out.reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0);
  // Make room by dropping extra bases (never base 0 or the hub), newest first.
  for (let i = out.length - 1; i >= 1 && used + TIER_MAX_STRUCTURES[tier] > NPC_STRUCTURES_PER_SECTOR_MAX; i--) {
    if (out[i]!.baseId === TRANSIT_HUB_BASE_ID) continue;
    used -= TIER_MAX_STRUCTURES[out[i]!.profile.tier];
    out.splice(i, 1);
  }
  if (used + TIER_MAX_STRUCTURES[tier] > NPC_STRUCTURES_PER_SECTOR_MAX) return;
  const region = getSector(sectorKey)!.region;
  const militia = nearbyCompanies(sectorKey, 1, 'militia')[0]?.id ?? minorFactionsOf(region).find((m) => m.specialty === 'militia')?.id;
  const owner: FactionId = site === 'heart' ? heartOwner(sectorKey) : site === 'hideout' ? hideoutOwner(sectorKey) : (militia ?? region);
  const seed = hashString(`${sectorKey}#${MILITARY_BASE_ID}`);
  const profile = garrisonProfile(tier, owner);
  out.push({ baseId: MILITARY_BASE_ID, seed, profile: site === 'heart' ? withSuperGuns(profile) : profile });
}

/** A garrison's profile: a fenced military base of `tier` for `owner` (also
 *  a power's border fort, factions F4 `fortSites.ts`). */
export function garrisonProfile(tier: 'settlement' | 'stronghold', owner: FactionId): BaseProfile {
  return {
    tier,
    role: 'military',
    ownerFaction: owner,
    // A garrison is better funded than a trading base of its size: guns.
    wealth: Math.round(TIER_WEALTH[tier][1] * 2),
    levelCap: TIER_LEVEL_CAP[tier][1],
    fenced: true,
  };
}

/** The raider band whose hideout is `sectorKey` (lowest id if two share). */
function hideoutOwner(sectorKey: string): FactionId {
  let owner: FactionId | null = null;
  for (const [id, home] of raiderHideouts()) if (home === sectorKey && (owner === null || id < owner)) owner = id;
  return owner ?? getSector(sectorKey)!.region;
}

/**
 * Coastal defences (plan coastal-defences) — each region heart mounts the
 * region's super-guns: the 80 cm siege gun (one per region) and the 40.6 cm
 * super battery. They come with their own funding (on top of the base's
 * wealth, power included), so a garrison doesn't trade its whole gun line
 * for them.
 */
export const HEART_SUPER_GUNS: readonly StructureKindId[] = ['siege_gun_80cm', 'coastal_lindemann'];
export function heartSuperGunFunds(): number {
  let funds = 0;
  for (const k of HEART_SUPER_GUNS) funds += generatedCost(k) + powerShareCost(expectedDraw(k));
  return funds;
}
function withSuperGuns(p: BaseProfile): BaseProfile {
  return { ...p, superGuns: HEART_SUPER_GUNS, wealth: p.wealth + heartSuperGunFunds() };
}

let NETWORK: TransitNetwork | null = null;
/** The galaxy's transit network (built once, from the plans without links). */
export function transitNetwork(): TransitNetwork {
  NETWORK ??= buildTransitNetwork(sectorBasePlan);
  return NETWORK;
}

/** A sector's bases before the transit pass (v4 H): base 0, its extras and
 *  their owners. */
function sectorBasePlan(sectorKey: string): GalaxyBasePlan[] {
  const ctx = contextForSector(sectorKey);
  const seed0 = hashString(sectorKey);
  const out: GalaxyBasePlan[] = [{ baseId: 'b0', seed: seed0, profile: baseProfileFor(ctx, seed0) }];
  if (!BIG.has(out[0]!.profile.tier)) addExtraBases(sectorKey, ctx, seed0, out);
  // Owners (F2), from their own stream so the layout is unchanged.
  const ownerRnd = seededRandom(seed0 ^ 0x0f2a7c11);
  const taken: FactionId[] = [];
  for (const b of out) {
    const owner = chooseBaseOwner(sectorKey, b.profile.role, ownerRnd, taken);
    taken.push(owner);
    b.profile = { ...b.profile, ownerFaction: owner };
  }
  return out;
}

/** Per-sector cap on the extra bases beside base 0, for a sector whose
 *  bases don't all fit a base gap apart (`galaxyBases.test.ts`, the room's
 *  site rule). Empty on the cluster map: the old cygnus-arm cap (two
 *  outposts beside its transit hub) went with the hand-made galaxy, whose
 *  cygnus-arm held the hub; the new one has none and its bases fit. */
const EXTRA_BASES_MAX: Readonly<Record<string, number>> = {};

/** Most bases a sector holds: one per pocket a base grows in (deck only 8).
 *  A deck base fills its pocket (`HOME_POCKET_HALF_EXTENT`), so the home
 *  pocket holds one and the outer base pocket the other; owner 2026-11-29:
 *  a sector of three drops to two. */
export const SECTOR_BASES_MAX = 2;

/** Bases this sector adds after the transit pass: its transit hub (v4 H) and
 *  its military base (v4 M). Asked only beside a small base 0 (a stronghold
 *  or citadel holds its sector alone). */
function laterBases(sectorKey: string): number {
  const region = getSector(sectorKey)?.region ?? '';
  return (transitHubs().get(region) === sectorKey ? 1 : 0) + (militarySites().has(sectorKey) ? 1 : 0);
}

/** Up to two more outposts or settlements beside base 0, within the
 *  sector's pockets once its hub and garrison join (in place). */
function addExtraBases(sectorKey: string, ctx: ReturnType<typeof contextForSector>, seed0: number, out: GalaxyBasePlan[]): void {
  let used = TIER_MAX_STRUCTURES[out[0]!.profile.tier];
  const rnd = seededRandom(seed0 ^ 0x2c1b3c6d);
  // About half the sectors get a second base, about a fifth a third.
  const room = Math.max(0, SECTOR_BASES_MAX - 1 - laterBases(sectorKey));
  const extra = Math.min((rnd() < 0.5 ? 1 : 0) + (rnd() < 0.2 ? 1 : 0), EXTRA_BASES_MAX[sectorKey] ?? 2, room);
  for (let i = 1, tries = 0; out.length <= extra && tries < 6; tries++, i++) {
    const seed = hashString(`${sectorKey}#b${i}`);
    const profile = baseProfileFor(ctx, seed);
    if (BIG.has(profile.tier) || out.some((b) => b.profile.role === profile.role)) continue;
    const cost = TIER_MAX_STRUCTURES[profile.tier];
    if (used + cost > NPC_STRUCTURES_PER_SECTOR_MAX) continue;
    used += cost;
    out.push({ baseId: `b${i}`, seed, profile });
  }
}
