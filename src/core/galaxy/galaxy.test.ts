import { describe, it, expect } from 'vitest';
import {
  GALAXY_SECTORS,
  GALAXY_FACTIONS,
  ENTRY_SECTOR_KEYS,
  DEFAULT_SECTOR_KEY,
  getSector,
  getFaction,
  getNeighbours,
  isNeighbour,
  getEntrySectors,
  isEntrySector,
  axialToPixel,
  type AxialHex,
} from './galaxy.js';
import { generateGalaxySectors, WRECK_ALWAYS } from './clusterMapSectors.js';
import { GALAXY_SEED, LEGACY_SECTORS } from './legacySectors.js';

/** Current baked sector count: the cluster-and-neck map at GALAXY_SEED (aimed
 *  at ~250 by APPROVED_CLUSTER_MAP_OPTIONS.target). Bump this when
 *  scripts/generate-galaxy.ts is re-run with a different seed or size. */
const EXPECTED_SECTOR_COUNT = 275;
/** The approved cluster map's size band (owner: "~270 sectors"). */
const SECTOR_COUNT_MIN = 200;
const SECTOR_COUNT_MAX = 350;

/** The home/core faction id (the rest are frontier regions). */
const CORE_FACTION = 'core';

/** The old hand-made galaxy's 21 keys: they MUST survive on the start cluster
 *  (the core) as names (saves were wiped with the cluster-map switch). */
const LEGACY_KEYS = LEGACY_SECTORS.map((l) => l.key);

/** The core end of each frontier region's one chokepoint, for seed 42. */
const CHOKEPOINTS: ReadonlyArray<[core: string, frontier: string]> = [
  ['coralward', 'neck-5-1'], // Azure Deep
  ['scoria-drift', 'neck-9-1'], // Verdant Reach
  ['andromeda-rim', 'neck-12-1'], // Crimson Expanse
];

const hexDistance = (a: AxialHex, b: AxialHex): number =>
  (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;

/** BFS over the galaxy graph, restricted to sectors `accept`s. */
function reachable(start: string, accept: (key: string) => boolean): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of getNeighbours(cur)) {
      if (seen.has(n.key) || !accept(n.key)) continue;
      seen.add(n.key);
      queue.push(n.key);
    }
  }
  return seen;
}

const frontierFactions = (): string[] =>
  GALAXY_FACTIONS.map((f) => f.id).filter((id) => id !== CORE_FACTION);

describe('galaxy graph', () => {
  it(`has the baked number of sectors (${EXPECTED_SECTOR_COUNT}, within ${SECTOR_COUNT_MIN}-${SECTOR_COUNT_MAX})`, () => {
    expect(GALAXY_SECTORS).toHaveLength(EXPECTED_SECTOR_COUNT);
    expect(GALAXY_SECTORS.length).toBeGreaterThanOrEqual(SECTOR_COUNT_MIN);
    expect(GALAXY_SECTORS.length).toBeLessThanOrEqual(SECTOR_COUNT_MAX);
  });

  it('the baked literals are the generator output (regenerated, never hand-edited)', () => {
    const g = generateGalaxySectors(GALAXY_SEED, {}, LEGACY_SECTORS);
    expect(GALAXY_SECTORS).toEqual(g.sectors);
    expect([...ENTRY_SECTOR_KEYS].sort()).toEqual(g.entrySectorKeys);
  });

  it('default sector key resolves and is the core hub at the origin', () => {
    const sol = getSector(DEFAULT_SECTOR_KEY);
    expect(sol).toBeDefined();
    expect(sol!.hex).toEqual({ q: 0, r: 0 });
    expect(sol!.region).toBe(CORE_FACTION);
  });

  it('preserves every legacy sector key, with its name, in the core', () => {
    expect(LEGACY_KEYS).toHaveLength(21);
    for (const l of LEGACY_SECTORS) {
      const s = getSector(l.key);
      expect(s, `legacy key '${l.key}' must still exist`).toBeDefined();
      expect(s!.name, l.key).toBe(l.name);
      expect(s!.region, l.key).toBe(CORE_FACTION);
    }
  });

  it('every sector key is unique', () => {
    const keys = GALAXY_SECTORS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('every hex coordinate is unique', () => {
    const coords = GALAXY_SECTORS.map((s) => `${s.hex.q},${s.hex.r}`);
    expect(new Set(coords).size).toBe(coords.length);
  });

  it('every neighbour key resolves to an existing sector (no dangling edges)', () => {
    for (const sec of GALAXY_SECTORS) {
      for (const nKey of sec.neighbours) {
        expect(getSector(nKey), `${sec.key} → ${nKey} dangles`).toBeDefined();
      }
    }
  });

  it('edges are symmetric (A→B implies B→A)', () => {
    for (const a of GALAXY_SECTORS) {
      for (const bKey of a.neighbours) {
        const b = getSector(bKey);
        expect(b, `${bKey} should exist`).toBeDefined();
        expect(b!.neighbours, `${bKey} should list ${a.key}`).toContain(a.key);
      }
    }
  });

  it('no self-loops in the graph', () => {
    for (const sec of GALAXY_SECTORS) {
      expect(sec.neighbours).not.toContain(sec.key);
    }
  });

  it('every sector has at least one neighbour', () => {
    for (const sec of GALAXY_SECTORS) {
      expect(sec.neighbours.length, `${sec.key} is isolated`).toBeGreaterThan(0);
    }
  });

  it('the whole graph is connected (reachable from sol-prime)', () => {
    const reached = reachable(DEFAULT_SECTOR_KEY, () => true);
    expect(reached.size).toBe(GALAXY_SECTORS.length);
  });

  it('every edge connects hex-adjacent sectors (no long lines on the map)', () => {
    for (const a of GALAXY_SECTORS) {
      for (const bKey of a.neighbours) {
        const b = getSector(bKey)!;
        expect(hexDistance(a.hex, b.hex), `${a.key} ↔ ${bKey} not hex-adjacent`).toBe(1);
      }
    }
  });
});

describe('factions / regions', () => {
  it('every sector belongs to a known faction', () => {
    for (const sec of GALAXY_SECTORS) {
      expect(getFaction(sec.region), `${sec.key} has unknown region '${sec.region}'`).toBeDefined();
    }
  });

  it('has a core faction plus >= 1 frontier faction, each with a display name', () => {
    expect(getFaction(CORE_FACTION)).toBeDefined();
    expect(frontierFactions().length).toBeGreaterThanOrEqual(1);
    for (const f of GALAXY_FACTIONS) {
      expect(f.displayName.length).toBeGreaterThan(0);
    }
  });

  it('every faction is graph-contiguous (the hover-shrink territory invariant)', () => {
    // A whole same-faction region must be reachable via same-faction neighbours
    // (P4 collects the territory by BFS over same-faction neighbours).
    for (const f of GALAXY_FACTIONS) {
      const members = GALAXY_SECTORS.filter((s) => s.region === f.id);
      if (members.length === 0) continue;
      const reached = reachable(members[0]!.key, (k) => getSector(k)!.region === f.id);
      expect(reached.size, `faction '${f.id}' is not contiguous`).toBe(members.length);
    }
  });

  it('each frontier region connects to the core through exactly one chokepoint', () => {
    for (const region of frontierFactions()) {
      let coreEdges = 0;
      for (const sec of GALAXY_SECTORS) {
        if (sec.region !== region) continue;
        for (const nKey of sec.neighbours) {
          if (getSector(nKey)!.region === CORE_FACTION) coreEdges++;
        }
      }
      expect(coreEdges, `region '${region}' should have exactly one core edge`).toBe(1);
    }
  });
});

describe('entry sectors (drone warp-in edge)', () => {
  it('ENTRY_SECTOR_KEYS is non-empty and every key resolves', () => {
    expect(ENTRY_SECTOR_KEYS.size).toBeGreaterThan(0);
    for (const k of ENTRY_SECTOR_KEYS) {
      expect(getSector(k), `entry key '${k}' must resolve`).toBeDefined();
    }
  });

  it('getEntrySectors returns exactly the baked entry set', () => {
    const got = getEntrySectors().map((s) => s.key).sort();
    expect(got).toEqual([...ENTRY_SECTOR_KEYS].sort());
  });

  it('isEntrySector matches set membership; unknown keys are false', () => {
    for (const s of GALAXY_SECTORS) {
      expect(isEntrySector(s.key)).toBe(ENTRY_SECTOR_KEYS.has(s.key));
    }
    expect(isEntrySector('not-a-sector')).toBe(false);
  });

  it('no entry sector is a core sector', () => {
    for (const k of ENTRY_SECTOR_KEYS) {
      expect(getSector(k)!.region, `entry '${k}' must not be core`).not.toBe(CORE_FACTION);
    }
  });

  it('every frontier region has at least one entry sector', () => {
    for (const region of frontierFactions()) {
      const entries = GALAXY_SECTORS.filter((s) => s.region === region && isEntrySector(s.key));
      expect(entries.length, `region '${region}' has no entry sector`).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('lookups', () => {
  describe('isNeighbour', () => {
    it('returns true for adjacent sectors (incl. each chokepoint, both ways)', () => {
      expect(isNeighbour('sol-prime', 'vega-reach')).toBe(true);
      for (const [core, frontier] of CHOKEPOINTS) {
        expect(getSector(core)!.region, core).toBe(CORE_FACTION);
        expect(getSector(frontier)!.region, frontier).not.toBe(CORE_FACTION);
        expect(isNeighbour(core, frontier), `${core} -> ${frontier}`).toBe(true);
        expect(isNeighbour(frontier, core), `${frontier} -> ${core}`).toBe(true);
      }
    });

    it('returns false across a chokepoint barrier / for distant sectors', () => {
      // Each region's gateway sector reaches the core only via its chokepoint,
      // never sol-prime directly; an entry sector is far from the start.
      for (const [, frontier] of CHOKEPOINTS) expect(isNeighbour(frontier, 'sol-prime')).toBe(false);
      for (const k of ENTRY_SECTOR_KEYS) expect(isNeighbour('sol-prime', k), k).toBe(false);
    });

    it('#17 — Thornfield and Cygnus-Arm are NOT neighbours (no shared edge)', () => {
      // Smoke-report regression lock: a Thornfield → Cygnus-Arm jump was reported.
      // Both now sit in the core (start cluster) but share no galaxy-graph edge,
      // so a same-tick jump is impossible; the server rejects it
      // (TransitOrchestrator not_neighbour). If anyone ever links these two
      // sectors this fails loudly, alongside the orchestrator lock.
      expect(isNeighbour('thornfield', 'cygnus-arm')).toBe(false);
      expect(isNeighbour('cygnus-arm', 'thornfield')).toBe(false);
    });

    it('returns false for unknown source', () => {
      expect(isNeighbour('nonexistent', 'sol-prime')).toBe(false);
    });
  });

  describe('getNeighbours', () => {
    it('returns resolved sector entries', () => {
      const ns = getNeighbours('sol-prime');
      expect(ns.length).toBeGreaterThan(0);
      expect(ns.every((s) => typeof s.key === 'string')).toBe(true);
    });

    it('returns empty array on unknown source', () => {
      expect(getNeighbours('nonexistent')).toEqual([]);
    });
  });

  describe('getFaction', () => {
    it('resolves a known faction and returns undefined otherwise', () => {
      expect(getFaction(CORE_FACTION)).toBeDefined();
      expect(getFaction('not-a-faction')).toBeUndefined();
    });
  });
});

describe('axialToPixel', () => {
  it('places sol-prime at origin', () => {
    expect(axialToPixel({ q: 0, r: 0 }, 50)).toEqual({ x: 0, y: 0 });
  });

  it('places (q=1, r=0) east of origin', () => {
    const p = axialToPixel({ q: 1, r: 0 }, 50);
    expect(p.x).toBeGreaterThan(0);
    expect(p.y).toBe(0);
  });

  it('places (q=0, r=1) south of origin', () => {
    const p = axialToPixel({ q: 0, r: 1 }, 50);
    expect(p.y).toBeGreaterThan(0);
  });
});

describe('wreck fields (macro terrain F3, owner Q1/Q5)', () => {
  const marked = GALAXY_SECTORS.filter((s) => s.features.includes('wrecks')).map((s) => s.key);

  it('a seeded few (3-5 in 21, the old share) sectors carry `wrecks`, thornfield among them', () => {
    console.log(`[wreck fields] ${marked.length} sectors`);
    expect(marked.length).toBeGreaterThanOrEqual(Math.floor((GALAXY_SECTORS.length * 3) / 21));
    expect(marked.length).toBeLessThanOrEqual(Math.ceil((GALAXY_SECTORS.length * 5) / 21));
    expect(WRECK_ALWAYS).toContain('thornfield');
    expect(marked).toContain('thornfield');
  });

  it('`wrecks` is appended after the hand-authored features, once', () => {
    for (const s of GALAXY_SECTORS) {
      expect(s.features.filter((f) => f === 'wrecks').length, s.key).toBeLessThanOrEqual(1);
      if (s.features.includes('wrecks')) expect(s.features[s.features.length - 1], s.key).toBe('wrecks');
    }
  });
});
