/**
 * Owner report 2026-11-28 (battle rooms): "move a fighter from left to right
 * and it crashes into the side of a battleship; it will not steer round it".
 * Filmed live (move-round-ship take 1): a fighter wing sent past the
 * player's own battleship, the player in Command view, flew into its flank
 * and stuck there, while the brain-level sim (HostileDroneBehaviour.
 * moveAvoidShips.test.ts) went round. This is the room-level case: the
 * player's own hull, spectated, must be in the AI pilots' ship index.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { TRAVEL_ARRIVED } from '../../../src/core/ai/hostileDroneTuning.js';

const R = getShipKind('battleship').radius;
const FR = getShipKind('fighter').radius;

describe('SectorRoom integration — a Move steers round the owner\'s own battleship', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  // A wing, not one ship: in a crowd the nearest-K ship index by CENTRE was
  // all wingmates, so the battleship beside them never made the list.
  const WING = 8;

  // battle-mixed (filmed live 2026-11-28): the own side is scene-script fleet
  // steps in hunt + aggressive; that wing stuck on the flank where the
  // default-mode wing went round.
  it.each([['default', null], ['hunt + aggressive (battle rooms)', 'hunt']] as const)('a fighter wing (%s) sent past the battleship its owner sits in (Command view) never enters its hull circle and arrives', async (_label, mode) => {
    const pid = randomUUID();
    const FX = -3 * R;
    const spots: Array<[number, number]> = [];
    for (let i = 0; i < WING; i++) spots.push([FX - (i % 2) * 6 * FR, (Math.floor(i / 2) - 1.5) * 6 * FR]);
    let client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: spots[0]![0], spawnY: spots[0]![1] });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const activeOf = (): string => {
      for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) return s.shipInstanceId;
      return '';
    };
    const fids: string[] = [];
    for (let i = 1; i <= WING; i++) {
      fids.push(activeOf());
      await harness.disconnectClient(client);
      await harness.events.waitFor({ tag: 'player_lingered', where: (d) => d['playerId'] === pid });
      if (i < WING) client = await harness.connectActive(pid, { isNewShip: true, shipKind: 'fighter', spawnX: spots[i]![0], spawnY: spots[i]![1] });
    }
    // The owner's battleship at the origin; they spectate (Command view).
    client = await harness.connectActive(pid, { isNewShip: true, shipKind: 'battleship', spawnX: 0, spawnY: 0 });
    const bid = activeOf();
    client.send('spectate', { type: 'spectate' });
    await harness.advance(600);
    const internals = room._internals;
    for (const fid of fids) expect(internals.fleet.isAttached(fid)).toBe(true);
    if (mode === 'hunt') {
      internals.fleet.setStance(pid, fids, 'aggressive');
      internals.fleet.setMode(pid, fids, 'hunt');
      await harness.advance(60);
    }

    const GX = 3 * R;
    expect(internals.fleet.applyOrder(pid, fids, { kind: 'move', x: GX, y: 0 }).length).toBe(WING);
    const minD = new Map<string, number>();
    let allDone = false;
    for (let i = 0; i < 900 && !allDone; i++) {
      await harness.advance(100);
      const b = internals.lingeringPoseCache.get(bid) ?? { x: 0, y: 0 };
      for (const fid of fids) {
        const f = internals.lingeringPoseCache.get(fid)!;
        minD.set(fid, Math.min(minD.get(fid) ?? Infinity, Math.hypot(f.x - b.x, f.y - b.y)));
      }
      allDone = fids.every((fid) => internals.aiBrainOf(fid)?.getTravelState?.() === TRAVEL_ARRIVED || internals.fleet.statusFor(pid).find((r) => r.id === fid)?.order === null);
    }
    const msg = `R=${R} closest=${[...minD.values()].map((v) => v.toFixed(0)).join(',')} allDone=${allDone}`;
    for (const d of minD.values()) expect(d, msg).toBeGreaterThan(R + FR);
    expect(allDone, msg).toBe(true);
  }, 120_000);
});
