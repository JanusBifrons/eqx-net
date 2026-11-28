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
 *  3. watch the wing fly round the battleship and reach the point (the
 *     room's fleet is on Hunt, so from there it sets off hunting).
 * The camera is the command view's own at its zoom-out floor; the player
 * first pans the map up (a quick drag) so the stern and the open water
 * round it are in view. `?touchviz=1` draws the fingers.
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
    params: { shipKind: 'battleship', startMode: 'command', art: 'machined', fx: 'new', zoom: 0.03, touchviz: 1 },
  },
  hud: 'full',
  durationMs: 48_000,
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

    // 0. Pan the map up (a quick drag, before the hold that starts a box):
    //    the battleship fills the height at the zoom floor, so this brings
    //    its stern and the water round it up into the open middle.
    {
      const vw = page.viewportSize()!.width, vh = page.viewportSize()!.height;
      const p = pad.finger();
      await p.down(0.4 * vw, 0.62 * vh);
      await p.dragTo(0.4 * vw, 0.62 * vh - 0.3 * vh, { ms: 300 });
      await p.up();
      await ctx.sleep(900);
    }

    // 1. Hold still, then drag a box round the fighter wing.
    const hs = await ownHulls(page);
    const fighters = hs.filter((h) => h.kind === 'fighter');
    const bs = hs.find((h) => h.kind === 'battleship')!;
    const boxPad = 32;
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
    // A player taps open map in the middle of the screen (clear of the tabs,
    // the order hexes and the rail, so the wing stays in view), on the far
    // side of the battleship so the straight line runs through the hull.
    // Screen px per game unit and the y sign, from the live camera.
    const bS = (await screenOf(page, bs.x, bs.y))!, bX = (await screenOf(page, bs.x + 1000, bs.y))!, bY = (await screenOf(page, bs.x, bs.y + 1000))!;
    const kx = (bX.x - bS.x) / 1000, ky = (bY.y - bS.y) / 1000;
    // Nearest the middle of the open map wins, so the wing settles in view.
    const mx = 0.36 * page.viewportSize()!.width, my = 0.55 * page.viewportSize()!.height;
    let gx = 0, gy = 0, best = Infinity;
    let tap: { x: number; y: number } | null = null;
    const vw = page.viewportSize()!.width, vh = page.viewportSize()!.height;
    for (let sy = 0.25 * vh; sy <= 0.75 * vh; sy += 12) {
      for (let sx = 0.2 * vw; sx <= 0.65 * vw; sx += 12) {
        const px = bs.x + (sx - bS.x) / kx, py = bs.y + (sy - bS.y) / ky;
        const dB = Math.hypot(px - bs.x, py - bs.y);
        if (dB < R + 1000) continue;
        // Far side of the battleship from the wing ...
        if ((px - bs.x) * (bs.x - fx) + (py - bs.y) * (bs.y - fy) <= 0) continue;
        // ... and the straight line wing → point runs through the hull.
        const lx = px - fx, ly = py - fy, ll = Math.hypot(lx, ly);
        if (Math.abs((bs.x - fx) * ly - (bs.y - fy) * lx) / ll > 0.5 * R) continue;
        const dM = Math.hypot(sx - mx, sy - my);
        if (dM >= best) continue;
        const clear = await page.evaluate(([cx, cy]) => {
          const el = document.elementFromPoint(cx, cy);
          return !!el && !!el.closest('[data-testid="game-surface"]');
        }, [sx, sy] as const).catch(() => false);
        if (clear) { best = dM; gx = px; gy = py; tap = { x: sx, y: sy }; }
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
    const end = Date.now() + 36_000;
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
