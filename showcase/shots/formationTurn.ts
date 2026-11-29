import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Shot } from '../types.js';
import { touch } from '../touch.js';
import { artSettled } from './capitals.js';
import { ownHulls, selCount, waitUntil } from './formationPicker.js';

/**
 * A group flies in formation and turns (plan steering-and-formations F5).
 *
 * Setup: the pilot joins `battle-mixed` as its battleship in Command view; the
 * own line is the battleship, a heavy cruiser, a destroyer and a wing of
 * fighters, heavies and gunships (14 ships).
 *
 * The take is a player on a phone held sideways:
 *  1. hold, then drag a box round the whole own line;
 *  2. tap Move, then open map up and left, away from the enemy (default Wedge);
 *  3. once the group is under way, tap Move again and a point down and left:
 *     the group turns as one and flies the new heading.
 * `EQX_SHOT_STILLS=<dir>` also saves a still at each step.
 */
export const formationTurn: Shot = {
  id: 'formation-turn',
  section: 'mechanics',
  title: 'Fly in formation and turn',
  caption: 'Box your line and Move: they form up, fly together, and turn as one on the next Move.',
  features: [],
  docs: ['rts-command'],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  target: {
    room: 'battle-mixed',
    params: { shipKind: 'battleship', startMode: 'command', art: 'machined', fx: 'new', zoom: 0.03, touchviz: 1 },
  },
  hud: 'full',
  durationMs: 100_000,
  endsWithRun: true,
  async prepare(ctx) {
    const ok = await waitUntil(ctx, async () => (await ownHulls(ctx.page)).length >= 10, 30_000);
    if (!ok) throw new Error(`setup: own line not drawn (${(await ownHulls(ctx.page)).map((h) => h.kind).join(',')})`);
    await artSettled(ctx);
    await ctx.sleep(1500);
  },
  async run(ctx) {
    const { page } = ctx;
    const pad = await touch(page, ctx.log);
    const t0 = Date.now();
    const mark = (what: string): void => ctx.log(`  [turn ${((Date.now() - t0) / 1000).toFixed(1)} s] ${what}`);
    const dir = process.env.EQX_SHOT_STILLS;
    if (dir) mkdirSync(dir, { recursive: true });
    const still = async (name: string): Promise<void> => {
      if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }).catch((e: unknown) => mark(`still ${name} failed: ${String(e)}`));
    };
    const tapHex = async (id: string): Promise<boolean> => {
      const b = await page.getByTestId(id).boundingBox({ timeout: 3000 }).catch(() => null);
      if (!b) { mark(`no ${id}`); return false; }
      await pad.finger().tap(b.x + b.width / 2, b.y + b.height / 2);
      await ctx.sleep(700);
      return true;
    };
    const vw = page.viewportSize()!.width, vh = page.viewportSize()!.height;
    // The goal tap stays clear of the HUD: its point and a finger's width round it.
    /** Tap Move, then the first open-map point of `tries` (fractions of the screen). */
    const moveTo = async (label: string, tries: ReadonlyArray<readonly [number, number]>): Promise<void> => {
      await tapHex('do-hex-move');
      let tap: { x: number; y: number } | null = null;
      for (const [fx, fy] of tries) {
        const p = { x: fx * vw, y: fy * vh };
        const clear = await page.evaluate(([cx, cy]) => [[0, 0], [-24, 0], [24, 0], [0, -24], [0, 24]].every(([dx, dy]) =>
          !!document.elementFromPoint(cx + dx!, cy + dy!)?.closest('[data-testid="game-surface"]')), [p.x, p.y] as const).catch(() => false);
        if (clear) { tap = p; break; }
      }
      if (tap) await pad.finger().tap(tap.x, tap.y);
      await ctx.sleep(400);
      const sent = await page.evaluate(() => {
        const logs = (globalThis as { __eqxLogs?: Array<{ tag: string; data: unknown }> }).__eqxLogs ?? [];
        return JSON.stringify(logs.filter((e) => e.tag === 'fleet_order').slice(-1).map((e) => e.data));
      }).catch(() => '');
      mark(`${label}: goal tap ${tap ? `${tap.x.toFixed(0)},${tap.y.toFixed(0)}` : 'NONE'}; sent ${sent}`);
    };
    await ctx.sleep(1200);

    // 0. Pinch out (fingers together) until the whole own line is on screen.
    const onScreen = (h: { sx: number; sy: number }): boolean => h.sx > 4 && h.sx < vw - 4 && h.sy > 4 && h.sy < vh - 4;
    for (let i = 0; i < 6; i++) {
      const all = await ownHulls(page);
      if (all.length > 0 && all.every(onScreen)) break;
      const a = pad.finger(), b = pad.finger();
      await a.down(vw / 2 - vw * 0.25, vh / 2); await b.down(vw / 2 + vw * 0.25, vh / 2);
      await Promise.all([a.dragTo(vw / 2 - vw * 0.04, vh / 2, { ms: 700 }), b.dragTo(vw / 2 + vw * 0.04, vh / 2, { ms: 700 })]);
      await a.up(); await b.up();
      await ctx.sleep(600);
    }
    await still('0-zoomed');

    // 1. Box the whole own line on screen.
    const hs = (await ownHulls(page)).filter(onScreen);
    mark(`own on screen (${hs.length}): ${hs.map((h) => h.kind).join(',')}`);
    const m = 28;
    const x0 = Math.max(2, Math.min(...hs.map((h) => h.sx)) - m), x1 = Math.min(vw - 2, Math.max(...hs.map((h) => h.sx)) + m);
    const y0 = Math.max(2, Math.min(...hs.map((h) => h.sy)) - m), y1 = Math.min(vh - 2, Math.max(...hs.map((h) => h.sy)) + m);
    const f = pad.finger();
    await f.down(x0, y0);
    await f.hold(700);
    await f.dragTo(x1, y1, { ms: 900 });
    await f.up();
    await waitUntil(ctx, async () => (await selCount(page)) > 1, 3000);
    mark(`box-selected ${await selCount(page)}`);
    await ctx.sleep(1000);
    await still('1-selected');

    const picked = new Set(hs.map((h) => h.id));
    const poses = async (): Promise<string> =>
      (await ownHulls(page)).filter((h) => picked.has(h.id)).map((h) => `${h.kind[0]}(${h.x.toFixed(0)},${h.y.toFixed(0)})`).join(' ');
    const at = async (t: number, name: string): Promise<void> => {
      while ((Date.now() - t0) / 1000 < t) await ctx.sleep(250);
      await still(name);
      mark(`still ${name}: ${await poses()}`);
    };

    // 2. First Move: up and left, away from the enemy line (default Wedge).
    await moveTo('move 1', [[0.4, 0.3], [0.35, 0.4], [0.45, 0.25], [0.3, 0.35]]);
    const s1 = (Date.now() - t0) / 1000;
    for (const t of [8, 18, 30]) await at(s1 + t, `2-leg1-${t}s`);

    // 3. Second Move: down and left, so the formation turns.
    await moveTo('move 2', [[0.35, 0.7], [0.3, 0.65], [0.4, 0.65], [0.3, 0.75]]);
    const s2 = (Date.now() - t0) / 1000;
    for (const t of [6, 14, 24, 36]) await at(s2 + t, `3-leg2-${t}s`);
    await pad.dispose();
  },
};
