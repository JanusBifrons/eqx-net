import { describe, it, expect } from 'vitest';
import { FIRE_HOLD } from '../../shared-types/fireHold.js';
import type { FleetLockGroupsView } from '../../shared-types/messages/fleetStatusMessages.js';
import type { FireHoldEntry } from '../rooms/fireHoldLedger.js';
import { fleetGroupsSlot, type FleetGroupsSlotDeps } from './fleetGroupsSlot.js';
import { FIRE_HOLD_STALE_TICKS } from './fireHoldTrace.js';

const NOW = 10_000;

function deps(locks: Record<string, number>, holds: Record<string, FireHoldEntry>): FleetGroupsSlotDeps {
  return {
    lockSecsLeft: (_ship, g) => locks[g] ?? Infinity,
    fireHold: (_ship, g) => holds[g],
    serverTick: () => NOW,
  };
}

const groups = (...ids: (string | undefined)[]): FleetLockGroupsView =>
  ids.map((id) => ({ id, targets: [] })) as unknown as FleetLockGroupsView;

describe('fleetGroupsSlot (ship intent S2b, fleet_status slot 15)', () => {
  it('sends lock time left (rounded), the live hold code and reload seconds', () => {
    const out = fleetGroupsSlot(
      'h1',
      groups('g1', 'g2'),
      deps(
        { g1: 2.345, g2: 0 },
        {
          g1: { code: FIRE_HOLD.noLock, tick: NOW - 5, readyTick: 0 },
          g2: { code: FIRE_HOLD.reloading, tick: NOW, readyTick: NOW + 90 },
        },
      ),
    );
    expect(out).toEqual([
      ['g1', 2.3, FIRE_HOLD.noLock, null],
      ['g2', 0, FIRE_HOLD.reloading, 1.5],
    ]);
  });

  it('an aged hold reads as not trying (null); no lock building is null', () => {
    const out = fleetGroupsSlot(
      'h1',
      groups('g1'),
      deps({}, { g1: { code: FIRE_HOLD.lineBlocked, tick: NOW - FIRE_HOLD_STALE_TICKS - 1, readyTick: 0 } }),
    );
    expect(out).toEqual([['g1', null, null, null]]);
  });

  it('skips groups without an id and returns null when none are left', () => {
    expect(fleetGroupsSlot('h1', groups(undefined, ''), deps({}, {}))).toBeNull();
    expect(fleetGroupsSlot('h1', undefined, deps({}, {}))).toBeNull();
    expect(fleetGroupsSlot('h1', groups(undefined, 'g2'), deps({}, {}))).toEqual([['g2', null, null, null]]);
  });
});
