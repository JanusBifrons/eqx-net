/**
 * Seeded picks for galaxy data (wreck fields, sector features). Shared by
 * scripts/generate-galaxy.ts (the baked galaxy) and the cluster-and-neck
 * generator (clusterMapSectors.ts), so both draw the same way.
 *
 * The hash is the plain FNV-1a the baked wreck pick (`wrecks:v1`) has always
 * used — one multiply per UTF-16 unit, unlike `fnv1a32` in random/rng.ts — so
 * the baked galaxy's picks do not move. Pure: no I/O, no clock.
 */

/** FNV-1a 32-bit hash of a string (one step per UTF-16 unit). */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** `keys` ordered by the hash of `${salt}:${key}` (a seeded shuffle). */
export function seededRank(keys: readonly string[], salt: string): string[] {
  return [...keys].sort((a, b) => hash32(`${salt}:${a}`) - hash32(`${salt}:${b}`));
}

/**
 * The `always` keys that are in `keys`, then the rest by {@link seededRank}
 * until `count` are picked. Reproducible: changes only with the salt, the
 * count or the key set.
 */
export function seededPick(
  keys: readonly string[],
  count: number,
  salt: string,
  always: readonly string[] = [],
): Set<string> {
  const picked = new Set(always.filter((k) => keys.includes(k)));
  for (const k of seededRank(
    keys.filter((x) => !picked.has(x)),
    salt,
  )) {
    if (picked.size >= count) break;
    picked.add(k);
  }
  return picked;
}

/** One of `items`, chosen by the hash of `salt` (stable per salt). */
export function seededChoice<T>(items: readonly T[], salt: string): T {
  if (items.length === 0) throw new Error('seededChoice: no items');
  return items[hash32(salt) % items.length]!;
}
