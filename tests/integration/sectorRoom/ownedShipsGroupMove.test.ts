/**
 * Owner report 2026-11-28 (battle rooms): "select 5 or 10 or 15 capitals,
 * give them a Move, and they just don't do anything".
 *
 * A group Move spreads the ships over slots round the point
 * (`FleetCommandSubsystem.spreadMove`). Every ship must leave, fly to ITS
 * slot and settle there (within its kind's `moveArrive`), and the order must
 * complete. Before the fix a capital whose slot fell inside its old
 * 1.5-radius "arrived" band never moved, and the others ended up to 1.5 hull
 * radii off their slots.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { shipTuning } from '../../../src/shared-types/shipScale/tuning.js';

const KIND = 'destroyer';
const R = getShipKind(KIND).radius;
const N = 6;

describe('SectorRoom integration — a group of capitals given a Move all fly to their slots', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], timeScale: 4 }); // 4× game speed: CI shard time
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it(`${N} destroyers in a line, moved ${8} hull radii ahead: every one leaves, settles on its own slot, the order completes`, async () => {
    const pid = randomUUID();
    const spots: Array<[number, number]> = [];
    for (let i = 0; i < N; i++) spots.push([(i - (N - 1) / 2) * 3 * R, 0]);
    let client = await harness.connectActive(pid, { shipKind: KIND, spawnX: spots[0]![0], spawnY: 0 });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const activeOf = (): string => {
      for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) return s.shipInstanceId;
      return '';
    };
    const ids: string[] = [];
    for (let i = 1; i < N; i++) {
      ids.push(activeOf());
      await harness.disconnectClient(client);
      await harness.events.waitFor({ tag: 'player_lingered', where: (d) => d['playerId'] === pid });
      client = await harness.connectActive(pid, { isNewShip: true, shipKind: KIND, spawnX: spots[i]![0], spawnY: 0 });
    }
    ids.push(activeOf());
    client.send('spectate', { type: 'spectate' });
    await harness.advance(300);
    const internals = room._internals;
    const fleet = internals.fleet;
    for (const id of ids) expect(fleet.isAttached(id), id).toBe(true);

    const TX = 0;
    const TY = 8 * R;
    expect(fleet.applyOrder(pid, ids, { kind: 'move', x: TX, y: TY }).length).toBe(N);
    // Each ship's own slot, as the spread handed it out.
    const slot = new Map<string, { x: number; y: number }>();
    for (const row of fleet.statusFor(pid)) {
      if (row.order?.kind === 'move') slot.set(row.id, { x: row.order.x, y: row.order.y });
    }
    expect(slot.size).toBe(N);
    const start = new Map<string, { x: number; y: number }>();
    for (const id of ids) { const p = internals.lingeringPoseCache.get(id)!; start.set(id, { x: p.x, y: p.y }); }

    let allDone = false;
    // Wall-clock cap under the test timeout: a stuck group fails with its
    // report instead of hanging the CI shard to its 15-minute limit.
    const wallEnd = Date.now() + 50_000; // real time: CI guard (4× game speed)
    for (let i = 0; i < 220 && !allDone && Date.now() < wallEnd; i++) {
      await harness.advance(250);
      allDone = fleet.statusFor(pid).every((row) => row.order === null);
    }
    const arrive = shipTuning(getShipKind(KIND)).moveArrive;
    const report = ids.map((id) => {
      const p = internals.lingeringPoseCache.get(id)!;
      const s = slot.get(id)!;
      const s0 = start.get(id)!;
      return { id, moved: Math.hypot(p.x - s0.x, p.y - s0.y), off: Math.hypot(p.x - s.x, p.y - s.y) };
    });
    const msg = `R=${R} arrive=${arrive.toFixed(0)} ${report.map((r) => `moved=${r.moved.toFixed(0)} off=${r.off.toFixed(0)}`).join(' | ')}`;
    expect(allDone, `every Move completed: ${msg}`).toBe(true);
    for (const r of report) {
      // It left (the slots are ~8 R ahead) and settled on its own slot.
      expect(r.moved, msg).toBeGreaterThan(4 * R);
      expect(r.off, msg).toBeLessThan(2 * arrive);
    }
  }, 90_000);
});
