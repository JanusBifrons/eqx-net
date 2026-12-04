/**
 * Sensors B2.2 (StateView trial) in a real room: in a sensors room a client
 * receives a structure row only while its side may know the structure; a
 * room with the switch off sends every row to everyone, as before.
 * Guide: docs/architecture/sensors.md "B2.2 StateView trial".
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchMaker } from 'colyseus';
import type { Room } from 'colyseus.js';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SensorSubsystem } from '../../../src/server/rooms/SensorSubsystem.js';
import { SensorsSectorState } from '../../../src/server/rooms/schema/sensorsSectorState.js';
import { SANDBOX_OPTS } from '../../../src/server/rooms/testRooms/sandboxRoom.js';

const serverRoom = (id: string): SectorRoom => matchMaker.getLocalRoomById(id) as unknown as SectorRoom;
const rowsOf = (c: Room): number => (c.state as unknown as SectorState).structures?.size ?? 0;

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

/** A places a Capital at home; B sits 190 km away. */
async function scene(h: SectorTestHarness): Promise<{ a: Room; b: Room; pidB: string; room: SectorRoom }> {
  const a = await h.connectActive(randomUUID(), { spawnX: 0, spawnY: 0, initialCargo: withCapitalCrates() });
  const pidB = randomUUID();
  const b = await h.connectActive(pidB, { spawnX: 190_000, spawnY: 0 });
  const room = serverRoom(a.roomId);
  a.send('place_structure', { type: 'place_structure', kind: 'capital', x: 0, y: -340 });
  expect(await until(() => room.state.structures.size === 1, 5_000), 'the Capital stands').toBe(true);
  return { a, b, pidB, room };
}

describe('Sensors B2.2 — structure rows per client in a real room', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 10_000);

  it('sensors room: own rows always; another side gets a row only while its picture has it', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({ ...SANDBOX_OPTS, testMode: true, timeScale: 4 });
    const { a, b, pidB, room } = await scene(harness);
    expect(room.state).toBeInstanceOf(SensorsSectorState);
    const rec = [...room._internals.structureRegistry.all()][0]!;
    const sensors = (room as unknown as { sensors: SensorSubsystem }).sensors;
    // A Capital is spotted from ~230 km, so the real picture has it for B
    // anywhere in the sector: B decodes the row.
    expect(await until(() => rowsOf(a) === 1 && rowsOf(b) === 1, 5_000), 'seen: both decode the row').toBe(true);
    expect(sensors.sideSees(pidB, rec.id)).toBe(true);
    // B's side loses it (the picture read, stubbed): the next beat drops B's row, never A's.
    const sees = sensors.sideSees.bind(sensors);
    sensors.sideSees = (side, id) => side !== pidB && sees(side, id);
    expect(await until(() => rowsOf(b) === 0, 3_000), 'GONE: the row leaves B').toBe(true);
    expect(rowsOf(a)).toBe(1);
    // Seen again: the row comes back with its fields.
    sensors.sideSees = sees;
    expect(await until(() => rowsOf(b) === 1, 3_000), 'seen again: the row returns').toBe(true);
    expect((b.state as unknown as SectorState).structures.get(rec.stateKey!)?.hpPct ?? 100).toBe(room.state.structures.get(rec.stateKey!)?.hpPct ?? 100);
  });

  it('switch off: every client gets every row, near or far', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], timeScale: 4 });
    const { a, b, room } = await scene(harness);
    expect(room.state).not.toBeInstanceOf(SensorsSectorState);
    expect(await until(() => rowsOf(a) === 1 && rowsOf(b) === 1, 5_000), 'both decode the row').toBe(true);
  });
});
