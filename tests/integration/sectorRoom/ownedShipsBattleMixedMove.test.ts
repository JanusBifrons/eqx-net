/**
 * Owner report 2026-11-28 (battle rooms): "move a fighter from left to right
 * and it crashes into the side of a battleship". The live take in
 * battle-mixed (move-round-ship) still flew the own fighter wing into the
 * player's battleship after ownedShipsMoveRoundShip went green, so this is
 * that room as it is: its own scene script (the own side as `fleet` steps),
 * the player joined as the battleship in the hole of its line, Command view,
 * and the shot's Move (the far side of the battleship from the wing).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { BATTLE_ROOMS } from '../../../src/server/rooms/testRooms/battleRooms.js';
import { TRAVEL_ARRIVED } from '../../../src/core/ai/hostileDroneTuning.js';

const R = getShipKind('battleship').radius;
const FR = getShipKind('fighter').radius;

describe('SectorRoom integration — battle-mixed: the own fighter wing Moves round the player\'s battleship', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  // One case (CI shard time): the signed-off take, the battleship parked in
  // Command view and the film's goal. The open-water crossing is locked by
  // ownedShipsMoveRoundShip, an active battleship by HostileDroneBehaviour tests.
  it.each([['parked, at the film goal', true, [-27720, 2573]]] as const)('battleship %s: the wing sent to its far side never enters its hull circle and arrives', async (_l, park, filmGoal) => {
    const o = BATTLE_ROOMS['battle-mixed'];
    harness = await bootSectorTestServer({ ...o, testMode: true, timeScale: 4 }) // 4× game speed: CI shard time;
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'battleship' });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    if (park) client.send('spectate', { type: 'spectate' });
    await harness.advance(300);
    const internals = room._internals;
    const fids: string[] = [];
    let bid = '';
    for (const [, s] of state.ships) {
      if (s.playerId !== pid) continue;
      if (s.kind === 'battleship') bid = s.shipInstanceId;
      else if (s.kind === 'fighter') fids.push(s.shipInstanceId);
    }
    expect(fids.length, 'the own fighter wing').toBe(6);
    // Command view parks the battleship (a lingering hull, AI-flown).
    const bPose = (): { x: number; y: number } => internals.lingeringPoseCache.get(bid) ?? { x: o.defaultSpawnX!, y: o.defaultSpawnY! };
    const b0 = { ...bPose() };
    // The shot's goal: R + 2500 past the battleship centre, on the line from the wing.
    let wx = 0, wy = 0;
    for (const fid of fids) { const f = internals.lingeringPoseCache.get(fid)!; wx += f.x / fids.length; wy += f.y / fids.length; }
    const dl = Math.hypot(b0.x - wx, b0.y - wy);
    const gx = filmGoal ? filmGoal[0] : b0.x + ((b0.x - wx) / dl) * (R + 2500), gy = filmGoal ? filmGoal[1] : b0.y + ((b0.y - wy) / dl) * (R + 2500);
    expect(internals.fleet.applyOrder(pid, fids, { kind: 'move', x: gx, y: gy, speed: 1 }).length).toBe(6);
    const minD = new Map<string, number>();
    let allDone = false;
    let ticks = 0;
    for (let i = 0; i < 900 && !allDone; i++) {
      ticks += 100;
      await harness.advance(100);
      const b = bPose();
      for (const fid of fids) {
        const f = internals.lingeringPoseCache.get(fid)!;
        minD.set(fid, Math.min(minD.get(fid) ?? Infinity, Math.hypot(f.x - b.x, f.y - b.y)));
      }
      allDone = fids.every((fid) => internals.aiBrainOf(fid)?.getTravelState?.() === TRAVEL_ARRIVED || internals.fleet.statusFor(pid).find((r) => r.id === fid)?.order === null);
    }
    const bEnd = bPose();
    const msg = `R=${R} b=(${b0.x.toFixed(0)},${b0.y.toFixed(0)})→(${bEnd.x.toFixed(0)},${bEnd.y.toFixed(0)}) wing=(${wx.toFixed(0)},${wy.toFixed(0)}) closest=${[...minD.values()].map((v) => v.toFixed(0)).join(',')} allDone=${allDone} ticks=${ticks} goal=(${gx.toFixed(0)},${gy.toFixed(0)})`;
    console.log(msg);
    for (const d of minD.values()) expect(d, msg).toBeGreaterThan(R + FR);
    expect(allDone, msg).toBe(true);
  }, 180_000);
});
