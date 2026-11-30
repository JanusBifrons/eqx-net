/**
 * Which galaxy sectors the server creates at boot (memory, 2026-11-07).
 * Every sector costs a room plus a physics world; a showcase or test server
 * that only uses test rooms needs none of them.
 *
 * `EQX_GALAXY_SECTORS`: unset / empty = none, every sector starts unloaded
 * from its save's note (lazy sectors S3, `isLazyGalaxyBoot`); `none` = none
 * and no sector known; otherwise a comma list of sector keys built at boot
 * (unknown keys are ignored). A sector not built still starts on demand when
 * something needs it. `xN` (test only) boots every sector of the N-copy
 * galaxy (core/galaxy/galaxyCopies.ts).
 */
export function galaxySectorsToBoot(all: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const v = (env['EQX_GALAXY_SECTORS'] ?? '').trim();
  if (v === '' || v === 'none') return [];
  if (/^x\d+$/.test(v)) return [...all];
  const want = new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
  return all.filter((k) => want.has(k));
}

/** Lazy sectors S3 — normal play: no sector is built at boot; every one is
 *  known as unloaded from its save (`boot/lazyGalaxyBoot.ts`). */
export function isLazyGalaxyBoot(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env['EQX_GALAXY_SECTORS'] ?? '').trim() === '';
}
