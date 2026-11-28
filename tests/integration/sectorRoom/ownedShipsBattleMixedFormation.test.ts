/**
 * Formations F3/F4 live film (battle-mixed): the pilot boxes its battleship
 * and the six fighters of its line, picks Line abreast and Moves 3.5 km off
 * the battleship's beam (it faces north, the Move goes west). Seen: the
 * battleship never left and the fighters crawled toward their slots at the
 * battleship's pace without settling.
 *
 * Causes: (1) the Move was shorter than the battleship's own arrival radius
 * (`wingmanArrive`, ~1.5 hull radii), so its travel counted as arrived on the
 * first tick, the temporary squad dissolved at once and the battleship
 * guarded where it sat; (2) the goal slots were laid in the group-centre
 * frame while the squad flies them in the leader's travel frame, so with the
 * battleship far behind its fighters each fighter had a long cross-over to a
 * turned line once the squad ended.
 *
 * Expected: the squad forms (the battleship leads), flies, and dissolves at
 * the goal with every fighter on its own goal slot. The fighters are on Hunt
 * (the scene's line), so after the Move they go back to searching: the check
 * is at the moment the squad dissolves.
 *
 * Boots the battle room's own scene script (the pilot's line + the enemy
 * line) at 4x game speed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { BATTLE_ROOMS } from '../../../src/server/rooms/testRooms/battleRooms.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { shipTuning } from '../../../src/shared-types/shipScale/tuning.js';

interface Pose { x: number; y: number; vx: number; vy: number; angle: number; angvel: number }

const SCALE = 4;
const OPTS = BATTLE_ROOMS['battle-mixed'];
const BX = OPTS.defaultSpawnX!;
const BY = OPTS.defaultSpawnY!;
/** The Move: 3.5 km west, inside the battleship's own `wingmanArrive`. */
const GOAL = { x: BX - 3500, y: BY };
/** Game seconds the group gets to form up and arrive. */
const ARRIVE_BY_S = 160;
/** The battleship ends this close to the goal. */
const BB_NEAR = 1500;
/** Each fighter is within this many of its own spacings of its slot. */
const FIGHTER_SLOT_SPACINGS = 2;
/** Real-time guard on the game loop (well under the test timeout). */
const WALL_MS = 45_000;

describe('SectorRoom integration — battle-mixed: battleship + fighters, Line abreast, short Move off the beam', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'battle-mixed', droneCount: 0, testMode: true, asteroidConfig: [], persistSector: false,
      timeScale: SCALE, sceneScript: OPTS.sceneScript,
    });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('the battleship leads, flies to the goal, and the squad ends with each fighter on its slot', async () => {
    const wallStart = Date.now();
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'battleship', spawnX: BX, spawnY: BY, instantLock: true });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const internals = room._internals;
    let bb = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) bb = s.shipInstanceId;
    // Command view: the battleship goes to its AI pilot.
    client.send('spectate', { type: 'spectate' });
    const r = room as unknown as { wingmen: { entityPoseInto: (id: string, out: Pose) => boolean } };
    const pose: Pose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
    const at = (id: string): Pose | null => (r.wingmen.entityPoseInto(id, pose) ? { ...pose } : null);
    const kindOf = (id: string): string => state.ships.get(id)?.kind ?? '?';
    // Wait for the scene's own line to be parked and attached.
    let fighters: string[] = [];
    for (let i = 0; i < 60 && (fighters.length < 6 || !internals.fleet.isAttached(bb)); i++) {
      await harness.advance(100);
      fighters = internals.fleet.statusFor(pid).map((s) => s.id).filter((id) => kindOf(id) === 'fighter');
    }
    expect(internals.fleet.isAttached(bb), 'the battleship is AI-flown in Command view').toBe(true);
    expect(fighters.length, 'the line has its six fighters').toBe(6);
    const ids = [bb, ...fighters];
    expect(Math.hypot(at(bb)!.x - GOAL.x, at(bb)!.y - GOAL.y), 'the Move is inside the battleship arrive radius')
      .toBeLessThan(shipTuning(getShipKind('battleship')).wingmanArrive);

    // The Formation hex's pick rides the Move (`fleet_order` `shape`).
    expect(internals.fleet.applyOrder(pid, ids, { kind: 'move', x: GOAL.x, y: GOAL.y, shape: 'lineAbreast' }).length).toBe(ids.length);
    // Each ship's goal slot (a follower's rides as its move order).
    const slot = new Map<string, { x: number; y: number }>();
    for (const row of internals.fleet.statusFor(pid)) {
      if (row.order !== null && row.order.kind === 'move') slot.set(row.id, { x: row.order.x, y: row.order.y });
    }
    for (const id of fighters) expect(slot.has(id), `fighter ${id} has a goal slot`).toBe(true);
    type Sq = { leaderId: string; formUp: { gapSpacings: number; issuedHold: boolean } | null } | null;
    const squad = (): Sq => internals.fleet.squadOf(bb) as unknown as Sq;

    const trace: string[] = [];
    const dump = (t: number): void => {
      const b = at(bb);
      const row = (id: string): string => {
        const p = at(id);
        const g = slot.get(id);
        if (!p || !g) return `${kindOf(id)[0]}(-)`;
        const act = internals.aiBrainOf(id)?.getActivity?.() ?? '-';
        return `${kindOf(id)[0]}(${p.x.toFixed(0)},${p.y.toFixed(0)} v${Math.hypot(p.vx, p.vy).toFixed(0)} off${Math.hypot(p.x - g.x, p.y - g.y).toFixed(0)} ${act})`;
      };
      const s = squad();
      trace.push(`${t.toFixed(1)}s b@${b ? `${b.x.toFixed(0)},${b.y.toFixed(0)}` : '-'} squad ${s ? `lead ${s.leaderId === bb ? 'bb' : s.leaderId} gap ${s.formUp?.gapSpacings.toFixed(2) ?? '-'} hold ${String(s.formUp?.issuedHold)}` : 'none'} | ${fighters.map(row).join(' ')}`);
    };

    // A moment in: the temporary squad still holds, the battleship leading
    // (failing first: its Move had already "arrived" and the squad was gone).
    await harness.advance(1000 / SCALE);
    dump(1);
    expect(squad()?.leaderId, `the battleship leads the temporary squad:\n${trace.join('\n')}`).toBe(bb);

    // Fly until the squad dissolves (the battleship's Move arrived), keeping
    // each ship's pose from the last step the squad still held.
    const stepMs = 500;
    const last = new Map<string, Pose>();
    let gameMs = 1000;
    for (; gameMs <= ARRIVE_BY_S * 1000 && squad() !== null; gameMs += stepMs) {
      for (const id of ids) { const p = at(id); if (p) last.set(id, p); }
      await harness.advance(stepMs / SCALE);
      if (gameMs % 4000 === 0) dump(gameMs / 1000);
      if (Date.now() - wallStart > WALL_MS) break; // real-time guard
    }
    dump(gameMs / 1000);
    const msg = trace.join('\n');
    expect(squad(), `the squad dissolved at the goal within ${ARRIVE_BY_S} game s:\n${msg}`).toBeNull();
    const b = last.get(bb)!;
    const bbOff = Math.hypot(b.x - GOAL.x, b.y - GOAL.y);
    expect(bbOff, `the battleship ends ${bbOff.toFixed(0)} u from the goal:\n${msg}`).toBeLessThan(BB_NEAR);
    const near = FIGHTER_SLOT_SPACINGS * shipTuning(getShipKind('fighter')).flockSeparation;
    for (const id of fighters) {
      const p = last.get(id)!;
      const g = slot.get(id)!;
      const off = Math.hypot(p.x - g.x, p.y - g.y);
      expect(off, `fighter ${id} is ${off.toFixed(0)} u from its goal slot as the squad ends:\n${msg}`).toBeLessThan(near);
    }
    await harness.disconnectClient(client);
  }, 60_000);
});
