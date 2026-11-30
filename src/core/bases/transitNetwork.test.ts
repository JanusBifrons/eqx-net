/**
 * v4 H — the transit network: one hub per region at a chokepoint, links that
 * are valid and symmetric, both ends of every link grow a teleporter tagged
 * with it, and no sector goes over its NPC structure budget.
 */
import { describe, expect, it } from 'vitest';
import { GALAXY_SECTORS, getSector } from '../galaxy/galaxy.js';
import { galaxyBasePlan, transitNetwork, transitRouteHops } from './galaxyBases.js';
import { growBase, linkPadKind, TIER_MAX_STRUCTURES } from './growBase.js';
import { LINK_HOP_COST, TRANSIT_HUB_BASE_ID, linkEnds, linkId, routeHops } from './transitNetwork.js';
import { NPC_STRUCTURES_PER_SECTOR_MAX } from '../../shared-types/structureBudgets.js';
import { pairReachOk } from '../../shared-types/teleport.js';
import { deckBaseOriginInto } from './growDeck.js';
import { DECK_HEX_SIZE, plateOfHexInto } from '../hex/plates.js';
import { pixelToAxialInto } from '../hex/hex.js';

/** "i,j" of the deck plate under (x, y). */
function plateAt(x: number, y: number): string {
  const h = pixelToAxialInto(x, y, DECK_HEX_SIZE, { q: 0, r: 0 });
  const p = plateOfHexInto(h.q, h.r, { i: 0, j: 0 });
  return `${p.i},${p.j}`;
}

describe('transit network (v4 H)', () => {
  const net = transitNetwork();

  it('has one hub per region, in a sector of that region on its border', () => {
    const regions = new Set(GALAXY_SECTORS.map((s) => s.region));
    expect(net.hubs.size).toBe(regions.size);
    for (const [region, key] of net.hubs) {
      const s = getSector(key)!;
      expect(s.region).toBe(region);
      expect(s.neighbours.some((n) => getSector(n)?.region !== region)).toBe(true);
      expect(galaxyBasePlan(key).some((b) => b.baseId === TRANSIT_HUB_BASE_ID && b.profile.role === 'transit')).toBe(true);
    }
  });

  it('every link joins two bases in different sectors, and both ends list it', () => {
    const ids = new Set<string>();
    for (const l of net.links) {
      expect(ids.has(l.id)).toBe(false);
      ids.add(l.id);
      expect(l.a.sector).not.toBe(l.b.sector);
      expect(linkEnds(l.id)!.map((e) => `${e.sector}/${e.baseId}`).sort()).toEqual([`${l.a.sector}/${l.a.baseId}`, `${l.b.sector}/${l.b.baseId}`].sort());
      for (const end of [l.a, l.b]) {
        const base = galaxyBasePlan(end.sector).find((b) => b.baseId === end.baseId);
        expect(base, `${l.id}: ${end.sector}/${end.baseId} exists`).toBeDefined();
        expect(base!.profile.links).toContain(l.id);
      }
    }
    // Every frontier hub reaches the core hub; every hub reaches its region heart.
    const coreHub = net.hubs.get('core')!;
    for (const [region, hub] of net.hubs) {
      if (region === 'core') continue;
      expect(net.links.some((l) => [l.a.sector, l.b.sector].includes(hub) && [l.a.sector, l.b.sector].includes(coreHub))).toBe(true);
    }
  });

  it('both ends grow a Large Teleporter tagged with the link, on a plate of its own (R4)', () => {
    for (const l of net.links) {
      for (const end of [l.a, l.b]) {
        const base = galaxyBasePlan(end.sector).find((b) => b.baseId === end.baseId)!;
        const grown = growBase(base.profile, base.seed, getSector(end.sector)!.features); // bases are deck-only
        const tagged = grown.placements.filter((p) => p.link === l.id);
        expect(tagged.length, `${l.id} at ${end.sector}`).toBe(1);
        const pad = tagged[0]!;
        // Teleporter roles R4: links cross sectors, so the pad is the large one.
        expect(pad.kind).toBe('teleporter_large');
        expect(pairReachOk('teleporter_large', 'teleporter_large', false)).toBe(true);
        // It sits legally (the generator placed it through `placementRejection`):
        // on a plate centre (it anchors that plate), and nothing else stands
        // on the plate it fills (seam fence posts sit on its edge).
        const c = deckBaseOriginInto(pad.x, pad.y, { x: 0, y: 0 });
        expect(Math.hypot(c.x - pad.x, c.y - pad.y)).toBeLessThan(1);
        const padPlate = plateAt(pad.x, pad.y);
        for (const p of grown.placements) {
          if (p === pad || p.kind === 'shield_pylon' || p.kind === 'shield_gate') continue;
          expect(plateAt(p.x, p.y), `${p.kind} on the pad's plate`).not.toBe(padPlate);
        }
      }
    }
  });

  it('a link whose ends share a sector gets small pads, which may link (R4 reach rule)', () => {
    const same = linkId({ sector: 's', baseId: 'hub' }, { sector: 's', baseId: 'port' });
    const cross = linkId({ sector: 's', baseId: 'hub' }, { sector: 't', baseId: 'port' });
    expect(linkPadKind(same)).toBe('teleporter');
    expect(pairReachOk('teleporter', 'teleporter', true)).toBe(true);
    expect(linkPadKind(cross)).toBe('teleporter_large');
  });

  it('no sector goes over its NPC structure budget', () => {
    for (const s of GALAXY_SECTORS) {
      const used = galaxyBasePlan(s.key).reduce((n, b) => n + TIER_MAX_STRUCTURES[b.profile.tier], 0);
      expect(used, s.key).toBeLessThanOrEqual(NPC_STRUCTURES_PER_SECTOR_MAX);
    }
  });

  it('is deterministic', () => {
    expect(transitNetwork()).toBe(net);
  });

  it('H2: riding the links is never longer than flying, and shortens some routes', () => {
    const none = { hubs: new Map<string, string>(), links: [] };
    let shorter = 0;
    for (const a of GALAXY_SECTORS) {
      for (const b of GALAXY_SECTORS) {
        const flown = routeHops(a.key, b.key, none);
        const ridden = routeHops(a.key, b.key, net);
        expect(ridden, `${a.key} → ${b.key}`).toBeLessThanOrEqual(flown);
        if (ridden < flown) shorter++;
        expect(transitRouteHops(a.key, b.key)).toBe(ridden);
      }
    }
    expect(shorter).toBeGreaterThan(0);
    // A link's two ends are half a hop apart.
    const l = net.links[0]!;
    expect(routeHops(l.a.sector, l.b.sector, net)).toBe(LINK_HOP_COST);
  });
});
