/**
 * A pilot's rail battleship charges its railgun like an NPC's (owner bug: it
 * fired the moment it bore). One tap on the locked main group starts the
 * charge; another client sees it on the pilot's snapshot `states` entry
 * (`chargingMask` / `chargeStartTick`, the drone fields, #16), and the slug
 * leaves by itself once the charge is full (the testMode `chargeTicksCap`),
 * with no second fire message.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import type { ShellSalvo } from '../../../src/shared-types/messages/shellEvents.js';
import { getWeapon } from '../../../src/core/combat/WeaponCatalogue.js';

const RAIL = getWeapon('railgun');
const CAP = 30;

describe('SectorRoom integration — a pilot\'s railgun charges', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  it('one tap: the charge reaches another client, then the slug fires by itself', { timeout: 20_000 }, async () => {
    harness = await bootSectorTestServer({
      sectorKey: null, droneCount: 0, testMode: true, peacefulDrones: true, asteroidConfig: [],
      chargeTicksCap: CAP, lockTimeCapS: 0, traverseTicksCap: 0,
    });
    const pilot = randomUUID();
    const cr = await harness.connectActive(pilot, { shipKind: 'battleship-rail', spawnX: 0, spawnY: 0, initialHull: 1e9 });
    await harness.placeShip(pilot, 0, 0, 0);
    const viewer = await harness.connectActive(randomUUID(), { shipKind: 'fighter', spawnX: 1500, spawnY: 2500 });
    const internal = (harness.getServerRoom() as unknown as SectorRoom)._internals;
    // A target dead ahead (+y is the hull's nose at angle 0).
    expect(internal.spawnTestDrone('rail-tgt', 0, 5000, 'battleship')).toBe(true);
    internal.swarmHealth.set('rail-tgt', 1e15);
    await harness.advance(200);
    harness.lockTarget(pilot, 'rail-tgt', 'main');
    // The lock completes and the main mount swings onto the target before the tap
    // (an off-bearing tap is refused, not stored).
    for (let i = 0; i < 20; i++) { harness.sendThrust(viewer); await harness.advance(50); }

    let start = -1;
    let mask = 0;
    viewer.onMessage('snapshot', (snap: SnapshotMessage) => {
      for (const id in snap.states) {
        const st = snap.states[id]!;
        if (st.playerId !== pilot || (st.chargingMask ?? 0) === 0 || start >= 0) continue;
        start = st.chargeStartTick ?? -1;
        mask = st.chargingMask!;
      }
    });
    const salvos: ShellSalvo[] = [];
    viewer.onMessage('shell_salvo', (m: ShellSalvo) => { if (m.w === 'railgun') salvos.push(m); });

    // One tap, as the client sends it; never repeated.
    cr.send('fire', { type: 'fire', tick: 0, clientShotId: 'rail-1', weapon: 'railgun', dirAngle: 0, slotId: 'main' });
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && salvos.length === 0) {
      harness.sendThrust(viewer); // keep snapshots flowing
      await harness.advance(50);
    }
    expect(start, 'the viewer saw the pilot\'s charge begin').toBeGreaterThanOrEqual(0);
    expect(mask, 'a main mount charged').not.toBe(0);
    expect(salvos.length, 'the full charge fired with no second tap').toBeGreaterThan(0);
    const waited = salvos[0]!.t - start;
    expect(waited, 'no slug before the charge').toBeGreaterThanOrEqual(CAP);
    expect(waited, 'the cap, not the 360-tick charge').toBeLessThan(RAIL.chargeTicks!);
  });
});
