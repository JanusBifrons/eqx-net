/**
 * Sensors S2 hit leak: floating damage numbers, impact sparks / shield
 * flashes and taps never reveal a ship the side cannot see (hidden or a
 * FADING ghost, whose LIVE pose must not show). Same predicate as the
 * overlays (`fogHidesId`). Nor do its death blast (`FarZoomIcons.hidByFog`,
 * last frame's verdict: the dead entry has already left the mirror) or a
 * beam it fires (the beam is drawn from its shooter's live barrel). Guide: docs/architecture/sensors.md "S2 client fog".
 */
import { describe, expect, it, vi } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { SensorContactTable, encodeContactCode } from '@shared-types/sensors/sensorWire';
import { SENSOR_FADING } from '@shared-types/sensors/spotting';
import { freezeSensorGhosts } from './sensorFogView';
import { createHudDrainCtx, spawnDamageNumbers } from '../render/pixi/hudDrainUpdater';
import { createHitEventCtx, updateHitEvents } from '../render/pixi/hitEventUpdater';
import type { DamageNumberManager } from '../render/DamageNumbers';
import type { EffectsService } from '../effects/EffectsService';
import { pickEntityAt } from '../render/pickEntity';
import { Container } from 'pixi.js';
import { FarZoomIcons } from '../render/pixi/FarZoomIcons';
import { spawnShipExplosions } from '../render/pixi/worldSpriteUpdater';
import type { RendererFrameCtx } from '../render/pixi/frameCtx';
import { createBeamCtx, updateBeams, type RemoteBeamSlot } from '../render/pixi/beamUpdater';

const fade = (age: number): number => encodeContactCode(SENSOR_FADING, age);

/** 'me' (own), 'them' (enemy pilot, GONE), swarm 1 (FADING), swarm 4 (SEEN). */
function world(sensors: boolean): RenderMirror {
  const table = new SensorContactTable(() => 0);
  const m = {
    localPlayerId: 'me',
    sensors,
    sensorContacts: table,
    ships: new Map<string, unknown>([
      ['me', { x: 0, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
      ['them', { x: 900, y: 0, vx: 0, vy: 0, angle: 0, kind: 'fighter' }],
    ]),
    swarm: new Map<number, unknown>([
      [1, { kind: 1, shipKind: 'fighter', x: 0, y: 500, vx: 0, vy: 0, angle: 0, radius: 10 }],
      [4, { kind: 1, shipKind: 'fighter', x: 0, y: -500, vx: 0, vy: 0, angle: 0, radius: 10 }],
    ]),
    structures: new Map(),
    localGroups: [],
    localLockedBy: [],
  } as unknown as RenderMirror;
  table.apply([1, fade(2), 4, 0]);
  freezeSensorGhosts(m);
  return m;
}

const IDS = ['me', 'them', 'swarm-1', 'swarm-4'];

function numbersDrawn(m: RenderMirror): string[] {
  const spawned: string[] = [];
  const ctx = createHudDrainCtx();
  ctx.damageNumbers = { spawn: (id: string) => spawned.push(id), markDead: () => {} } as unknown as DamageNumberManager;
  m.pendingDamageNumbers = IDS.map((targetId) => ({ targetId, x: 1, y: 1, damage: 48 }));
  spawnDamageNumbers(m, ctx);
  expect(m.pendingDamageNumbers).toHaveLength(0); // still drained
  return spawned;
}

function hitFxDrawn(m: RenderMirror): { bursts: number; pulses: string[] } {
  const pulses: string[] = [];
  const effects = { spawnBurst: vi.fn(), pulseShield: (id: string) => pulses.push(id) };
  const ctx = createHitEventCtx({ fxShieldPose: () => false, fxNow: () => 0 } as never);
  ctx.effects = effects as unknown as EffectsService;
  m.pendingEffectTriggers = [
    ...IDS.map((entityId) => ({ kind: 'impact' as const, worldX: 1, worldY: 1, tint: 0x88ddff, entityId })),
    ...IDS.map((entityId) => ({ kind: 'shield-contact' as const, worldX: 1, worldY: 1, entityId })),
  ];
  updateHitEvents(m, ctx);
  return { bursts: effects.spawnBurst.mock.calls.length, pulses };
}

/** Every entity of `world` dies this frame; returns where blasts were drawn. */
function blastsDrawn(m: RenderMirror): string[] {
  const sprites = new Map<string, Container>();
  for (const id of IDS) sprites.set(id, new Container());
  const icons = new FarZoomIcons();
  icons.update(m, sprites, 1); // last frame: the fog verdicts
  m.ships.clear(); m.swarm!.clear(); // killEntity / killSwarmEntity: entries gone
  m.explodingShips = new Set(IDS);
  const drawn: string[] = [];
  let i = 0;
  for (const id of IDS) sprites.get(id)!.position.set(++i, 0);
  const r = {
    sprites, farIcons: icons, spriteShipKind: () => 'fighter', fxNow: () => 0, effects: null,
    fxExplosions: { spawn: (x: number) => { drawn.push(IDS[x - 1]!); return true; } },
  };
  const ctx = { r, hullBlastsReplaced: 0, deathBlastScratch: { scale: 1, linger: 1, vaporise: false, tint: 0, seconds: 0 } };
  spawnShipExplosions(m, ctx as unknown as RendererFrameCtx);
  return drawn;
}

/** Each entity fires one beam; returns the shooters whose beam is drawn. */
function beamsDrawn(m: RenderMirror): string[] {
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
  m.remoteLasers = new Map(IDS.map((id) => [id, new Map([['forward', {
    fromX: 0, fromY: 20_000, toX: 100, toY: 20_000, range: 100, expiresAt: 1000, hit: false,
  }]])])) as never;
  updateBeams(m, ctx);
  return drawn;
}

describe('sensors S2: hits never reveal an unseen ship', () => {
  it('damage numbers on hidden / ghost enemies are dropped; own and seen still show', () => {
    expect(numbersDrawn(world(true))).toEqual(['me', 'swarm-4']);
  });
  it('switch off: every number shows', () => {
    expect(numbersDrawn(world(false))).toEqual(IDS);
  });
  it('impact sparks and shield flashes on hidden / ghost enemies are dropped', () => {
    expect(hitFxDrawn(world(true))).toEqual({ bursts: 2, pulses: ['me', 'swarm-4', 'me', 'swarm-4'] });
    expect(hitFxDrawn(world(false))).toEqual({ bursts: 4, pulses: [...IDS, ...IDS] });
  });
  it('a tap on an unseen ship selects nothing; seen and switch off still pick', () => {
    const m = world(true);
    expect(pickEntityAt(900, 0, m)).toBeNull();
    expect(pickEntityAt(0, 500, m)).toBeNull(); // ghost's live pose
    expect(pickEntityAt(0, -500, m)?.id).toBe('swarm-4');
    expect(pickEntityAt(900, 0, world(false))?.id).toBe('them');
    expect(pickEntityAt(0, 500, world(false))?.id).toBe('swarm-1');
  });
  it('a hidden / ghost enemy dies with no blast at its live pose; own, seen and switch off still blast', () => {
    expect(blastsDrawn(world(true))).toEqual(['me', 'swarm-4']);
    expect(blastsDrawn(world(false))).toEqual(IDS);
  });
  it('a beam from a hidden / ghost shooter is not drawn; own, seen and switch off still are', () => {
    expect(beamsDrawn(world(true))).toEqual(['me', 'swarm-4']);
    expect(beamsDrawn(world(false))).toEqual(IDS);
  });
});
