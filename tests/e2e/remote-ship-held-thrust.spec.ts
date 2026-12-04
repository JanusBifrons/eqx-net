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
 * Only on-time snapshots count. After each snapshot the observer forward-
 * predicts the held keys for a capped number of ticks
 * (`remoteForwardTickCap`, about 5 live ticks past the replay), then lets the
 * ship coast. So a snapshot arriving more than ~80 ms after the last one, or
 * after an observer frame long enough to hit MAX_CATCH_UP_TICKS, corrects by
 * design. On a starved CI runner (server tick 44–56 Hz, snapshot jitter
 * 200–500 ms) those late snapshots alone pushed the mean to 0.14–1.7 u.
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

/** A snapshot is on time when it lands within this long of the previous one
 *  (nominal 50 ms; the held keys are forward-predicted ~5 ticks ≈ 83 ms). */
const ON_TIME_SNAPSHOT_GAP_MS = 80;
/** ...and no observer frame since the previous one ran past the client's
 *  catch-up cap (MAX_CATCH_UP_TICKS = 4 ticks ≈ 67 ms). */
const MAX_FRAME_BETWEEN_SNAPSHOTS_MS = 70;
/** On-time snapshots the mean is taken over. */
const MEASURED_SNAPSHOTS = 40;

interface SnapshotProbe {
  armed: boolean;
  lastFrame: number;
  frameMaxSinceSnap: number;
  lastSnaps: number;
  lastSamples: number;
  lastTotal: number;
  lastRecvAt: number;
  cleanTotal: number;
  cleanCount: number;
  cleanSamples: number;
  skipped: number;
  moved: number;
}
type ProbeWindow = Window & {
  __heldThrustProbe?: SnapshotProbe;
  __eqxClient?: { stats: {
    snapshotCount?: number; remoteCorrSamples?: number; remoteCorrTotalUnits?: number; lastSnapshotRecvAtMs?: number;
  } };
};

/** Test-side rAF probe on the observer. Each frame it reads the live pred
 *  stats (`__eqxClient.stats`); when one new remote correction sample has
 *  landed it adds that snapshot's correction to the clean sum if the
 *  snapshot was on time (see above), else counts it as skipped. It also keeps the farthest the tracked ship has been
 *  drawn from its start: the ship circles under W + A, so the start-to-end
 *  chord is phase-dependent; the farthest point is not. */
async function installSnapshotProbe(page: Page, track: { id: string; x: number; y: number }): Promise<void> {
  await page.evaluate(({ t, gapMs, frameMs }) => {
    const probe: SnapshotProbe = {
      armed: false, lastFrame: performance.now(), frameMaxSinceSnap: 0, lastSnaps: -1, lastSamples: 0, lastTotal: 0,
      lastRecvAt: -1, cleanTotal: 0, cleanCount: 0, cleanSamples: 0, skipped: 0, moved: 0,
    };
    (window as ProbeWindow).__heldThrustProbe = probe;
    const tick = (now: number): void => {
      probe.frameMaxSinceSnap = Math.max(probe.frameMaxSinceSnap, now - probe.lastFrame);
      probe.lastFrame = now;
      const surface = document.querySelector('[data-testid="game-surface"]');
      // The live stats object (dev build): the DOM attribute is written only
      // every 5th frame, too coarse to see one snapshot at a time.
      const s = (window as ProbeWindow).__eqxClient?.stats ?? {};
      const snaps = s.snapshotCount ?? 0;
      if (snaps !== probe.lastSnaps) {
        const samples = s.remoteCorrSamples ?? 0;
        const total = s.remoteCorrTotalUnits ?? 0;
        const recvAt = s.lastSnapshotRecvAtMs ?? -1;
        if (probe.armed && probe.lastSnaps >= 0) {
          const onTime = snaps - probe.lastSnaps === 1 && samples > probe.lastSamples && probe.lastRecvAt >= 0
            && recvAt - probe.lastRecvAt <= gapMs && probe.frameMaxSinceSnap <= frameMs;
          if (onTime) { probe.cleanTotal += total - probe.lastTotal; probe.cleanSamples += samples - probe.lastSamples; probe.cleanCount++; } else probe.skipped++;
        }
        probe.lastSnaps = snaps;
        probe.lastSamples = samples;
        probe.lastTotal = total;
        probe.lastRecvAt = recvAt;
        probe.frameMaxSinceSnap = 0;
      }
      const p = (JSON.parse(surface?.getAttribute('data-ship-positions') ?? '{}') as Record<string, { x: number; y: number }>)[t.id];
      if (p) probe.moved = Math.max(probe.moved, Math.hypot(p.x - t.x, p.y - t.y));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { t: track, gapMs: ON_TIME_SNAPSHOT_GAP_MS, frameMs: MAX_FRAME_BETWEEN_SNAPSHOTS_MS });
}

async function readProbe(page: Page): Promise<SnapshotProbe> {
  return page.evaluate(() => ({ ...(window as ProbeWindow).__heldThrustProbe! }));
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
    await installSnapshotProbe(observer.page, { id: pilotId, x: start.x, y: start.y });
    expect(await observer.page.evaluate(() => (window as ProbeWindow).__eqxClient !== undefined), 'dev build exposes __eqxClient').toBe(true);

    await pilot.page.keyboard.down('w');
    await pilot.page.keyboard.down('a');
    // Let the turn settle in (first snapshots carry the press itself).
    const warm = await remoteCorr(observer.page);
    await waitForRemoteSamples(observer.page, warm.samples + 10, 15_000);

    await observer.page.evaluate(() => { (window as ProbeWindow).__heldThrustProbe!.armed = true; });
    await observer.page.waitForFunction(
      (n) => ((window as ProbeWindow).__heldThrustProbe?.cleanCount ?? 0) >= (n as number),
      MEASURED_SNAPSHOTS, { timeout: 30_000 },
    );
    const probe = await readProbe(observer.page);
    await pilot.page.keyboard.up('a');
    await pilot.page.keyboard.up('w');

    const mean = probe.cleanTotal / probe.cleanSamples;
    console.log(`remote reset correction while held: mean ${mean.toFixed(3)} u over ${probe.cleanCount} on-time snapshots (${probe.skipped} late skipped); pilot moved up to ${probe.moved.toFixed(0)} u on the observer`);
    expect(probe.moved, 'the pilot never moved on the observer').toBeGreaterThan(50);
    expect(mean, 'the observer stopped forward-predicting the held keys (corrections every snapshot)').toBeLessThan(MAX_MEAN_CORRECTION_U);
  } finally {
    await pilot.ctx.close();
    await observer.ctx.close();
  }
});
