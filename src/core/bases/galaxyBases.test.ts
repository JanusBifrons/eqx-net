/**
 * Several NPC bases per galaxy sector (plan soft-leaping-truffle v3, phase T).
 */
import { describe, expect, it } from 'vitest';
import { GALAXY_FACTIONS, GALAXY_SECTORS } from '../galaxy/galaxy.js';
import { regionHeart, sectorController } from '../galaxy/control.js';
import { isNpcFactionId, npcFactionDef } from '../../shared-types/factions.js';
import { NPC_STRUCTURES_PER_SECTOR_MAX } from '../../shared-types/structureBudgets.js';
import { baseProfileFor, contextForSector, hashString } from './baseProfile.js';
import { HEART_SUPER_GUNS, MILITARY_BASE_ID, SECTOR_BASES_MAX, galaxyBasePlan, heartOwner, heartSuperGunFunds } from './galaxyBases.js';
import { TIER_MAX_STRUCTURES, TURRET_KINDS, growBase } from './growBase.js';
import { chooseBaseSite, deckExtent, type SiteBox } from './baseSite.js';
import { getSector } from '../galaxy/galaxy.js';
import { pocketClearing, sectorSites } from '../galaxy/sectorSites.js';
import { HEX_DIRS, pixelToAxialInto, type AxialHex } from '../hex/hex.js';
import { DECK_HEX_SIZE, deckHexCentreInto } from '../hex/plates.js';
import { HOME_POCKET_HALF_EXTENT, SOLAR_SECTORS, sectorSpace } from '../../shared-types/sectorBounds.js';
import type { GrownBase } from './grownSummary.js';

/** Deck hexes reachable from the Capital's hex without crossing a fence
 *  seam (a wall between two posts, or a gate). */
function insideFence(b: GrownBase): Set<string> {
  const k = (x: number, y: number): string => `${Math.round(x)},${Math.round(y)}`;
  const fenced = new Set<string>();
  for (const [i, j] of b.edges) {
    const p = b.placements[i]!, q = b.placements[j]!;
    if (p.kind === 'shield_pylon' && q.kind === 'shield_pylon') fenced.add(k((p.x + q.x) / 2, (p.y + q.y) / 2));
  }
  for (const g of b.placements) if (g.kind === 'shield_gate') fenced.add(k(g.x, g.y));
  const cap = b.placements.find((p) => p.kind === 'capital')!;
  const start = pixelToAxialInto(cap.x, cap.y, DECK_HEX_SIZE, { q: 0, r: 0 });
  const inside = new Set([`${start.q},${start.r}`]);
  const todo: AxialHex[] = [start];
  const c = { x: 0, y: 0 }, n = { x: 0, y: 0 };
  while (todo.length > 0 && inside.size < 2000) {
    const h = todo.pop()!;
    deckHexCentreInto(h.q, h.r, c);
    for (const d of HEX_DIRS) {
      const o = { q: h.q + d.q, r: h.r + d.r };
      if (inside.has(`${o.q},${o.r}`)) continue;
      deckHexCentreInto(o.q, o.r, n);
      if (fenced.has(k((c.x + n.x) / 2, (c.y + n.y) / 2))) continue;
      inside.add(`${o.q},${o.r}`);
      todo.push(o);
    }
  }
  return inside;
}

/** A plan's base grown on the deck as its room grows it (dense in a clearing). */
function deckGrown(key: string, b: ReturnType<typeof galaxyBasePlan>[number], at: { x: number; y: number } | null): GrownBase {
  const dense = pocketClearing(key, SOLAR_SECTORS, at?.x ?? 0, at?.y ?? 0) !== null;
  return growBase(b.profile, b.seed, getSector(key)!.features, { dense });
}

// Solar-system sectors off: every base of a sector shares the home pocket.
// (Deck only 10: grown on the deck and sited by its whole deck, as the room
// does; the row base and its row extent are gone.) Only with solar off, as
// the room shares the home pocket only then (`NpcBaseSubsystem`); with it on
// the last base takes the outer pocket (the deck only 8 test below).
describe.runIf(!SOLAR_SECTORS)('galaxy bases fit their sectors (coastal defences grew the bastions)', () => {
  it("every sector's bases find a site in turn, a base gap apart (the room's site rule, solar off)", () => {
    for (const s of GALAXY_SECTORS) {
      const hard: SiteBox[] = [];
      const dense = pocketClearing(s.key, false, 0, 0) !== null;
      for (const b of galaxyBasePlan(s.key)) {
        const e = deckExtent(growBase(b.profile, b.seed, getSector(s.key)!.features, { dense }).placements);
        const site = chooseBaseSite(e, hard, [], { halfExtent: HOME_POCKET_HALF_EXTENT, margin: 250, step: sectorSpace(250), seed: b.seed, deck: true });
        expect(site, `${s.key}/${b.baseId} (${b.profile.tier} ${b.profile.role}) fits`).not.toBeNull();
        const gap = sectorSpace(900); // SectorRoom NPC_BASE_GAP
        hard.push({ x: site!.x + (e.x0 + e.x1) / 2, y: site!.y + (e.y0 + e.y1) / 2, hw: (e.x1 - e.x0) / 2 + gap, hh: (e.y1 - e.y0) / 2 + gap });
      }
    }
  });
});

// Deck only 8: every base is a deck base. Each finds a site in its pocket
// (the home pocket, or the outer base pocket for the last of two), as
// `seedGalaxyBase` sites it: by its whole deck, on a plate centre.
describe.runIf(SOLAR_SECTORS)('deck galaxy bases fit their pockets (deck only 8)', () => {
  it("every sector's bases find a site, one per pocket", () => {
    for (const s of GALAXY_SECTORS) {
      const plans = galaxyBasePlan(s.key);
      expect(plans.length, s.key).toBeLessThanOrEqual(SECTOR_BASES_MAX);
      const outer = plans.length >= 2 ? sectorSites(s.key).find((p) => p.kind === 'base')! : null;
      const hard: SiteBox[] = [];
      plans.forEach((b, i) => {
        const at = outer && i === plans.length - 1 ? { x: outer.x, y: outer.y } : null;
        const e = deckExtent(deckGrown(s.key, b, at).placements);
        const within = pocketClearing(s.key, SOLAR_SECTORS, at?.x ?? 0, at?.y ?? 0);
        const site = chooseBaseSite(e, hard, [], {
          halfExtent: HOME_POCKET_HALF_EXTENT, margin: 250, step: sectorSpace(250), seed: b.seed, deck: true,
          ...(at ? { centreX: at.x, centreY: at.y } : {}), ...(within ? { within } : {}),
        });
        expect(site, `${s.key}/${b.baseId} (${b.profile.tier} ${b.profile.role}) fits`).not.toBeNull();
        const gap = sectorSpace(900);
        hard.push({ x: site!.x + (e.x0 + e.x1) / 2, y: site!.y + (e.y0 + e.y1) / 2, hw: (e.x1 - e.x0) / 2 + gap, hh: (e.y1 - e.y0) / 2 + gap });
      });
    }
  });

  it('v4 M on the deck: every garrison is fenced with its guns outside, gates for allies; every heart keeps its lock and super-guns', () => {
    let garrisons = 0;
    for (const s of GALAXY_SECTORS) {
      const plans = galaxyBasePlan(s.key);
      const outer = plans.length >= 2 ? sectorSites(s.key).find((p) => p.kind === 'base')! : null;
      plans.forEach((b, i) => {
        const mil = b.baseId === MILITARY_BASE_ID;
        if (!mil && b.profile.territoryLock !== true && b.profile.superGuns === undefined) return;
        const g = deckGrown(s.key, b, outer && i === plans.length - 1 ? outer : null);
        const kinds = g.placements.map((p) => p.kind);
        const tag = `${s.key}/${b.baseId}`;
        if (b.profile.territoryLock === true) expect(kinds.filter((k) => k === 'territory_lock'), tag).toHaveLength(1);
        for (const k of b.profile.superGuns ?? []) expect(kinds, tag).toContain(k);
        if (!mil) return;
        garrisons++;
        expect(kinds.filter((k) => k === 'shield_gate').length, `${tag} gates`).toBeGreaterThan(0);
        const inside = insideFence(g);
        expect(inside.size, `${tag} ring closed`).toBeLessThan(2000);
        const guns = g.placements.filter((p) => TURRET_KINDS.has(p.kind));
        expect(guns.length, `${tag} guns`).toBeGreaterThanOrEqual(4);
        for (const p of guns) {
          const h = pixelToAxialInto(p.x, p.y, DECK_HEX_SIZE, { q: 0, r: 0 });
          expect(inside.has(`${h.q},${h.r}`), `${tag} ${p.kind} outside the fence`).toBe(false);
        }
      });
    }
    expect(garrisons).toBeGreaterThan(0);
  });
});

describe('galaxyBasePlan', () => {
  it("base 0 is exactly the sector's original base (no existing base moves)", () => {
    for (const s of GALAXY_SECTORS) {
      const seed = hashString(s.key);
      const [b0] = galaxyBasePlan(s.key);
      expect(b0!.baseId).toBe('b0');
      expect(b0!.seed).toBe(seed);
      // Only the owner (F2), its transit links (v4 H) and — for a big base
      // holding a region heart alone — the region's super-guns with their own
      // funding (coastal defences) are added on top of the original profile.
      const { links: _links, superGuns, territoryLock: _lock, ...rest } = b0!.profile;
      if (superGuns !== undefined) {
        expect(superGuns).toEqual(HEART_SUPER_GUNS);
        expect(regionHeart(s.region)).toBe(s.key);
        rest.wealth -= heartSuperGunFunds();
      }
      expect({ ...rest, ownerFaction: 'traders' }).toEqual(baseProfileFor(contextForSector(s.key), seed));
    }
  });

  it('every region heart mounts one 80 cm siege gun and a 40.6 cm battery (coastal defences)', () => {
    const regions = [...new Set(GALAXY_SECTORS.map((s) => s.region))];
    for (const region of regions) {
      const plan = galaxyBasePlan(regionHeart(region));
      const armed = plan.filter((b) => b.profile.superGuns !== undefined);
      expect(armed, region).toHaveLength(1);
      expect(armed[0]!.profile.superGuns).toEqual(HEART_SUPER_GUNS);
    }
    // Nowhere else.
    for (const s of GALAXY_SECTORS) {
      if (regionHeart(s.region) === s.key) continue;
      expect(galaxyBasePlan(s.key).some((b) => b.profile.superGuns !== undefined), s.key).toBe(false);
    }
  });

  it("every region power's heart builds one Territory Lock, owned by that power (sector control)", () => {
    const regions = [...new Set(GALAXY_SECTORS.map((s) => s.region))];
    let hearts = 0;
    for (const region of regions) {
      const heart = regionHeart(region);
      const plan = galaxyBasePlan(heart);
      const locked = plan.filter((b) => b.profile.territoryLock === true);
      // Every power heart, the Crimson Expanse's (held alone by a big trade
      // hub) included: its heart base is the power's, so it carries the lock.
      hearts++;
      expect(locked, region).toHaveLength(1);
      expect(locked[0]!.profile.ownerFaction, region).toBe(sectorController(heart));
      const kinds = deckGrown(heart, locked[0]!, null).placements.map((p) => p.kind);
      expect(kinds.filter((k) => k === 'territory_lock'), region).toHaveLength(1);
    }
    expect(hearts).toBe(regions.length);
    // Nowhere else, held or neutral (the rest of the core included).
    for (const s of GALAXY_SECTORS) {
      if (regionHeart(s.region) === s.key) continue;
      for (const b of galaxyBasePlan(s.key)) {
        expect(b.profile.territoryLock, s.key).toBeUndefined();
        expect(deckGrown(s.key, b, null).placements.some((p) => p.kind === 'territory_lock'), s.key).toBe(false);
      }
    }
  });

  it('is deterministic', () => {
    for (const s of GALAXY_SECTORS) expect(galaxyBasePlan(s.key)).toEqual(galaxyBasePlan(s.key));
  });

  it('some sectors hold several bases, never more than one per pocket, never two of one role', () => {
    let multi = 0;
    for (const s of GALAXY_SECTORS) {
      const plan = galaxyBasePlan(s.key);
      expect(plan.length).toBeGreaterThanOrEqual(1);
      expect(plan.length).toBeLessThanOrEqual(SECTOR_BASES_MAX);
      expect(new Set(plan.map((b) => b.profile.role)).size, s.key).toBe(plan.length);
      expect(new Set(plan.map((b) => b.baseId)).size).toBe(plan.length);
      if (plan.length > 1) multi++;
    }
    expect(multi, 'several sectors have more than one base').toBeGreaterThanOrEqual(3);
  });

  it('a stronghold or citadel holds its sector alone; extra bases are outposts or settlements', () => {
    for (const s of GALAXY_SECTORS) {
      const plan = galaxyBasePlan(s.key);
      if (plan[0]!.profile.tier === 'stronghold' || plan[0]!.profile.tier === 'citadel') expect(plan.length, s.key).toBe(1);
      // (A military garrison (v4 M) may be a stronghold beside a small base 0.)
      for (const b of plan.slice(1)) if (b.profile.role !== 'military') expect(['outpost', 'settlement'], s.key).toContain(b.profile.tier);
    }
  });

  it('extra bases keep the sector within the NPC structure budget', () => {
    for (const s of GALAXY_SECTORS) {
      const plan = galaxyBasePlan(s.key);
      if (plan.length === 1) continue;
      const total = plan.reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0);
      expect(total, s.key).toBeLessThanOrEqual(NPC_STRUCTURES_PER_SECTOR_MAX);
    }
  });
});

describe('galaxy base owners (v4 F2)', () => {
  it('a controlled sector is its power’s; the Traders run its trade and transit hubs, except at its heart', () => {
    let traderHubs = 0;
    for (const s of GALAXY_SECTORS) {
      const controller = sectorController(s.key);
      if (controller === null) continue;
      const heart = regionHeart(s.region) === s.key;
      for (const b of galaxyBasePlan(s.key)) {
        const hub = !heart && (b.profile.role === 'trade' || b.profile.role === 'transit');
        if (hub) traderHubs++;
        expect(b.profile.ownerFaction, s.key).toBe(hub ? 'traders' : controller);
      }
    }
    expect(traderHubs, 'the Traders keep their hubs in the other held sectors').toBeGreaterThan(0);
  });

  it("a power's heart base is always the power's, never the Traders' (owner: hand hub to Crimson)", () => {
    const regions = [...new Set(GALAXY_SECTORS.map((s) => s.region))];
    for (const region of regions) {
      const heart = regionHeart(region);
      const power = sectorController(heart)!;
      expect(heartOwner(heart), region).toBe(power);
      for (const b of galaxyBasePlan(heart)) expect(b.profile.ownerFaction, `${region}/${b.baseId}`).toBe(power);
    }
    // The Crimson Expanse heart: its big trade hub stays a trade-hub stronghold
    // holding the sector alone, with the super-guns — only the owner changed.
    const crimson = galaxyBasePlan(regionHeart('crimson-expanse'));
    expect(crimson).toHaveLength(1);
    const original = baseProfileFor(contextForSector(regionHeart('crimson-expanse')), crimson[0]!.seed);
    expect(crimson[0]!.profile).toMatchObject({ tier: original.tier, role: original.role, ownerFaction: 'crimson-expanse', superGuns: HEART_SUPER_GUNS, territoryLock: true });
  });

  it('neutral ground is shared by minor factions, powers and the Traders', () => {
    const owners = new Set<string>();
    let minorBases = 0;
    let multiOwnerSectors = 0;
    for (const s of GALAXY_SECTORS) {
      if (sectorController(s.key) !== null) continue;
      const plan = galaxyBasePlan(s.key);
      for (const b of plan) {
        owners.add(b.profile.ownerFaction);
        expect(isNpcFactionId(b.profile.ownerFaction), b.profile.ownerFaction).toBe(true);
        if (npcFactionDef(b.profile.ownerFaction)?.kind === 'minor') {
          minorBases++;
          // A minor faction builds only in its own region.
          expect(npcFactionDef(b.profile.ownerFaction)!.region, s.key).toBe(s.region);
        }
      }
      if (new Set(plan.map((b) => b.profile.ownerFaction)).size > 1) multiOwnerSectors++;
    }
    expect(owners.size, 'many factions build on neutral ground').toBeGreaterThanOrEqual(6);
    expect(minorBases, 'minor factions own bases').toBeGreaterThanOrEqual(5);
    expect(multiOwnerSectors, 'some neutral sectors hold several factions').toBeGreaterThanOrEqual(3);
  });
});

describe('sector control (v4 F2)', () => {
  it('most of the galaxy is neutral; powers hold only their heartland', () => {
    const held = GALAXY_SECTORS.filter((s) => sectorController(s.key) !== null);
    expect(held.length).toBeLessThan(GALAXY_SECTORS.length / 2);
    for (const s of held) expect(sectorController(s.key)).toBe(s.region);
    for (const r of GALAXY_FACTIONS) {
      expect(sectorController(regionHeart(r.id)), r.id).toBe(r.id); // every power holds its heart
    }
    expect(sectorController('not-a-sector')).toBeNull();
  });
});
