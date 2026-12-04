/**
 * Shots from the dark, slice A (docs/architecture/sensors.md): a shooter id
 * the client cannot resolve FAILS CLOSED in a sensors room. A shot is drawn
 * if it is mine or my side's, if its shooter is drawn LIVE, or once the shot
 * itself is inside one of my side's eyes; otherwise nothing of it shows. A
 * hidden shooter is never revealed. Switch off: everything draws as before.
 *
 * Shooter id shapes (`fogHidesShooter`): a `mirror.ships` key (a pilot's
 * playerId, a parked hull's shipInstanceId), `swarm-<eid>` (drones, AI
 * capitals, structures' bolts and missiles) and bare `<eid>` digits
 * (structure beams). Anything else is unknown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Container, Graphics } from 'pixi.js';

function fakeGfx(): unknown {
  return {
    label: 'missile', x: 0, y: 0, rotation: 0, alpha: 1, visible: true,
    scale: { x: 1, set: (): void => {} }, destroy: (): void => {},
  };
}
vi.mock('../render/pixi/spriteBuilders.js', async (orig) => ({
  ...(await orig<object>()),
  buildBeamGfx: fakeGfx, buildLaserBoltGfx: fakeGfx, buildProjectileGfx: fakeGfx, buildPulseOrbGfx: fakeGfx,
  buildMissileGfx: fakeGfx, buildMissileExplosionGfx: fakeGfx,
}));

import type { ProjectileRenderState, RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { fogHidesShooter, freezeSensorGhosts } from './sensorFogView';
import { beginShotFog, inMySight, shotShooterHidden } from './sensorShotFog';
import { updateProjectileSprites, type ProjectileSpriteCtx } from '../render/pixi/projectileSpriteUpdater';
import { updateMissileSprites, type MissileSpriteCtx } from '../render/pixi/missileSpriteUpdater';
import { createBeamCtx, updateBeams, type RemoteBeamSlot } from '../render/pixi/beamUpdater';
import { applyMissileSnapshot } from '../combat/MissileMirror';
import { resetSwarmTickClock } from '../net/swarmInterpolation';

const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

/**
 * 'me' (own fighter at the origin), 'inst-mine' (my parked hull far north-east),
 * swarm 1 (enemy drone far south, FADING), swarm 4 (enemy drone far north,
 * SEEN), swarm 7 (my built structure far west).
 */
function world(sensors: boolean): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me',
    localShipInstanceId: 'inst-me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['inst-mine', { x: 9000, y: 9000, vx: 0, vy: 0, angle: 0, kind: 'fighter', ownerPlayerId: 'me', isActive: false }],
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

describe('shots from the dark A: every shooter id shape resolves, unknown fails closed', () => {
  it('a FADING drone and an unresolvable raw id are hidden; own, own-side and seen are not', () => {
    const m = world(true);
    expect(fogHidesShooter(m, 'swarm-1')).toBe(true); // FADING drone, wire form
    expect(fogHidesShooter(m, 'swarm-drone-7')).toBe(true); // a raw server id: unknown
    expect(fogHidesShooter(m, 'stranger')).toBe(true); // a pilot out of my mirror
    expect(fogHidesShooter(m, 'swarm-99')).toBe(true); // an entity not in my mirror
    expect(fogHidesShooter(m, 'swarm-4')).toBe(false); // SEEN drone
    expect(fogHidesShooter(m, 'me')).toBe(false);
    expect(fogHidesShooter(m, 'inst-me')).toBe(false); // my active ship's instance id
    expect(fogHidesShooter(m, 'inst-mine')).toBe(false); // my parked hull
    expect(fogHidesShooter(m, 'swarm-7')).toBe(false); // my structure: bolts, missiles
    expect(fogHidesShooter(m, '7')).toBe(false); // my structure: beams
  });

  it('switch off: nothing is hidden, known or not', () => {
    const m = world(false);
    for (const id of ['swarm-1', 'swarm-drone-7', 'stranger', 'swarm-99', 'me', '7']) {
      expect(fogHidesShooter(m, id)).toBe(false);
    }
  });

  it('own shots stay drawn even before my ship is in the mirror', () => {
    const m = world(true);
    m.ships.clear();
    expect(shotShooterHidden(m, 'me')).toBe(false);
    expect(shotShooterHidden(m, 'stranger')).toBe(true);
  });
});

function shot(ownerId: string, x: number, y: number): ProjectileRenderState {
  return { x, y, vx: -500, vy: 0, ownerId };
}

function drawnShots(m: RenderMirror): string[] {
  const container = { addChild: (): void => {}, removeChild: (): void => {} } as unknown as Container;
  const ctx: ProjectileSpriteCtx = { shipContainer: container, projectileSprites: new Map<string, Graphics>(), projSeenScratch: new Set<string>(), fx: null };
  updateProjectileSprites(m, ctx);
  const out: string[] = [];
  for (const [id, g] of ctx.projectileSprites) if (g.visible) out.push(id);
  return out.sort();
}

describe('shots from the dark A: bolts', () => {
  beforeEach(() => resetSwarmTickClock());

  it('an unknown shooter\'s bolt is hidden outside my eyes and drawn inside them', () => {
    const m = world(true);
    m.projectiles = new Map([
      ['stranger-far', shot('stranger', 0, 20_000)],
      ['stranger-near', shot('stranger', 100, 0)],
      ['mine', shot('me', 0, 20_000)],
      ['my-base', shot('swarm-7', 0, 20_000)],
      ['my-hull', shot('inst-mine', 0, 20_000)],
    ]);
    expect(drawnShots(m)).toEqual(['mine', 'my-base', 'my-hull', 'stranger-near']);
  });

  it('switch off: an unknown shooter\'s bolt draws', () => {
    const m = world(false);
    m.projectiles = new Map([['stranger-far', shot('stranger', 0, 20_000)]]);
    expect(drawnShots(m)).toEqual(['stranger-far']);
  });
});

function drawnMissiles(m: RenderMirror, slice: Parameters<typeof applyMissileSnapshot>[0]): number[] {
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
  return shown.sort();
}

const missile = (id: number, x: number, y: number, ownerId: string) =>
  ({ id, x, y, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId, weaponId: 'heat-seeker' as const, lifePct: 1 });

describe('shots from the dark A: missiles (L1)', () => {
  beforeEach(() => resetSwarmTickClock());

  it('a FADING drone\'s missile at its launcher is hidden, raw id or wire id', () => {
    const m = world(true);
    expect(drawnMissiles(m, [
      missile(1, 0, -5900, 'swarm-drone-7'), // the raw id the server used to send
      missile(2, 0, -5900, 'swarm-1'), // what it sends now
      missile(3, 0, -100, 'swarm-1'), // inside my eyes: drawn
      missile(4, -7900, 0, 'swarm-7'), // my structure's
      missile(5, 0, 20_000, 'me'),
    ])).toEqual([3, 4, 5]);
  });

  it('switch off: every missile draws', () => {
    const m = world(false);
    expect(drawnMissiles(m, [missile(1, 0, -5900, 'swarm-drone-7'), missile(2, 0, -5900, 'swarm-1')])).toEqual([1, 2]);
  });
});

/** Each shooter fires one beam; returns the shooters whose beam is drawn. */
function beamsDrawn(m: RenderMirror, ids: string[]): string[] {
  const drawn: string[] = [];
  const pool = { setBeams: (s: RemoteBeamSlot[], n: number) => { for (let i = 0; i < n; i++) drawn.push(s[i]!.shooterId); }, hideAll: () => {} };
  const ctx = createBeamCtx({
    beamsDisabled: false, fxNow: () => 0, remoteBeamPool: pool, remoteBeamGfx: { visible: false },
    miningBeamPool: null, miningBeamGfx: null, liveBeamPool: null, liveBeamGfx: null,
    fxRemoteBeams: null, fxLiveBeams: null, fxShields: null, fxFences: null, fxShieldPose: () => false,
    swarmPoseScratch: { x: 0, y: 0, angle: 0 }, feedback: {},
  } as never);
  m.frameTimeMs = 0;
  // Out of my sight: shots from the dark D draws a hidden shooter's beam
  // only where it is in sight (shotsFromTheDarkD.test.ts).
  m.remoteLasers = new Map(ids.map((id) => [id, new Map([['forward', {
    fromX: 0, fromY: 20_000, toX: 100, toY: 20_000, range: 100, expiresAt: 1000, hit: false,
  }]])])) as never;
  updateBeams(m, ctx);
  return drawn;
}

describe('shots from the dark A: beams (L2)', () => {
  const IDS = ['stranger', 'swarm-drone-7', 'swarm-4', 'inst-mine', '7'];

  it('an out-of-interest shooter\'s beam is not drawn from the wire end points', () => {
    expect(beamsDrawn(world(true), IDS)).toEqual(['swarm-4', 'inst-mine', '7']);
  });

  it('switch off: every beam draws (wire end points for the unresolved)', () => {
    expect(beamsDrawn(world(false), IDS)).toEqual(IDS);
  });
});

describe('shots from the dark A: my eyes are listed once per frame', () => {
  it('a second pass with the same frame stamp reuses the list; a new stamp re-lists', () => {
    const m = world(true);
    m.frameTimeMs = 5;
    beginShotFog(m.frameTimeMs);
    expect(inMySight(m, 100, 0)).toBe(true);
    m.ships.get('me')!.x = 50_000; // moved, but still the same frame
    beginShotFog(m.frameTimeMs);
    expect(inMySight(m, 100, 0)).toBe(true);
    m.frameTimeMs = 6;
    beginShotFog(m.frameTimeMs);
    expect(inMySight(m, 100, 0)).toBe(false);
  });

  it('no stamp: every pass re-lists, as before', () => {
    const m = world(true);
    beginShotFog();
    expect(inMySight(m, 100, 0)).toBe(true);
    m.ships.get('me')!.x = 50_000;
    beginShotFog();
    expect(inMySight(m, 100, 0)).toBe(false);
  });
});
