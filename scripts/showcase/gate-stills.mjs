// In-game stills of Shield Gates (plan soft-leaping-truffle v2, phase V gates).
// Joins the `gate-test` room (a fenced deck base) outside its open-access gate,
// nose in on the gate's passage axis, and captures:
//   closed.png   — the gate shut, the ship waiting outside its approach zone;
//   opening.png  — the ship flying in: the gate opens for it;
//   through.png  — the ship past the open gate;
//   fence.png    — the scale lattice's fenced deck: a road gate in its ring
//                  (seam pylons either side), the ship parked outside it.
// Every pose is read off the rooms' laid layouts (gateTestLayout's GATE_TEST,
// the scale room's buildStructureLattice), never typed numbers.
//
//   node scripts/showcase/gate-stills.mjs [outDir]
// Requires warm dev servers (pnpm dev:server:nowatch + pnpm dev:client).
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';

const here = import.meta.url;
const { GATE_TEST, gateApproach } = await tsImport('../../src/server/rooms/gateTestLayout.ts', here);
const { GATE_APPROACH_DEPTH } = await tsImport('../../src/core/structures/gateGeometry.ts', here);
const { structureHalfExtents } = await tsImport('../../src/shared-types/structureKinds.ts', here);
const { DEFAULT_SHIP_KIND } = await tsImport('../../src/shared-types/shipKinds.ts', here);
const { tuningFor } = await tsImport('../../src/shared-types/shipScale/lookup.ts', here);
const { buildStructureLattice } = await tsImport('../../src/core/structures/structureLattice.ts', here);

/** The scale room's grid (scenarioRooms.ts `structure-scale-test` SCALE_GRID). */
const SCALE_GRID = { n: 270, seed: 7, fence: true };

/** A laid gate's way through, as gateTestLayout's gateWay reads it: `in` is
 *  its passage axis (local +y), pointing into the base (the Capital sits on
 *  the origin plate). */
function gateWay(g) {
  const r = ((g.rot ?? 0) * Math.PI) / 180;
  const sx = -Math.sin(r), sy = Math.cos(r);
  const flip = sx * g.x + sy * g.y > 0 ? -1 : 1;
  return { x: g.x, y: g.y, rot: g.rot ?? 0, in: { x: sx * flip, y: sy * flip } };
}
/** The gate's world box half-depth along its passage axis. */
function boxDepth(g) {
  const { hw, hh } = structureHalfExtents('shield_gate', g.rot);
  return hw * Math.abs(g.in.x) + hh * Math.abs(g.in.y);
}
const clearance = tuningFor(DEFAULT_SHIP_KIND).spawnClearance;
const spawnAt = (a) => ({ spawnX: a.x.toFixed(0), spawnY: a.y.toFixed(0), initialAngle: a.angle.toFixed(4) });

const out = process.argv[2] ?? 'diag/showcase/gates';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
});

async function join(params) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const q = new URLSearchParams({ testId: randomUUID(), worker: '0', diag: '0', effects: '0', nofilters: '1', ...params });
  await page.goto(`http://localhost:5173/?${q}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(
    () => parseInt(document.querySelector('[data-testid="ship-count"]')?.textContent?.replace('Ships: ', '') ?? '0', 10) > 0,
    undefined,
    { timeout: 240000 },
  );
  await page.waitForTimeout(7000); // past the warp curtain + a grid pulse
  return page;
}

// Outside the approach zone (the door stays shut), nose in on the axis.
const open = GATE_TEST.openGate;
const waitAt = gateApproach(open, boxDepth(open) + GATE_APPROACH_DEPTH + clearance + 150);
const gates = await join({ room: 'gate-test', zoom: '0.55', ...spawnAt(waitAt) });
await gates.screenshot({ path: `${out}/closed.png` });
console.log('shot closed');
await gates.locator('[data-testid="game-surface"]').click();
await gates.keyboard.down('w');
await gates.waitForTimeout(2000);
await gates.screenshot({ path: `${out}/opening.png` });
console.log('shot opening');
await gates.waitForTimeout(1500);
await gates.keyboard.up('w');
await gates.screenshot({ path: `${out}/through.png` });
console.log('shot through');
await gates.close();

// The lattice is far wider than the screen: frame its first laid road gate
// from outside the ring, the gate and its seam pylons in view.
const latGate = gateWay(buildStructureLattice(SCALE_GRID).placements.find((p) => p.kind === 'shield_gate'));
const fenceAt = gateApproach(latGate, boxDepth(latGate) + clearance + 300);
const fence = await join({ room: 'structure-scale-test', zoom: '0.4', ...spawnAt(fenceAt) });
await fence.screenshot({ path: `${out}/fence.png` });
console.log('shot fence');
await fence.close();
await browser.close();
