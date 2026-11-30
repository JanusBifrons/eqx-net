/**
 * Formations F3/F4 live film (battle-mixed): the pilot boxes its battleship
 * and the six fighters of its line, picks Line abreast and Moves 3.5 km off
 * the battleship's bow quarter or beam (it faces north; its fighters ride
 * ahead to the east). Seen, take 1: the battleship never left and the
 * fighters crawled toward their slots at the battleship's pace. Take 2
 * (after the first fixes): at +54 s the battleship had turned ~45° and not
 * set off, three fighters were parked on its hull and three sat still
 * 2.5 km off.
 *
 * Causes, take 1: (1) the Move was shorter than the battleship's own arrival
 * radius (`wingmanArrive`, ~1.5 hull radii), so its travel counted as arrived
 * on the first tick and the temporary squad dissolved at once; (2) the goal
 * slots were laid in the group-centre frame while the squad flies them in the
 * leader's travel frame. Take 2: (3) a follower flew straight at its slot,
 * so a slot on the far side of the battleship meant flying into its hull and
 * sticking there (only a fighter-sized separation pushed back), and the
 * leader held for those stuck fighters (the three 2.5 km off were on their
 * slots, waiting); (4) the leader held while still turning at 1.2°/s, though
 * holding never shortens the turn; (5) once it crept along its turn (~28 u/s,
 * the nav turn speed) it was right at the speed where the slot frame swaps
 * from the travel heading to its velocity, so the slots swung ~45° to and
 * fro and the hold flickered on and off.
 *
 * Expected: the squad forms (the battleship leads), the battleship sets off
 * at once (it turns and creeps round its turn), no fighter ever gets inside
 * its hull, and the squad dissolves at the goal with every fighter on its own
 * goal slot. The fighters are on Hunt (the scene's line), so after the Move
 * they go back to searching: the check is at the moment the squad dissolves.
 *
 * Owner decision 3 (mixed groups): the capitals take the shape and the
 * fighters SCREEN them on an escort ring (`escortRing`). With the one
 * battleship, the fighters end ringed round it, fore and aft of it along the
 * Move, not strung out on its beam (failing first: every fighter level with
 * the battleship, along ~0).
 *
 * Boots the battle room's own scene script (the pilot's line + the enemy
 * line, its hostile marks left out) at 4x game speed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { BATTLE_ROOMS } from '../../../src/server/rooms/testRooms/battleRooms.js';
import { getShipKind } from '../../../src/shared-types/shipKinds.js';
import { shipTuning } from '../../../src/shared-types/shipScale/tuning.js';
import { shipHullOutline, shipShapeScale } from '../../../src/core/geometry/shipHullOutline.js';
import { escortRing } from '../../../src/server/livingworld/FlagshipDirector.js';

interface Pose { x: number; y: number; vx: number; vy: number; angle: number; angvel: number }

const SCALE = 4;
const OPTS = BATTLE_ROOMS['battle-mixed'];
const BX = OPTS.defaultSpawnX!;
const BY = OPTS.defaultSpawnY!;
/** The room's own scene minus its hostile marks: a Move and formation test,
 *  not a fight. The enemy line stays on the field but never turns on the
 *  pilot (the aggro mark reaches a parked pilot in Command view, so with it
 *  the squad would break off to fight before it reached its slots). */
const PEACEFUL_SCENE = OPTS.sceneScript!
  .filter((s) => s.action !== 'aggro')
  .map((s) => (s.action === 'spawn' ? { ...s, hostile: false } : s));
/** The Move is 3.5 km: inside the battleship's own `wingmanArrive`. */
const MOVE_U = 3500;
/** Game seconds the group gets to form up and arrive. */
const ARRIVE_BY_S = 160;
/** The battleship ends this close to the goal. */
const BB_NEAR = 1500;
/** Each fighter is within this many of its own spacings of its goal slot's
 *  place beside the battleship (the squad ends when the battleship is inside
 *  its arrival radius, so the whole line may be that short of the goal). */
const FIGHTER_SLOT_SPACINGS = 2;
/** Game seconds by which the battleship has visibly set off ... */
const SET_OFF_BY_S = 15;
/** ... at least this far along its path. A 1.2°/s hull with the goal off
 *  its beam creeps round its turn (it may fly no faster than keeps the goal
 *  inside its turning circle, ~37 u/s at 3.5 km): ~170 u by 15 s, from a
 *  standing start. Failing first: 0 (it held, turning in place, to ~30 s). */
const SET_OFF_U = 120;
/** Real-time guard on the game loop (well under the test timeout). */
const WALL_MS = 50_000;

const BB_KIND = getShipKind('battleship');
const OUTLINE = shipHullOutline(BB_KIND);
const OUTLINE_SCALE = shipShapeScale(BB_KIND);
const FIGHTER_R = getShipKind('fighter').radius;
/** The fighters' escort ring round the battleship (owner decision 3). */
const RING = escortRing('battleship', 'fighter');

/** Is (x, y) inside the battleship at `bp`, its outline grown by a fighter radius? */
function insideHull(bp: Pose, x: number, y: number): boolean {
  const dx = x - bp.x, dy = y - bp.y, c = Math.cos(bp.angle), sn = Math.sin(bp.angle);
  const lx = dx * c + dy * sn, ly = -dx * sn + dy * c; // world -> hull frame
  if (Math.hypot(lx, ly) > BB_KIND.radius + FIGHTER_R) return false;
  let inside = false;
  for (let i = 0, j = OUTLINE.length - 1; i < OUTLINE.length; j = i++) {
    const xi = OUTLINE[i]![0] * OUTLINE_SCALE, yi = OUTLINE[i]![1] * OUTLINE_SCALE;
    const xj = OUTLINE[j]![0] * OUTLINE_SCALE, yj = OUTLINE[j]![1] * OUTLINE_SCALE;
    if ((yi > ly) !== (yj > ly) && lx < ((xj - xi) * (ly - yi)) / (yj - yi) + xi) inside = !inside;
    const ex = xj - xi, ey = yj - yi;
    const t = Math.max(0, Math.min(1, ((lx - xi) * ex + (ly - yi) * ey) / (ex * ex + ey * ey)));
    if (Math.hypot(lx - xi - t * ex, ly - yi - t * ey) < FIGHTER_R) return true;
  }
  return inside;
}

describe('SectorRoom integration — battle-mixed: battleship + fighters, Line abreast, short Move', () => {
  let harness: SectorTestHarness;

  beforeEach(async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'battle-mixed', droneCount: 0, testMode: true, asteroidConfig: [], persistSector: false,
      timeScale: SCALE, sceneScript: PEACEFUL_SCENE,
    });
  }, 15_000);

  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  // West: off the beam. North-west: the film's goal (the far-side slots lie
  // through the battleship from where its fighters ride).
  it.each([
    ['west, off the beam', -1, 0],
    ['north-west, the film', -Math.SQRT1_2, Math.SQRT1_2],
  ])('%s: the battleship sets off at once, no fighter in its hull, the squad ends with each on its slot', async (_name, gx, gy) => {
    const GOAL = { x: BX + gx * MOVE_U, y: BY + gy * MOVE_U };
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
      .toBeLessThan(shipTuning(BB_KIND).wingmanArrive);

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
        if (!p || !g || !b) return `${kindOf(id)[0]}(-)`;
        const act = internals.aiBrainOf(id)?.getActivity?.() ?? '-';
        return `${kindOf(id)[0]}(rel ${(p.x - b.x).toFixed(0)},${(p.y - b.y).toFixed(0)} v${Math.hypot(p.vx, p.vy).toFixed(0)} off${Math.hypot(p.x - g.x, p.y - g.y).toFixed(0)} ${act})`;
      };
      const s = squad();
      const bAct = internals.aiBrainOf(bb)?.getActivity?.() ?? '-';
      const bLine = b ? `${b.x.toFixed(0)},${b.y.toFixed(0)} a${(b.angle * 180 / Math.PI).toFixed(0)} v${Math.hypot(b.vx, b.vy).toFixed(0)} ${bAct}` : '-';
      const sqLine = s ? `lead ${s.leaderId === bb ? 'bb' : s.leaderId} gap ${s.formUp?.gapSpacings.toFixed(2) ?? '-'} hold ${String(s.formUp?.issuedHold)}` : 'none';
      trace.push(`${t.toFixed(1)}s b@${bLine} squad ${sqLine} | ${fighters.map(row).join(' ')}`);
    };

    // A moment in: the temporary squad still holds, the battleship leading
    // (failing first: its Move had already "arrived" and the squad was gone).
    await harness.advance(1000 / SCALE);
    dump(1);
    expect(squad()?.leaderId, `the battleship leads the temporary squad:\n${trace.join('\n')}`).toBe(bb);

    // Fly until the squad dissolves (the battleship's Move arrived), keeping
    // each ship's pose from the last step the squad still held. On the way:
    // the battleship sets off within SET_OFF_BY_S, and no fighter is ever
    // inside its hull outline.
    const stepMs = 500;
    const last = new Map<string, Pose>();
    let inHull = '';
    let setOff = NaN;
    let gameMs = 1000;
    for (; gameMs <= ARRIVE_BY_S * 1000 && squad() !== null; gameMs += stepMs) {
      for (const id of ids) { const p = at(id); if (p) last.set(id, p); }
      const bp = last.get(bb)!;
      for (const id of fighters) {
        const p = last.get(id);
        if (inHull === '' && p && insideHull(bp, p.x, p.y)) {
          inHull = `${id} at ${(gameMs / 1000).toFixed(1)} s, rel ${(p.x - bp.x).toFixed(0)},${(p.y - bp.y).toFixed(0)}`;
        }
      }
      if (gameMs === SET_OFF_BY_S * 1000) setOff = Math.hypot(bp.x - BX, bp.y - BY);
      await harness.advance(stepMs / SCALE);
      if (gameMs % 2000 === 0) dump(gameMs / 1000);
      if (Date.now() - wallStart > WALL_MS) break; // real-time guard
    }
    dump(gameMs / 1000);
    const msg = trace.join('\n');
    expect(setOff, `the battleship has travelled ${setOff.toFixed(0)} u by ${SET_OFF_BY_S} s:\n${msg}`).toBeGreaterThan(SET_OFF_U);
    expect(inHull, `a fighter inside the battleship hull:\n${msg}`).toBe('');
    expect(squad(), `the squad dissolved at the goal within ${ARRIVE_BY_S} game s:\n${msg}`).toBeNull();
    const b = last.get(bb)!;
    const bbOff = Math.hypot(b.x - GOAL.x, b.y - GOAL.y);
    expect(bbOff, `the battleship ends ${bbOff.toFixed(0)} u from the goal:\n${msg}`).toBeLessThan(BB_NEAR);
    const near = FIGHTER_SLOT_SPACINGS * shipTuning(getShipKind('fighter')).flockSeparation;
    const sx = b.x - GOAL.x, sy = b.y - GOAL.y; // the line's shortfall
    for (const id of fighters) {
      const p = last.get(id)!;
      const g = slot.get(id)!;
      const off = Math.hypot(p.x - g.x - sx, p.y - g.y - sy);
      expect(off, `fighter ${id} is ${off.toFixed(0)} u from its goal slot's place beside the battleship as the squad ends:\n${msg}`).toBeLessThan(near);
    }
    // Ringed round the battleship: each about its escort ring out, and the
    // ring reaches both ahead of it and behind it along the Move.
    let fore = -Infinity, aft = Infinity;
    for (const id of fighters) {
      const p = last.get(id)!;
      const d = Math.hypot(p.x - b.x, p.y - b.y);
      expect(Math.abs(d - RING), `fighter ${id} is ${d.toFixed(0)} u from the battleship, its escort ring ${RING.toFixed(0)}:\n${msg}`).toBeLessThan(near);
      const along = (p.x - b.x) * gx + (p.y - b.y) * gy;
      fore = Math.max(fore, along); aft = Math.min(aft, along);
    }
    expect(fore, `a fighter screens ahead of the battleship (${fore.toFixed(0)} u along the Move):\n${msg}`).toBeGreaterThan(0.6 * RING);
    expect(aft, `a fighter screens behind the battleship (${aft.toFixed(0)} u along the Move):\n${msg}`).toBeLessThan(-0.6 * RING);
    await harness.disconnectClient(client);
  }, 70_000);
});
