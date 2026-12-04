/**
 * Per-frame missile sprite update. Mirrors `projectileSpriteUpdater.ts`
 * but reads from `mirror.missiles` and applies the **single-pose seam**
 * `resolveMissileDisplayPose` from MissileMirror.ts (one-pose-per-frame
 * rule — see src/client/CLAUDE.md "drone snapshot interpolation" for
 * the canonical pattern this mirrors).
 *
 * Each missile in `mirror.missiles` gets a sprite the first time we see
 * its id; sprites missing from this frame's map are destroyed.
 *
 * Also drains `mirror.pendingMissileExplosions` and spawns short-lived
 * explosion sprites at each detonation point (a point-defence kill: the
 * intercept burst; a point-defence hit that did not kill: a hit spark).
 */

import type { Container, Graphics } from 'pixi.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { resolveMissileDisplayPose } from '../../combat/MissileMirror.js';
import { buildMissileGfx, buildMissileExplosionGfx } from './spriteBuilders.js';
import { mainThreadNowMs } from '../mainThreadNow.js';
import { minScreenSizeMul } from '../incoming/incomingFire.js';
import { DEFAULT_MISSILE_LOOK_KEY, missileLookFor, missileLookTotalLen } from './missileLooks.js';
import type { FxExplosions, FxMissileTrails } from '../art/fx/FxExplosions.js';
import { beginShotFog, shotHidden } from '../../sensors/sensorShotFog.js';

export interface MissileSpriteCtx {
  shipContainer: Container;
  missileSprites: Map<number, Graphics>;
  /** Reused per-frame seen set — avoids per-frame allocation. */
  missileSeenScratch: Set<number>;
  /** Active explosion sprites with their spawn-time + max-life. */
  activeExplosions: Array<{ g: Graphics; spawnMs: number; lifeMs: number }>;
  /** New smoke trails and detonations (`?fx=new`, plan
   *  iridescent-seeking-rainbow v3 B4); null or not ready = today's look. */
  fxTrails?: FxMissileTrails | null;
  fxExplosions?: FxExplosions | null;
  /** Camera scale (px per u) this frame: looked missiles (cruise) keep their
   *  look's `minScreenPx` long via `minScreenSizeMul`. Absent = 1. */
  cameraScale?: number;
}

const EXPLOSION_LIFE_MS = 400;

/** A missile shot down by point defence (`intercepted`, plan ordnance 1c;
 *  PDC redo): a bright burst, `FxExplosions.spawnPdcBurst` (white → yellow →
 *  orange flash, thin yellow ring, 4 debris streaks, ~0.35 s; no fireball, no
 *  smoke). `r` (u) is its size unit: the ring ends ~4.4 r across, 2–3× the
 *  old pop (r 9, ~2.6 r across). At least `minScreenPx` across on screen, so
 *  it reads at the far zoom (`minScreenSizeMul`). */
export const MISSILE_INTERCEPT_BURST = { r: 22, spanR: 4.4, minScreenPx: 40 } as const;
/** A point-defence round hit a missile without killing it (`hit`): a small
 *  white-yellow star spark, `FxExplosions.spawnPdcSpark` (white dot, 4 short
 *  rays, ~0.15 s), ~3.2 r across, at least `minScreenPx` on screen. */
export const MISSILE_HIT_SPARK = { r: 4, spanR: 3.2, minScreenPx: 8 } as const;
/** A point-defence round's fuse burst (`pendingPdcFlak`): a small pop and a
 *  dim smoke puff, `FxExplosions.spawnPdcFlak` (~0.5 s), ~2 r across, at
 *  least `minScreenPx` on screen. Smaller and dimmer than a kill burst. */
export const PDC_FLAK_PUFF = { r: 9, spanR: 2, minScreenPx: 6 } as const;
/** The classic missile-explosion sprite's outer size (u) at scale 1. */
const CLASSIC_EXPLOSION_U = 36;

/**
 * The time missile poses are resolved at: the main thread's frame time
 * (`mirror.frameTimeMs`), falling back to the renderer's clock when absent.
 * Missile samples are stamped on the main thread, but on desktop the renderer
 * is a worker whose `performance.now()` counts from the worker's own
 * `timeOrigin` (set when the worker started, later than the page's), so its
 * `now − delay` would sit that far behind every stamp.
 */
export function missilePoseNowMs(mirror: RenderMirror, rendererNowMs: number): number {
  return mainThreadNowMs(mirror, rendererNowMs);
}

/** `nowMs` is the renderer's clock (trails, classic explosion fades); poses
 *  resolve on the main-thread clock, `missilePoseNowMs`. `fxNowMs` is game
 *  time (`fxNow`), the clock `FxExplosions` ticks on: its blasts and pops
 *  spawn on it (absent = `nowMs`). */
export function updateMissileSprites(
  mirror: RenderMirror,
  ctx: MissileSpriteCtx,
  nowMs: number,
  fxNowMs = nowMs,
): void {
  // 1. Update existing missile sprites + spawn new ones.
  const trails = ctx.fxTrails && ctx.fxTrails.ready() ? ctx.fxTrails : null;
  trails?.beginFrame();
  if (mirror.missiles) {
    const seen = ctx.missileSeenScratch;
    seen.clear();
    const poseNowMs = missilePoseNowMs(mirror, nowMs);
    const camScale = ctx.cameraScale ?? 1;
    beginShotFog(mirror.frameTimeMs);
    for (const [id, m] of mirror.missiles) {
      seen.add(id);
      // Single-pose-per-frame resolution — every consumer reads through
      // resolveMissileDisplayPose at this frame's main-thread time.
      const pose = resolveMissileDisplayPose(mirror, id, poseNowMs);
      if (!pose) continue;
      // Per-weapon look (missileLooks.ts); null = the classic heat-seeker dart.
      const look = missileLookFor(m.weaponId);
      let g = ctx.missileSprites.get(id);
      if (g && g.label !== (look ? look.key : DEFAULT_MISSILE_LOOK_KEY)) {
        // A reused id under another weapon: rebuild once, on the change only.
        ctx.shipContainer.removeChild(g);
        g.destroy();
        ctx.missileSprites.delete(id);
        g = undefined;
      }
      if (!g) {
        g = buildMissileGfx(look);
        ctx.shipContainer.addChild(g);
        ctx.missileSprites.set(id, g);
      }
      // Sensors S2: a fogged shooter's missile (and its trail) draws only
      // inside my side's eyes, so it never shows where it was fired from.
      g.visible = !shotHidden(mirror, m.ownerId, pose.x, pose.y);
      if (!g.visible) continue;
      g.x = pose.x;
      g.y = -pose.y; // Pixi Y-flip (game space is Y-up)
      // Pixi-up: angle 0 → forward (-y). Sprite is drawn pointing up
      // (-y) at rotation 0, so we map game-angle directly with sign-flip
      // for the Y axis.
      g.rotation = -pose.angle;
      // Fade slightly near end-of-life (lifePct < 0.15) so a missile
      // about to expire reads as fading rather than disappearing.
      // A look with no flight-time limit (cruise) never fades by lifePct;
      // only detonation / despawn ends it.
      g.alpha = look && !look.fadesWithLife ? 1
        : pose.lifePct < 0.15 ? Math.max(0.3, pose.lifePct / 0.15) : 1;
      if (look) g.scale.set(minScreenSizeMul(missileLookTotalLen(look), camScale, look.minScreenPx));
      trails?.draw(id, pose.x, pose.y, pose.angle, nowMs);
    }
    // Reap sprites for missiles that left the mirror.
    for (const [id, g] of ctx.missileSprites) {
      if (!seen.has(id)) {
        ctx.shipContainer.removeChild(g);
        g.destroy();
        ctx.missileSprites.delete(id);
      }
    }
  }

  // 2. Drain pending explosions — one sprite per detonation.
  // Plan combat-fx-hunt (2026-05-31): clearing the array here was
  // INSUFFICIENT in worker-renderer mode. Each RENDER message clones
  // the mirror via structured-clone; clearing the clone's array left
  // the MAIN THREAD's `pendingMissileExplosions` populated, so the
  // next frame re-shipped + re-spawned the same explosion sprites,
  // stacking forever. Clearing now lives in `consumeOneFrameTriggers`
  // (called on the main-thread mirror per gameRafLoop frame, gated on
  // `shouldRender` for the worker-skip-frame contract). This loop
  // ONLY reads the events; clearing is the caller's job.
  trails?.endFrame();
  const flak = mirror.pendingPdcFlak;
  if (flak && flak.length > 0 && ctx.fxExplosions) {
    const L = PDC_FLAK_PUFF, r = L.r * minScreenSizeMul(L.spanR * L.r, ctx.cameraScale ?? 1, L.minScreenPx);
    for (let i = 0; i + 1 < flak.length; i += 2) ctx.fxExplosions.spawnPdcFlak(flak[i]!, flak[i + 1]!, r, fxNowMs);
  }
  const explosions = mirror.pendingMissileExplosions;
  if (explosions && explosions.length > 0) {
    const camScale = ctx.cameraScale ?? 1;
    for (const evt of explosions) {
      const look = evt.hit === true ? MISSILE_HIT_SPARK : evt.intercepted === true ? MISSILE_INTERCEPT_BURST : null;
      const fx = ctx.fxExplosions;
      // Point-defence looks keep a minimum screen size (far zoom).
      const r = look ? look.r * minScreenSizeMul(look.spanR * look.r, camScale, look.minScreenPx) : 0;
      if (look === MISSILE_HIT_SPARK ? fx?.spawnPdcSpark(evt.x, evt.y, r, fxNowMs)
        : look ? fx?.spawnPdcBurst(evt.x, evt.y, r, fxNowMs)
          : fx?.spawn(evt.x, evt.y, Math.max(34, evt.splashRadius), fxNowMs)) continue;
      const g = buildMissileExplosionGfx();
      g.x = evt.x;
      g.y = -evt.y;
      // Scale to splash radius. The base sprite reads as ~36u outer; we
      // scale so the visible explosion roughly matches the damage zone
      // (point defence: the look's span).
      g.scale.set((look ? look.spanR * r / 2 : evt.splashRadius) / CLASSIC_EXPLOSION_U);
      ctx.shipContainer.addChild(g);
      ctx.activeExplosions.push({ g, spawnMs: nowMs, lifeMs: EXPLOSION_LIFE_MS });
    }
    // DELIBERATELY NOT clearing `explosions.length = 0` here — that was
    // the worker-mode bug. Caller (gameRafLoop via consumeOneFrameTriggers)
    // owns the clear on the main-thread mirror.
  }

  // 3. Advance + reap active explosions (fade out over EXPLOSION_LIFE_MS).
  let writeIdx = 0;
  for (let i = 0; i < ctx.activeExplosions.length; i++) {
    const e = ctx.activeExplosions[i]!;
    const t = (nowMs - e.spawnMs) / e.lifeMs;
    if (t >= 1) {
      ctx.shipContainer.removeChild(e.g);
      e.g.destroy();
      continue;
    }
    e.g.alpha = 1 - t;
    // Gentle scale-up so the explosion expands as it fades.
    const baseScale = e.g.scale.x; // captured at spawn
    void baseScale;
    if (i !== writeIdx) ctx.activeExplosions[writeIdx] = e;
    writeIdx++;
  }
  ctx.activeExplosions.length = writeIdx;
}
