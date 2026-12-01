/**
 * A missile shot down by point defence (`cause` 'intercepted', plan ordnance
 * 1c) gives a small, quick yellow-white pop (FxExplosions' flash-only
 * variant), not the warhead blast; every other detonation keeps the blast.
 * Both spawn on game time (`fxNow`), the clock FxExplosions ticks on.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Container, Graphics } from 'pixi.js';

const scaleSet = vi.fn();
vi.mock('./spriteBuilders.js', () => ({
  buildMissileGfx: (): unknown => ({ x: 0, y: 0, rotation: 0, alpha: 1, destroy: (): void => {} }),
  buildMissileExplosionGfx: (): unknown => ({ x: 0, y: 0, alpha: 1, scale: { x: 1, set: scaleSet }, destroy: (): void => {} }),
}));

import { MISSILE_POP, updateMissileSprites, type MissileSpriteCtx } from './missileSpriteUpdater.js';
import type { FxExplosions } from '../art/fx/FxExplosions.js';
import type { RenderMirror } from '@core/contracts/IRenderer';

function fakeFx(): { fx: FxExplosions; spawn: ReturnType<typeof vi.fn>; spawnVaporise: ReturnType<typeof vi.fn> } {
  const spawn = vi.fn(() => true);
  const spawnVaporise = vi.fn(() => true);
  return { fx: { spawn, spawnVaporise } as unknown as FxExplosions, spawn, spawnVaporise };
}

function ctxWith(fx: FxExplosions | null): MissileSpriteCtx {
  const container = { addChild: (): void => {}, removeChild: (): void => {} } as unknown as Container;
  return { shipContainer: container, missileSprites: new Map<number, Graphics>(), missileSeenScratch: new Set<number>(), activeExplosions: [], fxExplosions: fx };
}

function mirrorWith(intercepted: boolean): RenderMirror {
  const evt = intercepted
    ? { x: 10, y: 20, splashRadius: 4, missileId: 7, intercepted: true as const }
    : { x: 10, y: 20, splashRadius: 120, missileId: 7 };
  return { ships: new Map(), localPlayerId: null, pendingMissileExplosions: [evt] };
}

describe('missile detonation fx', () => {
  it('intercepted: a small yellow-white pop on game time, no warhead blast', () => {
    const f = fakeFx();
    updateMissileSprites(mirrorWith(true), ctxWith(f.fx), 50_000, 1_234);
    expect(f.spawn).not.toHaveBeenCalled();
    expect(f.spawnVaporise).toHaveBeenCalledWith(10, 20, MISSILE_POP.r, 1_234, MISSILE_POP.tint, MISSILE_POP.seconds);
  });

  it('the pop is much smaller and quicker than a warhead blast', () => {
    expect(MISSILE_POP.r).toBeLessThanOrEqual(34 / 3); // the blast's 34 u floor
    expect(MISSILE_POP.seconds).toBeLessThanOrEqual(0.3);
    const [r, g, b] = [(MISSILE_POP.tint >> 16) & 255, (MISSILE_POP.tint >> 8) & 255, MISSILE_POP.tint & 255];
    expect(r).toBeGreaterThanOrEqual(240);
    expect(g).toBeGreaterThanOrEqual(220);
    expect(b, 'yellow-white, not pure white').toBeLessThan(g);
  });

  it('a normal detonation keeps the warhead blast at its splash size, on game time', () => {
    const f = fakeFx();
    updateMissileSprites(mirrorWith(false), ctxWith(f.fx), 50_000, 1_234);
    expect(f.spawnVaporise).not.toHaveBeenCalled();
    expect(f.spawn).toHaveBeenCalledWith(10, 20, 120, 1_234);
  });

  it('classic art: the shot-down fallback sprite is pop-sized', () => {
    scaleSet.mockClear();
    const ctx = ctxWith(null);
    updateMissileSprites(mirrorWith(true), ctx, 50_000, 1_234);
    expect(scaleSet).toHaveBeenCalledWith(MISSILE_POP.r / 36);
    expect(ctx.activeExplosions).toHaveLength(1);
  });
});
