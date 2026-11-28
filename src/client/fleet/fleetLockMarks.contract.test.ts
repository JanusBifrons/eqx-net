/**
 * Command view fleet lock marks (owner decision 2026-11-28), client side:
 *  - two-sided id contract (#15): the server turns a fire-control lock key
 *    into a pick id with the shared `pickIdForLockKey`; the client keys a
 *    lock by `lockKeyFor(pickId)` and matches by `lockKeyNamesPick`. Fails
 *    when either side changes its convention alone;
 *  - the wire → status singleton → overlay model path keeps every fleet
 *    ship's locks (acquiring vs locked), and a lock change bumps the version.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { encodeFleetStatusRow, pickIdForLockKey } from '@shared-types/messages';
import { lockKeyFor } from '../components/targetLock.js';
import { lockKeyNamesPick } from '../render/selectionTargetLine.js';
import { ingestFleetStatus } from './fleetStatusIngest.js';
import { getFleetStatus, getFleetStatusVersion, resetFleetStatus } from './fleetStatus.js';
import { buildFleetOverlayModel } from './fleetOverlayModel.js';

describe('fleet lock ids: server pick id ↔ client lock key', () => {
  for (const key of ['s:42', 'p:3f2a-player', 'p:hull-sid-9']) {
    it(`${key} round-trips`, () => {
      const pick = pickIdForLockKey(key)!;
      expect(pick).not.toBeNull();
      expect(lockKeyFor(pick)).toBe(key);
      expect(lockKeyNamesPick(key, pick)).toBe(true);
    });
  }
});

describe('fleet locks: wire → status → overlay model', () => {
  beforeEach(() => resetFleetStatus());

  const send = (locks?: { targetId: string; locked: boolean }[]): void => {
    expect(ingestFleetStatus({
      type: 'fleet_status',
      s: [
        encodeFleetStatusRow({ id: 'h1', mode: 'defend', stance: 'aggressive', activity: 'attacking', targetId: 'swarm-3', ...(locks ? { locks } : {}) }),
        encodeFleetStatusRow({ id: 'h2', mode: 'defend', stance: 'defensive', activity: 'guarding', targetId: null }),
      ],
    })).toBe(true);
  };

  it('keeps each ship’s locks and puts them on every ship’s overlay entry (no order needed)', () => {
    send([{ targetId: 'swarm-3', locked: true }, { targetId: 'enemy', locked: false }]);
    expect(getFleetStatus('h1')?.locks).toEqual([{ targetId: 'swarm-3', locked: true }, { targetId: 'enemy', locked: false }]);
    const model = buildFleetOverlayModel();
    const h1 = model.ships.find((s) => s.id === 'h1')!;
    const h2 = model.ships.find((s) => s.id === 'h2')!;
    expect(h1.orderKind).toBeNull();
    expect(h1.locks).toEqual([{ targetId: 'swarm-3', locked: true }, { targetId: 'enemy', locked: false }]);
    expect(h2.locks).toBeUndefined();
  });

  it('a lock completing bumps the status version; the same locks do not', () => {
    send([{ targetId: 'swarm-3', locked: false }]);
    const v = getFleetStatusVersion();
    send([{ targetId: 'swarm-3', locked: false }]);
    expect(getFleetStatusVersion()).toBe(v);
    send([{ targetId: 'swarm-3', locked: true }]);
    expect(getFleetStatusVersion()).toBe(v + 1);
    send();
    expect(getFleetStatusVersion()).toBe(v + 2);
    expect(getFleetStatus('h1')?.locks).toBeUndefined();
  });
});
