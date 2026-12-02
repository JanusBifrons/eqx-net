/**
 * Picture of a generated cluster-and-neck galaxy (galaxy rescope step 1).
 * Picture only: the game still runs the baked galaxy from generate-galaxy.ts.
 *
 *   pnpm tsx scripts/galaxy-picture.ts --seed 42 > out.svg
 *   pnpm tsx scripts/galaxy-picture.ts --seed 42 --out out.svg
 *   pnpm tsx scripts/galaxy-picture.ts --seed 42 --by region --out out.svg
 *
 * Clusters by hue, necks grey, the start cluster pale gold, choke sectors
 * with a gold outline, routes as white lines. `--by region` tints by power
 * region instead (faction colours; necks paler) and rings entry sectors red.
 * Stats go to stderr.
 */
import { writeFileSync } from 'node:fs';
import { npcFactionDef } from '../src/shared-types/factions.js';
import { DEFAULT_SECTOR_KEY, GALAXY_SECTORS } from '../src/core/galaxy/galaxy.js';
import { bakedSectorKey } from '../src/core/galaxy/galaxyCopies.js';
import {
  generateClusterMap,
  legacyNamesFrom,
  validateClusterMap,
  type ClusterMap,
} from '../src/core/galaxy/clusterMapGen.js';
import {
  generateGalaxySectors,
  validateGeneratedGalaxy,
  type GeneratedGalaxy,
} from '../src/core/galaxy/clusterMapSectors.js';

const HUES = [210, 150, 35, 280, 0, 185, 95, 320, 250, 60, 120, 15, 230, 300, 170, 45, 265, 140];
const S3 = Math.sqrt(3);
const px = (q: number, r: number): [number, number] => [S3 * (q + r / 2), 1.5 * r];

function hexPath(x: number, y: number): string {
  let p = '';
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    p += `${i ? 'L' : 'M'}${(x + 0.95 * Math.cos(a)).toFixed(2)} ${(y + 0.95 * Math.sin(a)).toFixed(2)}`;
  }
  return `${p}Z`;
}

const hexColour = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;

/** Picture of a map; with `byRegion`, tinted by region and entries ringed. */
export function clusterMapSvg(map: ClusterMap, title: string, byRegion?: GeneratedGalaxy): string {
  const region = new Map(byRegion?.sectors.map((s) => [s.key, s.region]) ?? []);
  const entries = new Set(byRegion?.entrySectorKeys ?? []);
  const xy = new Map(map.sectors.map((s) => [s.key, px(s.hex.q, s.hex.r)]));
  const xs = [...xy.values()].map((p) => p[0]);
  const ys = [...xy.values()].map((p) => p[1]);
  const m = 1.5;
  const x0 = Math.min(...xs) - m;
  const y0 = Math.min(...ys) - m;
  const w = Math.max(...xs) - x0 + m;
  const h = Math.max(...ys) - y0 + m;
  const chokes = new Set(map.chokeKeys);
  let s = `<svg viewBox="${x0.toFixed(1)} ${y0.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}" role="img" aria-label="${title}" xmlns="http://www.w3.org/2000/svg">`;
  s += `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="#10131c"/>`;
  for (const sec of map.sectors) {
    const [x, y] = xy.get(sec.key)!;
    const tint = region.get(sec.key);
    const fill = tint
      ? hexColour(npcFactionDef(tint)?.color ?? 0x888888)
      : sec.kind === 'start'
        ? '#f4ead0'
        : sec.kind === 'neck'
          ? '#6b7391'
          : `hsl(${HUES[sec.group % HUES.length]} 55% 55%)`;
    const op = tint
      ? sec.kind === 'neck' ? 0.35 : 0.7
      : sec.kind === 'start' ? 0.75 : sec.kind === 'neck' ? 0.7 : 0.5;
    const stroke = entries.has(sec.key)
      ? ' stroke="#ff3b3b" stroke-width=".3"'
      : chokes.has(sec.key)
        ? ' stroke="#f0c35a" stroke-width=".22"'
        : '';
    s += `<path d="${hexPath(x, y)}" fill="${fill}" fill-opacity="${op}"${stroke}><title>${sec.key}</title></path>`;
  }
  for (const [a, b] of map.routes) {
    const [ax, ay] = xy.get(a)!;
    const [bx, by] = xy.get(b)!;
    s += `<line x1="${ax.toFixed(2)}" y1="${ay.toFixed(2)}" x2="${bx.toFixed(2)}" y2="${by.toFixed(2)}" stroke="#dfe4f2" stroke-opacity=".55" stroke-width=".16"/>`;
  }
  return `${s}</svg>\n`;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const seed = Number(arg('seed') ?? '42');
if (!Number.isInteger(seed)) throw new Error(`--seed must be an integer, got ${arg('seed')}`);
const legacy = legacyNamesFrom(
  GALAXY_SECTORS.filter((sec) => bakedSectorKey(sec.key) === sec.key),
  DEFAULT_SECTOR_KEY,
);
const by = arg('by');
if (by !== undefined && by !== 'region') throw new Error(`--by takes 'region', got ${by}`);
const map = generateClusterMap(seed, {}, legacy);
validateClusterMap(map);
let galaxy: GeneratedGalaxy | undefined;
if (by === 'region') {
  galaxy = generateGalaxySectors(seed, {}, legacy);
  validateGeneratedGalaxy(galaxy, DEFAULT_SECTOR_KEY);
}
const svg = clusterMapSvg(map, `Cluster map, seed ${seed}${galaxy ? ', by region' : ''}`, galaxy);
const out = arg('out');
if (out) writeFileSync(out, svg);
else process.stdout.write(svg);
process.stderr.write(`seed ${seed}: ${JSON.stringify(map.stats)}\n`);
if (galaxy) {
  const entries = galaxy.entrySectorKeys;
  process.stderr.write(
    `regions ${JSON.stringify(galaxy.regionSizes)}; ${entries.length} entries: ${entries.join(', ')}\n`,
  );
}
