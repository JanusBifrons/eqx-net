/**
 * Fence hits show in the game (bug, user report 2026-11-04: "the fence thing,
 * that's a bug" — shots into a shield fence vanished with no impact).
 *
 * Repro: `gate-test` room, a fenced deck base. A gate's gap is a solid door,
 * not a shield, so the ship aims at a FENCE WALL: the one from the locked
 * gate's nearest pylon to that pylon's next pylon round the ring. It spawns
 * 400 u outside the wall's middle, nose in; AUTO locks the nearest structure
 * on the nose inside the base and the bolts cross the wall. Not nearer: a
 * point touching a footprint is nudged clear, off the fixed guns' 0.2 rad
 * fire tolerance (0/6 on 2026-11-09).
 * Holding fire sends bolts into it. With the new effects the fence must play
 * ripples (`__eqxArtStats().fxFenceHits`). `?worker=0` so the hook reads the
 * live renderer; a cold join plus the first-visit bake is the only wait.
 */
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { waitForInPlay } from './helpers/gameScenario';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { GATE_TEST, GATE_TEST_PREBUILT } from '../../src/server/rooms/gateTestLayout';
import { prebuiltPoses } from '../../src/server/rooms/prebuiltPoses';

const BASE_URL = process.env['PLAYWRIGHT_BASE_URL'] ?? DEFAULT_BASE_URL;
test.describe.configure({ timeout: 90_000 });
const SPAWN = fenceApproach(400);

/** `gap` u outside the fence wall beside the locked gate, facing in. */
function fenceApproach(gap: number): { x: number; y: number; angle: number } {
  const pylons = prebuiltPoses(GATE_TEST_PREBUILT).filter((p) => p.kind === 'shield_pylon');
  const g = GATE_TEST.lockedGate;
  const nearest = (x: number, y: number, skip: (p: { x: number; y: number }) => boolean) =>
    pylons.filter((p) => !skip(p)).sort((p, q) => Math.hypot(p.x - x, p.y - y) - Math.hypot(q.x - x, q.y - y))[0]!;
  const a = nearest(g.x, g.y, () => false);
  // The next pylon round the ring: the one nearest `a` on the far side from the gate.
  const b = nearest(a.x, a.y, (p) => p === a || (p.x - a.x) * (g.x - a.x) + (p.y - a.y) * (g.y - a.y) > 0);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  // The wall's normal, pointing out of the base (away from the Capital at 0,0).
  let nx = -(b.y - a.y) / l, ny = (b.x - a.x) / l;
  if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
  return { x: mx + nx * gap, y: my + ny * gap, angle: Math.atan2(nx, -ny) };
}

test('bolts fired into a closed fence ripple on it', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const params = new URLSearchParams({
    room: 'gate-test', spawnX: String(SPAWN.x), spawnY: String(SPAWN.y), initialAngle: String(SPAWN.angle), shipKind: 'fighter', testId: randomUUID(),
    worker: '0', art: 'machined', fx: 'new', zoom: '1',
    // Lock-to-fire (2026-11-09): anyTarget lets the AUTO group pick the
    // (non-hostile, not-ours) structure ahead; instantLock locks it at once.
    instantLock: '1',
    anyTarget: '1',
  });
  await page.goto(`${BASE_URL}?${params}`);
  type S = { fxFences?: number; fxFenceHits?: number };
  await page.waitForFunction(() => ((window as unknown as { __eqxArtStats?: () => S }).__eqxArtStats?.().fxFences ?? 0) > 0,
    undefined, { timeout: 60_000 });
  // The fighter's group starts in AUTO and locks the structure ahead (instantLock +
  // anyTarget), so it fires on its own once the curtain lifts: no input. (The
  // old click + 12 Space presses cost ~45 s on the main-thread renderer in
  // headless Chrome, ~2.8 s per press, and pushed the run past 90 s.)
  await waitForInPlay(page);
  await page.waitForFunction(() => ((window as unknown as { __eqxArtStats?: () => S }).__eqxArtStats?.().fxFenceHits ?? 0) > 0,
    undefined, { timeout: 20_000 });
  expect(await page.evaluate(() => (window as unknown as { __eqxArtStats: () => S }).__eqxArtStats().fxFenceHits)).toBeGreaterThan(0);
  await ctx.close();
});
