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
 * battleship's shots, wreck in front of a target) cut the wreck again: the
 * first hit splits it, the next splits the split.
 *
 * The `battle-railguns-close` test bed (rail battleships start inside railgun
 * reach of a cruiser line), untouched: the pilot joins as its rail
 * battleship and spectates (a free camera needs spectator mode); its fleet
 * (two more rail battleships) fights on its own. Filming
 * starts at the first wreck; the camera holds on that ship's wreck family
 * while later slugs cross it. The log counts re-cut wrecks (descriptors with
 * a `parentWreck`). `EQX_SHOT_STILLS=<dir>` also saves stills.
 */

interface WreckView { parentKind: string; parentWreck?: number }
interface MirrorView {
  swarm: Map<number, { kind: number; x: number; y: number; wreckId?: number }>;
  wrecks: Map<number, WreckView>;
}

/** The followed wreck family (by root wreck id): the one asked for while it
 *  still has pieces in view, else the family with the most pieces in view.
 *  Its centre, the root's kind, and how many re-cuts it (and every wreck) has
 *  had so far. `why` says what was missing when there is none. */
async function family(ctx: ShotContext, want: number | null): Promise<{ root: number; kind: string; x: number; y: number; recuts: number; allRecuts: number } | { why: string }> {
  return ctx.page.evaluate((want) => {
    const m = (globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror;
    if (!m) return { why: 'no mirror' };
    // No named helper in here (tsx's `__name`, docs/LESSONS.md): each walk
    // to the root wreck is written inline.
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
    let r: number | null = want !== null && count.has(want) ? want : null;
    if (r === null) { let best = 0; count.forEach((c, id) => { if (c.n > best) { best = c.n; r = id; } }); }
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
  }, want).catch((e: unknown) => ({ why: String(e) }));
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
  durationMs: 100_000,
  endsWithRun: true,
  async startWhen(ctx) {
    await artSettled(ctx);
    await ctx.sleep(1500);
    await ctx.spectate();
    // The lines start inside railgun reach, 20 km apart either side of x = 0:
    // hold over the middle so the first wreck's pieces are in view (pieces
    // off screen are not streamed), then follow it from the first kill.
    await ctx.cinema.play([hold(0, 0, ctx.page.viewportSize()!.width / 30_000, 0)]);
    await ctx.page.waitForFunction(() => ((globalThis as { __eqxClient?: { mirror: MirrorView } }).__eqxClient?.mirror.wrecks.size ?? 0) > 0,
      undefined, { timeout: 180_000, polling: 100 }).catch(() => ctx.log('  [rail-recut] no wreck in 180 s; filming anyway'));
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
    let root: number | null = null, lastWhy = 0, lastRecuts = -1, zoom = 0, quietSince = Date.now(), n = 0;
    while (Date.now() - t0 < 95_000) {
      const f = await family(ctx, root);
      if ('why' in f) {
        if (Date.now() - lastWhy > 5000) { mark(`no wreck to follow: ${f.why}`); lastWhy = Date.now(); }
      } else {
        if (root !== f.root) {
          root = f.root;
          const r = getShipKind(f.kind as ShipKindId).radius;
          zoom = vw / (r * 7);
          mark(`following the ${f.kind} wreck (#${f.root}) at zoom ${zoom.toFixed(4)}`);
          await ctx.cinema.play([hold(f.x, f.y, zoom, 900)]);
          await ctx.sleep(1000);
          await still(`0-first-wreck-${f.kind}`);
        } else {
          await ctx.cinema.play([hold(f.x, f.y, zoom, 1600)]);
        }
        if (f.recuts !== lastRecuts) {
          if (lastRecuts >= 0) { quietSince = Date.now(); await ctx.sleep(700); await still(`${++n}-recut-${f.recuts}`); }
          mark(`re-cuts: this wreck ${f.recuts}, all wrecks ${f.allRecuts}`);
          lastRecuts = f.recuts;
        }
      }
      // Done once this wreck has been re-cut a few times and gone quiet.
      if (lastRecuts >= 3 && Date.now() - quietSince > 12_000) break;
      await ctx.sleep(400);
    }
    await still('9-end');
    mark(`end: ${lastRecuts} re-cuts on the followed wreck`);
  },
};
