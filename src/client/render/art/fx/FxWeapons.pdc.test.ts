/**
 * Point-defence rounds (plan ordnance 1c, owner pick "A · Solid yellow"): a
 * near-solid glowing stream in a saturated "Expanse" yellow, picked by the weapon's ordnance-only flag through
 * the per-weapon style lookup. Every other style keeps its look.
 */
import { describe, expect, it } from 'vitest';
import { Texture, type Sprite } from 'pixi.js';
import type { ArtHandle, ArtService } from '../ArtService.js';
import { getWeapon } from '@core/combat/WeaponCatalogue';
import { FX_BOLT_TINT, FX_PDC_CORE_SHARE, FX_PDC_CORE_TINT, FX_PDC_STYLE, FxProjectiles, fxProjectileStyle, fxStreakLen, fxStreakWidth, fxStyleBase, PDC_MIN_GLOW_PX } from './FxWeapons.js';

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
    expect(fxStyleBase('bolt')).toMatchObject({ len: 40, width: 14, trail: 3, step: 12, tint: FX_BOLT_TINT });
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

  it('a near-solid stream: each dash nearly fills the round spacing, with a hairline gap', () => {
    // Rounds leave one every cooldownTicks at speed u/s: spacing = speed × cooldown / 60.
    const def = getWeapon('pdc');
    if (def.mode !== 'projectile') throw new Error('pdc is a projectile');
    const spacing = (def.speed * def.cooldownTicks) / 60;
    // Shorter than the spacing, so a dash never overruns the next round.
    expect(fxStreakLen('pdc')).toBeLessThan(spacing);
    // Long enough that a burst reads as one line at play zoom, not specks
    // (the 80 u half-spacing dash was ~5 px on a phone: invisible).
    expect(fxStreakLen('pdc')).toBeGreaterThanOrEqual(spacing * 0.8);
    expect(FX_PDC_STYLE.trail, 'no trail piece: the next round is the next dash').toBe(0);
    // Wider than the old 6 u glow and the length floor never shrinks it.
    expect(fxStreakWidth('pdc')).toBeGreaterThanOrEqual(10);
    expect(PDC_MIN_GLOW_PX).toBeGreaterThanOrEqual(3);
  });

  it('a glow at least as thick as the bolt, with a whiter-yellow core down its middle', () => {
    // Owner take 5: "the arc should be quite thicker", so the stream reads at play zoom.
    expect(fxStreakWidth('pdc')).toBeGreaterThanOrEqual(fxStreakWidth('bolt'));
    const [r, g, b] = rgb(FX_PDC_CORE_TINT);
    expect(r).toBe(255);
    expect(g).toBeGreaterThan(rgb(FX_PDC_STYLE.tint)[1]);
    expect(b, 'yellow, not white').toBeLessThanOrEqual(170);
  });

  it('the core is pale yellow for a PDC round and white again for the next style', () => {
    const p = new FxProjectiles(fakeArt());
    p.beginFrame();
    p.draw('r', 'pdc', 0, 0, 2400, 0, 1);
    p.endFrame();
    const core = (p.container.children as Sprite[])[1]!;
    expect(core.tint).toBe(FX_PDC_CORE_TINT);
    // Owner take 13 ("way too bright"): the glow is dimmed under the core.
    expect((p.container.children as Sprite[])[0]!.alpha).toBeLessThan(core.alpha);
    expect(core.scale.y).toBeCloseTo(FX_PDC_STYLE.width * FX_PDC_CORE_SHARE);
    // The pooled view is reused by a tracer: its core is white again.
    p.beginFrame(); p.endFrame();
    p.beginFrame();
    p.draw('t', 'tracer', 0, 0, 2400, 0, 1);
    p.endFrame();
    expect(core.tint).toBe(0xffffff);
  });

  it('the glow width floors apart from the length (wsize), so a dash never stretches', () => {
    const p = new FxProjectiles(fakeArt());
    p.beginFrame();
    p.draw('r', 'pdc', 0, 0, 2400, 0, 1, 1, Infinity, 10);
    p.endFrame();
    const head = (p.container.children as Sprite[])[0]!;
    expect(head.scale.x).toBeCloseTo(FX_PDC_STYLE.len);
    expect(head.scale.y).toBeCloseTo(FX_PDC_STYLE.width * 10);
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

describe('the PDC dash at play zoom', () => {
  it('is floored longer than its glow is wide, so it never reads as a fat block', async () => {
    const { PDC_MIN_LEN_PX } = await import('./FxWeapons.js');
    // Owner take 10: "the bolts look wider than long".
    expect(PDC_MIN_LEN_PX).toBeGreaterThanOrEqual(PDC_MIN_GLOW_PX * 2);
    // Owner take 13: a 3× floor fused the dashes into one bright whip.
    expect(PDC_MIN_LEN_PX).toBeLessThan(PDC_MIN_GLOW_PX * 3);
  });
});
