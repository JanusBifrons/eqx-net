import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CameraCue } from '../../src/core/contracts/cameraScript.js';
import type { Shot, ShotContext } from '../types.js';
import { getShipKind } from '../../src/shared-types/shipKinds.js';
import type { ShipKindId } from '../../src/shared-types/shipKinds.js';
import { artSettled } from './capitals.js';

/**
 * Railgun re-cuts (plan railgun-wreck-cuts S6): after a slug kills and slices
 * a ship, the later slugs (bolts 2 and 3 of a broadside, the other rail
 * battleships' shots) cut the wreck again: the first hit splits it, the next
 * splits the split.
 *
 * The `battle-railguns-close` test bed (rail battleships start inside railgun
 * reach of a cruiser line), untouched: the pilot joins as its rail
 * battleship and spectates (a free camera needs spectator mode); its fleet
 * fights on its own. The camera sits close on the most damaged enemy ship
 * BEFORE it dies, so the killing broadside and the cuts after it are on
 * screen, then stays on that ship's wreck while later slugs cross it, then
 * moves to the next most damaged ship. The log counts re-cut wrecks
 * (descriptors with a `parentWreck`). `EQX_SHOT_STILLS=<dir>` saves stills.
 */

interface WreckView { parentKind: string; parentWreck?: number }
interface SwarmView { kind: number; x: number; y: number; wreckId?: number; shipKind?: string; healthFrac?: number }
interface MirrorView { swarm: Map<number, SwarmView>; wrecks: Map<number, WreckView> }

interface Target { id: number; kind: string; x: number; y: number; hp: number }
interface Family { root: number; kind: string; x: number; y: number; recuts: number; allRecuts: number }

/** The followed enemy ship `want` while it is still alive, else the enemy
 *  ship (swarm, not a wreck piece), biggest hull first, with the least hull
 *  left; null for none. */
async function weakest(ctx: ShotContext, want: number | null): Promise<Target | null> {
  return ctx.page.evaluate((want) => {
    // No named helper in here (tsx's `__name`, docs/LESSONS.md).
    const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
    if (!m) return null;
    let best: Target | null = null;
    let kept: Target | null = null;
    m.swarm.forEach((e, id) => {
      if (e.kind === 4 || e.shipKind === undefined || e.healthFrac === undefined) return;
      const t: Target = { id, kind: e.shipKind, x: e.x, y: e.y, hp: e.healthFrac };
      if (id === want) kept = t;
      // Biggest hull first (more slugs cross it, so its wreck is re-cut:
      // heavy cruiser, then light cruisers, then destroyers), then the
      // least hull left.
      const rank = e.shipKind === 'heavy-cruiser' ? 0 : e.shipKind === 'destroyer' ? 2 : 1;
      const bRank = best === null ? 9 : (best as Target).kind === 'heavy-cruiser' ? 0 : (best as Target).kind === 'destroyer' ? 2 : 1;
      if (rank < bRank || (rank === bRank && t.hp < (best as Target).hp)) best = t;
    });
    return kept ?? best;
  }, want).catch(() => null);
}

/** The wreck family (by root wreck id) whose pieces in view sit nearest
 *  (x, y): its centre, root kind and re-cut count. `why` says what was
 *  missing when there is none. */
async function family(ctx: ShotContext, x: number, y: number): Promise<Family | { why: string }> {
  return ctx.page.evaluate(([x, y]) => {
    // No named helper in here (tsx's `__name`, docs/LESSONS.md): each walk
    // to the root wreck is written inline.
    const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
    if (!m) return { why: 'no mirror' };
    const count = new Map<number, { n: number; sx: number; sy: number }>();
    let pieces = 0;
    m.swarm.forEach((e) => {
      if (e.kind !== 4 || e.wreckId === undefined) return;
      pieces++;
      let r = e.wreckId;
      for (let i = 0; i < 64; i++) { const p = m.wrecks.get(r)?.parentWreck; if (p === undefined) break; r = p; }
      const c = count.get(r) ?? { n: 0, sx: 0, sy: 0 };
      c.n++; c.sx += e.x; c.sy += e.y; count.set(r, c);
    });
    let r: number | null = null, bestD = Infinity;
    count.forEach((c, id) => { const d = Math.hypot(c.sx / c.n - x, c.sy / c.n - y); if (d < bestD) { bestD = d; r = id; } });
    if (r === null) return { why: `wrecks ${m.wrecks.size}, wreck pieces in view ${pieces}` };
    let recuts = 0, allRecuts = 0;
    m.wrecks.forEach((w, id) => {
      if (w.parentWreck === undefined) return;
      allRecuts++;
      let cur = id;
      for (let i = 0; i < 64; i++) { const p = m.wrecks.get(cur)?.parentWreck; if (p === undefined) break; cur = p; }
      if (cur === r) recuts++;
    });
    const c = count.get(r)!;
    return { root: r, kind: m.wrecks.get(r)?.parentKind ?? 'battleship', x: c.sx / c.n, y: c.sy / c.n, recuts, allRecuts };
  }, [x, y] as const).catch((e: unknown) => ({ why: String(e) }));
}

const hold = (x: number, y: number, zoom: number, smoothMs: number): CameraCue => ({ atMs: 0, smoothMs, shot: { kind: 'hold', x, y, zoom } });

export const railRecut: Shot = {
  id: 'rail-recut',
  section: 'mechanics',
  title: 'Railgun re-cuts',
  caption: 'Every railgun slug cuts the wreck it crosses: the first splits the ship, the next splits the split.',
  features: ['CAP'],
  docs: ['battle-scenarios'],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  target: { room: 'battle-railguns-close', params: { shipKind: 'battleship-rail', art: 'machined', fx: 'new', touchviz: 1 } },
  hud: 'full',
  durationMs: 155_000,
  endsWithRun: true,
  async startWhen(ctx) {
    await artSettled(ctx);
    await ctx.spectate();
    // The lines start inside railgun reach, 20 km apart either side of x = 0,
    // and the first broadside kills (and cuts) the heavy cruiser within
    // seconds: hold over the middle (ships off screen are not streamed) only
    // until the heavy cruiser is streamed, then film at once, so its killing
    // broadside and the cuts after it are in the take.
    await ctx.cinema.play([hold(0, 0, ctx.page.viewportSize()!.width / 30_000, 0)]);
    await ctx.page.waitForFunction(() => {
      const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
      let seen = false;
      m?.swarm.forEach((e) => { if (e.kind !== 4 && e.shipKind === 'heavy-cruiser') seen = true; });
      return seen;
    }, undefined, { timeout: 60_000, polling: 50 }).catch(() => ctx.log('  [rail-recut] no heavy cruiser in 60 s; filming anyway'));
  },
  async run(ctx) {
    const t0 = Date.now();
    const mark = (s: string): void => ctx.log(`  [rail-recut ${((Date.now() - t0) / 1000).toFixed(1)} s] ${s}`);
    const dir = process.env.EQX_SHOT_STILLS;
    if (dir) mkdirSync(dir, { recursive: true });
    const still = async (name: string): Promise<void> => {
      if (dir) await ctx.page.screenshot({ path: join(dir, `${name}.png`) }).catch((e: unknown) => mark(`still ${name} failed: ${String(e)}`));
    };
    const vw = ctx.page.viewportSize()!.width;
    const zoomFor = (kind: string): number => vw / (getShipKind(kind as ShipKindId).radius * 4);
    // Follow a ship until it dies, then its wreck until it goes quiet.
    let ship: Target | null = null, wreck: Family | null = null, lastRecuts = 0;
    let quietSince = Date.now(), n = 0, kills = 0, lastWhy = 0;
    while (Date.now() - t0 < 150_000) {
      if (wreck === null) {
        const t = await weakest(ctx, ship?.id ?? null);
        if (ship !== null && t !== null && t.id === ship.id) {
          ship = t;
          await ctx.cinema.play([hold(t.x, t.y, zoomFor(t.kind), 400)]);
        } else if (ship !== null) {
          // The followed ship is gone: it died here. Stay on its wreck.
          kills++;
          mark(`the ${ship.kind} died; following its wreck`);
          await ctx.sleep(300);
          const f = await family(ctx, ship.x, ship.y);
          ship = null;
          if ('why' in f) { mark(`no wreck where it died: ${f.why}`); continue; }
          wreck = f; lastRecuts = f.recuts; quietSince = Date.now();
          mark(`re-cuts on this wreck so far: ${f.recuts} (all wrecks ${f.allRecuts})`);
          await still(`${++n}-kill-${f.kind}-recuts-${f.recuts}`);
        } else if (t !== null) {
          ship = t;
          mark(`following the ${t.kind} #${t.id} at ${(t.hp * 100).toFixed(0)} % hull`);
          await ctx.cinema.play([hold(t.x, t.y, zoomFor(t.kind), 900)]);
        } else {
          // None in view up close: back out over the whole fight to find one.
          await ctx.cinema.play([hold(0, 0, vw / 30_000, 900)]);
          if (Date.now() - lastWhy > 5000) { mark('no enemy ship in view; wide'); lastWhy = Date.now(); }
        }
      } else {
        const f = await family(ctx, wreck.x, wreck.y);
        if ('why' in f) { mark(`wreck lost: ${f.why}`); wreck = null; continue; }
        wreck = f;
        await ctx.cinema.play([hold(f.x, f.y, zoomFor(f.kind), 1200)]);
        if (f.recuts !== lastRecuts) {
          quietSince = Date.now(); lastRecuts = f.recuts;
          mark(`re-cuts: this wreck ${f.recuts}, all wrecks ${f.allRecuts}`);
          await ctx.sleep(500); await still(`${++n}-recut-${f.recuts}`);
        }
        // Quiet for 12 s: on to the next most damaged ship.
        if (Date.now() - quietSince > 12000) { mark(`wreck quiet at ${f.recuts} re-cuts; next ship`); wreck = null; }
      }
      if (kills >= 3 && wreck === null) break;
      await ctx.sleep(150);
    }
    await still('9-end');
    mark(`end: ${kills} kills filmed`);
  },
};
