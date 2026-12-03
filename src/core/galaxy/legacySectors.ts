/**
 * The 21 hand-made sectors the game ran before the cluster-map switch
 * (2026-12-01), kept only as what they hand on: key, name, features (no
 * `wrecks`: re-drawn) and asteroid config. The start cluster carries them
 * (start sector first, then by hex distance from it on the old map, ties in
 * the old list order: the `legacyNamesFrom` order), and the new sectors draw
 * their feature mix from them. Saves were wiped with the switch, so these keys
 * are names, not persistence identities. Frozen: changing it re-shapes the
 * baked galaxy (scripts/generate-galaxy.ts).
 */
import type { LegacySectorName } from './clusterMapGen.js';

/** Seed of the baked cluster map (owner-approved 2026-12-01). */
export const GALAXY_SEED = 42;

/**
 * Galaxy epoch: the map generation the saved world belongs to. Bump it when
 * sector keys stop meaning the same place (new positions, neighbours or
 * contents); the next server boot then wipes all per-sector saves once
 * (src/server/db/galaxyEpochWipe.ts). 1 = the hand-made 21-sector galaxy;
 * 2 = the baked cluster map; 3 = the same map with 10x wider sectors
 * (owner 2026-12-02: switching wipes saves).
 */
export const GALAXY_EPOCH = 3;

export const LEGACY_SECTORS: readonly LegacySectorName[] = [
  { key: 'sol-prime', name: 'Sol Prime', features: ['station', 'asteroid'], asteroidConfigKey: 'dense' },
  { key: 'vega-reach', name: 'Vega Reach', features: ['station'], asteroidConfigKey: 'sparse' },
  { key: 'lyra-fringe', name: 'Lyra Fringe', features: ['asteroid', 'minerals'], asteroidConfigKey: 'dense' },
  { key: 'cygnus-arm', name: 'Cygnus Arm', features: ['nebula'], asteroidConfigKey: 'none' },
  { key: 'orion-belt', name: 'Orion Belt', features: ['asteroid'], asteroidConfigKey: 'dense' },
  { key: 'thornfield', name: 'Thornfield', features: ['asteroid', 'minerals'], asteroidConfigKey: 'dense' },
  { key: 'andromeda-rim', name: 'Andromeda Rim', features: ['nebula'], asteroidConfigKey: 'sparse' },
  { key: 'emberwake', name: 'Emberwake', features: ['nebula', 'asteroid'], asteroidConfigKey: 'sparse' },
  { key: 'kepler-spur', name: 'Kepler Spur', features: ['asteroid'], asteroidConfigKey: 'sparse' },
  { key: 'bloomgate', name: 'Bloomgate', features: ['nebula', 'minerals'], asteroidConfigKey: 'sparse' },
  { key: 'verdance', name: 'Verdance', features: ['minerals', 'asteroid'], asteroidConfigKey: 'dense' },
  { key: 'cinderpath', name: 'Cinderpath', features: ['blackhole'], asteroidConfigKey: 'none' },
  { key: 'scoria-drift', name: 'Scoria Drift', features: ['asteroid'], asteroidConfigKey: 'dense' },
  { key: 'tideglass', name: 'Tideglass', features: ['asteroid'], asteroidConfigKey: 'sparse' },
  { key: 'coralward', name: 'Coralward', features: ['minerals', 'asteroid'], asteroidConfigKey: 'dense' },
  { key: 'emerald-span', name: 'Emerald Span', features: ['asteroid'], asteroidConfigKey: 'sparse' },
  { key: 'greenfall', name: 'Greenfall', features: ['blackhole'], asteroidConfigKey: 'sparse' },
  { key: 'ashfront', name: 'Ashfront', features: ['blackhole', 'nebula'], asteroidConfigKey: 'none' },
  { key: 'deepcurrent', name: 'Deepcurrent', features: ['nebula'], asteroidConfigKey: 'sparse' },
  { key: 'marrow-trench', name: 'Marrow Trench', features: ['minerals'], asteroidConfigKey: 'dense' },
  { key: 'abyssal-gate', name: 'Abyssal Gate', features: ['blackhole'], asteroidConfigKey: 'none' },
];
