/**
 * Galaxy generator: bakes the cluster-and-neck map into src/core/galaxy/galaxy.ts.
 *
 * Deterministic, reproducible dev tool. Runs the seeded cluster-and-neck
 * generator (src/core/galaxy/clusterMapGen.ts) and its per-sector game data
 * (clusterMapSectors.ts: regions, features, asteroid config, entry sectors,
 * names) at GALAXY_SEED, VALIDATES every structural invariant (so a generator
 * slip fails here, not silently in prod), and EMITS the baked galaxy.ts.
 *
 * Run:  pnpm tsx scripts/generate-galaxy.ts --out src/core/galaxy/galaxy.ts
 *
 * Not a shell redirect into galaxy.ts: the generator imports galaxy.ts's types
 * and constants, and a redirect empties the file before it loads. Without
 * --out the file goes to stdout.
 *
 * The old hand-made 21 sectors survive only as LEGACY_SECTORS
 * (src/core/galaxy/legacySectors.ts): their keys and names sit on the start
 * cluster, and their feature mix seeds the new sectors. Picture of the map:
 * scripts/galaxy-picture.ts. The unit test galaxy.test.ts re-locks the invariants.
 */

import { writeFileSync } from 'node:fs';
import { REGION_POWER_IDS, factionDisplayName } from '../src/shared-types/factions.js';
import {
  generateGalaxySectors,
  validateGeneratedGalaxy,
} from '../src/core/galaxy/clusterMapSectors.js';
import { CORE_REGION, validateGalaxy } from '../src/core/galaxy/galaxyValidate.js';
import { GALAXY_SEED, LEGACY_SECTORS } from '../src/core/galaxy/legacySectors.js';
import type { GalaxySector, SectorFeature } from '../src/core/galaxy/galaxy.js';

/** The start sector (DEFAULT_SECTOR_KEY); must be a start-cluster (core) key. */
const START_KEY = 'sol-prime';

function fail(msg: string): never {
  throw new Error(`generate-galaxy: ${msg}`);
}

const REGIONS = REGION_POWER_IDS.map((id) => ({
  id,
  displayName: factionDisplayName(id) ?? fail(`region power '${id}' has no display name`),
}));

const galaxy = generateGalaxySectors(GALAXY_SEED, {}, LEGACY_SECTORS);
const SECTORS: readonly GalaxySector[] = galaxy.sectors;
const ENTRY_KEYS: readonly string[] = galaxy.entrySectorKeys;

/** The cluster-map checks and shared validation, plus the bake's own rules:
 *  every legacy key on the map, the start in the core, one chokepoint per
 *  frontier region. */
function validate(): void {
  validateGeneratedGalaxy(galaxy, START_KEY);
  validateGalaxy(SECTORS, {
    regions: REGIONS.map((r) => r.id),
    entryKeys: ENTRY_KEYS,
    startKey: START_KEY,
    requiredKeys: LEGACY_SECTORS.map((l) => l.key),
    oneChokepointPerRegion: true,
    label: 'generate-galaxy',
  });
  const start = SECTORS.find((s) => s.key === START_KEY);
  if (start?.region !== CORE_REGION) fail(`start '${START_KEY}' is not a core sector`);
}

// ---------------------------------------------------------------------------
// Emit.
// ---------------------------------------------------------------------------
const lit = (t: string): string => `'${t.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function fmtFeatures(fs: readonly SectorFeature[]): string {
  return `[${fs.map((f) => `'${f}'`).join(', ')}]`;
}

/** One line per sector: a multi-line literal per sector would put ~275 sectors
 *  far over the 600-line file ceiling (scripts/audit-god-files.mjs). */
function sectorLine(s: GalaxySector): string {
  return (
    `  { key: ${lit(s.key)}, name: ${lit(s.name)}, description: ${lit(s.description)}, ` +
    `region: ${lit(s.region)}, hex: { q: ${s.hex.q}, r: ${s.hex.r} }, ` +
    `neighbours: [${s.neighbours.map(lit).join(', ')}], asteroidConfigKey: '${s.asteroidConfigKey}', ` +
    `droneCount: AMBIENT_DRONE_FLOOR, features: ${fmtFeatures(s.features)}, ` +
    `defaultSpawn: { x: ${s.defaultSpawn.x}, y: ${s.defaultSpawn.y} } },`
  );
}

function emit(): string {
  const sectorLines = SECTORS.map(sectorLine).join('\n');
  const factionLines = REGIONS.map(
    (r) => `  { id: ${lit(r.id)}, displayName: ${lit(r.displayName)} },`,
  ).join('\n');
  const entryLines = ENTRY_KEYS.map((k) => `  ${lit(k)},`).join('\n');

  return `/**
 * The persistent galaxy graph.
 *
 * ░░ THE SECTOR / FACTION / ENTRY DATA BELOW IS GENERATED ░░
 * Source of truth: scripts/generate-galaxy.ts (the seeded cluster-and-neck
 * map, seed ${GALAXY_SEED}). To reshape the galaxy, change the generator and run:
 *
 *   pnpm tsx scripts/generate-galaxy.ts --out src/core/galaxy/galaxy.ts
 *
 * The generator validates every structural invariant (symmetric edges, no
 * dangling neighbours, connected graph, contiguous factions, exactly one
 * chokepoint per frontier region, >=1 entry sector per region) at bake time;
 * galaxy.test.ts re-locks them. Do NOT hand-edit the GALAXY_SECTORS /
 * GALAXY_FACTIONS / ENTRY_SECTOR_KEYS literals — your edit will be lost on the
 * next regen. Hand-edit the types + helper functions freely (they are stable).
 *
 * Pure module: no I/O; imports only the core hex maths (../hex/hex.ts) and the test-only copy helper (./galaxyCopies.ts). Both the server (room
 * registration, neighbour validation) and the client (galaxy map) consume this.
 *
 * Topology: a start cluster that is the home CORE (Sol Dominion, carrying the
 * old 21 sector names) + 3 frontier regions (Verdant Reach, Crimson Expanse,
 * Azure Deep), each a group of clusters joined by necks and meeting the core
 * through a single chokepoint. See docs/architecture/galaxy-graph.md.
 */

import { axialToPixel, type AxialHex } from '../hex/hex.js';
import { envGalaxyCopies, withGalaxyCopies, withCopyKeys } from './galaxyCopies.js';

/** Axial hex coordinates and the pointy-top projection live in hex/hex.ts. */
export { axialToPixel, type AxialHex };

export type AsteroidConfigKey = 'sparse' | 'dense' | 'none';

/**
 * Static, cosmetic environmental-feature glyphs shown per sector on the map
 * (eqx-peri icon vocabulary). Baked from region theme + asteroid config; NOT
 * live state (live counts ride the Phase-3 /galaxy/snapshot endpoint).
 *
 * wrecks (wreck fields F3): the sector holds one old battlefield (the server
 * resolves it into the wreckField room option). Picked by a seeded draw in
 * the generator, not hand-authored. Append-only.
 */
export type SectorFeature = 'asteroid' | 'nebula' | 'minerals' | 'blackhole' | 'station' | 'wrecks';

export interface GalaxySector {
  /** Stable identity used as the persistence key. Slug-style, lowercase. */
  key: string;
  /** Display name. */
  name: string;
  /** One-line description shown on the landing screen. */
  description: string;
  /**
   * Region / faction id this sector belongs to (a {@link GALAXY_FACTIONS} id).
   * COSMETIC + STATIC in v1 — the per-region territory tint + the contiguous
   * hover-shrink (P4) key off it. Every sector of a frontier region shares one
   * faction and the region is graph-contiguous by construction (a hard generator
   * invariant), so a BFS over same-faction neighbours yields the whole territory.
   * FUTURE: derive real ownership from the StructureRegistry (dominant Capital
   * holder); the id is the stable seam across cosmetic → derived → named-faction
   * → conquest. See docs/architecture/living-galaxy.md.
   */
  region: string;
  /** Axial hex position used by both landing screen and in-game overlay. */
  hex: AxialHex;
  /** Adjacent sector keys. Edges must be symmetric (validated by tests). */
  neighbours: string[];
  /** Asteroid layout key — resolved server-side via asteroidConfigs.ts. */
  asteroidConfigKey: AsteroidConfigKey;
  /** Boot-seeded patrol-drone count for this galaxy sector. RETIRED to 0
   *  (drone-warp-in, 2026-06-11): drones no longer materialise in galaxy
   *  sectors at room creation — they warp in at entry (edge) sectors and the
   *  \`LivingWorldDirector\`'s roaming squad pool provides ALL ambient presence.
   *  Engineering/test rooms still set their own \`droneCount\` directly. */
  droneCount: number;
  /** Static cosmetic feature glyphs for the map (see {@link SectorFeature}). */
  features: SectorFeature[];
  /** Default ship spawn coords for fresh entry into this sector. */
  defaultSpawn: { x: number; y: number };
}

/** A galaxy faction / region. COSMETIC v1 — \`displayName\` is the only rendered
 *  field; ownership/contest derivation is future work (see {@link GalaxySector.region}). */
export interface GalaxyFaction {
  id: string;
  displayName: string;
}

/**
 * Ambient patrol-drone boot-seed floor per galaxy sector. **RETIRED to 0**
 * (drone-warp-in refactor, 2026-06-11). All ambient presence comes from the
 * \`LivingWorldDirector\`'s roaming squad pool, which materialises drones ONLY at
 * entry (edge) sectors and lets them hop inward — so a drone is never conjured
 * in an interior sector out of nowhere. Kept as a named constant (rather than an
 * inline 0) so the retirement is explicit at every call site.
 */
export const AMBIENT_DRONE_FLOOR = 0;

/** The galaxy factions / regions (cosmetic v1). GENERATED — see file header. */
export const GALAXY_FACTIONS: readonly GalaxyFaction[] = [
${factionLines}
];

/**
 * The galaxy: the cluster-and-neck map, seed ${GALAXY_SEED} (${SECTORS.length} sectors), one sector per
 * line. GENERATED — see file header. Do not hand-edit.
 */
const BAKED_SECTORS: readonly GalaxySector[] = [
${sectorLines}
];

/** The galaxy's sectors. Normally exactly the baked ones; a test server can
 *  boot N copies (EQX_GALAXY_SECTORS=xN, see galaxyCopies.ts). */
export const GALAXY_SECTORS: readonly GalaxySector[] = withGalaxyCopies(BAKED_SECTORS, envGalaxyCopies());

/**
 * ENTRY (edge-of-galaxy) sectors — where Living World drone squads materialise
 * (warp in) before hopping INWARD toward a target base, and where a killed squad
 * respawns. The generator picks each frontier region's dead ends at its outer
 * edge (clusterMapSectors.ts pickEntrySectors); >=1 per region, never the core.
 * GENERATED — see file header. Locked by galaxy.test.ts.
 */
export const ENTRY_SECTOR_KEYS: ReadonlySet<string> = withCopyKeys(new Set([
${entryLines}
]), envGalaxyCopies());

export const DEFAULT_SECTOR_KEY = ${lit(START_KEY)};

const SECTOR_BY_KEY: ReadonlyMap<string, GalaxySector> = new Map(GALAXY_SECTORS.map((s) => [s.key, s]));

/** Look up a sector by key; undefined if not in the graph. A map lookup, so
 *  per-sector loops stay linear in a large galaxy. */
export function getSector(key: string): GalaxySector | undefined {
  return SECTOR_BY_KEY.get(key);
}

/** Look up a faction/region by id; undefined if unknown. */
export function getFaction(id: string): GalaxyFaction | undefined {
  return GALAXY_FACTIONS.find((f) => f.id === id);
}

/** Resolved neighbour entries for a sector (not just keys). Empty array on unknown source. */
export function getNeighbours(key: string): GalaxySector[] {
  const src = getSector(key);
  if (!src) return [];
  const out: GalaxySector[] = [];
  for (const n of src.neighbours) {
    const sec = getSector(n);
    if (sec) out.push(sec);
  }
  return out;
}

/** True iff \`toKey\` is a direct neighbour of \`fromKey\` in the graph. */
export function isNeighbour(fromKey: string, toKey: string): boolean {
  const src = getSector(fromKey);
  return src ? src.neighbours.includes(toKey) : false;
}

/**
 * ENTRY (edge-of-galaxy) sectors — see {@link ENTRY_SECTOR_KEYS}. Signature kept
 * stable across the sunflower→multi-region migration so population.ts + the
 * director are untouched.
 */
export function getEntrySectors(): GalaxySector[] {
  return GALAXY_SECTORS.filter((s) => ENTRY_SECTOR_KEYS.has(s.key));
}

/** True iff \`key\` is an entry (edge) sector — see {@link getEntrySectors}. */
export function isEntrySector(key: string): boolean {
  return ENTRY_SECTOR_KEYS.has(key);
}
`;
}

// ---------------------------------------------------------------------------
validate();
const text = emit();
const outAt = process.argv.indexOf('--out');
if (outAt >= 0) writeFileSync(process.argv[outAt + 1] ?? fail('--out needs a path'), text);
else process.stdout.write(text);
// Summary (stderr: stdout may be the baked file).
const wrecks = SECTORS.filter((s) => s.features.includes('wrecks')).length;
process.stderr.write(
  `seed ${GALAXY_SEED}: ${SECTORS.length} sectors; regions ${JSON.stringify(galaxy.regionSizes)}; ` +
    `entries ${ENTRY_KEYS.join(', ')}; ${wrecks} wreck fields\n`,
);
