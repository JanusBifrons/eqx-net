/**
 * v4 T1 — teleporters through the real UI. The `teleport-test` room seeds a
 * powered Capital (50 alloy) and two teleporters on the deck, already paired,
 * owned by a fixed id this test joins as. Cycles run 10× fast and the grid
 * pulses every 100 ms (bespoke triggers), so the whole flow takes seconds.
 *
 * Select the `from` teleporter → its panel shows it paired → wait for the
 * capacitor → load 10 alloy onto the pad → Fire → the cycle runs and the pad
 * empties (its hold swapped to the partner, which unloads into storage).
 * The teleporters are chambers (redesign T1–T3): CLOSING lasts until both
 * pads' blast doors are shut (DOOR_TRAVEL_S at full power, not scaled by the
 * room's cycle scale), so a whole cycle here is ~4 s.
 */
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { TELEPORT_TEST } from '../../src/server/rooms/teleportTestLayout';

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;
const OWNER = 'face0000-0000-4000-8000-000000000002';
const { from: FROM, to: TO, rider: RIDER, fromSelect: SELECT, ownerSpawn: OWNER_AT } = TELEPORT_TEST;
/** Ships this close to a pad's centre are on it (its floor is ~590 u across). */
const ON_PAD = 600;

type EqxWindow = { __eqxSelectAtWorld?: (x: number, y: number) => string | null };

test('pair, charge, load and fire a teleporter from the inspector', async ({ browser }) => {
  test.setTimeout(120_000); // infrastructural: a cold server + Vite join
  const ctx = await browser.newContext();
  await ctx.addInitScript((pid) => {
    try { localStorage.setItem('eqxPlayerId', pid as string); } catch { /* ignore */ }
  }, OWNER);
  const page = await ctx.newPage();
  await page.goto(`${BASE_URL}?room=teleport-test&testId=${randomUUID()}&worker=0&spawnX=${OWNER_AT.x}&spawnY=${OWNER_AT.y}`);
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-local-player-id') ?? '') !== '', undefined,
    { timeout: 90_000 },
  );

  // Select the `from` teleporter; its panel is in the Details panel.
  await expect.poll(() => page.evaluate((p) => (window as unknown as EqxWindow).__eqxSelectAtWorld?.(p.x, p.y) ?? null, FROM), { timeout: 10_000 }).not.toBeNull();
  await page.getByTestId('left-strip-details').click(); // its section is in the Details panel (strip Details)
  const panel = page.getByTestId('tp-panel');
  await expect(panel).toBeVisible({ timeout: 10_000 });
  await expect(panel).toHaveAttribute('data-paired', '1');

  // Spare power fills the capacitor.
  await expect(panel).toHaveAttribute('data-charge-pct', '100', { timeout: 30_000 });

  // Load 10 alloy from base storage onto the pad.
  await page.getByTestId('tp-load-good').selectOption('alloy');
  await page.getByTestId('tp-load').click();
  const pad = page.getByTestId('tp-pad');
  await expect.poll(async () => Number(await pad.getAttribute('data-pad-weight')), { timeout: 5_000 }).toBeGreaterThan(0);

  // Fire: the cycle runs, then the pad is empty (its hold went to the partner).
  await page.getByTestId('tp-fire').click();
  await expect.poll(async () => Number(await panel.getAttribute('data-phase')), { timeout: 5_000 }).toBeGreaterThan(0);
  await expect(panel).toHaveAttribute('data-phase', '0', { timeout: 10_000 });
  await expect(pad).toHaveAttribute('data-pad-weight', '0', { timeout: 5_000 });
  // The firing end spent its charge.
  await expect.poll(async () => Number(await panel.getAttribute('data-charge-pct')), { timeout: 2_000 }).toBeLessThan(100);
  await ctx.close();
});

/**
 * v4 T2 — the pilot rides. Spawn ON the `from` pad, fire it: the doors-closing
 * warning shows, the ship arrives on the `to` pad, and it stays
 * there (the client re-seeds its prediction at the new pose; no snap back).
 * Redesign T3: the pad is a walled chamber whose blast doors rest open and
 * shut (at door speed, not the cycle's scale) before the jump; the client
 * reads both states from the pad's room row.
 */
test('a pilot on the pad is warned, rides the jump, and stays on the far pad', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext();
  await ctx.addInitScript((pid) => {
    try { localStorage.setItem('eqxPlayerId', pid as string); } catch { /* ignore */ }
  }, OWNER);
  const page = await ctx.newPage();
  await page.goto(`${BASE_URL}?room=teleport-test&testId=${randomUUID()}&worker=0&spawnX=${RIDER.x}&spawnY=${RIDER.y}`);
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-local-player-id') ?? '') !== '', undefined,
    { timeout: 90_000 },
  );
  /** The local ship's distance from pad `p`'s centre. */
  const padGap = (p: { x: number; y: number }): Promise<number> => page.evaluate((c) => {
    const m = (window as unknown as { __eqxClient?: { mirror?: { localPlayerId?: string; ships: Map<string, { x: number; y: number }> } } }).__eqxClient?.mirror;
    const s = m?.localPlayerId ? m.ships.get(m.localPlayerId) : undefined;
    return s ? Math.hypot(s.x - c.x, s.y - c.y) : NaN;
  }, { x: p.x, y: p.y });
  await expect.poll(() => padGap(FROM), { timeout: 10_000 }).toBeLessThan(ON_PAD);
  // Redesign T3 — the `from` pad's blast doors as the client decoded them from
  // its room row ('open' / 'closing' / 'opening'; '' = no door decoded).
  const fromDoors = (): Promise<string> => page.evaluate((c) => {
    type Seg = { dir: number; level: number };
    const m = (window as unknown as { __eqxClient?: { mirror?: {
      structures?: Map<number, { doorA?: Seg }>; swarm?: Map<number, { x: number; y: number; shipKind?: string }>;
    } } }).__eqxClient?.mirror;
    if (!m?.structures || !m.swarm) return '';
    for (const [id, e] of m.swarm) {
      if (e.shipKind !== 'teleporter' || Math.hypot(e.x - c.x, e.y - c.y) > 50) continue;
      const d = m.structures.get(id)?.doorA;
      if (d === undefined) return '';
      if (d.dir < 0) return 'closing';
      return d.level > 0 ? 'opening' : 'open';
    }
    return '';
  }, { x: FROM.x, y: FROM.y });
  // At rest the chamber stands open (the ship spawned inside it).
  await expect.poll(fromDoors, { timeout: 10_000 }).toBe('open');

  await expect.poll(() => page.evaluate((p) => (window as unknown as EqxWindow).__eqxSelectAtWorld?.(p.x, p.y) ?? null, SELECT), { timeout: 10_000 }).not.toBeNull();
  await page.getByTestId('left-strip-details').click(); // its section is in the Details panel (strip Details)
  const panel = page.getByTestId('tp-panel');
  await expect(panel).toHaveAttribute('data-charge-pct', '100', { timeout: 30_000 });
  await page.getByTestId('tp-fire').click();

  await expect(page.getByTestId('teleport-warning')).toBeVisible({ timeout: 5_000 });
  // The doors shut on the pilot (real door travel: CLOSING waits for them).
  await expect.poll(fromDoors, { timeout: 5_000 }).toBe('closing');
  await expect.poll(() => padGap(TO), { timeout: 10_000 }).toBeLessThan(ON_PAD);
  // It stays: sample for a second, never back on the `from` pad.
  for (let i = 0; i < 10; i++) {
    expect(await padGap(TO)).toBeLessThan(ON_PAD);
    await page.waitForTimeout(100);
  }
  await ctx.close();
});

/**
 * v4 T4 — tolls. The owner sets a toll on the `from` pad from the inspector; a
 * rider (another pilot, with credits) on that pad is offered it when the pad
 * arms, pays, and their wallet goes down.
 *
 * The answer must land before the swap settles the toll, so this uses the
 * half-speed `teleport-toll-test` room (~7 s from arming to the swap), and the
 * rider renders off the main thread (no `worker=0`): two main-thread renderers
 * on one box starved the rider page and its click took up to 11 s.
 */
test('a rider is offered the owner’s toll and pays it', async ({ browser }) => {
  test.setTimeout(150_000);
  const testId = randomUUID();
  const ownerCtx = await browser.newContext();
  await ownerCtx.addInitScript((pid) => {
    try { localStorage.setItem('eqxPlayerId', pid as string); } catch { /* ignore */ }
  }, OWNER);
  const owner = await ownerCtx.newPage();
  await owner.goto(`${BASE_URL}?room=teleport-toll-test&testId=${testId}&worker=0&spawnX=${OWNER_AT.x}&spawnY=${OWNER_AT.y}`);
  await owner.waitForFunction(
    () => (document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-local-player-id') ?? '') !== '', undefined,
    { timeout: 90_000 },
  );
  await expect.poll(() => owner.evaluate((p) => (window as unknown as EqxWindow).__eqxSelectAtWorld?.(p.x, p.y) ?? null, SELECT), { timeout: 10_000 }).not.toBeNull();
  await owner.getByTestId('left-strip-details').click(); // its section is in the Details panel (strip Details)
  await expect(owner.getByTestId('tp-panel')).toBeVisible({ timeout: 10_000 });
  await owner.getByTestId('tp-toll').selectOption('50');

  const riderCtx = await browser.newContext();
  const rider = await riderCtx.newPage();
  await rider.goto(`${BASE_URL}?room=teleport-toll-test&testId=${testId}&spawnX=${RIDER.x}&spawnY=${RIDER.y}&initialWallet=1000`);
  await rider.waitForFunction(
    () => (document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-local-player-id') ?? '') !== '', undefined,
    { timeout: 90_000 },
  );
  await expect(rider.getByTestId('wallet-chip')).toHaveAttribute('data-wallet', '1000', { timeout: 10_000 });

  await expect(owner.getByTestId('tp-panel')).toHaveAttribute('data-charge-pct', '100', { timeout: 30_000 });
  await owner.getByTestId('tp-fire').click();
  const prompt = rider.getByTestId('toll-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  const credits = Number(await prompt.getAttribute('data-credits'));
  expect(credits).toBeGreaterThan(0);
  await rider.getByTestId('toll-pay').click();
  await expect(rider.getByTestId('wallet-chip')).toHaveAttribute('data-wallet', String(1000 - credits), { timeout: 10_000 });
  await riderCtx.close();
  await ownerCtx.close();
});
