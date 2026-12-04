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
import { parseOwner } from '../../../src/shared-types/relations.js';

const serverRoom = (id: string): SectorRoom => matchMaker.getLocalRoomById(id) as unknown as SectorRoom;
const rowsOf = (c: Room): number => (c.state as unknown as SectorState).structures?.size ?? 0;
const shipRowsOf = (c: Room): number => (c.state as unknown as SectorState).ships?.size ?? 0;
const hasShipRow = (c: Room, key: string): boolean => (c.state as unknown as SectorState).ships?.has(key) === true;
/** B1d: the owner ids a client holds (a sensors room's owner rows). */
const ownerRowsOf = (c: Room): string[] => {
  const rows = (c.state as unknown as { structureOwnerRows?: Map<string, { id: string }> }).structureOwnerRows;
  return rows === undefined ? [] : [...rows.values()].map((v) => v.id);
};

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
    // B1d: the string owner tables stay empty; the owner rides as an owner row with the row.
    expect(room.state.structureOwners.size).toBe(0);
    expect(await until(() => ownerRowsOf(a).includes(rec.owner) && ownerRowsOf(b).includes(rec.owner), 3_000), 'owner rows').toBe(true);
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
    expect((b.state as unknown as SectorState).structureOwners.size).toBe(1); // B1d: the string tables, as before
    expect(await until(() => shipRowsOf(a) === 2 && shipRowsOf(b) === 2, 5_000), 'B1c: both decode both ship rows').toBe(true);
  });

  it('B1c sensors room: your own ship row always; a foreign one only while its ship is sent', { timeout: 30_000 }, async () => {
    harness = await bootSectorTestServer({ ...SANDBOX_OPTS, testMode: true, timeScale: 4 });
    const pidA = randomUUID(), pidB = randomUUID();
    const a = await harness.connectActive(pidA, { spawnX: 0, spawnY: 0 });
    const b = await harness.connectActive(pidB, { spawnX: 3_000, spawnY: 0 });
    const room = serverRoom(a.roomId);
    const sensors = (room as unknown as { sensors: SensorSubsystem }).sensors;
    const keyA = [...room.state.ships.keys()].find((k) => room.state.ships.get(k)!.playerId === pidA)!;
    const keyB = [...room.state.ships.keys()].find((k) => room.state.ships.get(k)!.playerId === pidB)!;
    // The B1 verdict (snapshot and rows alike), stubbed per side: B always sees A; A sees B while aSees.
    const sideA = parseOwner(pidA).faction;
    const proto = Object.getPrototypeOf(sensors.structureViews.forSide(sideA)) as { hidesHull(id: string, owner: string): boolean };
    const real = proto.hidesHull;
    let aSees = true;
    proto.hidesHull = function (this: { side: string }, _id: string, owner: string): boolean { return this.side === sideA && parseOwner(owner).faction !== sideA ? !aSees : false; };
    try {
      expect(await until(() => shipRowsOf(a) === 2 && shipRowsOf(b) === 2, 5_000), 'sent: both decode both rows').toBe(true);
      aSees = false;
      expect(await until(() => !hasShipRow(a, keyB), 3_000), 'hidden: the row of B leaves A').toBe(true);
      expect(hasShipRow(a, keyA)).toBe(true); // A's own row never leaves
      expect(shipRowsOf(b)).toBe(2);
      aSees = true;
      expect(await until(() => hasShipRow(a, keyB), 3_000), 'sent again: the row returns').toBe(true);
      expect((a.state as unknown as SectorState).ships.get(keyB)!.playerId).toBe(pidB);
    } finally {
      proto.hidesHull = real;
    }
  });
});
