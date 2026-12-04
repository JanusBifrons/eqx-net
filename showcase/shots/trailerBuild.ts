import type { Shot, ShotContext } from '../types.js';
import { touch, type Finger } from '../touch.js';
import { AS_PILOT } from './_helpers.js';

/**
 * Trailer beat 6 (plan trailer-tracer C1): "a fast-forwarded build of the
 * base". The base that fired the siege volley (`showcase-trailer-battle`)
 * grows, built through the real Build UI by touch at 4× game speed
 * (`timeScale` join option): a new deck plate beside the base, then buildings
 * on it, each planned and sent with Build, going up piece by piece as the
 * Capital's minerals flow to them. Review take, not in the reel.
 *
 * Each place tries a list of spots in turn and keeps the first the game
 * accepts (the log says why any was refused); `EQX_TRAILER_SNAPS=<dir>` saves
 * a still at every step for review.
 */
type Pt = readonly [number, number];
/** Where the new deck plate goes: plate cell (2, 0) of the lattice
 *  i·(3250, 1125.5) + j·(650, 3377.5), just outside the base's east gate. It
 *  is the one free cell touching the deck (it grows the deck, so the
 *  Capital's minerals reach it): the base's own plates, its fence and the
 *  wreck field refuse the rest (worked out with the server's own placement
 *  check, not on film). The rest are fall-backs on the same edge. */
const PLATE_SPOTS: readonly Pt[] = [[6500, 2251], [4550, 7880.5], [-4550, 7881.5]];
/** The plate's ring hexes (its centre holds the plate's connector). */
const HEX_RING: readonly Pt[] = [[1300, 0], [-1300, 0], [650, 1126], [-650, 1126], [650, -1126], [-650, -1126]];
/** What goes on the plate, by category: one per hex after the plate. */
const BUILDINGS: ReadonlyArray<{ cat: string; kind: string }> = [
  { cat: 'economy', kind: 'solar' }, { cat: 'economy', kind: 'solar' }, { cat: 'economy', kind: 'battery' },
  { cat: 'defence', kind: 'turret' }, { cat: 'defence', kind: 'missile_turret' },
];

const SNAP_DIR = process.env.EQX_TRAILER_SNAPS ?? '';

async function tapId(ctx: ShotContext, f: Finger, id: string): Promise<boolean> {
  const box = await ctx.page.getByTestId(id).first().boundingBox().catch(() => null);
  if (box === null) { ctx.log(id + ' missing'); return false; }
  await f.tap(box.x + box.width / 2, box.y + box.height / 2);
  return true;
}

/** What a finger at (x, y) would land on (diagnosis for the log). */
async function under(ctx: ShotContext, x: number, y: number): Promise<string> {
  return ctx.page.evaluate(([px, py]) => {
    const e = document.elementFromPoint(px!, py!) as HTMLElement | null;
    return e === null ? 'nothing' : e.tagName + (e.dataset['testid'] !== undefined ? '#' + e.dataset['testid'] : '') + (e.closest('[data-testid]') as HTMLElement | null)?.dataset['testid'];
  }, [x, y]);
}

async function still(ctx: ShotContext, tag: string): Promise<void> {
  if (SNAP_DIR !== '') await ctx.page.screenshot({ path: SNAP_DIR + '/' + tag + '.png' }).catch(() => undefined);
}

type Ghost = { wx: number; wy: number; px: number; py: number; why: string; ok: boolean };
async function ghost(ctx: ShotContext): Promise<Ghost> {
  return ctx.page.evaluate(() => {
    const d = (document.querySelector('[data-testid="game-surface"]') as HTMLElement | null)?.dataset ?? {};
    const c = document.querySelector('[data-testid="placement-confirm"]') as HTMLButtonElement | null;
    return {
      wx: Number(d.placementWorldX), wy: Number(d.placementWorldY), px: Number(d.placementScreenX), py: Number(d.placementScreenY),
      why: document.body.innerText.match(/Can.t build[^\n]*/)?.[0] ?? '', ok: c !== null && !c.disabled,
    };
  });
}

/** Pick `kind` from category `cat` on the Build sidebar. */
async function pick(ctx: ShotContext, f: Finger, cat: string, kind: string): Promise<void> {
  // After a Cancel the sidebar comes back by itself; open it only if shut.
  if (!(await ctx.page.getByTestId('build-cat-' + cat).first().isVisible().catch(() => false))) {
    await tapId(ctx, f, 'right-rail-build');
    await ctx.sleep(400);
  }
  await tapId(ctx, f, 'build-cat-' + cat);
  await ctx.sleep(400);
  await ctx.page.locator(`[data-testid="build-${kind}"] button`).first().click({ timeout: 5000 });
  await ctx.sleep(700);
}

export const trailerBuild: Shot = {
  id: 'trailer-build',
  section: 'mechanics',
  title: 'The base grows (4×)',
  caption: 'At four times speed, the base that fired the volley grows: a new deck plate, then solars, a battery and turrets on it, each going up as the Capital feeds it minerals (review take).',
  features: ['M23', 'M24', 'M26'],
  docs: ['building'],
  reel: false,
  server: 'lean',
  viewport: 'phone-landscape',
  ...AS_PILOT,
  target: { room: 'showcase-trailer-battle', params: { shipKind: 'fighter', initialHull: 1_000_000, spawnX: 0, spawnY: 3400, timeScale: 4, art: 'machined', fx: 'new' } },
  hud: 'full',
  captionLayout: 'none',
  durationMs: 70_000,
  async run(ctx) {
    const pad = await touch(ctx.page, ctx.log);
    try {
      const f = pad.finger();
      await ctx.sleep(800);
      await tapId(ctx, f, 'build-toggle');
      await ctx.sleep(700);
      await pick(ctx, f, 'deck', 'connector');
      // Where a world point is on screen: the renderer's own camera (dev hook,
      // main-thread renderer, as every showcase page runs).
      const at = ([x, y]: Pt): Promise<{ x: number; y: number }> => ctx.page.evaluate(([gx, gy]) =>
        (window as unknown as { __eqxWorldToScreen: (x: number, y: number) => { x: number; y: number } }).__eqxWorldToScreen(gx!, gy!), [x, y]);
      // The build camera opens close on the ship (a plate is wider than the
      // screen): pinch out, as a player does, to see the base and its edge.
      const vw = ctx.viewport.width, vh = ctx.viewport.height;
      const pinchOut = async (): Promise<void> => {
        const p = pad.finger(), q = pad.finger();
        await p.down(vw * 0.2, vh * 0.5); await q.down(vw * 0.8, vh * 0.5);
        await Promise.all([p.dragTo(vw * 0.45, vh * 0.5, { ms: 700 }), q.dragTo(vw * 0.55, vh * 0.5, { ms: 700 })]);
        await p.up(); await q.up();
        await ctx.sleep(300);
      };
      // Wide: closer framing on the base collapses the snapshot stream at 4×
      // (a game bug, its own fix); film it wide until then.
      await pinchOut();
      await pinchOut();
      await ctx.sleep(500);
      await still(ctx, '0-framed');

      /** Tap each spot (those on the open canvas) until the ghost is accepted;
       *  plan it. The world pose it took, or null. */
      const place = async (tag: string, spots: readonly Pt[]): Promise<Pt | null> => {
        for (const s of spots) {
          const p = await at(s);
          if (!(p.x > 0 && p.x < vw && p.y > 0 && p.y < vh) || !(await under(ctx, p.x, p.y)).includes('game-surface')) continue;
          await f.tap(p.x, p.y);
          await ctx.sleep(700);
          const g = await ghost(ctx);
          ctx.log(`${tag} try (${s[0]}, ${s[1]}) -> (${Math.round(g.wx)}, ${Math.round(g.wy)}) ok=${g.ok} ${g.why}`);
          if (!g.ok) continue;
          await still(ctx, tag);
          await tapId(ctx, f, 'placement-confirm');
          await ctx.sleep(600);
          return [g.wx, g.wy];
        }
        ctx.log(tag + ': no spot accepted');
        return null;
      };

      // Plan then Build, as a player does: plan the plate, then the
      // buildings on it (a planned plate counts as deck for them), then one
      // Build sends the lot and the Capital's minerals feed them all.
      const plate = await place('1-plate', PLATE_SPOTS);
      if (plate === null) return;
      for (let i = 0; i < BUILDINGS.length; i++) {
        const { cat, kind } = BUILDINGS[i]!;
        await pick(ctx, f, cat, kind);
        // Hexes already planned are refused (too close) and skipped.
        await place(`3-${i}-${kind}`, HEX_RING.map(([dx, dy]) => [plate[0] + dx, plate[1] + dy] as Pt));
      }
      await still(ctx, '2-planned');
      await tapId(ctx, f, 'placement-build');
      await ctx.sleep(600);
      await tapId(ctx, f, 'placement-cancel');
      await ctx.sleep(500);
      // Shut the Build sidebar (its ✕, as a player would) to watch the base.
      const shut = await ctx.page.locator('[data-testid="build-sidebar"] [aria-label="Close"]').first().boundingBox().catch(() => null);
      if (shut !== null) await f.tap(shut.x + shut.width / 2, shut.y + shut.height / 2);
      else ctx.log('build sidebar close missing');
      await ctx.sleep(500);
      await still(ctx, '4-sent');
      // Watch them go up: ~2 min of game time.
      for (let s = 0; s < 6; s++) { await ctx.sleep(5000); await still(ctx, `5-${s}`); }
    } finally {
      await pad.dispose();
    }
  },
};
