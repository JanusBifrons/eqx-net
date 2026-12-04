/**
 * Sensors S6 (#15): the client's Command-view fog draws every kind's eye and
 * radar at exactly the numbers the server's sensor picture uses
 * (`SensorSubsystem` `shipSenses` / `structureSenses`). Fails if either side
 * stops using the one shared source.
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { SHIP_KINDS_LIST } from '../../src/shared-types/shipKinds.js';
import { STRUCTURE_KINDS_LIST } from '../../src/shared-types/structureKinds.js';
import { shipSenses, structureSenses } from '../../src/server/rooms/SensorSubsystem.js';
import { FOG_EYE_STRIDE, SensorFogCoverage } from '../../src/client/render/sensorFog.js';

describe('sensor fog parity (Sensors S6)', () => {
  it('every ship kind: client eye / radar = server shipSenses', () => {
    const ships = new Map<string, unknown>();
    SHIP_KINDS_LIST.forEach((k, i) => ships.set(i === 0 ? 'me' : `h${i}`, { x: i, y: 0, kind: k.id, ownerPlayerId: 'me', isActive: i === 0 }));
    const m = { ships, localPlayerId: 'me', sensors: true } as unknown as RenderMirror;
    const c = new SensorFogCoverage();
    expect(c.build(m)).toBe(SHIP_KINDS_LIST.length);
    for (let i = 0; i < c.count; i++) {
      const s = shipSenses(SHIP_KINDS_LIST[i]!.id);
      expect([c.eyes[i * FOG_EYE_STRIDE + 2], c.eyes[i * FOG_EYE_STRIDE + 3]], SHIP_KINDS_LIST[i]!.id).toEqual([s.eye, s.radar]);
    }
  });

  it('every structure kind: client eye / radar = server structureSenses', () => {
    const swarm = new Map<number, unknown>(), structures = new Map<number, unknown>();
    STRUCTURE_KINDS_LIST.forEach((k, i) => {
      swarm.set(i, { x: i, y: 0, kind: 2, shipKind: k.id, radius: k.radius });
      structures.set(i, { owner: 'me', built: true });
    });
    const m = { ships: new Map(), swarm, structures, localPlayerId: 'me', sensors: true } as unknown as RenderMirror;
    const c = new SensorFogCoverage();
    expect(c.build(m)).toBe(STRUCTURE_KINDS_LIST.length);
    for (let i = 0; i < c.count; i++) {
      const s = structureSenses(STRUCTURE_KINDS_LIST[i]!.id);
      expect([c.eyes[i * FOG_EYE_STRIDE + 2], c.eyes[i * FOG_EYE_STRIDE + 3]], STRUCTURE_KINDS_LIST[i]!.id).toEqual([s.eye, s.radar]);
    }
  });
});
