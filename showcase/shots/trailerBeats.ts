import type { Page } from '@playwright/test';
import type { CameraCue } from '../../src/core/contracts/cameraScript.js';
import { RAIL_ARRIVAL, TRAILER_LINE, ENEMY_CRUISER, TRAILER_WRECKS } from '../../src/server/rooms/showcaseTrailerRooms.js';
import type { Shot, ShotContext } from '../types.js';
import { touch, type Finger, type TouchPad } from '../touch.js';
import { AS_PILOT } from './_helpers.js';
import { artSettled } from './capitals.js';

/**
 * Trailer beats 1, 2, 3 and 5 (plan trailer-tracer B6, vision
 * docs/trailer/vision-2026-11-21.md): one take each in the trailer battle room
 * (`showcase-trailer-battle`, src/server/rooms/showcaseTrailerRooms.ts), cut
 * hard together. The game as it is, on a phone held sideways: the thumbstick
 * flies, the Command button lifts out of the cockpit, a held finger draws the
 * selection box. Every on-screen aim comes from the game's own
 * `__eqxWorldToScreen`, never a guessed pixel. Beat 4 (the railgun ship's
 * shots down our line) waits on the enemy-turret fix (task npc-turrets-fleet).
 */

type Pt = { x: number; y: number };
const BATTLESHIP = TRAILER_LINE[TRAILER_LINE.length - 1]!;

const TARGET = {
  room: 'showcase-trailer-battle',
  params: { shipKind: 'fighter', initialHull: 1_000_000, art: 'machined', fx: 'new' },
} as const;

const BASE = {
  section: 'trailer',
  features: [] as string[],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  ...AS_PILOT,
  target: TARGET,
  hud: 'full',
  // A trailer beat: the picture tells it (the caption is for the catalogue).
  captionLayout: 'none',
} as const;

/** Game point → page px (the canvas's own transform). Null before the renderer is up. */
async function at(page: Page, p: Pt): Promise<Pt | null> {
  return page.evaluate(({ x, y }) => {
    const f = (globalThis as { __eqxWorldToScreen?: (x: number, y: number) => { x: number; y: number } }).__eqxWorldToScreen;
    const c = document.querySelector('[data-testid="game-surface"]')?.getBoundingClientRect();
    if (!f) return null;
    const s = f(x, y);
    return { x: s.x + (c?.x ?? 0), y: s.y + (c?.y ?? 0) };
  }, p).catch(() => null);
}

/** Tap a test-id'd button at its centre. */
async function tapId(ctx: ShotContext, f: Finger, id: string): Promise<void> {
  const b = await ctx.page.getByTestId(id).first().boundingBox({ timeout: 4000 });
  if (!b) throw new Error(`${id} is not on screen`);
  await f.tap(b.x + b.width / 2, b.y + b.height / 2);
}

/** The left thumb on the move stick: push toward game direction (dx, dy) (y north), as far as `push` of the stick. */
async function steer(ctx: ShotContext, thumb: Finger, dx: number, dy: number, ms = 350): Promise<void> {
  const { width: w, height: h } = ctx.viewport;
  const len = Math.hypot(dx, dy) || 1, r = h * 0.12;
  const ox = w * 0.18, oy = h * 0.7;
  if (!thumb.isDown) await thumb.down(ox, oy);
  await thumb.dragTo(ox + (dx / len) * r, oy - (dy / len) * r, { ms });
}

/** Two fingers pinch from `from` to `to` px apart about the centre (to < from: zoom out). */
async function pinch(ctx: ShotContext, pad: TouchPad, from: number, to: number, ms = 800): Promise<void> {
  const { width: w, height: h } = ctx.viewport;
  const a = pad.finger(), b = pad.finger();
  await a.down(w / 2 - from / 2, h / 2); await b.down(w / 2 + from / 2, h / 2);
  await Promise.all([a.dragTo(w / 2 - to / 2, h / 2, { ms }), b.dragTo(w / 2 + to / 2, h / 2, { ms })]);
  await a.up(); await b.up();
}

/** One finger drags the Command camera so game point `p` comes to page point (fx·w, fy·h). */
async function panTo(ctx: ShotContext, pad: TouchPad, p: Pt, fx = 0.5, fy = 0.45, ms = 900): Promise<void> {
  const s = await at(ctx.page, p);
  if (!s) return;
  const { width: w, height: h } = ctx.viewport;
  const f = pad.finger();
  // Start the drag from a clear spot nearer the middle (the world moves with the finger).
  const sx = w * 0.5, sy = h * 0.5, tx = w * fx, ty = h * fy;
  await f.down(sx, sy);
  await f.dragTo(sx + (tx - s.x), sy + (ty - s.y), { ms });
  await f.up();
}

/** My own ships (the flown one and the AI-flown ones), game pose. */
async function ownShips(page: Page): Promise<Pt[]> {
  return page.evaluate(() => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { ownerPlayerId?: string; x: number; y: number }> } } }).__eqxClient?.mirror;
    const out: Array<{ x: number; y: number }> = [];
    m?.ships.forEach((e) => { if (e.ownerPlayerId === m.localPlayerId) out.push({ x: e.x, y: e.y }); });
    return out;
  }).catch(() => []);
}

/** My ships within `r` of `c` (the V, not the line). */
async function vShips(page: Page, c: Pt, r: number): Promise<Pt[]> {
  return (await ownShips(page)).filter((s) => Math.hypot(s.x - c.x, s.y - c.y) < r);
}

/** My flown ship's pose (null off it). */
async function myShip(page: Page): Promise<Pt | null> {
  return page.evaluate(() => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { x: number; y: number }> } } }).__eqxClient?.mirror;
    const me = m?.localPlayerId ? m.ships.get(m.localPlayerId) : undefined;
    return me ? { x: me.x, y: me.y } : null;
  }).catch(() => null);
}

/** Wreck parent kinds in the mirror. */
async function wreckKinds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    (globalThis as { __eqxClient?: { mirror: { wrecks: Map<unknown, { parentKind: string }> } } }).__eqxClient?.mirror.wrecks.forEach((w) => out.push(w.parentKind));
    return out;
  }).catch(() => []);
}

/** Poll until `kind` is among the wrecks or `ms` passes; elapsed ms or -1. */
async function waitWreck(ctx: ShotContext, kind: string, ms: number): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await wreckKinds(ctx.page)).includes(kind)) return Date.now() - t0;
    await ctx.sleep(150);
  }
  return -1;
}

/** Wall ms since this take's room was entered (set in `prepare`). */
const entered = new Map<string, number>();

/**
 * Beat 1, cold open: tight on the pilot's fighter, the point of a V of four
 * wingmen, flying north-west into the wreck field and weaving through it.
 */
export const trailerV: Shot = {
  ...BASE,
  id: 'trailer-v',
  title: 'The V',
  caption: 'Tight on your fighter at the point of a V of wingmen, weaving through a field of broken capital hulls.',
  docs: ['fleet-command'],
  durationMs: 16_000,
  async startWhen(ctx) { await artSettled(ctx); },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    try {
      const thumb = pad.finger();
      const me = await myShip(ctx.page);
      // Into the field: straight at its centre, then weave (west, north, west).
      const d = me ? { x: TRAILER_WRECKS.x - me.x, y: TRAILER_WRECKS.y - me.y } : { x: -5, y: 6 };
      await steer(ctx, thumb, d.x, d.y);
      await ctx.sleep(5500);
      await steer(ctx, thumb, -1, 0.5, 500);
      await ctx.sleep(2200);
      await steer(ctx, thumb, -0.3, 1, 500);
      await ctx.sleep(2200);
      await steer(ctx, thumb, -1, 0.6, 500);
      await ctx.sleep(4000);
      await thumb.up();
      ctx.log(`  [trailer-v] V ships near me: ${(await vShips(ctx.page, (await myShip(ctx.page)) ?? TRAILER_WRECKS, 3000)).length}`);
    } finally { await pad.dispose(); }
  },
};

/**
 * Beat 2, the battleship: the V runs south down the battleship's flank, turns
 * 90° away, and the pilot lifts out into Command at the turn: the camera stays,
 * lets the V go and pulls out along the battleship as it broadsides the enemy
 * light cruiser, which breaks up.
 */
export const trailerBroadside: Shot = {
  ...BASE,
  id: 'trailer-broadside',
  title: 'The battleship',
  caption: 'The V runs down a friendly battleship\'s flank and peels away; the view stays and pulls out as the battleship broadsides a light cruiser to pieces.',
  docs: ['fleet-command', 'capital-destruction'],
  durationMs: 34_000,
  async startWhen(ctx) { await artSettled(ctx); },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    try {
      const thumb = pad.finger();
      // Down the battleship's east flank, ~4 km off its centreline.
      const flank = { x: BATTLESHIP.x + 4500, y: BATTLESHIP.y + 1500 };
      const me = await myShip(ctx.page);
      await steer(ctx, thumb, me ? flank.x - me.x : -0.1, me ? flank.y - me.y : -1);
      const t0 = Date.now();
      while (Date.now() - t0 < 16_000) {
        const p = await myShip(ctx.page);
        if (p && p.y < flank.y) break;
        await ctx.sleep(150);
      }
      // The 90° turn, east, away from the hull.
      await steer(ctx, thumb, 1, 0, 300);
      await ctx.sleep(1000);
      const f = pad.finger();
      await tapId(ctx, f, 'spectator-toggle');
      await thumb.up();
      await ctx.sleep(900);
      // Pull out along the battleship toward the light cruiser.
      await pinch(ctx, pad, ctx.viewport.width * 0.5, ctx.viewport.width * 0.2);
      await ctx.sleep(250);
      await panTo(ctx, pad, { x: (BATTLESHIP.x + ENEMY_CRUISER.x) / 2, y: (BATTLESHIP.y + ENEMY_CRUISER.y) / 2 }, 0.5, 0.45, 1600);
      await pinch(ctx, pad, ctx.viewport.width * 0.45, ctx.viewport.width * 0.25);
      const ms = await waitWreck(ctx, 'light-cruiser', 18_000);
      ctx.log(`  [trailer-broadside] ${ms < 0 ? 'the light cruiser did not break inside the take' : `light cruiser broke after ${(ms / 1000).toFixed(1)}s`}`);
      if (ms >= 0) await ctx.sleep(3000);
    } finally { await pad.dispose(); }
  },
};

/**
 * Beat 3, Command: the pilot lifts out of the cockpit, holds a finger and
 * draws a box round the V, taps Move and taps a spot by the battle line; the
 * V forms up and goes.
 */
export const trailerCommand: Shot = {
  ...BASE,
  id: 'trailer-command',
  title: 'Command',
  caption: 'Out of the cockpit: hold, drag a box round your wing, Move, tap, and it flies there in formation.',
  docs: ['fleet-command', 'rts-command'],
  durationMs: 22_000,
  async startWhen(ctx) { await artSettled(ctx); },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    try {
      const f = pad.finger();
      await ctx.sleep(1200);
      await tapId(ctx, f, 'spectator-toggle');
      await ctx.sleep(900);
      await pinch(ctx, pad, ctx.viewport.width * 0.45, ctx.viewport.width * 0.3);
      await ctx.sleep(400);
      // Box the V: hold past the 500 ms hold threshold, then drag.
      const me = (await myShip(ctx.page)) ?? (await ownShips(ctx.page))[0] ?? null;
      const v = me ? await vShips(ctx.page, me, 3000) : [];
      const sp = (await Promise.all(v.map((p) => at(ctx.page, p)))).filter((s): s is Pt => s !== null);
      if (sp.length === 0) { ctx.log('  [trailer-command] no V on screen'); return; }
      const pad0 = 40;
      const x0 = Math.min(...sp.map((s) => s.x)) - pad0, x1 = Math.max(...sp.map((s) => s.x)) + pad0;
      const y0 = Math.min(...sp.map((s) => s.y)) - pad0, y1 = Math.max(...sp.map((s) => s.y)) + pad0;
      const box = pad.finger();
      await box.down(x0, y0);
      await box.hold(650);
      await box.dragTo(x1, y1, { ms: 700 });
      await box.up();
      await ctx.sleep(500);
      const sel = await ctx.page.getByTestId('game-surface').getAttribute('data-fleet-sel-count').catch(() => null);
      ctx.log(`  [trailer-command] boxed ${sp.length} on screen, selected ${sel}`);
      await tapId(ctx, f, 'left-strip-move');
      await ctx.sleep(500);
      // The spot: up by the battle line, north of the battleship.
      const dest = { x: BATTLESHIP.x - 2000, y: BATTLESHIP.y + 6000 };
      let s = await at(ctx.page, dest);
      const { width: w, height: h } = ctx.viewport;
      if (!s || s.x < w * 0.1 || s.x > w * 0.85 || s.y < h * 0.12 || s.y > h * 0.85) {
        // Off screen: point the camera that way first, as a player would.
        await panTo(ctx, pad, { x: ((me?.x ?? dest.x) + dest.x) / 2, y: ((me?.y ?? dest.y) + dest.y) / 2 });
        s = await at(ctx.page, dest);
      }
      if (s) await f.tap(s.x, s.y);
      await ctx.sleep(1500);
      // Keep the wing in frame as it goes.
      for (let i = 0; i < 4; i++) {
        const now = me ? await vShips(ctx.page, dest, 1e9) : [];
        const c = now.length > 0 ? { x: now.reduce((a, p) => a + p.x, 0) / now.length, y: now.reduce((a, p) => a + p.y, 0) / now.length } : dest;
        await panTo(ctx, pad, c, 0.5, 0.45, 1200);
        await ctx.sleep(1800);
      }
    } finally { await pad.dispose(); }
  },
};

/** Zoom (px per game unit at 1920 wide) that fits `span` game units across. */
const fit = (span: number): number => 1920 / span;
const cue = (atMs: number, smoothMs: number, shot: CameraCue['shot']): CameraCue => ({ atMs, smoothMs, shot });

/**
 * Beat 5, out of nowhere: the railgun battleship lands from its warp and the
 * base's five siege guns put their shells into it together; it breaks up,
 * and the camera runs back along the shells' path to the base that fired.
 * In Command (the camera script plays only off the pilot's seat).
 */
export const trailerSiege: Shot = {
  ...BASE,
  id: 'trailer-siege',
  title: 'Out of nowhere',
  caption: 'The railgun battleship is barely out of its warp when five 80 cm siege shells land at once; the view runs back along their path to the base.',
  docs: ['coastal-defences', 'capital-destruction', 'cinematic-camera'],
  durationMs: 26_000,
  async prepare(ctx) {
    entered.set(ctx.testId, Date.now());
    await artSettled(ctx);
    const pad = await touch(ctx.page, ctx.log);
    try { await tapId(ctx, pad.finger(), 'spectator-toggle'); } finally { await pad.dispose(); }
    await ctx.sleep(600);
  },
  async startWhen(ctx) {
    // The rail ship warps at 25 s of room time; the room starts as the take
    // enters. Start ~4 s before it lands, framed on the arrival.
    const k = ctx.viewport.width / 1920;
    await ctx.cinema.play([cue(0, 0, { kind: 'hold', x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, zoom: fit(16_000) * k })]);
    const since = Date.now() - (entered.get(ctx.testId) ?? Date.now());
    await ctx.sleep(Math.max(0, 21_000 - since));
  },
  async run(ctx) {
    const k = ctx.viewport.width / 1920;
    const ms = await waitWreck(ctx, 'battleship-rail', 16_000);
    ctx.log(`  [trailer-siege] ${ms < 0 ? 'the rail ship did not break inside the take' : `rail ship broke ${(ms / 1000).toFixed(1)}s into the take`}`);
    await ctx.sleep(1500);
    // Back along the shells' path to the battery, a little wider on the way.
    const mid = { x: RAIL_ARRIVAL.x / 2, y: RAIL_ARRIVAL.y / 2 };
    await ctx.cinema.play([cue(0, 0, { kind: 'path', keys: [
      { t: 0, x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, zoom: fit(16_000) * k },
      { t: 2200, x: mid.x, y: mid.y, zoom: fit(22_000) * k },
      { t: 4500, x: 0, y: -1500, zoom: fit(14_000) * k },
    ] })]);
    await ctx.sleep(6500);
  },
};

export const trailerBeats: readonly Shot[] = [trailerV, trailerBroadside, trailerCommand, trailerSiege];
