/**
 * Names and one-line descriptions for generated sectors (cluster-and-neck
 * map, clusterMapSectors.ts). Seeded, pure. Names are unique, never collide
 * with a kept (legacy) name and hold no digits, so none can end in -x<digits>.
 */
import { fnv1a32, Rng } from '../random/rng.js';

const HEAD = [
  'Kar',
  'Vel',
  'Thal',
  'Mor',
  'Sen',
  'Ory',
  'Dra',
  'Cel',
  'Ast',
  'Bre',
  'Cor',
  'Ery',
  'Fen',
  'Hal',
  'Ix',
  'Jor',
  'Lum',
  'Nev',
  'Pra',
  'Quel',
  'Rho',
  'Syl',
  'Tor',
  'Ul',
  'Vor',
  'Zan',
] as const;
const MIDDLE = ['', '', 'a', 'e', 'i', 'o', 'ar', 'en', 'or'] as const;
const TAIL = [
  'is',
  'on',
  'ax',
  'eth',
  'ia',
  'ora',
  'une',
  'ell',
  'ane',
  'ith',
  'os',
  'yr',
  'ent',
  'ade',
] as const;
/** Second words; never a region name ("Reach", "Expanse", "Deep"). */
const SECOND = [
  'Drift',
  'Hollow',
  'Verge',
  'Rim',
  'Shoal',
  'Span',
  'Fields',
  'Wake',
  'Run',
  'Crossing',
  'Sound',
  'Haven',
] as const;

/** Chance (in 8) a name takes a second word. */
const SECOND_WORD_ODDS = 3;

/**
 * A name source for one map: `next()` returns a fresh unique name each call.
 * `taken` (the kept legacy names) are never produced.
 */
export function sectorNamer(seed: number, taken: Iterable<string>): { next(): string } {
  const rng = new Rng(fnv1a32(`sector-names:${seed}`));
  const used = new Set(taken);
  const word = (): string => `${rng.pick(HEAD)}${rng.pick(MIDDLE)}${rng.pick(TAIL)}`;
  return {
    next(): string {
      for (let tries = 0; ; tries++) {
        const second = tries > 20 || rng.chance(SECOND_WORD_ODDS, 8);
        const name = second ? `${word()} ${rng.pick(SECOND)}` : word();
        if (!used.has(name)) {
          used.add(name);
          return name;
        }
      }
    },
  };
}

const ROCK: Readonly<Record<string, string>> = {
  dense: 'Dense rock fields',
  sparse: 'Scattered rock',
  none: 'Open void',
};
const FEATURE_PHRASE: Readonly<Record<string, string>> = {
  station: 'a station holds the lanes',
  minerals: 'rich mineral drifts',
  nebula: 'veiled in nebula gas',
  blackhole: 'in the pull of a black hole',
  wrecks: 'strewn with old wrecks',
};

/** A one-line description from what the sector holds. */
export function describeSector(
  features: readonly string[],
  asteroidConfigKey: string,
  kind: 'start' | 'cluster' | 'neck',
): string {
  const parts = features.map((f) => FEATURE_PHRASE[f]).filter((p): p is string => p !== undefined);
  const body = [ROCK[asteroidConfigKey] ?? 'Open void', ...parts].join(', ');
  return kind === 'neck' ? `${body} — a narrow passage between clusters.` : `${body}.`;
}
