import type { Page } from '@playwright/test';
import type { Shot, ShotContext } from '../types.js';
import { touch } from '../touch.js';
import { getShipKind } from '../../src/shared-types/shipKinds.js';
import { artSettled } from './capitals.js';

/**
 * Move steers round a ship in the way (owner report 2026-11-28: "move a
 * fighter from left to right and it crashes into the side of a battleship";
 * docs/architecture/ai-pilots.md "Move detour").
 *
 * Setup: the pilot joins `battle-mixed` as its battleship, in Command view
 * (`startMode=command`, as a galaxy join lands). The room's own line spawns
 * the fighter wing 4 km ahead of the line, beside the battleship.
 *
 * The take is a player on a phone held sideways, nothing else:
 *  1. hold still on the map, then drag a box round the fighter wing;
 *  2. tap the Move hex, then tap a point on the far side of the battleship,
 *     so the straight line from the wing to it runs through the hull;
 *  3. watch the wing fly round the battleship and settle on the point.
 * The camera is the command view's own, zoomed out (`zoom`) as a player
 * would to see the whole pass; `?touchviz=1` draws the fingers.
 */
interface Hull { id: string; kind: string; x: number; y: number; sx: number; sy: number }

/** Own hulls (game pose + page px). Empty while none is drawn. */
async function ownHulls(page: Page): Promise<Hull[]> {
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

/** Game point → page px through the live camera. */
async function screenOf(page: Page, x: number, y: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate(([gx, gy]) => {
    const g = globalThis as { __eqxWorldToScreen?: (x: number, y: number) => { x: number; y: number } };
    const canvas = document.querySelector('[data-testid="game-surface"]')?.getBoundingClientRect();
    const s = g.__eqxWorldToScreen?.(gx, gy);
    return s ? { x: s.x + (canvas?.x ?? 0), y: s.y + (canvas?.y ?? 0) } : null;
  }, [x, y] as const).catch(() => null);
}

const selCount = (page: Page): Promise<number> =>
  page.locator('[data-testid="game-surface"]').getAttribute('data-fleet-sel-count').then((v) => Number(v ?? '0')).catch(() => 0);

async function waitUntil(ctx: ShotContext, pred: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await ctx.sleep(120);
  }
  return false;
}

export const moveRoundShip: Shot = {
  id: 'move-round-ship',
  section: 'mechanics',
  title: 'Moves steer round ships',
  caption: 'Send a fighter wing past your battleship: they fly round its hull, not into it.',
  features: [],
  docs: ['rts-command', 'ai-pilots'],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  target: {
    room: 'battle-mixed',
    params: { shipKind: 'battleship', startMode: 'command', art: 'machined', fx: 'new', zoom: 0.02, touchviz: 1 },
  },
  hud: 'full',
  durationMs: 60_000,
  endsWithRun: true,
  async prepare(ctx) {
    const ok = await waitUntil(ctx, async () => {
      const hs = await ownHulls(ctx.page);
      return hs.some((h) => h.kind === 'battleship') && hs.filter((h) => h.kind === 'fighter').length >= 6;
    }, 30_000);
    if (!ok) throw new Error(`setup: no battleship + 6 fighters of mine (${(await ownHulls(ctx.page)).map((h) => h.kind).join(',')})`);
    await artSettled(ctx);
    await ctx.sleep(1500);
  },
  async run(ctx) {
    const { page } = ctx;
    const pad = await touch(page, ctx.log);
    const t0 = Date.now();
    const mark = (what: string): void => ctx.log(`  [move-round ${((Date.now() - t0) / 1000).toFixed(1)} s] ${what}`);
    await ctx.sleep(1500);

    // 1. Hold still, then drag a box round the fighter wing.
    const hs = await ownHulls(page);
    const fighters = hs.filter((h) => h.kind === 'fighter');
    const bs = hs.find((h) => h.kind === 'battleship')!;
    const boxPad = 14;
    const x0 = Math.min(...fighters.map((h) => h.sx)) - boxPad, x1 = Math.max(...fighters.map((h) => h.sx)) + boxPad;
    const y0 = Math.min(...fighters.map((h) => h.sy)) - boxPad, y1 = Math.max(...fighters.map((h) => h.sy)) + boxPad;
    const f = pad.finger();
    await f.down(x0, y0);
    await f.hold(700);
    await f.dragTo(x1, y1, { ms: 900 });
    await f.up();
    await waitUntil(ctx, async () => (await selCount(page)) > 0, 3000);
    mark(`box-selected ${await selCount(page)} (fighters on screen: ${fighters.length})`);
    await ctx.sleep(1200);

    // 2. Move hex, then the far side of the battleship: the line from the
    //    wing's middle through the battleship's centre, out past its hull.
    const hex = await page.getByTestId('do-hex-move').boundingBox({ timeout: 3000 }).catch(() => null);
    if (hex) await pad.finger().tap(hex.x + hex.width / 2, hex.y + hex.height / 2);
    else mark('no Move hex on screen');
    await ctx.sleep(900);
    const fx = fighters.reduce((a, h) => a + h.x, 0) / fighters.length;
    const fy = fighters.reduce((a, h) => a + h.y, 0) / fighters.length;
    const R = getShipKind('battleship').radius;
    // A player taps open map, never a HUD button: try points past the hull
    // (the line from the wing still runs through it) until one is on the
    // game surface and clear of the HUD.
    const base = Math.atan2(bs.y - fy, bs.x - fx);
    let gx = 0, gy = 0;
    let tap: { x: number; y: number } | null = null;
    search: for (const past of [R + 2500, R + 1800, R + 1200]) {
      for (const off of [0, 0.25, -0.25, 0.5, -0.5]) {
        const px = bs.x + Math.cos(base + off) * past, py = bs.y + Math.sin(base + off) * past;
        // The straight line wing → point must cross the hull.
        const lx = px - fx, ly = py - fy, ll = Math.hypot(lx, ly);
        if (Math.abs((bs.x - fx) * ly - (bs.y - fy) * lx) / ll > 0.7 * R) continue;
        const s = await screenOf(page, px, py);
        if (!s) continue;
        const clear = await page.evaluate(([sx, sy]) => {
          const vw = window.innerWidth, vh = window.innerHeight;
          // Open middle of the screen: clear of the tabs (top left), the
          // order hexes (bottom right) and the rail, so the wing stays in view.
          if (sx < 0.2 * vw || sy < 0.2 * vh || sx > 0.65 * vw || sy > 0.8 * vh) return false;
          const el = document.elementFromPoint(sx, sy);
          return !!el && !!el.closest('[data-testid="game-surface"]');
        }, [s.x, s.y] as const).catch(() => false);
        if (clear) { gx = px; gy = py; tap = s; break search; }
      }
    }
    if (tap) await pad.finger().tap(tap.x, tap.y);
    else mark('no clear goal point across the battleship on screen: no tap');
    await ctx.sleep(400);
    // What the tap hit and what the client sent (the order, if any).
    const sent = await page.evaluate(([tx, ty]) => {
      const el = tx === null ? null : document.elementFromPoint(tx, ty!);
      const logs = (globalThis as { __eqxLogs?: Array<{ tag: string; data: unknown }> }).__eqxLogs ?? [];
      const orders = logs.filter((e) => e.tag === 'fleet_order' || e.tag === 'fleet_mode_pick').slice(-3);
      return { under: el ? (el.getAttribute('data-testid') ?? el.tagName) : null, orders: JSON.stringify(orders.map((e) => [e.tag, e.data])) };
    }, [tap?.x ?? null, tap?.y ?? null] as const).catch(() => ({ under: 'eval failed', orders: '' }));
    mark(`tap at ${tap ? `${tap.x.toFixed(0)},${tap.y.toFixed(0)}` : 'none'} on ${sent.under} (viewport ${page.viewportSize()?.width}x${page.viewportSize()?.height}); sent ${sent.orders}`);
    mark(`Move to (${gx.toFixed(0)}, ${gy.toFixed(0)}); wing at (${fx.toFixed(0)}, ${fy.toFixed(0)}), battleship (${bs.x.toFixed(0)}, ${bs.y.toFixed(0)}) R=${R.toFixed(0)}`);

    // 3. Watch: log each fighter's closest pass to the battleship's centre.
    const ids = new Set(fighters.map((h) => h.id));
    const minD = new Map<string, number>();
    const end = Date.now() + 50_000;
    let lastLog = 0;
    while (Date.now() < end) {
      const now = await ownHulls(page);
      const b = now.find((h) => h.kind === 'battleship');
      if (b) for (const h of now) if (ids.has(h.id)) minD.set(h.id, Math.min(minD.get(h.id) ?? Infinity, Math.hypot(h.x - b.x, h.y - b.y)));
      if (Date.now() - lastLog > 5000) {
        lastLog = Date.now();
        const left = now.filter((h) => ids.has(h.id)).map((h) => Math.hypot(h.x - gx, h.y - gy));
        mark(`to goal: ${left.map((v) => v.toFixed(0)).join(',')}`);
      }
      await ctx.sleep(250);
    }
    mark(`closest pass to battleship centre: ${[...minD.values()].map((v) => v.toFixed(0)).join(',')} (R=${R.toFixed(0)})`);
    await pad.dispose();
  },
};
