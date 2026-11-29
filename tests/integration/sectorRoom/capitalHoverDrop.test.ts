/**
 * structure-shapes S9 (owner decision 8) — the Capital has no crane bay: it
 * takes cargo by hover drop, like a Cargo Bay or a Storage Vault (hold within
 * 400 u of its centre for the 2 s dwell, `takesHoverDeposit`). The freight
 * dock is the only crane building (`dockCraneDwell.test.ts`: its crane still
 * serves a ship parked on its pad, even with a Capital nearer).
 *
 * Was `capitalCraneBay.test.ts` (structure-restyle 3i, the Capital's built-in
 * crane bay).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Room } from 'colyseus.js';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import { craneBayFor, rigForStructureKind } from '../../../src/core/articulation/rigCatalogue.js';
import { CAPITAL_DEPOSIT_RANGE, takesHoverDeposit } from '../../../src/server/cargo/storageReach.js';
import { deckSpot } from '../../../src/server/structures/deckScene.testutil.js';

/** The Capital anchors its owner's deck at plate (0, 0). */
const CAP = deckSpot(0, 0);

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

const CARGO = { goods: { salvage: 6, alloy: 3 }, blueprints: [] };

describe('SectorRoom integration — Capital hover drop (structure-shapes S9)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  async function boot(pid: string, x: number, y: number): Promise<{ room: SectorRoom; cap: StructureRecord; cr: Room<SectorState>; shipId: string }> {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
    // Ship first, then the Capital placed beside it: a join never spawns
    // within a hull's clearance of a structure. The Capital is placed from its
    // packed crate in the hold (#1000).
    const cr = await harness.connectActive(pid, { spawnX: x, spawnY: y, initialCargo: withCapitalCrates(1, CARGO) });
    expect(await until(() => shipIdOf(cr, pid) !== '', 3_000)).toBe(true);
    const shipId = shipIdOf(cr, pid);
    expect(aboard(shipId)).toEqual(CARGO.goods);
    const room = harness.getServerRoom()!;
    cr.send('place_structure', { type: 'place_structure', kind: 'capital', x: CAP.x, y: CAP.y });
    expect(await until(() => [...room._internals.structureRegistry.all()].some((r) => r.owner === pid && r.kind === 'capital'), 5_000)).toBe(true);
    const cap = [...room._internals.structureRegistry.all()].find((r) => r.owner === pid && r.kind === 'capital')!;
    expect(cap.isConstructed, 'a Capital is pre-built').toBe(true);
    return { room, cap, cr, shipId };
  }

  function shipIdOf(cr: Room<SectorState>, pid: string): string {
    for (const [, s] of cr.state.ships) if (s.playerId === pid && s.isActive) return s.shipInstanceId;
    return '';
  }
  const aboard = (shipId: string): Record<string, number> => ({ ...(getHoldStore().get(shipId)?.hold.goods ?? {}) });

  it('the Capital has no crane bay or crane rig and takes the hover deposit; the freight dock keeps its crane', () => {
    expect(craneBayFor('capital')).toBeNull();
    expect(rigForStructureKind('capital')).toBeNull();
    expect(takesHoverDeposit('capital')).toBe(true);
    expect(craneBayFor('freight_dock')).not.toBeNull();
    expect(takesHoverDeposit('freight_dock')).toBe(false);
  });

  it('a ship hovering by the Capital banks its whole hold there (no crane)', { timeout: 30_000 }, async () => {
    const pid = randomUUID();
    // Beside the Capital (-x side), 340 u from its centre: inside the 400 u circle.
    const { cap, shipId } = await boot(pid, -340, 0);
    expect(await until(() => getHoldStore().get(shipId) === undefined, 6_000), 'the hover deposit banks the hold').toBe(true);
    expect(cap.hold?.goods).toEqual(CARGO.goods);
    expect(cap.rigClip ?? null, 'no crane runs').toBeNull();
  });

  it('the same on its +y side, where the old crane bay was', { timeout: 30_000 }, async () => {
    const pid = randomUUID();
    const { cap, shipId } = await boot(pid, 0, 340);
    expect(await until(() => getHoldStore().get(shipId) === undefined, 6_000)).toBe(true);
    expect(cap.hold?.goods).toEqual(CARGO.goods);
  });

  it('out of its drop-off circle nothing is banked', { timeout: 30_000 }, async () => {
    const pid = randomUUID();
    // Its yard circle reaches CAPITAL_DEPOSIT_RANGE (the keep is solid to
    // ~575 u): 100 right of the old bay line, 50 u past that circle.
    const dx = 100, dy = Math.ceil(Math.sqrt((CAPITAL_DEPOSIT_RANGE + 50) ** 2 - dx * dx));
    const { cap, shipId } = await boot(pid, CAP.x + dx, CAP.y + dy);
    expect(Math.hypot(dx, dy)).toBeGreaterThan(CAPITAL_DEPOSIT_RANGE);
    await harness!.advance(3_000); // past the 2 s hover dwell
    expect(aboard(shipId)).toEqual(CARGO.goods);
    expect(cap.hold?.goods ?? {}).toEqual({});
  });
});
