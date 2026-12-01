/**
 * Point-defence rounds (plan ordnance 1c): a thin, dashed stream in a
 * saturated "Expanse" yellow, picked by the weapon's ordnance-only flag through
 * the per-weapon style lookup. Every other style keeps its look.
 */
import { describe, expect, it } from 'vitest';
import { Texture, type Sprite } from 'pixi.js';
import type { ArtHandle, ArtService } from '../ArtService.js';
import { getWeapon } from '@core/combat/WeaponCatalogue';
import { FX_PDC_STYLE, FxProjectiles, fxProjectileStyle, fxStreakLen, fxStreakWidth, fxStyleBase } from './FxWeapons.js';

function fakeArt(): ArtService {
  const h = (): ArtHandle => ({ key: 'k', job: { type: 'fx', id: 'x' }, rig: undefined as never, state: 'ready', ship: null, struct: null,
    fx: { tex: Texture.WHITE, frames: [Texture.WHITE], w: 1, h: 1 } });
  return { fx: () => h() } as unknown as ArtService;
}

const rgb = (c: number): [number, number, number] => [(c >> 16) & 255, (c >> 8) & 255, c & 255];

describe('the PDC style lookup', () => {
  it('the pdc (an ordnance-only weapon) draws as the pdc stream', () => {
    expect(fxProjectileStyle('pdc', false)).toBe('pdc');
  });

  it('every other weapon keeps its style', () => {
    expect(fxProjectileStyle('laser', false)).toBe('bolt');
    expect(fxProjectileStyle('aa_bolt', false)).toBe('bolt');
    expect(fxProjectileStyle('autocannon', false)).toBe('tracer');
    expect(fxProjectileStyle('railgun', false)).toBe('slug');
    expect(fxProjectileStyle('naval_m', false)).toBe('shell');
    expect(fxProjectileStyle('not-a-weapon', false)).toBe('tracer');
    expect(fxProjectileStyle(undefined, false)).toBe('tracer');
    expect(fxProjectileStyle('pulse-orb', false)).toBeNull();
  });

  it('the old tables are unchanged (bolt, tracer, shell, slug)', () => {
    expect(fxStyleBase('bolt')).toMatchObject({ len: 30, width: 9, trail: 3, step: 12, tint: 0xffc860 });
    expect(fxStyleBase('tracer')).toMatchObject({ len: 38, width: 4, trail: 0, step: 12, tint: 0xffe6a0 });
    expect(fxStyleBase('shell')).toMatchObject({ len: 40, width: 4, trail: 3, step: 12, tint: 0xffb347 });
    expect(fxStyleBase('slug')).toMatchObject({ len: 200, trail: 3, step: 60, tint: 0xd8ecff });
  });
});

describe('the PDC round look', () => {
  it('a saturated yellow, unlike the gold bolt, pale tracer and orange shell', () => {
    const [r, g, b] = rgb(FX_PDC_STYLE.tint);
    expect(r).toBeGreaterThanOrEqual(240);
    expect(g).toBeGreaterThanOrEqual(190);
    expect(b, 'saturated: little blue').toBeLessThanOrEqual(80);
    for (const s of ['bolt', 'tracer', 'shell', 'slug'] as const) expect(fxStyleBase(s).tint).not.toBe(FX_PDC_STYLE.tint);
    // Paler tracer has far more blue in it (it read near-white).
    expect(rgb(fxStyleBase('tracer').tint)[2]).toBeGreaterThan(b + 60);
  });

  it('a dashed stream: each dash is at most half the round spacing, so gaps show', () => {
    // Rounds leave one every cooldownTicks at speed u/s: spacing = speed × cooldown / 60.
    const def = getWeapon('pdc');
    if (def.mode !== 'projectile') throw new Error('pdc is a projectile');
    const spacing = (def.speed * def.cooldownTicks) / 60;
    expect(fxStreakLen('pdc')).toBeLessThanOrEqual(spacing / 2);
    // Long enough to read as a stream at play zoom, not a speck.
    expect(fxStreakLen('pdc')).toBeGreaterThanOrEqual(spacing / 4);
    expect(FX_PDC_STYLE.trail, 'no trail piece: the next round is the next dash').toBe(0);
  });

  it('thin: no wider than the tracer, thinner than the bolt', () => {
    expect(fxStreakWidth('pdc')).toBeLessThanOrEqual(fxStreakWidth('tracer'));
    expect(fxStreakWidth('pdc')).toBeLessThan(fxStreakWidth('bolt'));
  });

  it('draws one yellow dash per round, no trail sprites', () => {
    const p = new FxProjectiles(fakeArt());
    p.beginFrame();
    p.draw('r', 'pdc', 0, 0, 2400, 0, 1);
    p.endFrame();
    // A view is head, core, then 3 trail sprites.
    const kids = p.container.children as Sprite[];
    expect(kids[0]!.tint).toBe(FX_PDC_STYLE.tint);
    for (const t of kids.slice(2, 5)) expect(t.visible).toBe(false);
  });

  it('each round flies down its own heading, so a sweeping burst bends', () => {
    const p = new FxProjectiles(fakeArt());
    p.beginFrame();
    p.draw('a', 'pdc', 0, 0, 2400, 0, 1);
    p.draw('b', 'pdc', 0, 0, 0, 2400, 1);
    p.endFrame();
    const kids = p.container.children as Sprite[];
    expect(kids[0]!.rotation).toBeCloseTo(0);
    expect(kids[5]!.rotation).toBeCloseTo(-Math.PI / 2);
  });
});
