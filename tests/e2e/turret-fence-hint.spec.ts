/**
 * Turret-vs-fence placement hint. A fence blocks every shot, its owner's
 * turret fire included (user ruling 2026-11-02), so placing a turret with a
 * shield wall in its range shows a warning under the ghost; away from walls it
 * stays hidden.
 *
 * `gate-test` room: a fenced deck base (its gate spans are walls). The pilot
 * spawns 400 u outside its open gate (`gateApproach`), so a turret ghost near
 * the ship has the gate span well inside its 600 u range. Distances are read
 * along the gate's passage axis (`out`: how far outside the gate line).
 * Desktop, main-thread renderer, `?zoom=1` for a known screen→world scale.
 */
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { GATE_TEST, gateApproach } from '../../src/server/rooms/gateTestLayout';

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;
const GATE = GATE_TEST.openGate;
const SPAWN = gateApproach(GATE, 400);

// Infra budget: cold Vite compile + join.
test.setTimeout(60_000);

const attr = async (page: Page, name: string): Promise<number> =>
  parseFloat((await page.locator('[data-testid="game-surface"]').getAttribute(name)) ?? 'NaN');

/** Hover (x, y) on screen; the chosen world point's distance outside the gate line. */
async function hoverUntilOut(page: Page, x: number, y: number): Promise<number> {
  await page.mouse.move(x, y, { steps: 3 });
  await page.waitForFunction(
    () => {
      const v = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-placement-world-y');
      return v !== null && v !== '' && Number.isFinite(parseFloat(v));
    },
    undefined,
    { timeout: 6_000 },
  );
  await page.waitForTimeout(150); // a couple of frames for the chosen point to settle
  const wx = await attr(page, 'data-placement-world-x');
  const wy = await attr(page, 'data-placement-world-y');
  return -((wx - GATE.x) * GATE.in.x + (wy - GATE.y) * GATE.in.y);
}

test('placing a turret near a shield wall warns that the wall will stop its fire', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE_URL}?room=gate-test&testId=${randomUUID()}&spawnX=${SPAWN.x}&spawnY=${SPAWN.y}&initialAngle=${SPAWN.angle}&worker=0&zoom=1`);
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-local-player-id') ?? '') !== '',
      undefined,
      { timeout: 30_000 },
    );
    // The walls must have reached the client (room state) before we look.
    await page.waitForFunction(
      () => {
        const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-pred-stats');
        if (!raw) return false;
        try { return ((JSON.parse(raw) as { snapshotCount?: number }).snapshotCount ?? 0) >= 20; } catch { return false; }
      },
      undefined,
      { timeout: 20_000 },
    );
    // Build mode is the only way to build (owner 2026-11-22): the switch enters it.
    await page.locator('[data-testid="build-toggle"]').click();
    await page.locator('[data-testid="right-rail-build"]').click(); // no auto-open: the rail's Build item opens the panel
    await page.locator('[data-testid="build-cat-defence"]').click();
    await page.locator('[data-testid="build-turret"] button').click();

    const hint = page.locator('[data-testid="placement-fence-hint"]');
    await expect(hint).toHaveCount(1);

    // Near the ship (the screen centre): the gate span is in range ⇒ warned.
    const near = await hoverUntilOut(page, 640, 400);
    expect(Math.abs(near), 'the ghost is within turret range of the gate').toBeLessThan(550);
    await expect(hint).toBeVisible({ timeout: 3_000 });

    // Far out from the fence (the screen edge on the outward side): no wall in
    // range ⇒ hidden.
    const edge = { x: GATE.in.x < 0 ? 1270 : GATE.in.x > 0 ? 10 : 640, y: GATE.in.y < 0 ? 10 : GATE.in.y > 0 ? 790 : 400 };
    const far = await hoverUntilOut(page, edge.x, edge.y);
    expect(far, 'the ghost is out of range of every wall').toBeGreaterThan(650);
    await expect(hint).toBeHidden({ timeout: 3_000 });
  } finally {
    await ctx.close();
  }
});
