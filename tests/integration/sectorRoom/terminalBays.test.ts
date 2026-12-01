/**
 * Freight dock D7 — the Freight Terminal serves three ships at once. Three
 * loaded convoy haulers park on three of its six bays; each bay's own crane
 * (its own movement slot, `craneArmSlotOfClip` / `rigSlotClip`) reaches,
 * holds and trades, all in the same window, with no ship waiting on
 * another's arm. Before D6b the bay service used the one main clip, so the
 * second and third ships waited ("waiting for crane").
 *
 * Terminal at (0, 0), rot 0; haulers on bay centres 0, 2 and 4
 * (`craneBayWorldCentre`).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import { CONVOY_HAULER_ID_PREFIX } from '../../../src/server/livingworld/directorBotIds.js';
import { FREIGHT_TERMINAL_BAYS, craneArmSlotOfClip, craneBayWorldCentre } from '../../../src/core/articulation/rigCatalogue.js';
import { rigSlotClip } from '../../../src/server/structures/structureRigClip.js';

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

const CARGO = { goods: { alloy: 8 }, blueprints: [] };
const BAYS = [0, 2, 4];

describe('SectorRoom integration — Freight Terminal serves three ships at once (freight dock D7)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  it('three haulers on three bays: three arms reach and hold together, three trades', { timeout: 60_000 }, async () => {
    const pid = randomUUID();
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [],
      prebuiltStructures: [{ kind: 'freight_terminal', x: 0, y: 0 }],
      prebuiltStructuresOwner: pid,
    });
    await harness.connectAs(randomUUID()); // opens the room
    const room: SectorRoom = harness.getServerRoom()!;
    const dock: StructureRecord = [...room._internals.structureRegistry.all()].find((r) => r.kind === 'freight_terminal')!;
    expect(dock).toBeDefined();

    const trades: string[] = [];
    for (const i of BAYS) {
      const at = craneBayWorldCentre(FREIGHT_TERMINAL_BAYS[i]!, dock.x, dock.y, dock.rot ?? 0, dock.mirror);
      const id = `${CONVOY_HAULER_ID_PREFIX}${randomUUID().slice(0, 8)}`;
      getHoldStore().put({ holderUid: id, holderType: 'hauler', ownerId: null, sectorKey: 'sol-prime', x: null, y: null, hold: structuredClone(CARGO), expiresAt: null }, false);
      expect(room.spawnLivingWorldBot({ botId: id, kind: 'trader-hauler', x: at.x, y: at.y })).toBe(true);
      room.setBotMoveTarget(id, at.x, at.y);
      expect(room.craneServe(id, {
        dockId: dock.id, owner: dock.owner, cargo: 'unload', weight: 8,
        atHoldEnd: () => { trades.push(id); room.tradeTransfer(dock.owner, dock.uid!, { release: [id] }); },
      })).toBe('serving');
    }

    const phase = (slot: number): string | undefined => rigSlotClip(dock, slot)?.clipId.replace(/.*-/, '');
    // Every served bay's arm is on its own slot (bay i = slot i: one arm each).
    expect(await until(() => BAYS.every((s) => phase(s) === 'hold'), 15_000), 'all three arms hold at once').toBe(true);
    for (const s of BAYS) expect(craneArmSlotOfClip(dock.kind, rigSlotClip(dock, s)!.clipId)).toBe(s);
    // The idle bays' arms never moved.
    for (const s of [1, 3, 5]) expect(rigSlotClip(dock, s)).toBeNull();
    expect(trades).toEqual([]);

    expect(await until(() => trades.length === 3, 20_000), 'three trades, one per bay').toBe(true);
    expect(dock.hold?.goods.alloy).toBe(24);
  });
});
