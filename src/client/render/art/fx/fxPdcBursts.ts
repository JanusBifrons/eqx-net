/**
 * Point-defence looks for `FxExplosions` (PDC redo: hits must be visible).
 * Two small variants on their own pooled slots, so a stream of PDC hits can
 * never evict a warhead blast or a ship's death from the blast pool:
 *
 * - **Hit spark** (`spawnPdcSpark`): a round hit a missile without killing
 *   it. A white dot and 4 short white-yellow rays in a star, ~0.15 s.
 * - **Intercept burst** (`spawnPdcBurst`): a missile shot down. A radial
 *   flash going white → yellow → orange, a thin yellow ring and 4 short
 *   debris streaks thrown out, ~0.35 s.
 * - **Flak puff** (`spawnPdcFlak`): a round's fuse burst (near a missile or at
 *   the end of its flight; owner take 15, "explode like a CIWS"). A small
 *   short orange pop and a dim grey-brown smoke puff that swells and fades,
 *   ~0.5 s. Its own pool, so a storm of puffs never evicts a kill burst.
 *
 * `r` is the look's size unit (u) with the caller's min-screen-size factor
 * already in it. Same textures as the blasts (glow, ring, spark): no new fx
 * bake. Pooled; per frame only scalar writes (#14). Pixi space (Y down).
 */
import { Sprite, type Container, type Texture } from 'pixi.js';
import { envelope, lerpRgb } from './fxMath.js';

/** Pool cap: the oldest is reused past it. */
export const MAX_PDC_FX = 32;
/** Flak puff pool cap (60 rounds/s per gun end every second). */
export const MAX_PDC_FLAK = 96;
/** 4 rays / 4 debris streaks. */
const RAYS = 4;

/** The hit spark: life (s), dot and ray tints. */
export const PDC_SPARK = { seconds: 0.15, dot: 0xffffff, ray: 0xfff3a0 } as const;
/** The intercept burst: life (s) and its three flash colours, the ring's. */
export const PDC_BURST = { seconds: 0.35, white: 0xffffff, yellow: 0xffe066, orange: 0xff8a2a, ring: 0xffe14a } as const;
/** The flak puff: life (s), pop life (s), pop and smoke tints, smoke peak alpha. */
export const PDC_FLAK = { seconds: 0.5, popSeconds: 0.08, pop: 0xffb04a, smoke: 0x8a7f70, smokeAlpha: 0.4 } as const;

export interface PdcFx {
  active: boolean; burst: boolean; flak: boolean; x: number; y: number; r: number; t0: number; seed: number;
  core: Sprite; glow: Sprite; ring: Sprite; rays: Sprite[];
}

export function makePdcFx(layer: Container, glow: Texture, ring: Texture, spark: Texture): PdcFx {
  const mk = (t: Texture, ax: number): Sprite => {
    const s = new Sprite(t); s.anchor.set(ax, 0.5); s.visible = false; layer.addChild(s); return s;
  };
  const glowS = mk(glow, 0.5), ringS = mk(ring, 0.5);
  const rays: Sprite[] = [];
  for (let j = 0; j < RAYS; j++) rays.push(mk(spark, 1));
  const core = mk(glow, 0.5);
  return { active: false, burst: false, flak: false, x: 0, y: 0, r: 0, t0: 0, seed: 0, core, glow: glowS, ring: ringS, rays };
}

export function hidePdcFx(f: PdcFx): void {
  f.core.visible = false; f.glow.visible = false; f.ring.visible = false;
  for (const s of f.rays) s.visible = false;
}

/** The flash colour at burst progress `u` (0..1): white → yellow → orange. */
export function pdcBurstTint(u: number): number {
  return u < 0.4 ? lerpRgb(PDC_BURST.white, PDC_BURST.yellow, u / 0.4)
    : lerpRgb(PDC_BURST.yellow, PDC_BURST.orange, (u - 0.4) / 0.6);
}

/** Life (s) of a pooled look. */
export function pdcFxLife(f: PdcFx): number { return f.flak ? PDC_FLAK.seconds : f.burst ? PDC_BURST.seconds : PDC_SPARK.seconds; }

/** One frame of a pooled look at `age` s. The glow texture's visible core is
 *  about a sixth of its width, so a visible radius ρ is a scale of 6ρ / width. */
export function tickPdcFx(f: PdcFx, age: number): void {
  if (f.flak) tickFlak(f, age); else if (f.burst) tickBurst(f, age); else tickSpark(f, age);
}

function tickFlak(f: PdcFx, age: number): void {
  const R = f.r, u = age / PDC_FLAK.seconds;
  // Orange pop, R/2 visible radius, gone in popSeconds.
  f.core.visible = age < PDC_FLAK.popSeconds;
  if (f.core.visible) {
    f.core.position.set(f.x, f.y);
    f.core.scale.set((6 * R * 0.5) / f.core.texture.width);
    f.core.tint = PDC_FLAK.pop; f.core.alpha = 1 - age / PDC_FLAK.popSeconds;
  }
  // Smoke puff: swells 0.5 R → R, fades out.
  f.glow.visible = true;
  f.glow.position.set(f.x, f.y);
  f.glow.scale.set((6 * R * (0.5 + 0.5 * (1 - (1 - u) * (1 - u)))) / f.glow.texture.width);
  f.glow.tint = PDC_FLAK.smoke; f.glow.alpha = PDC_FLAK.smokeAlpha * (1 - u);
}

function tickSpark(f: PdcFx, age: number): void {
  const R = f.r, u = age / PDC_SPARK.seconds, fade = 1 - u;
  // White dot, R/2 visible radius.
  f.core.visible = true;
  f.core.position.set(f.x, f.y);
  f.core.scale.set((6 * R * 0.5) / f.core.texture.width);
  f.core.tint = PDC_SPARK.dot; f.core.alpha = fade;
  // 4 rays in a star (+ shape turned by the seed), out to 1.5 R, fast pop.
  const len = R * (0.9 + 0.3 * Math.min(1, u * 4));
  for (let j = 0; j < RAYS; j++) {
    const s = f.rays[j]!, a = f.seed + j * (Math.PI / 2);
    s.visible = true;
    s.position.set(f.x + Math.cos(a) * (R * 0.4 + len), f.y + Math.sin(a) * (R * 0.4 + len)); s.rotation = a;
    s.scale.set(len / s.texture.width, (R * 0.45) / s.texture.height);
    s.tint = PDC_SPARK.ray; s.alpha = fade;
  }
}

function tickBurst(f: PdcFx, age: number): void {
  const R = f.r, u = age / PDC_BURST.seconds;
  const grow = 1 - (1 - u) * (1 - u);
  const tint = pdcBurstTint(u);
  // Radial flash: visible radius ~0.6 R → 0.8 R, the burst's colour ramp.
  f.core.visible = true;
  f.core.position.set(f.x, f.y);
  f.core.scale.set((6 * R * (0.6 + 0.2 * grow)) / f.core.texture.width);
  f.core.tint = tint; f.core.alpha = envelope(age, 0, PDC_BURST.seconds);
  // Halo behind it: swells to ~1.3 R and fades.
  f.glow.visible = true;
  f.glow.position.set(f.x, f.y);
  f.glow.scale.set((6 * R * (0.8 + 0.5 * grow)) / f.glow.texture.width);
  f.glow.tint = tint; f.glow.alpha = 0.7 * (1 - u);
  // Thin yellow ring: 0.5 R out to 2.2 R.
  f.ring.visible = true;
  f.ring.position.set(f.x, f.y);
  f.ring.scale.set((R * (0.5 + 1.7 * grow)) / (f.ring.texture.width / 2));
  f.ring.tint = PDC_BURST.ring; f.ring.alpha = 0.9 * (1 - u);
  // 4 debris streaks thrown out to ~2 R, heads leading.
  for (let j = 0; j < RAYS; j++) {
    const s = f.rays[j]!, a = f.seed + j * (Math.PI / 2) + 0.35 * ((j * 0.618) % 1);
    const d = R * (0.4 + 1.6 * (1 - Math.exp(-age * 9)));
    s.visible = true;
    s.position.set(f.x + Math.cos(a) * d, f.y + Math.sin(a) * d); s.rotation = a;
    s.scale.set((R * 0.45) / s.texture.width, (R * 0.12) / s.texture.height);
    s.tint = lerpRgb(PDC_BURST.yellow, PDC_BURST.orange, u); s.alpha = 1 - u;
  }
}
