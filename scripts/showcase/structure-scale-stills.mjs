// In-game stills of the structure-scale citadel lattice (plan soft-leaping-truffle
// v2, A0 showcase). Joins the `structure-scale-test` room (one fenced deck base,
// buildStructureLattice n=270, the Capital on the origin plate) and captures the
// real renderer at three zooms:
//   overview.png — the deck's centre at the widest zoom that fits the deck
//                  (never below the gameplay floor: the deck outgrows it);
//   network.png  — beside the Capital, the grid around it;
//   close.png    — close up beside the connector nearest the Capital.
// Every spot is read off the room's laid lattice (latticeExtent and the laid
// placements), never typed numbers; the join nudges the ship to the nearest
// point clear of every structure.
//
//   node scripts/showcase/structure-scale-stills.mjs [outDir]
// Requires warm dev servers (pnpm dev:server:nowatch + pnpm dev:client).
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const here = import.meta.url;
const { buildStructureLattice, latticeExtent } = await tsImport('../../src/core/structures/structureLattice.ts', here);
const { GAMEPLAY_MIN_ZOOM } = await tsImport('../../src/shared-types/shipScale/tuning.ts', here);

/** The scale room's grid (scenarioRooms.ts `structure-scale-test` SCALE_GRID). */
const SCALE_GRID = { n: 270, seed: 7, fence: true };
const VIEW_W = 1280, VIEW_H = 800;

const lat = buildStructureLattice(SCALE_GRID);
const ext = latticeExtent(lat);
const capital = lat.placements.find((p) => p.kind === 'capital');
const connector = lat.placements
  .filter((p) => p.kind === 'connector')
  .reduce((a, b) => (Math.hypot(b.x - capital.x, b.y - capital.y) < Math.hypot(a.x - capital.x, a.y - capital.y) ? b : a));
const fitZoom = Math.max(GAMEPLAY_MIN_ZOOM, Math.min(VIEW_W / (ext.x1 - ext.x0), VIEW_H / (ext.y1 - ext.y0)));

const out = process.argv[2] ?? 'diag/showcase/structure-scale';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
});
const shots = [
  ['overview', fitZoom.toFixed(3), { x: (ext.x0 + ext.x1) / 2, y: (ext.y0 + ext.y1) / 2 }],
  ['network', '0.45', capital],
  ['close', '1.1', connector],
];
for (const [name, zoom, at] of shots) {
  const page = await browser.newPage({ viewport: { width: VIEW_W, height: VIEW_H } });
  const params = new URLSearchParams({
    room: 'structure-scale-test', testId: randomUUID(), worker: '0', diag: '0',
    zoom, effects: '0', nofilters: '1', spawnX: at.x.toFixed(0), spawnY: at.y.toFixed(0),
  });
  await page.goto(`http://localhost:5173/?${params}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(
    () => parseInt(document.querySelector('[data-testid="ship-count"]')?.textContent?.replace('Ships: ', '') ?? '0', 10) > 0,
    undefined,
    { timeout: 240000 },
  );
  // Past the warp curtain + let a grid pulse or two light the connectors.
  await page.waitForTimeout(7000);
  const path = `${out}/${name}.png`;
  await page.screenshot({ path });
  console.log('shot', path);
  await page.close();
}
await browser.close();
