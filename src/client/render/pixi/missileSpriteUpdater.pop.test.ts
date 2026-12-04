/**
 * Point-defence looks on the missile FX queue (PDC redo: hits must be
 * visible). A missile shot down by point defence (`intercepted`) gets the
 * bright intercept burst (`FxExplosions.spawnPdcBurst`), a non-lethal PDC hit
 * (`hit`) a small star spark (`spawnPdcSpark`); every other detonation keeps
 * the warhead blast. All spawn on game time (`fxNow`), the clock
 * FxExplosions ticks on, and the PDC looks keep a minimum screen size.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Container, Graphics } from 'pixi.js';

const scaleSet = vi.fn();
vi.mock('./spriteBuilders.js', () => ({
  buildMissileGfx: (): unknown => ({ x: 0, y: 0, rotation: 0, alpha: 1, destroy: (): void => {} }),
  buildMissileExplosionGfx: (): unknown => ({ x: 0, y: 0, alpha: 1, scale: { x: 1, set: scaleSet }, destroy: (): void => {} }),
}));

import { MISSILE_HIT_SPARK, MISSILE_INTERCEPT_BURST, updateMissileSprites, type MissileSpriteCtx } from './missileSpriteUpdater.js';
import type { FxExplosions } from '../art/fx/FxExplosions.js';
import type { RenderMirror } from '@core/contracts/IRenderer';

type Fn = ReturnType<typeof vi.fn>;
function fakeFx(): { fx: FxExplosions; spawn: Fn; spawnPdcBurst: Fn; spawnPdcSpark: Fn } {
  const spawn = vi.fn(() => true);
  const spawnPdcBurst = vi.fn(() => true);
  const spawnPdcSpark = vi.fn(() => true);
  return { fx: { spawn, spawnPdcBurst, spawnPdcSpark } as unknown as FxExplosions, spawn, spawnPdcBurst, spawnPdcSpark };
}

function ctxWith(fx: FxExplosions | null, cameraScale?: number): MissileSpriteCtx {
  const container = { addChild: (): void => {}, removeChild: (): void => {} } as unknown as Container;
  return {
    shipContainer: container, missileSprites: new Map<number, Graphics>(), missileSeenScratch: new Set<number>(),
    activeExplosions: [], fxExplosions: fx, ...(cameraScale !== undefined ? { cameraScale } : {}),
  };
}

type Kind = 'blast' | 'intercepted' | 'hit';
function mirrorWith(kind: Kind): RenderMirror {
  const evt = kind === 'intercepted' ? { x: 10, y: 20, splashRadius: 4, missileId: 7, intercepted: true as const }
    : kind === 'hit' ? { x: 10, y: 20, splashRadius: 0, missileId: 7, hit: true as const }
      : { x: 10, y: 20, splashRadius: 120, missileId: 7 };
  return { ships: new Map(), localPlayerId: null, pendingMissileExplosions: [evt] };
}

/** The old pop's radius (u), before the PDC redo. */
const OLD_POP_R = 9;

describe('missile detonation fx', () => {
  it('intercepted: the bright burst on game time, no warhead blast, no spark', () => {
    const f = fakeFx();
    updateMissileSprites(mirrorWith('intercepted'), ctxWith(f.fx), 50_000, 1_234);
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.spawnPdcSpark).not.toHaveBeenCalled();
    expect(f.spawnPdcBurst).toHaveBeenCalledWith(10, 20, MISSILE_INTERCEPT_BURST.r, 1_234);
  });

  it('the burst is 2-3x the old pop, still under a warhead blast', () => {
    const k = MISSILE_INTERCEPT_BURST.r / OLD_POP_R;
    expect(k).toBeGreaterThanOrEqual(2);
    expect(k).toBeLessThanOrEqual(3);
    expect(MISSILE_INTERCEPT_BURST.r).toBeLessThan(34); // the blast's 34 u floor
  });

  it('far zoom (camera 0.035, phone landscape): the burst keeps its minimum screen size', () => {
    const f = fakeFx();
    const cam = 0.035;
    updateMissileSprites(mirrorWith('intercepted'), ctxWith(f.fx, cam), 50_000, 1_234);
    const r = f.spawnPdcBurst.mock.calls[0]![2] as number;
    expect(r * MISSILE_INTERCEPT_BURST.spanR * cam).toBeCloseTo(MISSILE_INTERCEPT_BURST.minScreenPx, 6);
    expect(MISSILE_INTERCEPT_BURST.minScreenPx).toBeGreaterThan(14);
  });

  it('a non-lethal PDC hit: a spark at the hit, game time; no blast, no burst', () => {
    const f = fakeFx();
    updateMissileSprites(mirrorWith('hit'), ctxWith(f.fx), 50_000, 1_234);
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.spawnPdcBurst).not.toHaveBeenCalled();
    expect(f.spawnPdcSpark).toHaveBeenCalledWith(10, 20, MISSILE_HIT_SPARK.r, 1_234);
  });

  it('far zoom: the spark keeps its minimum screen size and is smaller than the burst', () => {
    const f = fakeFx();
    const cam = 0.035;
    updateMissileSprites(mirrorWith('hit'), ctxWith(f.fx, cam), 50_000, 1_234);
    const r = f.spawnPdcSpark.mock.calls[0]![2] as number;
    expect(r * MISSILE_HIT_SPARK.spanR * cam).toBeCloseTo(MISSILE_HIT_SPARK.minScreenPx, 6);
    expect(MISSILE_HIT_SPARK.minScreenPx).toBeLessThan(MISSILE_INTERCEPT_BURST.minScreenPx);
    expect(MISSILE_HIT_SPARK.r * MISSILE_HIT_SPARK.spanR).toBeLessThan(MISSILE_INTERCEPT_BURST.r * MISSILE_INTERCEPT_BURST.spanR);
  });

  it('a normal detonation keeps the warhead blast at its splash size, on game time', () => {
    const f = fakeFx();
    updateMissileSprites(mirrorWith('blast'), ctxWith(f.fx), 50_000, 1_234);
    expect(f.spawnPdcBurst).not.toHaveBeenCalled();
    expect(f.spawnPdcSpark).not.toHaveBeenCalled();
    expect(f.spawn).toHaveBeenCalledWith(10, 20, 120, 1_234);
  });

  it('classic art: the shot-down fallback sprite is burst-sized', () => {
    scaleSet.mockClear();
    const ctx = ctxWith(null);
    updateMissileSprites(mirrorWith('intercepted'), ctx, 50_000, 1_234);
    expect(scaleSet).toHaveBeenCalledWith((MISSILE_INTERCEPT_BURST.spanR * MISSILE_INTERCEPT_BURST.r) / 2 / 36);
    expect(ctx.activeExplosions).toHaveLength(1);
  });
});
