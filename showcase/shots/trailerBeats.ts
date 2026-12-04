import type { Page } from '@playwright/test';
import type { CameraCue } from '../../src/core/contracts/cameraScript.js';
import { CRUISER_WARP_AT_MS, ENEMY_CRUISER, RAIL_ARRIVAL, RAIL_WARP_AT_MS, TRAILER_LINE, TRAILER_WRECKS } from '../../src/server/rooms/showcaseTrailerRooms.js';
import type { Shot, ShotContext } from '../types.js';
import { touch, type Finger, type TouchPad } from '../touch.js';
import { AS_PILOT } from './_helpers.js';
import { artSettled } from './capitals.js';
import { getShipKind } from '../../src/shared-types/shipKinds.js';
import { shipHullOutline } from '../../src/core/geometry/shipHullOutline.js';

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
/** The battleship hull's half-length and half-width (its outline). */
const BS_OUTLINE = shipHullOutline(getShipKind('battleship'));
const BS_HALF_LEN = Math.max(...BS_OUTLINE.map((p) => Math.abs(p[1])));
const BS_HALF_WIDTH = Math.max(...BS_OUTLINE.map((p) => Math.abs(p[0])));
/** Beat 2 runs this far off the battleship's keel: the hull's half-width, the
 *  V's inner arm and room to spare, so no fighter crosses the hull. */
const FLANK_OFF = BS_HALF_WIDTH + 850;
/** Beat 2's approach point stands this much further out than the flank lane,
 *  abeam the battleship's middle: clear of its bow's sweep as it swings. */
const FLANK_STANDOFF = 2500;
/** The approach point counts as reached within this distance (a fighter at
 *  full stick covers ~250 u per steering step). */
const FLANK_JOIN_R = 900;
/** Down the flank the V steers at a point this far ahead of it in the lane. */
const FLANK_LEAD = 2000;
/** The flank run gives up after this long (wall time). */
const FLANK_RUN_CAP_MS = 40_000;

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

/** My own fighters (the flown one and the V's AI-flown ones), game pose. */
async function myFighters(page: Page): Promise<Pt[]> {
  return page.evaluate(() => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { ownerPlayerId?: string; kind?: string; x: number; y: number }> } } }).__eqxClient?.mirror;
    const out: Array<{ x: number; y: number }> = [];
    m?.ships.forEach((e) => { if (e.ownerPlayerId === m.localPlayerId && e.kind === 'fighter') out.push({ x: e.x, y: e.y }); });
    return out;
  }).catch(() => []);
}

const centre = (ps: readonly Pt[], or: Pt): Pt =>
  ps.length === 0 ? or : { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };

/** One of my own (AI-flown) capitals of `kind`, live pose. */
async function myCapital(page: Page, kind: string): Promise<{ x: number; y: number; angle: number } | null> {
  return page.evaluate((k) => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { ownerPlayerId?: string; kind?: string; x: number; y: number; angle: number }> } } }).__eqxClient?.mirror;
    let hit: { x: number; y: number; angle: number } | null = null;
    m?.ships.forEach((e) => { if (hit === null && e.ownerPlayerId === m.localPlayerId && e.kind === k) hit = { x: e.x, y: e.y, angle: e.angle }; });
    return hit as { x: number; y: number; angle: number } | null;
  }, kind).catch(() => null);
}

/** The mirror key of my AI-flown capital of `kind` (its shells' owner on the wire). */
async function myCapitalKey(page: Page, kind: string): Promise<string | null> {
  return page.evaluate((k) => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { ownerPlayerId?: string; kind?: string }> } } }).__eqxClient?.mirror;
    let hit: string | null = null;
    m?.ships.forEach((e, id) => { if (hit === null && e.ownerPlayerId === m.localPlayerId && e.kind === k) hit = id; });
    return hit as string | null;
  }, kind).catch(() => null);
}

/** My flown ship's pose (null off it). */
async function myShip(page: Page): Promise<Pt | null> {
  return page.evaluate(() => {
    const m = (globalThis as { __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { x: number; y: number }> } } }).__eqxClient?.mirror;
    const me = m?.localPlayerId ? m.ships.get(m.localPlayerId) : undefined;
    return me ? { x: me.x, y: me.y } : null;
  }).catch(() => null);
}

/** A LIVE ship (swarm kind 1) of `kind` in my mirror, null when none. The
 *  wreck field's old hulls are wrecks of the same kinds, so "it broke" is
 *  "the live one is gone", never "a wreck of that kind exists". */
async function liveShip(page: Page, kind: string): Promise<Pt | null> {
  return page.evaluate((k) => {
    let hit: { x: number; y: number } | null = null;
    (globalThis as { __eqxClient?: { mirror: { swarm: Map<number, { kind: number; shipKind?: string; x: number; y: number }> } } }).__eqxClient?.mirror.swarm.forEach((e) => {
      if (hit === null && e.kind === 1 && e.shipKind === k) hit = { x: e.x, y: e.y };
    });
    return hit as { x: number; y: number } | null;
  }, kind).catch(() => null);
}

/** Poll until a live `kind` has been seen and is then gone, or `ms` passes; elapsed ms or -1. */
async function waitGone(ctx: ShotContext, kind: string, ms: number): Promise<number> {
  const t0 = Date.now();
  let seen = false;
  while (Date.now() - t0 < ms) {
    const s = await liveShip(ctx.page, kind);
    if (s) seen = true;
    else if (seen) return Date.now() - t0;
    await ctx.sleep(150);
  }
  return -1;
}

/**
 * The take's scene clock (the clock its `atMs` steps run on: it starts as the
 * pilot arrives), from the dev server's `GET /dev/perf`. One take runs at a
 * time; a take's room is the newest scene there (least elapsed). Null when
 * the route has no scene room.
 */
async function sceneElapsedMs(ctx: ShotContext): Promise<number | null> {
  try {
    const r = await fetch(`${ctx.serverUrl}/dev/perf`);
    const j = (await r.json()) as { rooms?: Array<{ scene?: { started?: boolean; ended?: boolean; elapsedMs?: number } }> };
    let best: number | null = null;
    for (const room of j.rooms ?? []) {
      const s = room.scene;
      if (!s?.started || typeof s.elapsedMs !== 'number') continue;
      if (best === null || s.elapsedMs < best) best = s.elapsedMs;
    }
    return best;
  } catch { return null; }
}

/** Sleep until the take's scene is `roomMs` old (game ms); logs and goes on after `capMs`. */
async function untilRoomTime(ctx: ShotContext, roomMs: number, capMs = 180_000): Promise<void> {
  const t0 = Date.now();
  let at: number | null = null;
  while (Date.now() - t0 < capMs) {
    at = await sceneElapsedMs(ctx);
    if (at !== null && at >= roomMs) return;
    await ctx.sleep(at === null ? 500 : Math.min(1000, Math.max(50, roomMs - at)));
  }
  ctx.log(`  [trailer] scene clock ${at === null ? 'unreadable' : `${(at / 1000).toFixed(1)} s`}: went on without reaching ${roomMs / 1000} s`);
}

/**
 * A level-up pops the full-screen upgrade dialog (phone) over the battle; a
 * player closes it. Watches until `stop.done`, tapping Close each time.
 */
async function closeLevelUps(ctx: ShotContext, pad: TouchPad, stop: { done: boolean }): Promise<void> {
  while (!stop.done) {
    const b = await ctx.page.getByTestId('upgrade-close').first().boundingBox({ timeout: 200 }).catch(() => null);
    if (b) {
      ctx.log('  [trailer] level-up dialog: Close');
      await pad.finger().tap(b.x + b.width / 2, b.y + b.height / 2);
      await ctx.sleep(600);
    }
    await ctx.sleep(400);
  }
}

/** Beat 1's line through the wrecks by the spawn (west of the lance
 *  battlecruiser, east of the missile frigate, then between the gunship and
 *  the frigate north of it). */
const WEAVE: readonly Pt[] = [{ x: 19_000, y: -5800 }, { x: 18_700, y: -3600 }, { x: 17_400, y: -1000 }];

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
  durationMs: 20_000,
  async startWhen(ctx) { await artSettled(ctx); },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    const stop = { done: false };
    const watch = closeLevelUps(ctx, pad, stop);
    try {
      const thumb = pad.finger();
      // The field's big hulls by the spawn (seed 'trailer', wreckFieldLayout):
      // a missile frigate ~2 km north-west, a lance battlecruiser at
      // (20232, -4562), then a gunship and a missile frigate round
      // (17300, -2000). Thread between them, re-aiming the stick as a player
      // does when the ship drifts off the line.
      const t0 = Date.now();
      for (const wp of WEAVE) {
        while (Date.now() - t0 < 19_000) {
          const p = await myShip(ctx.page);
          if (!p || Math.hypot(wp.x - p.x, wp.y - p.y) < 500) break;
          await steer(ctx, thumb, wp.x - p.x, wp.y - p.y, 200);
          await ctx.sleep(250);
        }
      }
      await thumb.up();
      const me = await myShip(ctx.page);
      ctx.log(`  [trailer-v] at ${me ? `${me.x.toFixed(0)},${me.y.toFixed(0)}` : '?'}, my fighters within 2 km: ${me ? (await myFighters(ctx.page)).filter((s) => Math.hypot(s.x - me.x, s.y - me.y) < 2000).length : 0}`);
    } finally { stop.done = true; await watch; await pad.dispose(); }
  },
};

/**
 * Beat 2, the battleship: the V runs south down the battleship's flank, turns
 * 90° away, and the pilot lifts out into Command at the turn: the camera stays,
 * lets the V go and rides the battleship's main-gun shells into the enemy
 * light cruiser, which breaks up.
 */
export const trailerBroadside: Shot = {
  ...BASE,
  id: 'trailer-broadside',
  title: 'The battleship',
  caption: 'The V runs down a friendly battleship\'s flank and peels away; the view rides the battleship\'s shells into a light cruiser until it breaks.',
  docs: ['fleet-command', 'capital-destruction'],
  durationMs: 75_000,
  endsWithRun: true,
  async startWhen(ctx) {
    await artSettled(ctx);
    // The battleship starts swinging its guns onto the incoming cruiser ~11 s
    // after the cruiser warps (filmed: ~31 s room time); a flank run during
    // the swing chased waypoints swinging with the hull and hung over its
    // edge. The V needs ~13 s: start so it is down the flank before the swing.
    await untilRoomTime(ctx, CRUISER_WARP_AT_MS - 6000);
  },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    const stop = { done: false };
    const watch = closeLevelUps(ctx, pad, stop);
    try {
      const thumb = pad.finger();
      // The battleship is AI-flown and swings its guns onto the cruiser from
      // the take's start, about its centre: the end nearer the pilot's start
      // (its bow) sweeps INTO the pilot's side, the far end sweeps away
      // (filmed take 13: heading -0.17 → -0.44 rad in 14 s). A run down the
      // flank from the near end chased a lane swinging with the bow and hung
      // over the hull. So: (1) straight out abeam its middle, FLANK_OFF +
      // FLANK_STANDOFF off the keel, clear of the bow's sweep; (2) in and
      // down the flank toward the far end (which opens away), in a lane
      // FLANK_OFF off the LIVE keel, steering at a point FLANK_LEAD ahead in
      // the lane so the V closes on it smoothly, never across a diagonal;
      // (3) the 90° turn away.
      let bs = (await myCapital(ctx.page, 'battleship')) ?? { ...BATTLESHIP, angle: 0 };
      const me0 = (await myShip(ctx.page)) ?? TRAILER_WRECKS;
      const axes = (a: number): { fx: number; fy: number; sx: number; sy: number } => ({ fx: -Math.sin(a), fy: Math.cos(a), sx: Math.cos(a), sy: Math.sin(a) }); // keel, starboard
      let ax = axes(bs.angle);
      const side = (me0.x - bs.x) * ax.sx + (me0.y - bs.y) * ax.sy >= 0 ? 1 : -1;
      const end = (me0.x - bs.x) * ax.fx + (me0.y - bs.y) * ax.fy >= 0 ? 1 : -1; // the near end
      // `along` > 0 toward the near end; the run goes to the far end (< 0).
      const at2 = (along: number, off: number): Pt => ({ x: bs.x + ax.fx * along * end + ax.sx * side * off, y: bs.y + ax.fy * along * end + ax.sy * side * off });
      const finish = -BS_HALF_LEN * 0.7;
      const t0 = Date.now();
      let joined = false;
      while (Date.now() - t0 < FLANK_RUN_CAP_MS) {
        bs = (await myCapital(ctx.page, 'battleship')) ?? bs;
        ax = axes(bs.angle);
        const p = await myShip(ctx.page);
        if (!p) break;
        const u = ((p.x - bs.x) * ax.fx + (p.y - bs.y) * ax.fy) * end;
        if (u <= finish) break;
        let wp: Pt;
        if (!joined) {
          wp = at2(0, FLANK_OFF + FLANK_STANDOFF);
          if (Math.hypot(wp.x - p.x, wp.y - p.y) < FLANK_JOIN_R || u <= 0) joined = true;
        } else wp = at2(Math.max(finish, Math.min(0, u) - FLANK_LEAD), FLANK_OFF);
        await steer(ctx, thumb, wp.x - p.x, wp.y - p.y, 200);
        await ctx.sleep(200);
      }
      ctx.log(`  [trailer-broadside] down the flank after ${((Date.now() - t0) / 1000).toFixed(1)}s (joined: ${joined})`);
      // The 90° turn, away from the hull.
      await steer(ctx, thumb, ax.sx * side, ax.sy * side, 300);
      await ctx.sleep(1000);
      // Thumb off the stick, then Command (a second touch gets no click).
      await thumb.up();
      await tapId(ctx, pad.finger(), 'spectator-toggle');
      await ctx.sleep(900);
      // Ride the battleship's main-gun shells into the cruiser, one after
      // another, until it breaks (as the rail slug ride). The two ships are
      // ~9.5 km apart, a 16" shell's ~4 s flight; a still frame wide enough
      // for both hit Command's zoom-out limit with the cruiser under the HUD.
      const k = ctx.viewport.width / 1920;
      const bsKey = (await myCapitalKey(ctx.page, 'battleship')) ?? '';
      const tGone = Date.now() + 55_000;
      let ms = -1;
      let foe: Pt = ENEMY_CRUISER;
      let seenFoe = false;
      while (Date.now() < tGone) {
        // Gone only after it was seen: off the client's interest it is simply absent.
        const live = await liveShip(ctx.page, 'light-cruiser');
        if (live === null && seenFoe) { ms = 55_000 - (tGone - Date.now()); break; }
        if (live !== null) { foe = live; seenFoe = true; }
        await ctx.cinema.play([{ atMs: 0, smoothMs: 0, shot: { kind: 'followProjectile', shooter: bsKey, weapon: 'naval_xl', zoom: fit(5_000) * k, waitZoom: fit(8_000) * k, latchEaseMs: 700, leadMs: 150 } }]);
        await ctx.sleep(6000);
      }
      ctx.log(`  [trailer-broadside] ${ms < 0 ? 'the light cruiser did not break inside the take' : `light cruiser broke after ${(ms / 1000).toFixed(1)}s`}`);
      // Hold on where it broke: its wreck drifting apart.
      await ctx.cinema.play([cue(0, 0, { kind: 'hold', x: foe.x, y: foe.y, zoom: fit(8_000) * k })]);
      await ctx.sleep(4000);
    } finally { stop.done = true; await watch; await pad.dispose(); }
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
    const stop = { done: false };
    const watch = closeLevelUps(ctx, pad, stop);
    try {
      const f = pad.finger();
      await ctx.sleep(1200);
      await tapId(ctx, f, 'spectator-toggle');
      await ctx.sleep(900);
      await pinch(ctx, pad, ctx.viewport.width * 0.45, ctx.viewport.width * 0.3);
      await ctx.sleep(400);
      // The wing in the middle of the open canvas, then box it: hold past the
      // 500 ms hold threshold, then drag (formationPicker's gesture).
      const wing = await myFighters(ctx.page);
      const c0 = centre(wing, TRAILER_WRECKS);
      await panTo(ctx, pad, c0, 0.45, 0.45, 800);
      await ctx.sleep(300);
      const { width: w, height: h } = ctx.viewport;
      const sp = (await Promise.all((await myFighters(ctx.page)).map((p) => at(ctx.page, p))))
        .filter((s): s is Pt => s !== null && s.x > 4 && s.x < w - 4 && s.y > 4 && s.y < h - 4);
      if (sp.length === 0) { ctx.log('  [trailer-command] no fighter of mine on screen'); return; }
      const pad0 = 28;
      const x0 = Math.min(...sp.map((s) => s.x)) - pad0, x1 = Math.max(...sp.map((s) => s.x)) + pad0;
      const y0 = Math.min(...sp.map((s) => s.y)) - pad0, y1 = Math.max(...sp.map((s) => s.y)) + pad0;
      const box = pad.finger();
      await box.down(x0, y0);
      await box.hold(700);
      await box.dragTo(x1, y1, { ms: 900 });
      await box.up();
      const selCount = async (): Promise<number> => Number(await ctx.page.getByTestId('game-surface').getAttribute('data-fleet-sel-count').catch(() => '0') ?? '0');
      const tSel = Date.now();
      while (Date.now() - tSel < 3000 && (await selCount()) < 2) await ctx.sleep(120);
      ctx.log(`  [trailer-command] ${sp.length} of mine on screen boxed, selected ${await selCount()}`);
      await ctx.sleep(600);
      // Move is a do-hex on touch, then a tap on the map.
      await tapId(ctx, f, 'do-hex-move');
      await ctx.sleep(500);
      // The spot: up by the battle line, north of the battleship.
      const dest = { x: BATTLESHIP.x - 2000, y: BATTLESHIP.y + 6000 };
      let s = await at(ctx.page, dest);
      if (!s || s.x < w * 0.1 || s.x > w * 0.75 || s.y < h * 0.15 || s.y > h * 0.8) {
        // Off screen: point the camera that way first, as a player would.
        await panTo(ctx, pad, { x: (c0.x + dest.x) / 2, y: (c0.y + dest.y) / 2 });
        s = await at(ctx.page, dest);
      }
      // Tap the spot, or the nearest open-canvas point toward it from the wing
      // (clear of the HUD), as a player taps where they can.
      const from = (await at(ctx.page, centre(await myFighters(ctx.page), c0))) ?? { x: w / 2, y: h / 2 };
      let goal: Pt | null = null;
      for (const u of [1, 0.85, 0.7, 0.55, 0.4]) {
        if (!s) break;
        const p = { x: from.x + (s.x - from.x) * u, y: from.y + (s.y - from.y) * u };
        if (p.x < w * 0.08 || p.x > w * 0.8 || p.y < h * 0.18 || p.y > h * 0.78) continue;
        const open = await ctx.page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="game-surface"]'), [p.x, p.y] as const).catch(() => false);
        if (open) { goal = p; break; }
      }
      if (goal) await f.tap(goal.x, goal.y);
      ctx.log(goal ? '  [trailer-command] Move tapped' : '  [trailer-command] no open-canvas point toward the spot: no tap');
      await ctx.sleep(1500);
      // Keep the wing in frame as it goes.
      for (let i = 0; i < 4; i++) {
        await panTo(ctx, pad, centre(await myFighters(ctx.page), dest), 0.5, 0.45, 1200);
        await ctx.sleep(1800);
      }
    } finally { stop.done = true; await watch; await pad.dispose(); }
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
  durationMs: 34_000,
  async prepare(ctx) {
    await artSettled(ctx);
    const pad = await touch(ctx.page, ctx.log);
    try { await tapId(ctx, pad.finger(), 'spectator-toggle'); } finally { await pad.dispose(); }
    await ctx.sleep(600);
  },
  async startWhen(ctx) {
    // The rail ship warps at RAIL_WARP_AT_MS and lands ~5.6 s later: start
    // just before its warp, framed on the arrival, so the warp-in is in the take.
    const k = ctx.viewport.width / 1920;
    await ctx.cinema.play([cue(0, 0, { kind: 'hold', x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, zoom: fit(16_000) * k })]);
    await untilRoomTime(ctx, RAIL_WARP_AT_MS - 1000);
    if ((await liveShip(ctx.page, 'battleship-rail')) !== null) ctx.log('  [trailer-siege] the rail ship is already in view at the start');
  },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    const stop = { done: false };
    const watch = closeLevelUps(ctx, pad, stop);
    try { await siegeRun(ctx); } finally { stop.done = true; await watch; await pad.dispose(); }
  },
};

async function siegeRun(ctx: ShotContext): Promise<void> {
  {
    const k = ctx.viewport.width / 1920;
    const t0 = Date.now();
    while (Date.now() - t0 < 16_000 && (await liveShip(ctx.page, 'battleship-rail')) === null) await ctx.sleep(150);
    ctx.log(`  [trailer-siege] rail ship in view ${((Date.now() - t0) / 1000).toFixed(1)}s into the take`);
    const ms = await waitGone(ctx, 'battleship-rail', 25_000);
    ctx.log(`  [trailer-siege] ${ms < 0 ? 'the rail ship did not break inside the take' : `rail ship broke ${(ms / 1000).toFixed(1)}s after it came in view`}`);
    await ctx.sleep(1500);
    // Back along the shells' path to the battery, a little wider on the way.
    const mid = { x: RAIL_ARRIVAL.x / 2, y: RAIL_ARRIVAL.y / 2 };
    await ctx.cinema.play([cue(0, 0, { kind: 'path', keys: [
      { t: 0, x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, zoom: fit(16_000) * k },
      { t: 2200, x: mid.x, y: mid.y, zoom: fit(22_000) * k },
      { t: 4500, x: 0, y: -1500, zoom: fit(22_000) * k },
    ] })]);
    await ctx.sleep(3500);
  }
}

/** The rail ship's swarm entity id (the `followProjectile` shooter key), or null. */
async function railId(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    let hit: number | null = null;
    (globalThis as { __eqxClient?: { mirror: { swarm: Map<number, { kind: number; shipKind?: string }> } } }).__eqxClient?.mirror.swarm.forEach((e, eid) => {
      if (hit === null && e.kind === 1 && e.shipKind === 'battleship-rail') hit = eid;
    });
    return hit as number | null;
  }).catch(() => null);
}

/** The camera's zoom riding the slug (as `rail-follow`, weaponCuts.ts). */
const RAIL_RIDE_ZOOM = 0.3;

/**
 * Beat 4, crossing the T: the railgun battleship comes out of warp off the
 * head of our line, its main turrets swing and charge, and the camera rides
 * its first slug (`followProjectile`) down our line as it cuts through what
 * it kills; then it pulls back along the line. The siege volley that ends
 * it is beat 5 (`trailer-siege`), its own take.
 */
export const trailerRail: Shot = {
  ...BASE,
  id: 'trailer-rail',
  title: 'Crossing the T',
  caption: 'A railgun battleship drops out of warp off the head of our line; the camera rides its slug down the line, through every hull it breaks.',
  docs: ['capital-destruction', 'cinematic-camera'],
  durationMs: 45_000,
  endsWithRun: true,
  async prepare(ctx) {
    await artSettled(ctx);
    const pad = await touch(ctx.page, ctx.log);
    try { await tapId(ctx, pad.finger(), 'spectator-toggle'); } finally { await pad.dispose(); }
    await ctx.sleep(600);
  },
  async startWhen(ctx) {
    const k = ctx.viewport.width / 1920;
    await ctx.cinema.play([cue(0, 0, { kind: 'hold', x: RAIL_ARRIVAL.x, y: RAIL_ARRIVAL.y, zoom: fit(16_000) * k })]);
    await untilRoomTime(ctx, RAIL_WARP_AT_MS - 1000);
  },
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    const stop = { done: false };
    const watch = closeLevelUps(ctx, pad, stop);
    try {
      const k = ctx.viewport.width / 1920;
      const t0 = Date.now();
      let id: number | null = null;
      while (Date.now() - t0 < 16_000 && (id = await railId(ctx.page)) === null) await ctx.sleep(150);
      if (id === null) { ctx.log('  [trailer-rail] the rail ship never came in'); return; }
      ctx.log(`  [trailer-rail] rail ship in ${((Date.now() - t0) / 1000).toFixed(1)}s into the take`);
      // On it at the ride zoom while its turrets swing and charge; latch its first slug.
      await ctx.cinema.play([{ atMs: 0, smoothMs: 0, shot: { kind: 'followProjectile', shooter: `swarm-${id}`, weapon: 'railgun', zoom: RAIL_RIDE_ZOOM * k, latchEaseMs: 900, leadMs: 120 } }]);
      const head = TRAILER_LINE[0]!;
      let seen = false, gone = -1;
      while (Date.now() - t0 < 38_000) {
        if ((await myCapital(ctx.page, head.kind)) !== null) seen = true;
        else if (seen) { gone = Date.now() - t0; break; }
        await ctx.sleep(150);
      }
      ctx.log(`  [trailer-rail] ${gone < 0 ? 'our heavy cruiser did not break inside the take' : `our heavy cruiser broke ${(gone / 1000).toFixed(1)}s in`}`);
      await ctx.sleep(1200);
      // Pull back along the line: the cut hulls and the slug's path down it.
      const tail = TRAILER_LINE[TRAILER_LINE.length - 1]!;
      const mid = { x: (RAIL_ARRIVAL.x + tail.x) / 2, y: RAIL_ARRIVAL.y };
      await ctx.cinema.play([cue(0, 0, { kind: 'path', keys: [
        { t: 0, x: head.x, y: head.y, zoom: RAIL_RIDE_ZOOM * k },
        { t: 3500, x: mid.x, y: mid.y, zoom: fit(tail.x - RAIL_ARRIVAL.x + 8000) * k },
      ] })]);
      await ctx.sleep(4500);
    } finally { stop.done = true; await watch; await pad.dispose(); }
  },
};

export const trailerBeats: readonly Shot[] = [trailerV, trailerBroadside, trailerCommand, trailerRail, trailerSiege];
