/**
 * RTS Part A S1 — a remote pilot holding thrust and a turn is forward-
 * predicted on every snapshot by another player's client.
 *
 * Bug: the server left a ship's input bits out of the snapshot whenever they
 * had not changed since the last send to that viewer, and the client dropped
 * its copy when the bits were absent. So the observer predicted the held keys
 * for one snapshot, then let the ship coast: every 50 ms the server pose
 * landed well ahead of the coasting body and the drawn ship was pulled
 * forward (a correction on every snapshot of a turning, thrusting ship).
 *
 * Now held bits ride every snapshot (absent = idle), so the observer's body
 * follows the held keys and each snapshot's reset correction stays small.
 *
 * Measured on the observer: `remoteCorrTotalUnits / remoteCorrSamples`
 * (pred stats, print-only) over the window the pilot holds W + A. We wait on
 * the sample count (game state), never a paced sleep.
 *
 * Only a window with no stalled frame on either page counts: on a slow CI
 * runner the freshly loaded pages (software WebGL) stall for 100–300 ms
 * frames, the clients fall behind the server, and corrections of 0.07–1.7 u
 * show up with the fix in place (same commit passing at 0.000 on a re-run).
 */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { launchTestClient, getLocalPlayerId, getShipPositions } from './helpers/gameScenario';

interface RemoteCorr { total: number; samples: number }

/** Mean per-snapshot reset correction allowed while the keys are held.
 *  Measured 2026-11-14 (laptop, local lane, fighter, W + A): 0.000 u with the
 *  fix; 0.187 u with the old dedupe (bits dropped once unchanged). */
const MAX_MEAN_CORRECTION_U = 0.06;

async function remoteCorr(page: Page): Promise<RemoteCorr> {
  return page.evaluate(() => {
    const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-pred-stats') ?? '{}';
    const s = JSON.parse(raw) as { remoteCorrTotalUnits?: number; remoteCorrSamples?: number };
    return { total: s.remoteCorrTotalUnits ?? 0, samples: s.remoteCorrSamples ?? 0 };
  });
}

/** A frame this long is a main-thread stall (the client's own `raf_gap`
 *  bound). A stalled client steps at most MAX_CATCH_UP_TICKS a frame, so the
 *  pilot's inputs and the observer's prediction fall behind the server and
 *  every snapshot then corrects: that measures the runner, not prediction. */
const STALL_FRAME_MS = 100;
/** Measurement windows tried before giving up on a stall-free one. */
const MAX_WINDOWS = 5;

interface FrameProbe { last: number; max: number; moved: number }
type ProbeWindow = Window & { __heldThrustProbe?: FrameProbe };

/** Test-side rAF probe: the longest frame since the last reset and (observer
 *  only) the farthest the tracked ship has been drawn from its start. The
 *  ship circles under W + A, so the start-to-end chord is phase-dependent;
 *  the farthest point is not. */
async function installFrameProbe(page: Page, track: { id: string; x: number; y: number } | null): Promise<void> {
  await page.evaluate((t) => {
    const probe: FrameProbe = { last: performance.now(), max: 0, moved: 0 };
    (window as ProbeWindow).__heldThrustProbe = probe;
    const tick = (now: number): void => {
      probe.max = Math.max(probe.max, now - probe.last);
      probe.last = now;
      if (t) {
        const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-ship-positions') ?? '{}';
        const p = (JSON.parse(raw) as Record<string, { x: number; y: number }>)[t.id];
        if (p) probe.moved = Math.max(probe.moved, Math.hypot(p.x - t.x, p.y - t.y));
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, track);
}

async function resetFrameProbe(page: Page): Promise<void> {
  await page.evaluate(() => { (window as ProbeWindow).__heldThrustProbe!.max = 0; });
}

async function maxFrameMs(page: Page): Promise<number> {
  return page.evaluate(() => (window as ProbeWindow).__heldThrustProbe!.max);
}

async function maxMoved(page: Page): Promise<number> {
  return page.evaluate(() => (window as ProbeWindow).__heldThrustProbe!.moved);
}

async function waitForRemoteSamples(page: Page, n: number, timeout: number): Promise<void> {
  await page.waitForFunction(
    (min) => {
      const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-pred-stats') ?? '{}';
      return ((JSON.parse(raw) as { remoteCorrSamples?: number }).remoteCorrSamples ?? 0) >= (min as number);
    }, n, { timeout },
  );
}

test('an observer forward-predicts a remote pilot holding thrust + turn on every snapshot', async ({ browser }) => {
  test.setTimeout(60_000);
  const testId = randomUUID();
  const pilot = await launchTestClient(browser, { spawnX: 0, spawnY: 0, initialAngle: 0, shipKind: 'fighter', testId });
  const observer = await launchTestClient(browser, { spawnX: 400, spawnY: 0, shipKind: 'fighter', testId });
  try {
    const pilotId = await getLocalPlayerId(pilot.page);
    expect(pilotId).not.toBe('');
    // The observer must see the pilot before we measure.
    await observer.page.waitForFunction(
      (id) => {
        const raw = document.querySelector('[data-testid="game-surface"]')?.getAttribute('data-ship-positions') ?? '{}';
        return (JSON.parse(raw) as Record<string, unknown>)[id as string] !== undefined;
      }, pilotId, { timeout: 15_000 },
    );
    const start = (await getShipPositions(observer.page))[pilotId]!;
    await installFrameProbe(pilot.page, null);
    await installFrameProbe(observer.page, { id: pilotId, x: start.x, y: start.y });

    await pilot.page.keyboard.down('w');
    await pilot.page.keyboard.down('a');
    // Let the turn settle in (first snapshots carry the press itself).
    const warm = await remoteCorr(observer.page);
    await waitForRemoteSamples(observer.page, warm.samples + 10, 15_000);

    // Measure 40-snapshot windows until one has no stalled frame on either
    // page: a window with a stall measures the runner, not the prediction.
    let mean = NaN;
    let samples = 0;
    let lastStallMs = 0;
    for (let w = 0; w < MAX_WINDOWS && Number.isNaN(mean); w++) {
      await resetFrameProbe(pilot.page);
      await resetFrameProbe(observer.page);
      const before = await remoteCorr(observer.page);
      await waitForRemoteSamples(observer.page, before.samples + 40, 20_000);
      const after = await remoteCorr(observer.page);
      lastStallMs = Math.max(await maxFrameMs(pilot.page), await maxFrameMs(observer.page));
      const windowMean = (after.total - before.total) / (after.samples - before.samples);
      console.log(`window ${w}: mean ${windowMean.toFixed(3)} u over ${after.samples - before.samples} snapshots; longest frame ${lastStallMs.toFixed(0)} ms`);
      if (lastStallMs < STALL_FRAME_MS) { mean = windowMean; samples = after.samples - before.samples; }
    }
    await pilot.page.keyboard.up('a');
    await pilot.page.keyboard.up('w');

    const moved = await maxMoved(observer.page);
    console.log(`remote reset correction while held: mean ${mean.toFixed(3)} u over ${samples} snapshots; pilot moved up to ${moved.toFixed(0)} u on the observer`);
    expect(moved, 'the pilot never moved on the observer').toBeGreaterThan(50);
    expect(mean, `no stall-free window in ${MAX_WINDOWS} (longest frame ${lastStallMs.toFixed(0)} ms): the runner, not the prediction`).not.toBeNaN();
    expect(mean, 'the observer stopped forward-predicting the held keys (corrections every snapshot)').toBeLessThan(MAX_MEAN_CORRECTION_U);
  } finally {
    await pilot.ctx.close();
    await observer.ctx.close();
  }
});
