/**
 * restyle/bay-reach, then structure-shapes S9: module install and repair at
 * the Capital. The Capital has no crane bay since S9 (owner decision 8: hover
 * drop, like a Cargo Bay), so "at" the Capital (`nearStorage`) is its 400 u
 * deposit circle: a ship hovering there to unload can repair and install.
 * Where the old bay's far edge was (485 u out), or off the side past its
 * yard drop-off circle (`CAPITAL_DEPOSIT_RANGE`), it can't.
 *
 * Capital on its deck plate (0, 0), rot 0.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Room } from 'colyseus.js';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import type { BlueprintResult } from '../../../src/shared-types/blueprints.js';
import { legacyBlueprintItem } from '../../../src/shared-types/items.js';
import { CAPITAL_DEPOSIT_RANGE, DEPOSIT_RANGE } from '../../../src/server/cargo/storageReach.js';
import { deckSpot } from '../../../src/server/structures/deckScene.testutil.js';

/** The Capital anchors its owner's deck at plate (0, 0). */
const CAP = deckSpot(0, 0);
/** Off its side, past the yard drop-off circle but inside the ring wall. */
const PAST_YARD = CAPITAL_DEPOSIT_RANGE + 100;

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

describe('SectorRoom integration — repair and install hovering by the Capital', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  async function boot(x: number, y: number): Promise<{ cr: Room<SectorState>; cap: StructureRecord; shipId: string; capEid: number }> {
    const pid = randomUUID();
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
    // Ship first, then the Capital placed beside it (a join never spawns
    // within a hull's clearance of a structure).
    // The Capital is placed from its packed crate in the hold (#1000).
    const cr = await harness.connectActive(pid, { spawnX: x, spawnY: y, shipKind: 'fighter', initialHull: 50, initialWallet: 1000, initialCargo: withCapitalCrates() });
    let shipId = '';
    expect(await until(() => {
      for (const [, s] of cr.state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;
      return shipId !== '';
    }, 3_000)).toBe(true);
    const room = harness.getServerRoom()!;
    const reg = room._internals.structureRegistry;
    cr.send('place_structure', { type: 'place_structure', kind: 'capital', x: CAP.x, y: CAP.y });
    expect(await until(() => [...reg.all()].some((r) => r.owner === pid && r.kind === 'capital'), 5_000)).toBe(true);
    const cap = [...reg.all()].find((r) => r.owner === pid && r.kind === 'capital')!;
    cap.hold = { goods: {}, blueprints: [legacyBlueprintItem('bp-reinforced-hull')] };
    const capEid = room._internals.swarmRegistry.get(cap.id)!.entityId;
    return { cr, cap, shipId, capEid };
  }

  async function install(cr: Room<SectorState>, capEid: number): Promise<BlueprintResult> {
    let res: BlueprintResult | undefined;
    cr.onMessage('blueprint_result', (m: BlueprintResult) => { res = m; });
    cr.send('install_blueprint', { type: 'install_blueprint', networkEntityId: capEid, blueprintId: 'bp-reinforced-hull' });
    expect(await until(() => res !== undefined, 4_000)).toBe(true);
    return res!;
  }

  function healthOf(shipId: string): number {
    return harness!.getServerRoom()!.state.ships.get(shipId)!.health;
  }

  for (const [label, x, y] of [['its +y side', 0, 340], ['its -x side', -340, 0]] as const) {
    it(`a ship hovering by ${label} (340 u out) can repair and install`, { timeout: 40_000 }, async () => {
      expect(Math.hypot(x, y), 'inside the 400 u circle').toBeLessThan(DEPOSIT_RANGE);
      const { cr, shipId, capEid } = await boot(x, y);
      cr.send('repair_ship', { type: 'repair_ship' });
      expect(await until(() => healthOf(shipId) > 50, 5_000), 'repair at home').toBe(true);
      const r = await install(cr, capEid);
      expect(r.ok, r.message).toBe(true);
    });
  }

  it('where the old crane bay far edge was (485 u out) it cannot: no bay since S9', { timeout: 40_000 }, async () => {
    const { cr, shipId, capEid } = await boot(0, 485);
    cr.send('repair_ship', { type: 'repair_ship' });
    await new Promise((res) => setTimeout(res, 400));
    expect(healthOf(shipId)).toBe(50);
    const r = await install(cr, capEid);
    expect(r.ok).toBe(false);
  });

  it('a ship off the Capital\'s side, past its yard circle, can neither repair nor install', { timeout: 40_000 }, async () => {
    expect(PAST_YARD, 'past the yard drop-off circle').toBeGreaterThan(CAPITAL_DEPOSIT_RANGE);
    const { cr, shipId, capEid } = await boot(CAP.x + PAST_YARD, CAP.y);
    cr.send('repair_ship', { type: 'repair_ship' });
    await new Promise((res) => setTimeout(res, 400));
    expect(healthOf(shipId)).toBe(50);
    const r = await install(cr, capEid);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/to install/);
  });
});
