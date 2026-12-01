/**
 * Ordnance 1b: the local ship's point-defence tubs take the server's angle
 * each snapshot (the server aims and fires them on its own); every other
 * mount keeps the client's predicted angle.
 */
import { describe, it, expect } from 'vitest';
import { syncLocalPdAngles } from './localPdAngles.js';
import type { ShipRenderState } from '@core/contracts/IRenderer';
import { getShipKind } from '@shared-types/shipKinds';
import { isOrdnanceOnlyWeapon } from '@core/combat/pointDefence';

describe('syncLocalPdAngles', () => {
  const mounts = getShipKind('battleship').mounts;
  const make = () => ({ kind: 'battleship', mountAngles: mounts.map(() => 0.5) }) as unknown as ShipRenderState;

  it('copies only point-defence angles from the server', () => {
    const ship = make();
    syncLocalPdAngles(ship, mounts.map(() => 1.25));
    mounts.forEach((m, i) => expect(ship.mountAngles![i]).toBe(isOrdnanceOnlyWeapon(m.weaponId) ? 1.25 : 0.5));
  });

  it('an absent wire array rests the PD tubs at 0', () => {
    const ship = make();
    syncLocalPdAngles(ship, undefined);
    mounts.forEach((m, i) => expect(ship.mountAngles![i]).toBe(isOrdnanceOnlyWeapon(m.weaponId) ? 0 : 0.5));
  });
});
