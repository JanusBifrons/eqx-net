/**
 * Owner play test 2026-11-30 (battle-capitals): "It just looked like the
 * other ships aren't firing." Joined as the battleship in Command view (the
 * pilot's hull parked, AI-flown), neither line ever fired: the scene's
 * `aggro` step marked the enemy hostile only to pilots FLYING (playerToSlot),
 * so a parked pilot's side was never anyone's enemy. A parked pilot is a
 * pilot (player ships aren't special): this is that room as it is, parked,
 * and both lines must fire naval shells before they close to 30 km.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { BATTLE_ROOMS } from '../../../src/server/rooms/testRooms/battleRooms.js';

describe('SectorRoom integration — battle-capitals in Command view: both lines fire', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('the pilot parked, both lines spawn naval shells before closing to 30 km', async () => {
    const o = BATTLE_ROOMS['battle-capitals'];
    harness = await bootSectorTestServer({ ...o, testMode: true, timeScale: 4 }); // 4× game speed: CI shard time
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'battleship' });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    client.send('spectate', { type: 'spectate' }); // Command view parks the battleship
    // Count naval shell spawns by shooter (every naval shell passes the hub).
    const hub = (room as unknown as { shellHub: { onSpawn: (id: string, rec: { ownerId: string }) => void } }).shellHub;
    const byOwner = new Map<string, number>();
    const spawn = hub.onSpawn.bind(hub);
    hub.onSpawn = (id, rec) => { byOwner.set(rec.ownerId, (byOwner.get(rec.ownerId) ?? 0) + 1); spawn(id, rec); };
    const internals = room._internals;
    const own: string[] = [];
    for (const [, s] of state.ships) if (s.playerId === pid) own.push(s.shipInstanceId);
    const foes = new Set<string>();
    for (const r of internals.swarmRegistry.all()) if (r.id.startsWith('scene-e')) foes.add(r.id);
    const gap = (): number => {
      let ox = 0, n = 0, fx = 0, m = 0;
      for (const id of own) { const p = internals.lingeringPoseCache.get(id); if (p) { ox += p.x; n++; } }
      for (const id of foes) { const p = internals.swarmPose(id); if (p) { fx += p.x; m++; } }
      return n > 0 && m > 0 ? fx / m - ox / n : NaN;
    };
    let g = gap();
    for (let i = 0; i < 400 && !(g < 30_000); i++) { await harness.advance(300); g = gap(); }
    let foeShells = 0, ownShells = 0;
    for (const [id, c] of byOwner) { if (foes.has(id)) foeShells += c; else ownShells += c; }
    const msg = `gap=${g.toFixed(0)} own=${own.length} foes=${foes.size} shells=${JSON.stringify([...byOwner])}`;
    console.log(msg);
    expect(own.length, msg).toBe(6);
    expect(foes.size, msg).toBe(6);
    expect(g, msg).toBeLessThan(30_000);
    expect(foeShells, msg).toBeGreaterThan(0);
    expect(ownShells, msg).toBeGreaterThan(0);
  }, 300_000);
});
