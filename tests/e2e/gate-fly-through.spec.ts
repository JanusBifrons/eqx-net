/**
 * Solid gate doors (plan docs/plans/door-power.md, slice 13) — a ship flies
 * through a Shield Gate that admits it once its doors are open, and is stopped
 * by the shut door leaves of one that doesn't. Crosses every seam the feature
 * spans: the server GateController steering the door segment as the ship
 * approaches, the segment reaching the client room-state row (decoded into
 * `doorA`), the rig posing the leaves as kinematic colliders in the server
 * worker and the client prediction world from the same `doorPosAt` clock, so
 * the rendered ship neither snaps back at an open gate nor slips through a
 * shut one.
 *
 * `gate-test` room (scenarioLayouts.GATE_TEST): a fenced deck base. Its open
 * gate admits anyone not hostile; its locked gate is owner-only and owned by
 * `scenario`, so a visiting pilot is locked out. The ship spawns outside a
 * gate, just clear of its box (SPAWN_GAP), nose in along the gate's passage
 * axis (`gateApproach`): for the open gate inside GATE_APPROACH_DEPTH, so an
 * admitted ship opens the doors without moving. Progress is read along that
 * axis (`depth`: 0 at the doors, > 0 inside the base).
 */
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { waitForInPlay } from './helpers/gameScenario';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { GATE_APPROACH_DEPTH } from '../../src/core/structures/gateGeometry';
import { structureHalfExtents } from '../../src/shared-types/structureKinds';
import { DEFAULT_SHIP_KIND } from '../../src/shared-types/shipKinds';
import { tuningFor } from '../../src/shared-types/shipScale/lookup';
import { GATE_TEST, gateApproach, type GateWay } from '../../src/server/rooms/gateTestLayout';

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;
// Inside the approach zone but clear of the gate box: the join nudges a ship
// out of any structure box by its kind's spawn clearance (240 u at today's
// ship scale). A fixed 250 u spawn sat inside that clearance, so the join
// moved the ship ~350 u away, out of the zone, and the door never opened.
// Derived like tests/integration/sectorRoom/gates.test.ts.
/** The gate's world box half-depth along its passage axis. */
function boxDepth(g: GateWay): number {
  const { hw, hh } = structureHalfExtents('shield_gate', g.rot);
  return hw * Math.abs(g.in.x) + hh * Math.abs(g.in.y);
}
const spawnGap = (g: GateWay): number => boxDepth(g) + tuningFor(DEFAULT_SHIP_KIND).spawnClearance + 10;
const SPAWN_GAP = spawnGap(GATE_TEST.openGate);
/** gateGeometry.DOOR_POS_MAX (3 s × 60 ticks × 15 levels): a fully open door. */
const DOOR_OPEN = 2700;

// Infra budget: cold Vite compile + join + settle. The doors take 3 s at full
// power and the flight ~3 s; the door wait below has its own bounded poll.
test.setTimeout(60_000);

async function joinAt(page: Page, g: GateWay): Promise<void> {
  const at = gateApproach(g, spawnGap(g));
  await page.goto(`${BASE_URL}?room=gate-test&testId=${randomUUID()}&spawnX=${at.x}&spawnY=${at.y}&initialAngle=${at.angle}`);
  await page.waitForFunction(
    () => {
      const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-pred-stats');
      if (!raw) return false;
      try {
        return ((JSON.parse(raw) as { snapshotCount?: number }).snapshotCount ?? 0) >= 30;
      } catch {
        return false;
      }
    }, undefined,
    { timeout: 30_000 },
  );
  // Thrust only counts once the loading curtain lifts.
  await waitForInPlay(page);
}

/**
 * The gate's door position on this client: its decoded
 * `doorA` segment read at the rig clock (`mirror.rigTick`). Inlines
 * core/structures/doorMotion.ts `doorPosAt` (one door clock; never integrate).
 * A gate row with no segment is a shut, still door (0), as the deck light
 * reads it. null until the gate's row and pose have arrived.
 */
async function doorPos(page: Page, g: GateWay): Promise<number | null> {
  return page.evaluate(([x, y]) => {
    interface Seg { p0: number; t0: number; dir: number; level: number }
    const m = (window as unknown as {
      __eqxClient?: { mirror?: {
        rigTick?: number;
        structures?: Map<number, { doorA?: Seg }>;
        swarm?: Map<number, { x: number; y: number }>;
      } };
    }).__eqxClient?.mirror;
    if (!m?.structures || !m.swarm || m.rigTick === undefined) return null;
    for (const [id, st] of m.structures) {
      const pose = m.swarm.get(id);
      if (!pose || Math.abs(pose.x - x) > 20 || Math.abs(pose.y - y) > 20) continue;
      const s = st.doorA;
      if (!s) return 0;
      const dt = m.rigTick > s.t0 ? m.rigTick - s.t0 : 0;
      return Math.min(2700, Math.max(0, Math.round(s.p0 + s.dir * s.level * dt)));
    }
    return null;
  }, [g.x, g.y] as const);
}

/** The ship's rendered depth past the gate's doors along its passage axis. */
async function depth(page: Page, g: GateWay): Promise<number | null> {
  return page.evaluate((w) => {
    const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-ship-positions');
    if (!raw) return null;
    try {
      const ds = Object.values(JSON.parse(raw) as Record<string, { x: number; y: number }>).map((p) => (p.x - w.x) * w.in.x + (p.y - w.y) * w.in.y);
      return ds.length > 0 ? Math.max(...ds) : null;
    } catch {
      return null;
    }
  }, g);
}

/** Hold thrust + boost (nose in) for ~3 s; return the deepest rendered depth. */
async function flyIn(page: Page, g: GateWay): Promise<number> {
  await page.locator('[data-testid="game-surface"]').click();
  let peak = -Infinity;
  await page.keyboard.down('w');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100);
    const d = await depth(page, g);
    if (d !== null && d > peak) peak = d;
  }
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  return peak;
}

test('a gate that admits the ship opens its doors and the ship flies through', async ({ page }) => {
  expect(SPAWN_GAP, 'the spawn sits in the approach zone at this ship scale').toBeLessThanOrEqual(GATE_APPROACH_DEPTH);
  const g = GATE_TEST.openGate;
  await joinAt(page, g);
  const start = await depth(page, g);
  expect(start, 'spawned outside the gate').not.toBeNull();
  expect(start!).toBeLessThan(-200);
  // The ship waits inside the approach zone until the doors are fully open
  // (3 s of travel at full power) — a wait on door state, not a timeout.
  await expect
    .poll(() => doorPos(page, g), { message: 'the admitting gate opened fully', timeout: 15_000 })
    .toBe(DOOR_OPEN);
  const peak = await flyIn(page, g);
  console.log(`open gate: start depth=${start!.toFixed(0)}, peak depth=${peak.toFixed(0)}`);
  expect(peak, 'the ship crossed the open gate').toBeGreaterThan(150);
});

test('the shut doors of a gate that does not admit the ship stop it', async ({ page }) => {
  const g = GATE_TEST.lockedGate;
  await joinAt(page, g);
  await expect.poll(() => doorPos(page, g), { message: 'the locked gate is shut' }).toBe(0);
  const peak = await flyIn(page, g);
  console.log(`locked gate: peak depth=${peak.toFixed(0)}`);
  // The shut leaves span the gap at depth 0; a stopped ship's centre stays outside.
  expect(peak, 'the shut door leaves stopped the ship').toBeLessThan(0);
  expect(await doorPos(page, g), 'the locked gate never opened').toBe(0);
});
