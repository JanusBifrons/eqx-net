/**
 * New weapon effects in the real game (plan iridescent-seeking-rainbow v3, B3).
 *
 * `auto-fire-test` parks a hull-exposed drone 150 u ahead; with
 * `startHostile=1` (+ `instantLock=1`) the local ship's AUTO group locks it and
 * fires with no input. With
 * `?fx=new` (and Machined art) a fighter's bolts must draw as the new pooled
 * sprite views, and an interceptor's beam must get the new glow layer; without
 * the flag nothing new draws. `?worker=0` so the stats hook and screenshots
 * read the live renderer.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { test, expect, type Browser } from '@playwright/test';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { MAIN_THREAD_RENDER_CONTEXT } from './helpers/softwareGl';
import { GATE_TEST, gateApproach } from '../../src/server/rooms/gateTestLayout';

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;
const GATE_SPAWN = gateApproach(GATE_TEST.openGate, 400);
type Stats = { fxBeam?: boolean; fxProjectiles?: number; fxReady?: number; failed?: number; lastFailure?: string };

// Infrastructure cost only: a cold join plus the first-visit bake of the
// effect textures on the worker pool.
test.describe.configure({ timeout: 90_000 });

/** The hostile fighter 150 u ahead (it shoots back, hence the high hull). */
const AUTO_FIRE_ROOM = { room: 'auto-fire-test', startHostile: '1', initialHull: '5000' };

async function join(browser: Browser, shipKind: string, fx: boolean, room: Record<string, string> = AUTO_FIRE_ROOM) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...MAIN_THREAD_RENDER_CONTEXT });
  const page = await ctx.newPage();
  const params = new URLSearchParams({
    ...room, shipKind, testId: randomUUID(),
    // Lock-to-fire (2026-11-09): AUTO groups fire only at a completed lock;
    // instantLock makes the lock on the drone complete in ≤ 100 ms.
    instantLock: '1', worker: '0', art: 'machined', zoom: '2',
  });
  if (fx) params.set('fx', 'new');
  await page.goto(`${BASE_URL}?${params}`);
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="game-surface"]');
    return el !== null && el.getAttribute('data-local-player-id') !== '';
  }, undefined, { timeout: 30_000 });
  return { ctx, page };
}

const stats = (page: import('@playwright/test').Page): Promise<Stats> =>
  page.evaluate(() => (window as unknown as { __eqxArtStats: () => Stats }).__eqxArtStats());

test('bolts draw as the new sprites with ?fx=new', async ({ browser }) => {
  const { ctx, page } = await join(browser, 'fighter', true);
  await page.waitForFunction(
    () => ((window as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.().fxProjectiles ?? 0) > 0,
    undefined, { timeout: 45_000 },
  );
  const s = await stats(page);
  expect(s.failed ?? 0, s.lastFailure).toBe(0);
  mkdirSync('diag/e2e-screenshots/fx-weapons', { recursive: true });
  await page.screenshot({ path: 'diag/e2e-screenshots/fx-weapons/bolts.png' });
  await ctx.close();
});

test('without ?fx=new bolts keep today\'s look', async ({ browser }) => {
  const { ctx, page } = await join(browser, 'fighter', false);
  // Once the art service is up, no effect texture was even asked for, so
  // nothing new can draw.
  await page.waitForFunction(() => ((window as unknown as { __eqxArtStats?: () => { ready?: number } }).__eqxArtStats?.().ready ?? 0) > 0, undefined, { timeout: 30_000 });
  const s = await stats(page);
  expect(s.fxProjectiles ?? 0).toBe(0);
  expect(s.fxReady ?? 0).toBe(0);
  await ctx.close();
});

test('a beam gets the new glow layer with ?fx=new', async ({ browser }) => {
  const { ctx, page } = await join(browser, 'interceptor', true);
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="game-surface"]');
    return el?.getAttribute('data-beam-active') === '1';
  }, undefined, { timeout: 45_000 });
  await page.waitForFunction(
    () => ((window as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.().fxReady ?? 0) >= 19,
    undefined, { timeout: 45_000 },
  );
  await page.waitForFunction(() => (window as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.().fxBeam === true, undefined, { timeout: 20_000 });
  mkdirSync('diag/e2e-screenshots/fx-weapons', { recursive: true });
  await page.screenshot({ path: 'diag/e2e-screenshots/fx-weapons/beam.png' });
  await ctx.close();
});

test('a destroyed drone goes up in the new explosion with ?fx=new (B4)', async ({ browser }) => {
  // A peaceful hull-exposed heavy 200 u ahead at 1x game speed (the room
  // drone-destruction.spec uses); `anyTarget` lets AUTO pick it and the
  // interceptor's beam kills it. Not auto-fire-test: its 10x physics clock
  // turns the drone's 5 s shield-regen delay into 0.5 s of wall time, so on
  // a software-GL CI client any fire gap over 0.5 s brings the shield back
  // and the kill can miss the window (CI 2026-11-15, all three tries).
  const { ctx, page } = await join(browser, 'interceptor', true, { room: 'combat-drone-test', anyTarget: '1' });
  // Its death must play a new explosion, not today's particle burst.
  await page.waitForFunction(
    () => ((window as unknown as { __eqxArtStats?: () => { fxExplosions?: number } }).__eqxArtStats?.().fxExplosions ?? 0) > 0,
    undefined, { timeout: 60_000 },
  );
  mkdirSync('diag/e2e-screenshots/fx-weapons', { recursive: true });
  await page.screenshot({ path: 'diag/e2e-screenshots/fx-weapons/explosion.png' });
  await ctx.close();
});

test('shields and fences use the new look with ?fx=new (B5)', async ({ browser }) => {
  // gate-test: a fenced deck base, so there are fences to draw; the local
  // ship spawns outside its open gate with its shield up.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...MAIN_THREAD_RENDER_CONTEXT });
  const page = await ctx.newPage();
  const params = new URLSearchParams({ room: 'gate-test', spawnX: String(GATE_SPAWN.x), spawnY: String(GATE_SPAWN.y), testId: randomUUID(), worker: '0', art: 'machined', fx: 'new', zoom: '0.6' });
  await page.goto(`${BASE_URL}?${params}`);
  type S = { fxShields?: number; fxFences?: number };
  await page.waitForFunction(() => {
    const s = (window as unknown as { __eqxArtStats?: () => S }).__eqxArtStats?.();
    return !!s && (s.fxShields ?? -1) >= 1 && (s.fxFences ?? 0) >= 1;
  }, undefined, { timeout: 60_000 });
  mkdirSync('diag/e2e-screenshots/fx-weapons', { recursive: true });
  await page.screenshot({ path: 'diag/e2e-screenshots/fx-weapons/fences.png' });
  await ctx.close();
});
