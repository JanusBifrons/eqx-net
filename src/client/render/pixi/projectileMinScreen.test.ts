/**
 * Owner play test 2026-11-28 (battle rooms, capitals + sub-caps): "a lot of
 * projectiles are just completely invisible, no trails". Ordinary bolts
 * ('laser': fighters, heavies, every capital's AA tubs), tracers and the plain
 * fighter beams were drawn at fixed world sizes, so at capital zoom
 * (~0.02 px per u) they went sub-pixel. Only the naval shells had a floor.
 *
 * Locks: bolts and tracers (both the `?fx=new` FxProjectiles path and the
 * classic sprites) keep `PROJECTILE_MIN_SCREEN_PX` along their long axis and
 * `PROJECTILE_MIN_SCREEN_WIDTH_PX` across; the bolt's trail scales with the
 * head; the plain beam styles keep `BEAM_MIN_SCREEN_PX`; at fighter zoom
 * nothing changes.
 */
import { describe, expect, it } from 'vitest';
import { Container, Texture, type Graphics, type Sprite } from 'pixi.js';
import type { ProjectileRenderState, RenderMirror } from '@core/contracts/IRenderer';
import type { ArtHandle, ArtService } from '../art/ArtService.js';
import { FxProjectiles } from '../art/fx/FxWeapons.js';
import { updateProjectileSprites } from './projectileSpriteUpdater.js';
import { PROJECTILE_MIN_SCREEN_PX, PROJECTILE_MIN_SCREEN_WIDTH_PX } from '../incoming/incomingFire.js';
import { BeamSpritePool, type BeamView } from '../BeamSpritePool.js';
import { BEAM_MIN_SCREEN_PX, LIVE_BEAM_STYLE, REMOTE_BEAM_STYLE } from '../beamStyles.js';

/** A capital fight's zoom (a 30 u bolt is 0.6 px) and a fighter's spawn zoom. */
const CAPITAL_ZOOM = 0.02;
const FIGHTER_ZOOM = 0.35;

function fakeArt(): ArtService {
  const h = (): ArtHandle => ({ key: 'k', job: { type: 'fx', id: 'x' }, rig: undefined as never, state: 'ready', ship: null, struct: null,
    fx: { tex: Texture.WHITE, frames: [Texture.WHITE], w: 1, h: 1 } });
  return { fx: () => h() } as unknown as ArtService;
}

function mirrorWith(weaponId: string): RenderMirror {
  const p: ProjectileRenderState = { x: 0, y: 0, vx: 900, vy: 0, ownerId: 'swarm-1', weaponId };
  return { projectiles: new Map([['p', p]]) } as unknown as RenderMirror;
}

function run(weaponId: string, cameraScale: number, fx: FxProjectiles | null) {
  const ctx = { shipContainer: new Container(), projectileSprites: new Map<string, Graphics>(), projSeenScratch: new Set<string>(), fx, cameraScale };
  updateProjectileSprites(mirrorWith(weaponId), ctx);
  return ctx;
}

/** FxProjectiles views: head, core, then 3 trail sprites (Texture.WHITE, so scale = world size). */
function fxSprites(weaponId: string, cameraScale: number): Sprite[] {
  const fx = new FxProjectiles(fakeArt());
  run(weaponId, cameraScale, fx);
  return fx.container.children as Sprite[];
}

describe('projectiles keep a minimum on-screen size at capital zoom', () => {
  it('a fx bolt is at least the floor long and wide, and its trail grows with it', () => {
    const [head, , trail0] = fxSprites('laser', CAPITAL_ZOOM);
    expect(head!.scale.x * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_PX - 1e-9);
    expect(head!.scale.y * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_WIDTH_PX - 1e-9);
    expect(trail0!.visible).toBe(true);
    const [nearHead, , nearTrail0] = fxSprites('laser', 1);
    // Same proportions: the trail piece's length and offset scale with the head.
    expect(trail0!.scale.x / head!.scale.x).toBeCloseTo(nearTrail0!.scale.x / nearHead!.scale.x, 6);
    expect(-trail0!.x / head!.scale.x).toBeCloseTo(-nearTrail0!.x / nearHead!.scale.x, 6);
  });

  it('a fx tracer reads as a streak: floor long and floor wide', () => {
    const [head] = fxSprites('autocannon', CAPITAL_ZOOM);
    expect(head!.scale.x * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_PX - 1e-9);
    expect(head!.scale.y * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_WIDTH_PX - 1e-9);
    expect(head!.scale.x).toBeGreaterThan(head!.scale.y); // still a streak, not a dot
  });

  it('at fighter zoom fx bolts and tracers are unchanged', () => {
    expect(fxSprites('laser', FIGHTER_ZOOM)[0]!.scale.x).toBeCloseTo(fxSprites('laser', 1)[0]!.scale.x, 9);
    expect(fxSprites('autocannon', FIGHTER_ZOOM)[0]!.scale.x).toBeCloseTo(fxSprites('autocannon', 1)[0]!.scale.x, 9);
  });

  it('classic bolt (24 u) and dot (8 u) sprites scale up at capital zoom, not at fighter zoom', () => {
    const bolt = run('laser', CAPITAL_ZOOM, null).projectileSprites.get('p')!;
    expect(24 * bolt.scale.x * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_PX - 1e-9);
    const dot = run('autocannon', CAPITAL_ZOOM, null).projectileSprites.get('p')!;
    expect(8 * dot.scale.x * CAPITAL_ZOOM).toBeGreaterThanOrEqual(PROJECTILE_MIN_SCREEN_PX - 1e-9);
    expect(run('laser', FIGHTER_ZOOM, null).projectileSprites.get('p')!.scale.x).toBe(1);
    expect(run('autocannon', FIGHTER_ZOOM, null).projectileSprites.get('p')!.scale.x).toBe(1);
  });
});

describe('plain beams keep a minimum on-screen width at capital zoom', () => {
  const beam: BeamView = { fromX: 0, fromY: 0, toX: 3000, toY: 0, style: null };
  for (const [name, style] of [['remote', REMOTE_BEAM_STYLE], ['live', LIVE_BEAM_STYLE]] as const) {
    it(`the ${name} fighter beam is at least BEAM_MIN_SCREEN_PX wide, its world width at fighter zoom`, () => {
      const pool = new BeamSpritePool(style);
      pool.setBeams([beam], 1, CAPITAL_ZOOM);
      expect(pool.coreAt(0)!.width * CAPITAL_ZOOM).toBeCloseTo(BEAM_MIN_SCREEN_PX, 6);
      pool.setBeams([beam], 1, FIGHTER_ZOOM);
      expect(pool.coreAt(0)!.width).toBe(style.width);
    });
  }
});
