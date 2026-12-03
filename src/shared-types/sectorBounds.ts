/**
 * Sector playable bounds — used by both the client (input clamp on blur +
 * toast warning) and the server (defense-in-depth clamp inside
 * TransitOrchestrator.commitTransit). The two MUST agree, hence this
 * shared module.
 *
 * Today there is only a single half-extent shared by every sector —
 * GalaxySector in src/core/galaxy/galaxy.ts has no per-sector bounds.
 * If per-sector bounds become necessary later, widen the helper to take
 * a sector key and look up overrides; the constant remains the default.
 */

/**
 * Sector space scale (capital-ship R&D round 3, 2026-11-05: "dramatically
 * increase sector sizes and everything now needs spreading out to allow room
 * for capitals to operate"). Multiplies the playable half extent AND every
 * world-placement distance (asteroid fields, base sites, gates, elite, event
 * and roam radii); ship-bound numbers (weapon ranges, flocking, pickup) do not
 * change. Read once, the same way on every side: env `EQX_SECTOR_SCALE`
 * (Node), `globalThis.__EQX_SECTOR_SCALE__` (page, from `?sectorScale=`).
 */
// 1 on main until the solar-system sectors land (plan prancy-squishing-donut
// Phase 4): the 4x spreading seams ship as a knob, today's sectors unchanged.
export const DEFAULT_SECTOR_SPACE_SCALE = 1;
function readSectorScale(): number {
  const g = globalThis as unknown as { process?: { env?: Record<string, string | undefined> }; __EQX_SECTOR_SCALE__?: unknown };
  const raw = g.process?.env?.['EQX_SECTOR_SCALE'] ?? g.__EQX_SECTOR_SCALE__;
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) && n >= 1 && n <= 16 ? n : DEFAULT_SECTOR_SPACE_SCALE;
}
export const SECTOR_SPACE_SCALE: number = readSectorScale();

/** The 1x half extent the world layouts were authored at. */
export const SECTOR_BASE_HALF_EXTENT = 5000;

/**
 * Solar space scale (bigger sectors Z1): how many times wider a solar-system
 * sector is than the ±200,000 u it was authored at. It widens the sector and
 * the spacing of its pockets (core/galaxy/sectorSites.ts) only: ships, ranges,
 * bases, spotting and the cut asteroid field keep their sizes. Not
 * `SECTOR_SPACE_SCALE`, which spreads things inside a pocket. Read once, the
 * same way on every side: env `EQX_SOLAR_SCALE` (Node),
 * `globalThis.__EQX_SOLAR_SCALE__` (page, from `?solarScale=`), or
 * `solarScale=<n>` in a Web Worker's name (`solarWorkerNameSuffix`).
 * Default 10 (bigger sectors Z6: bases were spotted across a ±200 km
 * sector); `EQX_SOLAR_SCALE=1` / `?solarScale=1` gives the old sectors.
 */
export const DEFAULT_SOLAR_SPACE_SCALE = 10;
function readSolarScale(): number {
  const g = globalThis as unknown as { process?: { env?: Record<string, string | undefined> }; __EQX_SOLAR_SCALE__?: unknown; name?: unknown; WorkerGlobalScope?: unknown };
  let raw: unknown = g.process?.env?.['EQX_SOLAR_SCALE'] ?? g.__EQX_SOLAR_SCALE__;
  if (raw === undefined && typeof g.WorkerGlobalScope !== 'undefined' && typeof g.name === 'string') {
    raw = /(?:^|;)solarScale=([^;]*)/.exec(g.name)?.[1];
  }
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n >= 1 && n <= 20 ? n : DEFAULT_SOLAR_SPACE_SCALE;
}
export const SOLAR_SPACE_SCALE: number = readSolarScale();

/** The half extent solar-system sectors were authored at (solar scale 1). */
export const SOLAR_BASE_HALF_EXTENT = 200_000;

/**
 * Solar-system sectors (plan prancy-squishing-donut Phase 4): ±200,000 u ×
 * `SOLAR_SPACE_SCALE`, mostly empty, with active pockets
 * (core/galaxy/sectorSites.ts). ON by default (wrap-up plan W1c, 2026-11-08).
 * The way out is env `EQX_SOLAR_SECTORS=0` (Node) or
 * `globalThis.__EQX_SOLAR_SECTORS__ = '0'` (page, from `?solar=0`), which
 * gives the old ±5,000 u sectors. Read once, the same way on every side.
 */
export const SOLAR_SECTOR_HALF_EXTENT = SOLAR_BASE_HALF_EXTENT * SOLAR_SPACE_SCALE;
function readSolar(): boolean {
  const g = globalThis as unknown as { process?: { env?: Record<string, string | undefined> }; __EQX_SOLAR_SECTORS__?: unknown; name?: unknown; WorkerGlobalScope?: unknown };
  const raw = g.process?.env?.['EQX_SOLAR_SECTORS'] ?? g.__EQX_SOLAR_SECTORS__;
  if (raw === '0' || raw === 'false' || raw === false) return false;
  if (raw !== undefined) return true;
  // A Web Worker (the renderer) has no page globals: the page passes the
  // switch in the worker's name (solarWorkerNameSuffix) when it is off.
  return !(typeof g.WorkerGlobalScope !== 'undefined' && typeof g.name === 'string' && /(^|;)solar=0(;|$)/.test(g.name));
}
export const SOLAR_SECTORS: boolean = readSolar();

/** Appended to a worker's name so workers see the same solar switch and
 *  solar space scale. */
export function solarWorkerNameSuffix(): string {
  const scale = SOLAR_SPACE_SCALE === DEFAULT_SOLAR_SPACE_SCALE ? '' : `;solarScale=${SOLAR_SPACE_SCALE}`;
  return `${SOLAR_SECTORS ? '' : ';solar=0'}${scale}`;
}

/** The solar space scale on the join welcome (invariant #15): the page lays
 *  out pockets (warp targets, gates, the map) from its own scale, the server
 *  from its own, so a page at another scale draws them in the wrong places.
 *  The client logs `solar_scale_mismatch`. Reader first (LESSONS 2026-11-14):
 *  `WelcomeSchema` is strict, so the server starts stamping
 *  (`stampSolarScale` in joinConstants.ts) only once this reader is on main. */
export interface WelcomeSolarScaleFields {
  solarScale?: number;
}

/** Server side: stamp this process's solar space scale onto a welcome. */
export function stampSolarScale<W extends WelcomeSolarScaleFields>(w: W, scale: number = SOLAR_SPACE_SCALE): W {
  return { ...w, solarScale: scale };
}

export type SolarScaleMismatch = { server: number; client: number; fix: string };

/** Client side: how a welcome's solar scale differs from this client's, or
 *  null. A welcome without the field makes no claim (a server not stamping
 *  yet), so nothing is flagged. */
export function solarScaleMismatch(msg: WelcomeSolarScaleFields, client: number = SOLAR_SPACE_SCALE): SolarScaleMismatch | null {
  const server = msg.solarScale;
  if (server === undefined || server === client) return null;
  return { server, client, fix: `?solarScale=${server}` };
}

/** With solar-system sectors on, the half extent of a pocket an NPC base
 *  grows in (the HOME pocket at the origin, and the outer base pocket): deck
 *  only 8, owner 2026-11-29 "more room per base". A deck base lays plates
 *  ~3.4 km apart and a fenced one rings them and puts its guns on bastion
 *  plates outside, so it comes out 7–19 km across; the old ±5 km pocket held
 *  at most 4 plates. */
export const DECK_BASE_POCKET_HALF_EXTENT = 12_500;
/** Today's sector extent with solar-system sectors off; with them on, the
 *  pocket an NPC base grows in (`DECK_BASE_POCKET_HALF_EXTENT`). */
export const HOME_POCKET_HALF_EXTENT = (SOLAR_SECTORS ? DECK_BASE_POCKET_HALF_EXTENT : SECTOR_BASE_HALF_EXTENT) * SECTOR_SPACE_SCALE;
export const SECTOR_PLAYABLE_HALF_EXTENT = SOLAR_SECTORS ? SOLAR_SECTOR_HALF_EXTENT : HOME_POCKET_HALF_EXTENT;

/** The longest straight line inside a sector: the diagonal of the playable
 *  square (±200,000 u with solar sectors on at solar scale 1 ≈ 565,685 u). The reach of an
 *  `unlimitedReach` weapon (the cruise missile, plan ordnance cruise 1): finite
 *  on purpose, since an Infinity would poison every reach and lock-range sum. */
export const SECTOR_SPAN_REACH = 2 * Math.SQRT2 * SECTOR_PLAYABLE_HALF_EXTENT;

/** A world-placement distance authored at 1x sector space, at the current scale. */
export function sectorSpace(d: number): number {
  return d * SECTOR_SPACE_SCALE;
}

export interface ClampResult {
  x: number;
  y: number;
  clamped: boolean;
}

export function clampToSectorBounds(x: number, y: number): ClampResult {
  const lim = SECTOR_PLAYABLE_HALF_EXTENT;
  const cx = Math.max(-lim, Math.min(lim, x));
  const cy = Math.max(-lim, Math.min(lim, y));
  return { x: cx, y: cy, clamped: cx !== x || cy !== y };
}
