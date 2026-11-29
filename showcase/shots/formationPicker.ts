import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Shot, ShotContext } from '../types.js';
import { touch } from '../touch.js';
import { artSettled } from './capitals.js';

/**
 * The Formation picker (plan steering-and-formations F4): a group Move flies
 * in the shape the player picked.
 *
 * Setup: the pilot joins `battle-mixed` as its battleship in Command view; the
 * room's own line has a heavy cruiser, a destroyer and wings of fighters,
 * heavies and gunships.
 *
 * The take is a player on a phone held sideways:
 *  1. hold, then drag a box round the own line (sub-caps and capitals);
 *  2. tap More, then Formation, then Line abreast;
 *  3. tap Move, then open map ahead of the line, and watch it fly in line.
 * `EQX_SHOT_STILLS=<dir>` also saves a still at each step.
 */
interface Hull { id: string; kind: string; x: number; y: number; sx: number; sy: number }

export async function ownHulls(page: Page): Promise<Hull[]> {
  return page.evaluate(() => {
    const g = globalThis as {
      __eqxClient?: { mirror: { localPlayerId: string | null; ships: Map<string, { ownerPlayerId?: string; kind?: string; x: number; y: number }> } };
      __eqxWorldToScreen?: (x: number, y: number) => { x: number; y: number };
    };
    const m = g.__eqxClient?.mirror;
    const canvas = document.querySelector('[data-testid="game-surface"]')?.getBoundingClientRect();
    const out: Array<{ id: string; kind: string; x: number; y: number; sx: number; sy: number }> = [];
    if (!m || !g.__eqxWorldToScreen) return out;
    for (const [id, e] of m.ships) {
      if (e.ownerPlayerId !== m.localPlayerId) continue;
      const s = g.__eqxWorldToScreen(e.x, e.y);
      out.push({ id, kind: e.kind ?? '', x: e.x, y: e.y, sx: s.x + (canvas?.x ?? 0), sy: s.y + (canvas?.y ?? 0) });
    }
    return out;
  }).catch(() => []);
}

export const selCount = (page: Page): Promise<number> =>
  page.locator('[data-testid="game-surface"]').getAttribute('data-fleet-sel-count').then((v) => Number(v ?? '0')).catch(() => 0);

export async function waitUntil(ctx: ShotContext, pred: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await ctx.sleep(120);
  }
  return false;
}

export const formationPicker: Shot = {
  id: 'formation-picker',
  section: 'mechanics',
  title: 'Pick a formation',
  caption: 'Box your line, pick Line abreast behind More, Move: they form up and fly in line.',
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
  durationMs: 72_000,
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
    const mark = (what: string): void => ctx.log(`  [formation ${((Date.now() - t0) / 1000).toFixed(1)} s] ${what}`);
    const dir = process.env.EQX_SHOT_STILLS;
    if (dir) mkdirSync(dir, { recursive: true });
    const still = async (name: string): Promise<void> => {
      if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }).catch((e: unknown) => mark(`still ${name} failed: ${String(e)}`));
    };
    const hexIds = (): Promise<string> => page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="do-hex-"]')).map((e) => e.getAttribute('data-testid')).filter((t) => !t?.endsWith('-word')).join(',')).catch(() => '');
    const tapHex = async (id: string): Promise<boolean> => {
      const b = await page.getByTestId(id).boundingBox({ timeout: 3000 }).catch(() => null);
      if (!b) { mark(`no ${id} (hexes: ${await hexIds()})`); return false; }
      await pad.finger().tap(b.x + b.width / 2, b.y + b.height / 2);
      await ctx.sleep(700);
      return true;
    };
    await ctx.sleep(1200);

    // 1. Box the whole own line on screen (sub-caps and capitals).
    const vw = page.viewportSize()!.width, vh = page.viewportSize()!.height;
    const hs = (await ownHulls(page)).filter((h) => h.sx > 4 && h.sx < vw - 4 && h.sy > 4 && h.sy < vh - 4);
    mark(`own on screen: ${hs.map((h) => h.kind).join(',')}`);
    const pad0 = 28;
    const x0 = Math.max(2, Math.min(...hs.map((h) => h.sx)) - pad0), x1 = Math.min(vw - 2, Math.max(...hs.map((h) => h.sx)) + pad0);
    const y0 = Math.max(2, Math.min(...hs.map((h) => h.sy)) - pad0), y1 = Math.min(vh - 2, Math.max(...hs.map((h) => h.sy)) + pad0);
    const f = pad.finger();
    await f.down(x0, y0);
    await f.hold(700);
    await f.dragTo(x1, y1, { ms: 900 });
    await f.up();
    await waitUntil(ctx, async () => (await selCount(page)) > 1, 3000);
    mark(`box-selected ${await selCount(page)}; hexes: ${await hexIds()}`);
    await ctx.sleep(1000);
    await still('1-selected');

    // 2. More -> Formation -> Line abreast.
    if (await tapHex('do-hex-more')) {
      await still('2-more');
      if (await tapHex('do-hex-formation')) {
        await still('3-shapes');
        await tapHex('do-hex-formation-lineAbreast');
        mark(`picked Line abreast; hexes: ${await hexIds()}`);
      }
    }

    // 3. Move, then open map in the middle of the screen, clear of the HUD.
    await tapHex('do-hex-move');
    let tap: { x: number; y: number } | null = null;
    for (const [fx, fy] of [[0.4, 0.3], [0.35, 0.4], [0.45, 0.25], [0.3, 0.3], [0.5, 0.35]] as const) {
      const p = { x: fx * vw, y: fy * vh };
      const clear = await page.evaluate(([cx, cy]) => !!document.elementFromPoint(cx, cy)?.closest('[data-testid="game-surface"]'), [p.x, p.y] as const).catch(() => false);
      if (clear) { tap = p; break; }
    }
    if (tap) await pad.finger().tap(tap.x, tap.y);
    else mark('no clear goal point on screen: no tap');
    await ctx.sleep(400);
    const sent = await page.evaluate(() => {
      const logs = (globalThis as { __eqxLogs?: Array<{ tag: string; data: unknown }> }).__eqxLogs ?? [];
      return JSON.stringify(logs.filter((e) => e.tag === 'fleet_order').slice(-2).map((e) => e.data));
    }).catch(() => '');
    mark(`goal tap ${tap ? `${tap.x.toFixed(0)},${tap.y.toFixed(0)}` : 'none'}; sent ${sent}`);

    // 4. Watch the line form up and fly (world poses of the boxed ships logged).
    const picked = new Set(hs.map((h) => h.id));
    for (const t of [6, 14, 22, 30, 42, 54]) {
      while ((Date.now() - t0) / 1000 < t + 8) await ctx.sleep(250);
      await still(`4-flight-${t}s`);
      mark(`still at +${t} s: ${(await ownHulls(page)).filter((h) => picked.has(h.id)).map((h) => `${h.kind[0]}(${h.x.toFixed(0)},${h.y.toFixed(0)})`).join(" ")}`);
    }
    await pad.dispose();
  },
};
