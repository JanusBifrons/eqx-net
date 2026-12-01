/**
 * Plan ordnance, cruise slice 3: missiles pick their look by weapon id.
 * The heat-seeker (and any unknown id) keeps the classic dart; the cruise
 * missile ('cruise-missile', added by the sibling ordnance PR) is a longer,
 * thicker orange body with a ~3x plume, never fades by lifePct, and keeps a
 * minimum on-screen length at capital zoom.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { Container, type Graphics } from 'pixi.js';
import { updateMissileSprites, type MissileSpriteCtx } from './missileSpriteUpdater.js';
import { buildMissileGfx } from './spriteBuilders.js';
import {
  CRUISE_MISSILE_LOOK, TORPEDO_LOOK,
  DEFAULT_MISSILE_LOOK_KEY,
  HEAT_SEEKER_BODY_LEN,
  HEAT_SEEKER_PLUME_LEN,
  missileLookFor,
  missileLookTotalLen,
} from './missileLooks.js';
import { applyMissileSnapshot } from '../../combat/MissileMirror.js';
import { resetSwarmTickClock } from '../../net/swarmInterpolation.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '../../../shared-types/messages/snapshotMessages';

const ID = 7;
const CAPITAL_ZOOM = 0.02;

type Entry = NonNullable<SnapshotMessage['missiles']>[number];

function mirrorWith(weaponId: string, lifePct: number): RenderMirror {
  const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
  const at = (x: number): NonNullable<SnapshotMessage['missiles']> =>
    [{ id: ID, x, y: 0, vx: 1000, vy: 0, angle: 0, angvel: 0, ownerId: 'p', weaponId, lifePct } as unknown as Entry];
  applyMissileSnapshot(at(0), mirror, 1, 10_000);
  applyMissileSnapshot(at(50), mirror, 2, 10_050);
  mirror.frameTimeMs = 10_120;
  return mirror;
}

function makeCtx(cameraScale = 1): MissileSpriteCtx {
  return {
    shipContainer: new Container(),
    missileSprites: new Map<number, Graphics>(),
    missileSeenScratch: new Set<number>(),
    activeExplosions: [],
    cameraScale,
  };
}

function height(g: Graphics): number {
  return g.getLocalBounds().height;
}

describe('missile look by weapon id', () => {
  beforeEach(() => resetSwarmTickClock());

  it('heat-seeker and unknown ids get the classic look', () => {
    expect(missileLookFor('heat-seeker')).toBeNull();
    expect(missileLookFor('no-such-weapon')).toBeNull();
    expect(missileLookFor(undefined)).toBeNull();
    expect(missileLookFor('toString')).toBeNull();
    const classic = buildMissileGfx();
    expect(classic.label).toBe(DEFAULT_MISSILE_LOOK_KEY);
    expect(buildMissileGfx(null).getLocalBounds()).toEqual(classic.getLocalBounds());
    const ctx = makeCtx(CAPITAL_ZOOM);
    updateMissileSprites(mirrorWith('heat-seeker', 1), ctx, 10_120);
    const g = ctx.missileSprites.get(ID)!;
    expect(g.label).toBe(DEFAULT_MISSILE_LOOK_KEY);
    expect(g.scale.x).toBe(1); // classic: no size floor, unchanged
    expect(height(g)).toBeCloseTo(height(classic), 6);
  });

  it('the cruise look is ~1.6x longer in body with a ~3x plume', () => {
    expect(missileLookFor('cruise-missile')).toBe(CRUISE_MISSILE_LOOK);
    expect(CRUISE_MISSILE_LOOK.bodyLen / HEAT_SEEKER_BODY_LEN).toBeCloseTo(1.6, 6);
    expect(CRUISE_MISSILE_LOOK.plumeLen / HEAT_SEEKER_PLUME_LEN).toBeCloseTo(3, 6);
    const cruise = buildMissileGfx(CRUISE_MISSILE_LOOK);
    const classic = buildMissileGfx();
    expect(cruise.label).toBe('cruise-missile');
    expect(height(cruise)).toBeGreaterThan(height(classic) * 2);
    expect(cruise.getLocalBounds().width).toBeGreaterThan(classic.getLocalBounds().width);
  });

  it('the torpedo look is fat and teal, bigger than the cruise missile, and fades at end of life', () => {
    expect(missileLookFor('torpedo')).toBe(TORPEDO_LOOK);
    const torp = buildMissileGfx(TORPEDO_LOOK);
    const cruise = buildMissileGfx(CRUISE_MISSILE_LOOK);
    expect(torp.label).toBe('torpedo');
    expect(height(torp)).toBeGreaterThan(height(cruise));
    expect(torp.getLocalBounds().width).toBeGreaterThan(cruise.getLocalBounds().width);
    const ctx = makeCtx();
    updateMissileSprites(mirrorWith('torpedo', 0.02), ctx, 10_120);
    expect(ctx.missileSprites.get(ID)!.alpha).toBeLessThan(1);
  });

  it('a cruise missile keeps a minimum on-screen length at capital zoom', () => {
    const ctx = makeCtx(CAPITAL_ZOOM);
    updateMissileSprites(mirrorWith('cruise-missile', 1), ctx, 10_120);
    const g = ctx.missileSprites.get(ID)!;
    const px = missileLookTotalLen(CRUISE_MISSILE_LOOK) * g.scale.y * CAPITAL_ZOOM;
    expect(px).toBeGreaterThanOrEqual(CRUISE_MISSILE_LOOK.minScreenPx - 1e-9);
    const near = makeCtx(1);
    updateMissileSprites(mirrorWith('cruise-missile', 1), near, 10_120);
    expect(near.missileSprites.get(ID)!.scale.x).toBe(1);
  });

  it('a cruise missile at a high lifePct does not fade (a heat-seeker does)', () => {
    const cruise = makeCtx();
    updateMissileSprites(mirrorWith('cruise-missile', 0.02), cruise, 10_120);
    expect(cruise.missileSprites.get(ID)!.alpha).toBe(1);
    const seeker = makeCtx();
    updateMissileSprites(mirrorWith('heat-seeker', 0.02), seeker, 10_120);
    expect(seeker.missileSprites.get(ID)!.alpha).toBeLessThan(1);
  });

  it('a reused sprite switching from cruise to heat-seeker gets the heat-seeker look back', () => {
    const ctx = makeCtx(CAPITAL_ZOOM);
    updateMissileSprites(mirrorWith('cruise-missile', 1), ctx, 10_120);
    const cruiseG = ctx.missileSprites.get(ID)!;
    expect(cruiseG.label).toBe('cruise-missile');
    updateMissileSprites(mirrorWith('heat-seeker', 1), ctx, 10_120);
    const g = ctx.missileSprites.get(ID)!;
    expect(g).not.toBe(cruiseG);
    expect(g.label).toBe(DEFAULT_MISSILE_LOOK_KEY);
    expect(g.scale.x).toBe(1);
    expect(height(g)).toBeCloseTo(height(buildMissileGfx()), 6);
    expect(ctx.shipContainer.children).toEqual([g]);
    // Same weapon again: no rebuild.
    updateMissileSprites(mirrorWith('heat-seeker', 1), ctx, 10_120);
    expect(ctx.missileSprites.get(ID)).toBe(g);
  });
});
