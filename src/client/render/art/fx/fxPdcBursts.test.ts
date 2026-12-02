/**
 * Point-defence looks (`fxPdcBursts.ts`): the hit spark and the intercept
 * burst. Colours, lives, shapes.
 */
import { describe, expect, it } from 'vitest';
import { Container, Texture } from 'pixi.js';
import { makePdcFx, pdcBurstTint, pdcFxLife, PDC_BURST, PDC_FLAK, PDC_SPARK, tickPdcFx, type PdcFx } from './fxPdcBursts.js';

const rgb = (c: number): [number, number, number] => [(c >> 16) & 255, (c >> 8) & 255, c & 255];

function fx(burst: boolean, r: number): PdcFx {
  const f = makePdcFx(new Container(), Texture.WHITE, Texture.WHITE, Texture.WHITE);
  f.active = true; f.burst = burst; f.r = r; f.x = 100; f.y = -50; f.seed = 0;
  return f;
}
const dist = (f: PdcFx, j: number): number => Math.hypot(f.rays[j]!.position.x - f.x, f.rays[j]!.position.y - f.y);

describe('PDC hit spark', () => {
  it('lives ~0.15 s: a white dot and 4 white-yellow rays in a + star', () => {
    const f = fx(false, 4);
    expect(pdcFxLife(f)).toBeCloseTo(0.15, 6);
    tickPdcFx(f, 0.02);
    expect(f.core.visible).toBe(true);
    expect(f.core.tint).toBe(0xffffff);
    expect(f.rays).toHaveLength(4);
    for (const s of f.rays) {
      expect(s.visible).toBe(true);
      const [r, g, b] = rgb(s.tint);
      expect(r).toBe(255); expect(g).toBeGreaterThan(220); expect(b).toBeLessThan(g);
    }
    const a = f.rays.map((s) => s.rotation);
    for (let j = 1; j < 4; j++) expect(a[j]! - a[j - 1]!).toBeCloseTo(Math.PI / 2, 6);
    for (let j = 0; j < 4; j++) expect(dist(f, j)).toBeLessThanOrEqual(2 * f.r);
    expect(f.ring.visible).toBe(false);
  });

  it('fades out over its life', () => {
    const f = fx(false, 4);
    tickPdcFx(f, 0.01); const a0 = f.core.alpha;
    tickPdcFx(f, 0.12); expect(f.core.alpha).toBeLessThan(a0);
  });
});

describe('PDC intercept burst', () => {
  it('lives ~0.35 s; the flash goes white -> yellow -> orange', () => {
    expect(PDC_BURST.seconds).toBeCloseTo(0.35, 6);
    expect(pdcFxLife(fx(true, 22))).toBeCloseTo(0.35, 6);
    expect(pdcBurstTint(0)).toBe(0xffffff);
    expect(pdcBurstTint(0.4)).toBe(PDC_BURST.yellow);
    expect(pdcBurstTint(1)).toBe(PDC_BURST.orange);
  });

  it('a flash, a thin yellow ring that grows, and 4 debris streaks flying out', () => {
    const f = fx(true, 22);
    tickPdcFx(f, 0.05);
    expect(f.core.visible && f.glow.visible && f.ring.visible).toBe(true);
    expect(f.ring.tint).toBe(PDC_BURST.ring);
    const ring0 = f.ring.scale.x, d0 = dist(f, 0);
    tickPdcFx(f, 0.25);
    expect(f.ring.scale.x).toBeGreaterThan(ring0);
    expect(dist(f, 0)).toBeGreaterThan(d0);
    for (const s of f.rays) expect(s.visible).toBe(true);
  });

  it('is bigger than the spark at the same size unit and outlives it', () => {
    expect(PDC_BURST.seconds).toBeGreaterThan(PDC_SPARK.seconds);
    const s = fx(false, 10), b = fx(true, 10);
    tickPdcFx(s, 0.05); tickPdcFx(b, 0.05);
    expect(b.core.scale.x).toBeGreaterThan(s.core.scale.x);
  });
});

describe('PDC flak puff (owner take 15: "explode like a CIWS")', () => {
  function flak(r: number): PdcFx { const f = fx(false, r); f.flak = true; return f; }

  it('lives ~0.5 s: a short orange pop, then only a dim smoke puff that swells and fades', () => {
    const f = flak(9);
    expect(pdcFxLife(f)).toBeCloseTo(PDC_FLAK.seconds, 6);
    tickPdcFx(f, 0.02);
    expect(f.core.visible).toBe(true);
    expect(f.core.tint).toBe(PDC_FLAK.pop);
    tickPdcFx(f, 0.2);
    expect(f.core.visible).toBe(false);
    expect(f.glow.visible).toBe(true);
    expect(f.glow.tint).toBe(PDC_FLAK.smoke);
    const s0 = f.glow.scale.x, a0 = f.glow.alpha;
    expect(a0).toBeLessThanOrEqual(PDC_FLAK.smokeAlpha);
    tickPdcFx(f, 0.45);
    expect(f.glow.scale.x).toBeGreaterThan(s0);
    expect(f.glow.alpha).toBeLessThan(a0);
    expect(f.ring.visible).toBe(false);
    for (const s of f.rays) expect(s.visible).toBe(false);
  });
});
