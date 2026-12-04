/**
 * Test-only galaxy multiplier (cold-sectors plan C3). `EQX_GALAXY_SECTORS=xN`
 * makes the server's galaxy N copies of the baked sectors, so the cost of many
 * sleeping sectors can be measured. Copy i (2..N) of `sol-prime` is
 * `sol-prime-x2`; each copy is its own island (neighbours point into the same
 * copy) shifted along the map. Unset, or any value not shaped `xN`, leaves the
 * galaxy as baked. The client never reads the env; a Vite dev server started
 * with `xN` bakes it in (`__EQX_GALAXY_COPIES__`) so a perf run's map matches
 * its server. This is for perf runs, not play.
 *
 * Pure: no I/O. The env is read once here, guarded so the browser build (no
 * `process`) sees one copy.
 */
import type { GalaxySector } from './galaxy.js';

/** Least hex columns between copies (the old 21-sector galaxy's stride). */
export const COPY_HEX_STRIDE = 10;
/** Empty hex columns kept between two copies. */
const COPY_GAP = 2;

/**
 * Hex columns (q) between copies, sized from the map's width: copies shift
 * along q only, so a cell's screen column is q + r/2, and a stride past that
 * span plus a gap keeps the islands apart on the map (no shared hexes either).
 */
export function copyHexStride(base: readonly GalaxySector[]): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of base) {
    const col = s.hex.q + s.hex.r / 2;
    lo = Math.min(lo, col);
    hi = Math.max(hi, col);
  }
  if (!Number.isFinite(lo)) return COPY_HEX_STRIDE;
  return Math.max(COPY_HEX_STRIDE, Math.ceil(hi - lo) + 1 + COPY_GAP);
}
/** Upper bound on copies (1000+ sectors is the scale target). */
export const MAX_GALAXY_COPIES = 50;

/** Copies asked for by an `EQX_GALAXY_SECTORS` value: `xN` → N, else 1. */
export function galaxyCopiesFrom(value: string | undefined): number {
  const m = /^x(\d+)$/.exec((value ?? '').trim());
  if (!m) return 1;
  return Math.max(1, Math.min(MAX_GALAXY_COPIES, Number(m[1])));
}

/** Build-time copy of the dev server's `EQX_GALAXY_SECTORS`, set by
 *  vite.config's `define` ONLY when it is `xN` (a perf run), so that run's
 *  browser draws the same N-copy galaxy as its server. Absent everywhere else. */
declare const __EQX_GALAXY_COPIES__: string | undefined;

/** Copies asked for by this process's env (in a browser: the perf build
 *  constant above, else 1). */
export function envGalaxyCopies(): number {
  const env = typeof process === 'undefined' ? undefined : process.env?.['EQX_GALAXY_SECTORS'];
  return galaxyCopiesFrom(env ?? (typeof __EQX_GALAXY_COPIES__ === 'undefined' ? undefined : __EQX_GALAXY_COPIES__));
}

/** Copy `i`'s key for a baked key (copy 1 is the baked sector itself). */
export function copyKey(key: string, i: number): string {
  return i === 1 ? key : `${key}-x${i}`;
}

/** The baked sector a key copies (itself for a baked key). */
export function bakedSectorKey(key: string): string {
  return key.replace(/-x\d+$/, '');
}

/** `base` plus copies 2..n of it. Returns `base` itself when n <= 1. */
export function withGalaxyCopies(base: readonly GalaxySector[], n: number): readonly GalaxySector[] {
  if (n <= 1) return base;
  const out: GalaxySector[] = [...base];
  const stride = copyHexStride(base);
  for (let i = 2; i <= n; i++) {
    for (const s of base) {
      out.push({
        ...s,
        key: copyKey(s.key, i),
        name: `${s.name} ${i}`,
        hex: { q: s.hex.q + (i - 1) * stride, r: s.hex.r },
        neighbours: s.neighbours.map((k) => copyKey(k, i)),
        features: [...s.features],
        defaultSpawn: { ...s.defaultSpawn },
      });
    }
  }
  return out;
}

/** `keys` plus each key's copies 2..n. Returns `keys` itself when n <= 1. */
export function withCopyKeys(keys: ReadonlySet<string>, n: number): ReadonlySet<string> {
  if (n <= 1) return keys;
  const out = new Set(keys);
  for (let i = 2; i <= n; i++) for (const k of keys) out.add(copyKey(k, i));
  return out;
}
