/**
 * Sensors S2 shot fog: a shot fired by a ship my side cannot see (hidden or a
 * FADING ghost) never shows where that ship is. Its bolt, tracer, shell or
 * missile draws only while it is inside one of my side's eyes (my ships' and
 * built structures' `eyeRangeFor` circles); a hitscan line, which starts at
 * the shooter, does not draw. Shots from ships I see draw as before; switch
 * off = everything draws. Guide: docs/architecture/sensors.md "S2 client fog".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Container, Graphics } from 'pixi.js';

function fakeGfx(): unknown {
  return {
    label: 'missile', x: 0, y: 0, rotation: 0, alpha: 1, visible: true,
    scale: { x: 1, set: (): void => {} }, destroy: (): void => {},
  };
}
vi.mock('../render/pixi/spriteBuilders.js', () => ({
  buildBeamGfx: fakeGfx, buildLaserBoltGfx: fakeGfx, buildProjectileGfx: fakeGfx, buildPulseOrbGfx: fakeGfx,
  buildMissileGfx: fakeGfx, buildMissileExplosionGfx: fakeGfx,
}));

import type { ProjectileRenderState, RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { freezeSensorGhosts } from './sensorFogView';
import { updateProjectileSprites, type ProjectileSpriteCtx } from '../render/pixi/projectileSpriteUpdater';
import { updateMissileSprites, type MissileSpriteCtx } from '../render/pixi/missileSpriteUpdater';
import { applyMissileSnapshot } from '../combat/MissileMirror';
import { resetSwarmTickClock } from '../net/swarmInterpolation';
import type { FxProjectiles } from '../render/art/fx/FxWeapons';

const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

/**
 * 'me' (own fighter at the origin), 'them' (enemy pilot far east, GONE),
 * swarm 1 (enemy fighter far south, FADING), swarm 4 (enemy fighter far north,
 * SEEN), swarm 7 (my built structure far west).
 */
function world(sensors: boolean): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['them', { x: 6000, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
    ]),
    swarm: new Map<number, unknown>([
      [1, { kind: 1, shipKind: 'fighter', x: 0, y: -6000, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: 6000, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [7, { kind: 2, x: -8000, y: 0, vx: 0, vy: 0, angle: 0, radius: 40 }],
    ]),
    structures: new Map<number, unknown>([[7, { owner: 'me', built: true }]]),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  table.apply([1, fade(2), 4, 0]);
  freezeSensorGhosts(m);
  return m;
}

function shot(ownerId: string, x: number, y: number, extra: Partial<ProjectileRenderState> = {}): ProjectileRenderState {
  return { x, y, vx: -500, vy: 0, ownerId, ...extra };
}

/** id → shot: near each shooter, near my ship, near my structure, and a hitscan line. */
function shots(m: RenderMirror): void {
  m.projectiles = new Map<string, ProjectileRenderState>([
    ['gone-at-gun', shot('them', 5900, 0)],
    ['gone-at-me', shot('them', 100, 0)],
    ['gone-at-base', shot('them', -7900, 0)],
    ['ghost-at-gun', shot('swarm-1', 0, -5900)],
    ['ghost-at-me', shot('swarm-1', 0, -100)],
    ['seen-at-gun', shot('swarm-4', 0, 5900)],
    ['gone-line', shot('them', 5900, 0, { beam: { toX: 0, toY: 0 } })],
    ['seen-line', shot('swarm-4', 0, 5900, { beam: { toX: 0, toY: 0 } })],
  ]);
}

function projCtx(fx: FxProjectiles | null = null): ProjectileSpriteCtx {
  const container = { addChild: (): void => {}, removeChild: (): void => {} } as unknown as Container;
  return { shipContainer: container, projectileSprites: new Map<string, Graphics>(), projSeenScratch: new Set<string>(), fx };
}

function drawnSprites(m: RenderMirror): string[] {
  const ctx = projCtx();
  updateProjectileSprites(m, ctx);
  const out: string[] = [];
  for (const [id, g] of ctx.projectileSprites) if (g.visible) out.push(id);
  return out.sort();
}

describe('sensors S2: shots never show a shooter my side cannot see', () => {
  beforeEach(() => resetSwarmTickClock());

  it('draws a hidden or ghost shooter\'s shots only inside my side\'s eyes', () => {
    const m = world(true);
    shots(m);
    expect(drawnSprites(m)).toEqual(['ghost-at-me', 'gone-at-base', 'gone-at-me', 'seen-at-gun', 'seen-line']);
  });

  it('switch off: every shot draws', () => {
    const m = world(false);
    shots(m);
    expect(drawnSprites(m)).toHaveLength(8);
  });

  it('new look: hidden shots are not drawn, and a slug\'s wake starts where it came into sight', () => {
    const m = world(true);
    m.projectiles = new Map<string, ProjectileRenderState>([
      ['gone-at-gun', shot('them', 5900, 0, { weaponId: 'laser' })],
      ['gone-slug', shot('them', 100, 0, { weaponId: 'railgun', flown: 5900 })],
      ['seen-slug', shot('swarm-4', 0, 100, { weaponId: 'railgun', flown: 5900 })],
    ]);
    const draws: Array<[string, number]> = [];
    const fx = {
      ready: () => true, beginFrame: () => {}, endFrame: () => {},
      draw: (id: string, _s: string, _x: number, _y: number, _vx: number, _vy: number, _a: number, _z: number, flown = Infinity) => {
        draws.push([id, flown]);
      },
    } as unknown as FxProjectiles;
    updateProjectileSprites(m, projCtx(fx));
    expect(draws.map((d) => d[0]).sort()).toEqual(['gone-slug', 'seen-slug']);
    // No wake or streak back to the hidden gun: unlimited `flown` starts it here.
    expect(draws.find((d) => d[0] === 'gone-slug')![1]).toBe(Infinity);
    expect(draws.find((d) => d[0] === 'seen-slug')![1]).toBe(5900);
  });

  it('a hidden shooter\'s missile draws only inside my side\'s eyes', () => {
    const m = world(true);
    const missile = (id: number, x: number, ownerId: string) =>
      ({ id, x, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId, weaponId: 'heat-seeker' as const, lifePct: 1 });
    const slice = [missile(1, 5900, 'them'), missile(2, 100, 'them'), missile(3, 5900, 'swarm-4')];
    applyMissileSnapshot(slice, m, 1, 10_000);
    applyMissileSnapshot(slice, m, 2, 10_050);
    m.frameTimeMs = 10_120;
    const ctx: MissileSpriteCtx = {
      shipContainer: { addChild: (): void => {}, removeChild: (): void => {} } as unknown as Container,
      missileSprites: new Map<number, Graphics>(),
      missileSeenScratch: new Set<number>(),
      activeExplosions: [],
    };
    updateMissileSprites(m, ctx, 10_120);
    const shown: number[] = [];
    for (const [id, g] of ctx.missileSprites) if (g.visible) shown.push(id);
    expect(shown.sort()).toEqual([2, 3]);
  });
});
