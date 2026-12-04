import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_BASE_URL } from './helpers/ports';

/**
 * Cinematic camera + clean-frame HUD (docs/architecture/cinematic-camera.md).
 *
 * Locks the end-to-end seam the showcase capture pipeline depends on:
 *   - `?cinematic=1` hides the DOM HUD (speed-dial) while the canvas keeps
 *     rendering; `__eqxCinema.setHud('full')` brings it back mid-session.
 *   - `__eqxCinema.play()` takes the camera away from the local-ship follow
 *     (a `hold` cut lands exactly on the requested GAME-space point — Y-up,
 *     so this also locks the pixi Y-flip at the IRenderer boundary).
 *   - A `track` shot converges on the RENDERED sprite pose (not raw mirror).
 *   - A `release` cue hands the camera back to gameplay follow.
 *
 * `?worker=0` so `__eqxCameraCenter` can read the main-thread camera.
 */

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;

type Cue = { atMs: number; shot: Record<string, unknown>; smoothMs?: number };

async function join(page: Page): Promise<void> {
  const params = new URLSearchParams({
    room: 'test-sector-fast',
    shipKind: 'scout',
    spawnX: '400',
    spawnY: '-300',
    worker: '0',
    cinematic: '1',
    testId: `cinematic-${randomUUID()}`,
  });
  await page.goto(`${BASE_URL}?${params}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="game-surface"]');
      return el !== null && el.getAttribute('data-local-player-id') !== '';
    }, undefined,
    { timeout: 15_000 },
  );
}

function cameraCenter(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() =>
    (window as unknown as { __eqxCameraCenter: () => { x: number; y: number } }).__eqxCameraCenter(),
  );
}

function play(page: Page, cues: Cue[]): Promise<void> {
  return page.evaluate((c) => {
    (window as unknown as { __eqxCinema: { play: (c: unknown) => void } }).__eqxCinema.play(c);
  }, cues);
}

test('cinematic HUD + scripted camera take over and release cleanly', async ({ page }) => {
  test.setTimeout(45_000);
  await join(page);

  // Clean frame: the right rail exists but is hidden by the HUD-mode class.
  const rail = page.locator('[data-testid="right-rail"]');
  await expect(rail).toBeAttached({ timeout: 15_000 });
  await expect(rail).toBeHidden();
  await page.evaluate(() => (window as unknown as { __eqxCinema: { setHud: (m: string) => void } }).__eqxCinema.setHud('full'));
  await expect(rail).toBeVisible();

  // Hold cut → camera lands exactly on the GAME-space point, away from the ship.
  await play(page, [{ atMs: 0, shot: { kind: 'hold', x: 3000, y: 2000, zoom: 1 }, smoothMs: 0 }]);
  await expect
    .poll(async () => {
      const c = await cameraCenter(page);
      return Math.hypot(c.x - 3000, c.y - 2000);
    }, { timeout: 5_000 })
    .toBeLessThan(1);
  expect(await page.evaluate(() => (window as unknown as { __eqxCinema: { isScripted: () => boolean } }).__eqxCinema.isScripted())).toBe(true);

  // Track the local ship's RENDERED sprite with a game-space offset.
  await play(page, [{ atMs: 0, shot: { kind: 'track', target: 'local', zoom: 1, offsetX: 250, offsetY: 0 }, smoothMs: 0 }]);
  await expect
    .poll(async () => {
      const c = await cameraCenter(page);
      return Math.hypot(c.x - 650, c.y - -300);
    }, { timeout: 5_000 })
    .toBeLessThan(20);

  // Release → back on the local ship (follow resumes), director inactive.
  await play(page, [{ atMs: 0, shot: { kind: 'release' } }]);
  await expect
    .poll(async () => {
      const c = await cameraCenter(page);
      return Math.hypot(c.x - 400, c.y - -300);
    }, { timeout: 5_000 })
    .toBeLessThan(20);
  expect(await page.evaluate(() => (window as unknown as { __eqxCinema: { isScripted: () => boolean } }).__eqxCinema.isScripted())).toBe(false);
});

/**
 * `followProjectile` rides a drawn naval shell (cinematic-camera.md
 * "Projectile follow"). The shell is a `shell_salvo` handed to the client's
 * shell store, the same path the wire message takes, so this locks the seam
 * store → `mirror.projectiles` → renderer lookup → director: the camera
 * leaves the ship and moves along the shell's line (+x, game y = -300).
 */
test('followProjectile rides the local ship\'s next shell', async ({ page }) => {
  test.setTimeout(45_000);
  await join(page);
  await play(page, [{ atMs: 0, shot: { kind: 'followProjectile', shooter: 'local', weapon: 'railgun', zoom: 1 }, smoothMs: 0 }]);
  // Waiting: on the shooter.
  await expect
    .poll(async () => {
      const c = await cameraCenter(page);
      return Math.hypot(c.x - 400, c.y - -300);
    }, { timeout: 5_000 })
    .toBeLessThan(20);

  type Client = {
    _shellEvents: boolean;
    clockAnchorServerTick: number;
    _shellStore: { applySalvo: (m: unknown) => void };
  };
  const shellEvents = await page.evaluate(() => {
    const c = (window as unknown as { __eqxClient: Client }).__eqxClient;
    if (!c._shellEvents) return false;
    const playerId = document.querySelector('[data-testid="game-surface"]')!.getAttribute('data-local-player-id')!;
    // Fired a few ticks behind the clock anchor so it is already on screen; 1,200 u/s
    // for 10 s along +x from the ship.
    c._shellStore.applySalvo({
      type: 'shell_salvo', s: 1, o: playerId, w: 'railgun',
      t: c.clockAnchorServerTick - 30, n: 600, sh: [['e2e-follow-shell', 400, -300, 1200, 0]],
    });
    return true;
  });
  expect(shellEvents, 'the server must enable shell events for this room').toBe(true);

  // Riding: the camera runs well past the ship along the shell's line.
  await expect
    .poll(async () => {
      const c = await cameraCenter(page);
      return Math.abs(c.y - -300) < 40 ? c.x : 0;
    }, { timeout: 5_000 })
    .toBeGreaterThan(1600);
});
