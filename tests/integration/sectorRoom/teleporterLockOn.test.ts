/**
 * Teleporter roles R5 — a jump between sectors "locks on" to the far sector,
 * with two real galaxy rooms (large pads on deck plates, as in
 * `teleporterAcross.test.ts`). The far sector is made cold (its room leaves
 * the sector room list, so the broker keeps only a record of its pad) and its
 * load is made slow: the test re-lists it ("loaded") only after a GAME-TIME
 * delay on A's clock (`gameClock.after`). The real warm-up finds the room
 * still built and never re-lists it, so without the delay it never loads.
 * (No `vi.mock`: the integration config runs unisolated, so a module mock
 * would not reach the broker.)
 *
 * Phase times follow the test cycle speed-up (`teleportCycleScale`), the
 * lock-on cap too, so the delay is "20 s" of scaled cycle time.
 *
 *  - Slow load: one press arms and loads B; the pad charges on past its
 *    normal charge with `tpLockOn` naming B on the row; nothing jumps early;
 *    both sectors are held awake; once B is up the jump lands there.
 *  - Never loads: past the cap the jump cancels; nothing moves, the charge is
 *    kept, and the pilot gets the notice.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootLivingWorldTestServer, type LivingWorldTestHarness } from './harness.js';
import { TELEPORT_HOP_DISTANCE_U, TP_GALAXY_LOCK_CAP_MS, TP_PHASE, jumpCharge } from '../../../src/shared-types/teleport.js';
import { encodeLockOn, lockFailedText } from '../../../src/shared-types/teleportLock.js';
import { hopDistance } from '../../../src/server/livingworld/population.js';
import { getSector } from '../../../src/core/galaxy/galaxy.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { getSectorRooms } from '../../../src/server/rooms/sectorRooms.js';
import { getTeleportBroker } from '../../../src/server/teleport/TeleportBroker.js';
import { prebuiltPoses } from '../../../src/server/rooms/prebuiltPoses.js';
import { padPoint } from '../../../src/server/rooms/teleportTestLayout.js';
import { plateCentreWorldInto } from '../../../src/core/hex/plates.js';

const A = 'sol-prime';
const B = 'vega-reach';
const OWNER = 'face0000-0000-4000-8000-000000000012';
const SCALE = 0.05;
/** The far sector's load time (game ms, scaled like the phases). */
const SLOW_LOAD_MS = 20_000 * SCALE;

const plate = (i: number): { x: number; y: number } => plateCentreWorldInto(i, 0, { x: 0, y: 0 });
const LAYOUT = [{ kind: 'capital', ...plate(0) }, { kind: 'connector', ...plate(-1) }, { kind: 'teleporter_large', ...plate(-2), rot: 0 }];
const PAD_POSE = prebuiltPoses(LAYOUT).find((p) => p.kind === 'teleporter_large')!;
const onPad = (ly: number): { x: number; y: number } => padPoint({ x: PAD_POSE.x, y: PAD_POSE.y, rot: PAD_POSE.rot ?? 0 }, 0, ly);

describe('SectorRoom integration — locking on to a slow far sector (teleporter roles R5)', () => {
  let harness: LivingWorldTestHarness;
  afterEach(async () => {
    if (harness) await harness.cleanup();
  });

  async function setUp(delayMs: number | null) {
    harness = await bootLivingWorldTestServer({
      sectors: [A, B], botCount: 0, teleportCycleScale: SCALE,
      bases: [{ sector: A, structures: LAYOUT, owner: OWNER }, { sector: B, structures: LAYOUT, owner: OWNER }],
    });
    const roomA = harness.getRoom(A) as SectorRoom;
    const roomB = harness.getRoom(B) as SectorRoom;
    const ia = roomA._internals;
    const tpA = [...ia.structureRegistry.all()].find((r) => r.kind === 'teleporter_large')!;
    const tpB = [...roomB._internals.structureRegistry.all()].find((r) => r.kind === 'teleporter_large')!;
    const eid = ia.swarmRegistry.get(tpA.id)!.entityId;
    const client = await harness.connectActive(OWNER, A, { shipKind: 'fighter', spawnX: onPad(-50).x, spawnY: onPad(-50).y });
    const transits: Array<{ targetSectorKey?: string }> = [];
    client.onMessage('transit_ready', (m: { targetSectorKey?: string }) => transits.push(m));
    const notices: string[] = [];
    client.onMessage('notice', (m: { text: string }) => notices.push(m.text));
    client.send('teleport_pair_remote', { type: 'teleport_pair_remote', entityId: eid, sectorKey: B, uid: tpB.uid });
    await harness.waitUntil(() => tpA.tpPartner?.uid === tpB.uid, 3000, 'paired');
    const need = jumpCharge(hopDistance(A, B) * TELEPORT_HOP_DISTANCE_U);
    for (let i = 0; i < 600 && (tpA.tpCharge ?? 0) < need; i++) ia.pulseStructureGrid();
    expect(tpA.tpCharge).toBe(need);
    tpA.padHold = { goods: { alloy: 5 }, blueprints: [] };
    // B goes cold: its room leaves the list (the broker keeps its pad's record).
    getSectorRooms().remove(B, roomB);
    expect(getTeleportBroker().room(B)).toBeNull();
    // ...and asleep: when it loads, the lock must wake it.
    expect(roomB.setSectorAsleep(true)).toBe(true);
    const loaded = { transitsAtLoad: -1 };
    if (delayMs !== null) roomA.gameClock.after(delayMs, () => { loaded.transitsAtLoad = transits.length; getSectorRooms().add(B, roomB); });
    return { loaded, roomA, roomB, ia, tpA, tpB, eid, client, transits, notices, need };
  }

  /** Drive the teleporter tick until A's pad is idle again. */
  async function runCycle(ia: SectorRoom['_internals'], tpA: { tpPhase?: number }, each?: () => void): Promise<void> {
    for (let i = 0; i < 400 && (tpA.tpPhase ?? 0) !== TP_PHASE.IDLE; i++) {
      ia.tickStructureTurrets();
      each?.();
      await harness.advance(40);
    }
  }

  it('a slow far sector: the pad charges on ("Locking on"), both sectors stay awake, and the jump lands once it is up', { timeout: 40_000 }, async () => {
    const s = await setUp(SLOW_LOAD_MS);
    s.client.send('teleport_fire', { type: 'teleport_fire', entityId: s.eid });
    // One press arms (it used to only warm the far sector).
    await harness.waitUntil(() => (s.tpA.tpPhase ?? 0) === TP_PHASE.ARMED, 3000, 'armed');
    // Past the normal charge, still charging: the row names the far sector.
    await harness.waitUntil(() => s.roomA.state.structures.get(String(s.eid))?.tpLockOn === encodeLockOn(B), 3000, 'locking on');
    expect(s.tpA.tpPhase).toBe(TP_PHASE.ARMED);
    expect(s.transits).toEqual([]);
    expect(getTeleportBroker().room(A)!.teleporters.holdsSectorAwake()).toBe(true);
    let farRefusedSleep = false;
    await runCycle(s.ia, s.tpA, () => {
      // Once B is up and its pad is in the cycle, B refuses to sleep.
      if ((s.tpB.tpPhase ?? 0) !== TP_PHASE.IDLE && s.roomB.setSectorAsleep(true) === false) farRefusedSleep = true;
    });
    expect(s.tpA.tpPhase ?? 0).toBe(TP_PHASE.IDLE);
    expect({ notices: s.notices, transitsAtLoad: s.loaded.transitsAtLoad }).toEqual({ notices: [], transitsAtLoad: 0 }); // nothing jumped before B was up
    expect(farRefusedSleep).toBe(true);
    expect(s.roomB.isSectorAsleep()).toBe(false);
    expect(s.tpA.tpLockOn).toBeUndefined();
    expect(s.roomA.state.structures.get(String(s.eid))?.tpLockOn ?? 0).toBe(0);
    // The jump landed in the (now live) far sector: the pilot goes to B, the goods too.
    await harness.waitUntil(() => s.transits.length > 0, 5000, 'transit_ready');
    expect(s.transits[0]!.targetSectorKey).toBe(B);
    expect(getTeleportBroker().room(B)).not.toBeNull();
    const capB = [...s.roomB._internals.structureRegistry.all()].find((r) => r.kind === 'capital')!;
    expect((s.tpB.padHold?.goods.alloy ?? 0) + (capB.hold?.goods.alloy ?? 0)).toBe(5);
    expect(s.tpA.tpCharge ?? 0).toBeLessThan(s.need);
    // Released: neither sector is held any more.
    expect(getTeleportBroker().room(A)!.teleporters.holdsSectorAwake()).toBe(false);
    expect(s.roomB.setSectorAsleep(true)).toBe(true);
  });

  it('a far sector that never loads: past the cap the jump cancels, nothing moves or is spent, and the pilot is told', { timeout: 40_000 }, async () => {
    const s = await setUp(null);
    s.client.send('teleport_fire', { type: 'teleport_fire', entityId: s.eid });
    await harness.waitUntil(() => (s.tpA.tpPhase ?? 0) === TP_PHASE.ARMED, 3000, 'armed');
    const armedAt = s.roomA.gameClock.now();
    await runCycle(s.ia, s.tpA);
    expect(s.tpA.tpPhase ?? 0).toBe(TP_PHASE.IDLE);
    expect(s.roomA.gameClock.now() - armedAt).toBeGreaterThanOrEqual(TP_GALAXY_LOCK_CAP_MS * SCALE - 200);
    const text = lockFailedText(getSector(B)!.name);
    await harness.waitUntil(() => s.notices.includes(text), 3000, 'notice');
    expect(s.transits).toEqual([]);
    expect(s.tpA.padHold?.goods.alloy).toBe(5);
    expect(s.tpA.tpCharge).toBe(s.need);
    expect(s.tpB.tpPhase ?? 0).toBe(TP_PHASE.IDLE);
    expect(getTeleportBroker().room(A)!.teleporters.holdsSectorAwake()).toBe(false);
    expect(getTeleportBroker().isJumpTarget(B)).toBe(false);
  });
});
