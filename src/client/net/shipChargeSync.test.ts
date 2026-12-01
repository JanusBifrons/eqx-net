import { describe, it, expect } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { ShipRenderState } from '@core/contracts/render/ShipRenderState';
import type { SnapshotMessage } from '@shared-types/messages';
import { applyShipCharges } from './shipChargeSync.js';

function mirrorWith(id: string, ship: ShipRenderState): RenderMirror {
  return { ships: new Map([[id, ship]]) } as unknown as RenderMirror;
}

describe('applyShipCharges — a ship\'s railgun charge reaches its mirror entry', () => {
  it('copies the charge fields and the snapshot tick, then clears them when the charge ends', () => {
    const ship: ShipRenderState = { x: 0, y: 0, vx: 0, vy: 0, angle: 0 };
    const mirror = mirrorWith('p1', ship);
    const charging = { serverTick: 500, states: { p1: { chargingMask: 0b101, chargeStartTick: 480, chargeOffsets: [0, 4] } } };
    applyShipCharges(charging as unknown as SnapshotMessage, mirror);
    expect(ship.chargingMask).toBe(0b101);
    expect(ship.chargeStartTick).toBe(480);
    expect(ship.chargeOffsets).toEqual([0, 4]);
    expect(ship.chargeTick).toBe(500);

    applyShipCharges({ serverTick: 501, states: { p1: {} } } as unknown as SnapshotMessage, mirror);
    expect(ship.chargingMask).toBeUndefined();
    expect(ship.chargeStartTick).toBeUndefined();
    expect(ship.chargeOffsets).toBeUndefined();
  });

  it('skips a ship the mirror does not draw', () => {
    const mirror = mirrorWith('p1', { x: 0, y: 0, vx: 0, vy: 0, angle: 0 });
    expect(() => applyShipCharges({ serverTick: 1, states: { other: { chargingMask: 1 } } } as unknown as SnapshotMessage, mirror)).not.toThrow();
  });
});
