/**
 * Capital destruction S2b — a dead capital's wreck reaches a real browser and
 * is drawn. The `wreck-test` room (capital wrecks on) holds a peaceful
 * battleship; `test_kill_capitals` kills it, the server breaks it into wreck
 * bodies, their poses ride the binary swarm wire (v5, kind 4) and the wreck's
 * `wrecks[]` descriptor rides the snapshot. The client must rebuild every piece
 * (the same deterministic geometry) and draw one sprite per piece.
 */
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { DEFAULT_BASE_URL } from './helpers/ports';
import { MAIN_THREAD_RENDER_CONTEXT } from './helpers/softwareGl';

// Main-thread renderer (?worker=0) on CI software GL: render a quarter of the
// pixels so frames, draw stats and the client fire loop keep pace (softwareGl.ts).
test.use(MAIN_THREAD_RENDER_CONTEXT);

const BASE_URL = process.env['BASE_URL'] ?? DEFAULT_BASE_URL;

interface WreckView { pieces: number; wrecks: number; drawn: number }

test('a killed capital breaks into wreck pieces the client draws', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`${BASE_URL}?room=wreck-test&testId=${randomUUID()}&worker=0&shipKind=fighter&initialHull=1000000&zoom=0.12`);
  // The battleship is in the swarm mirror (drone, kind 1).
  await page.waitForFunction(() => {
    const c = (globalThis as unknown as { __eqxClient?: { mirror: { swarm?: Map<number, { kind: number; shipKind?: string }> } } }).__eqxClient;
    for (const e of c?.mirror.swarm?.values() ?? []) if (e.kind === 1 && e.shipKind === 'battleship') return true;
    return false;
  }, undefined, { timeout: 45_000 });

  await page.evaluate(() => {
    const g = globalThis as unknown as { __eqxClient?: { getRoom?: () => { send: (ch: string, m: unknown) => void } | null } };
    g.__eqxClient?.getRoom?.()?.send('test_kill_capitals', { type: 'test_kill_capitals' });
  });

  const read = (): Promise<WreckView> => page.evaluate(() => {
    const g = globalThis as unknown as {
      __eqxClient?: { mirror: { swarm?: Map<number, { kind: number }>; wrecks?: Map<number, unknown> } };
      __eqxArtStats?: () => { wreckPieces: number };
    };
    let pieces = 0;
    for (const e of g.__eqxClient?.mirror.swarm?.values() ?? []) if (e.kind === 4) pieces++;
    return { pieces, wrecks: g.__eqxClient?.mirror.wrecks?.size ?? 0, drawn: g.__eqxArtStats?.().wreckPieces ?? -1 };
  });
  await page.waitForFunction(() => {
    const g = globalThis as unknown as {
      __eqxClient?: { mirror: { swarm?: Map<number, { kind: number }> } };
      __eqxArtStats?: () => { wreckPieces: number };
    };
    let pieces = 0;
    for (const e of g.__eqxClient?.mirror.swarm?.values() ?? []) if (e.kind === 4) pieces++;
    return pieces >= 2 && (g.__eqxArtStats?.().wreckPieces ?? 0) === pieces;
  }, undefined, { timeout: 15_000 }).catch(() => {});
  const v = await read();
  expect(v.wrecks, JSON.stringify(v)).toBe(1);
  expect(v.pieces, JSON.stringify(v)).toBeGreaterThanOrEqual(2);
  expect(v.drawn, 'one sprite per wreck piece').toBe(v.pieces);
  // The battleship itself is gone from the mirror.
  const shipLeft = await page.evaluate(() => {
    const c = (globalThis as unknown as { __eqxClient?: { mirror: { swarm?: Map<number, { kind: number; shipKind?: string }> } } }).__eqxClient;
    for (const e of c?.mirror.swarm?.values() ?? []) if (e.kind === 1 && e.shipKind === 'battleship') return true;
    return false;
  });
  expect(shipLeft).toBe(false);
  if (process.env['EQX_WRECK_SHOT']) await page.screenshot({ path: process.env['EQX_WRECK_SHOT'] });
});

/**
 * Capital destruction S3 — with the Machined look on, every piece draws the
 * dead battleship's OWN baked art (no re-bake), its cut edges glow molten
 * right after the break-up, and the break-up burst plays once.
 * `EQX_WRECK_SHOT_DIR` saves `hot.png` (~0.5 s after death) and `cool.png`
 * (~6 s) for review.
 */
test('wreck pieces wear the dead ship\'s art and their cut edges glow (S3)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE_URL}?room=wreck-test&testId=${randomUUID()}&worker=0&shipKind=fighter&initialHull=1000000&zoom=0.12&art=machined&fx=new&spawnX=1800&spawnY=2500`);
  type Stats = { machinedSprites: number; wreckPieces: number; wreckTextured: number; wreckGlowing: number; wreckBreaks: number; wreckEngines: number };
  // The battleship (and our ship) draw Machined: the parent art is baked.
  await page.waitForFunction(() => {
    const s = (globalThis as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.();
    return (s?.machinedSprites ?? 0) >= 2;
  }, undefined, { timeout: 90_000 });

  await page.evaluate(() => {
    const g = globalThis as unknown as { __eqxClient?: { getRoom?: () => { send: (ch: string, m: unknown) => void } | null } };
    g.__eqxClient?.getRoom?.()?.send('test_kill_capitals', { type: 'test_kill_capitals' });
  });
  await page.waitForFunction(() => {
    const s = (globalThis as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.();
    return (s?.wreckPieces ?? 0) >= 2;
  }, undefined, { timeout: 15_000 });
  const t0 = Date.now();
  const stats = (): Promise<Stats> => page.evaluate(() => (globalThis as unknown as { __eqxArtStats: () => Stats }).__eqxArtStats());
  const hot = await stats();
  expect(hot.wreckTextured, JSON.stringify(hot)).toBe(hot.wreckPieces);
  expect(hot.wreckGlowing, JSON.stringify(hot)).toBeGreaterThan(0);
  expect(hot.wreckBreaks, JSON.stringify(hot)).toBe(1);
  // A wreck has no engines. Each piece wears the dead ship's art handle, which
  // carries the battleship's four nozzles; the engine pass used to draw a
  // four-flame exhaust with ribbons at every drifting piece (orange four-line
  // streaks around the stern, multiplying as pieces spread). Watch 30 frames.
  const maxWreckEngines = await page.evaluate(() => new Promise<number>((resolve) => {
    let n = 0, max = 0;
    const step = (): void => {
      max = Math.max(max, (globalThis as unknown as { __eqxArtStats: () => Stats }).__eqxArtStats().wreckEngines);
      if (++n >= 30) resolve(max); else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }));
  expect(maxWreckEngines, 'wreck pieces draw no engine exhaust').toBe(0);
  const dir = process.env['EQX_WRECK_SHOT_DIR'];
  if (dir) {
    await page.waitForTimeout(Math.max(0, 500 - (Date.now() - t0)));
    await page.screenshot({ path: `${dir}/hot.png` });
    await page.waitForTimeout(Math.max(0, 6000 - (Date.now() - t0)));
    await page.screenshot({ path: `${dir}/cool.png` });
    const cool = await stats();
    expect(cool.wreckTextured, JSON.stringify(cool)).toBe(cool.wreckPieces);
  }
});

/**
 * Money-shot review (2026-11-12): in the filmed take (the player's look,
 * `shiplight=high` = GPU-lit art) the lit hull turned into flat dark-grey
 * pieces with faint turret circles at the switch. The pieces reused the
 * parent's art, but GPU-lit art is a data page of UNLIT maps (albedo,
 * normals, emission) that only the lit shader turns into a lit hull; the
 * pieces drew the raw albedo slice through Pixi's default shader (no sun, no
 * normals) and then multiplied it by a dark burnt tint. The S3 case above runs
 * the baked look (automation's default), so it never saw this. Here every
 * piece must go through the lit shader.
 */
test('GPU-lit look: every wreck piece draws the dead ship\'s art through the lit shader', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${BASE_URL}?room=wreck-test&testId=${randomUUID()}&worker=0&shipKind=fighter&initialHull=1000000&zoom=0.12&art=machined&fx=new&shiplight=high&spawnX=1800&spawnY=2500`);
  type Stats = { machinedSprites: number; wreckPieces: number; wreckTextured: number; wreckLit: number; wreckRawMaps: number; wreckBlasts: number; hullBlastsReplaced: number; litMeshes: number };
  await page.waitForFunction(() => {
    const s = (globalThis as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.();
    return (s?.machinedSprites ?? 0) >= 2;
  }, undefined, { timeout: 90_000 });
  const pre = await page.evaluate(() => (globalThis as unknown as { __eqxArtStats: () => Stats }).__eqxArtStats());
  expect(pre.litMeshes, `GPU lighting is on and the live hulls are lit meshes: ${JSON.stringify(pre)}`).toBeGreaterThan(0);
  const dir = process.env['EQX_WRECK_SHOT_DIR'];
  if (dir) await page.screenshot({ path: `${dir}/lit-before.png` });
  // Death = the kill command (the server kills on receipt).
  const t0 = Date.now();
  await page.evaluate(() => {
    const g = globalThis as unknown as { __eqxClient?: { getRoom?: () => { send: (ch: string, m: unknown) => void } | null } };
    g.__eqxClient?.getRoom?.()?.send('test_kill_capitals', { type: 'test_kill_capitals' });
  });
  await page.waitForFunction(() => {
    const s = (globalThis as unknown as { __eqxArtStats?: () => Stats }).__eqxArtStats?.();
    return (s?.wreckPieces ?? 0) >= 2;
  }, undefined, { timeout: 15_000 });
  console.log(`[wreck] pieces drawn ${Date.now() - t0} ms after the kill`);
  // On screen, death is the frame the hull turns into pieces.
  const tDeath = Date.now();
  const s = await page.evaluate(() => (globalThis as unknown as { __eqxArtStats: () => Stats }).__eqxArtStats());
  console.log(`[wreck] ${s.wreckPieces} pieces`);
  if (dir) {
    // Review frames at death + 0.3 s, + 2 s and + 5 s (death: the switch to pieces).
    for (const [name, at] of [['lit-0.3s', 300], ['lit-2s', 2000], ['lit-5s', 5000]] as const) {
      await page.waitForTimeout(Math.max(0, at - (Date.now() - tDeath)));
      await page.screenshot({ path: `${dir}/${name}.png` });
    }
  }
  expect(s.wreckTextured, JSON.stringify(s)).toBe(s.wreckPieces);
  expect(s.wreckRawMaps, `pieces drawing raw lit maps (flat grey): ${JSON.stringify(s)}`).toBe(0);
  expect(s.wreckLit, JSON.stringify(s)).toBe(s.wreckPieces);
  // The break-up explosion: fireballs at the kill point (FxExplosions).
  expect(s.wreckBlasts, JSON.stringify(s)).toBeGreaterThanOrEqual(2);
  // ...instead of the hull-sized death blast over the whole hull (#493).
  expect(s.hullBlastsReplaced, JSON.stringify(s)).toBe(1);
});

/**
 * Salvage stream PR 5 — a worn-out wreck piece re-splits and the client draws
 * its children. The pilot flies a lance battlecruiser (heavy-beam main
 * battery; `wreck-test` allows capital pilots) off the battleship's beam;
 * `test_kill_capitals` breaks the battleship; the pilot locks the BIGGEST
 * piece with every group (a neutral terrain lock) and keeps that lock until the
 * piece is gone, and the AUTO groups' turrets fire on it. Ordinary guns wear a
 * wreck at 0.1 of their damage, so the beams wear its hidden integrity down;
 * the piece splits into a CHILD wreck whose descriptor names it, and every
 * piece on the wire is drawn.
 *
 * Why the biggest piece, held: the fracture seed is the kill tick's, so the
 * break-up differs every run. Re-locking "the nearest piece" every 0.5 s made
 * the worked piece a dice roll (a sliver may wear out to salvage, never a child
 * wreck; a big one takes ~12 s) and let the main group (lock capacity 3) pile
 * up locks on several pieces and split its fire. The biggest piece always
 * re-splits and bounds the wear.
 */
// The re-split budget, in game seconds (capital-destruction.md §S4 "Re-split"):
// the main battery trains a quarter turn onto the beam at 0.087 rad/s (~18 s)
// and then wears the biggest battleship piece (<= ~47 % of the hull, I_max
// ~3,300) at ~280/s (~12 s): ~30 s. The old 40 x 0.5 s loop (~20 s) only
// passed when the dice gave a small nearest piece. 1.5x for a loaded runner.
const RESPLIT_BUDGET_MS = 45_000;
// (probe: does this spec pass on main?)
test('beams wear a wreck piece until it re-splits; the children are drawn', async ({ page }) => {
  // Setup (<= 45 s join + <= 15 s break-up) + the re-split budget + the draw wait.
  test.setTimeout(150_000);
  await page.goto(`${BASE_URL}?room=wreck-test&testId=${randomUUID()}&worker=0&shipKind=battlecruiser-lance&initialHull=1000000&instantLock=1&zoom=0.05&spawnX=5500&spawnY=2500`);
  type G = {
    __eqxClient?: {
      getRoom?: () => { send: (ch: string, m: unknown) => void } | null;
      lockSelected?: () => boolean;
      mirror: {
        localPlayerId: string | null;
        ships: Map<string, { x: number; y: number }>;
        swarm?: Map<number, { kind: number; shipKind?: string; x: number; y: number; radius: number }>;
        wrecks?: Map<number, { parentWreck?: number }>;
      };
    };
    __eqxStore?: { getState(): { fcGroups: ReadonlyArray<{ id: string }>; setSelection(ids: readonly string[], id: string | null, kind: string | null): void; setActiveGroupId(id: string): void } };
    __eqxArtStats?: () => { wreckPieces: number };
  };
  await page.waitForFunction(() => {
    const c = (globalThis as unknown as G).__eqxClient;
    for (const e of c?.mirror.swarm?.values() ?? []) if (e.kind === 1 && e.shipKind === 'battleship') return true;
    return false;
  }, undefined, { timeout: 45_000 });
  await page.evaluate(() => {
    (globalThis as unknown as G).__eqxClient?.getRoom?.()?.send('test_kill_capitals', { type: 'test_kill_capitals' });
  });
  await page.waitForFunction(() => {
    let n = 0;
    for (const e of (globalThis as unknown as G).__eqxClient?.mirror.swarm?.values() ?? []) if (e.kind === 4) n++;
    return n >= 2;
  }, undefined, { timeout: 15_000 });

  // Work one piece: while the worked piece is on the wire leave its lock alone;
  // when it is gone (or none yet), lock the biggest piece with every group.
  const workPiece = (cur: number | null) => page.evaluate((worked) => {
    const g = globalThis as unknown as G;
    const m = g.__eqxClient?.mirror;
    const st = g.__eqxStore?.getState();
    if (!m || !st) return worked;
    if (worked !== null && m.swarm?.get(worked)?.kind === 4) return worked;
    let best: number | null = null, bestR = -1;
    for (const [eid, e] of m.swarm ?? []) {
      if (e.kind === 4 && e.radius > bestR) { bestR = e.radius; best = eid; }
    }
    if (best === null) return null;
    for (const grp of st.fcGroups) {
      st.setActiveGroupId(grp.id);
      st.setSelection([], `swarm-${best}`, 'wreck');
      g.__eqxClient?.lockSelected?.();
    }
    return best;
  }, cur);
  const childWrecks = () => page.evaluate(() => {
    let n = 0;
    for (const w of (globalThis as unknown as G).__eqxClient?.mirror.wrecks?.values() ?? []) if (w.parentWreck !== undefined) n++;
    return n;
  });
  let worked: number | null = null;
  const deadline = Date.now() + RESPLIT_BUDGET_MS;
  while (Date.now() < deadline && (await childWrecks()) === 0) {
    worked = await workPiece(worked);
    await page.waitForTimeout(500);
  }
  expect(await childWrecks(), 'a worn-out piece re-split into a child wreck').toBeGreaterThanOrEqual(1);
  // Every piece on the wire, the child wreck's included, is drawn.
  await page.waitForFunction(() => {
    const g = globalThis as unknown as G;
    let pieces = 0;
    for (const e of g.__eqxClient?.mirror.swarm?.values() ?? []) if (e.kind === 4) pieces++;
    return pieces >= 2 && (g.__eqxArtStats?.().wreckPieces ?? 0) === pieces;
  }, undefined, { timeout: 15_000 });
  if (process.env['EQX_WRECK_SHOT']) await page.screenshot({ path: process.env['EQX_WRECK_SHOT'].replace(/.png$/, '-resplit.png') });
});
