/**
 * Sensors S2 hit leak: floating damage numbers, impact sparks / shield
 * flashes and taps never reveal a ship the side cannot see (hidden or a
 * FADING ghost, whose LIVE pose must not show). Same predicate as the
 * overlays (`fogHidesId`). Guide: docs/architecture/sensors.md "S2 client fog".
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
});
