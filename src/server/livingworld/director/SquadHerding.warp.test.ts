/**
 * Bigger sectors Z3 — a roaming hunter squad warps a long flock course as one
 * group (`aiWarpGroup`), and flies a short one, over a hand-rolled fake room.
 */
import { describe, expect, it } from 'vitest';
import { aiWarpLegMin } from '../aiWarpLegs.js';
import type { LivingWorldRoom } from '../LivingWorldRoom.js';
import type { HunterBotPool } from './HunterBotPool.js';
import type { SquadPool, SquadRecord } from './SquadPool.js';
import { SquadHerding } from './SquadHerding.js';

const SECTOR = 'test-sector'; // no solar pockets: the flock circles the origin

class HerdRoom {
  readonly poses = new Map<string, { x: number; y: number; angle: number }>();
  readonly warps: Array<{ id: string; x: number; y: number }> = [];
  readonly courses: Array<{ id: string; x: number; y: number }> = [];
  readonly phase = new Map<string, 0 | 1 | 2 | 3>();
  getBotPose(id: string) { return this.poses.get(id) ?? null; }
  setBotMoveTarget(): void {}
  setBotFlockLeaderCourse(id: string, x: number, y: number): void { this.courses.push({ id, x, y }); }
  setBotFlockFollow(): void {}
  warpBot(id: string, x: number, y: number): boolean { this.warps.push({ id, x, y }); this.phase.set(id, 1); return true; }
  botWarpPhase(id: string): 0 | 1 | 2 | 3 { return this.phase.get(id) ?? 0; }
}

function herding(room: HerdRoom, leaderAt: { x: number; y: number }) {
  const ids = ['b0', 'b1', 'b2'];
  ids.forEach((id, i) => room.poses.set(id, { x: leaderAt.x + i * 60, y: leaderAt.y, angle: 0 }));
  const squad: SquadRecord = { squadId: 'sq', kind: 'fighter', botIds: ids, state: 'idle', sectorKey: SECTOR, targetFactionId: null, warned: false };
  const pool = { get: (id: string) => (ids.includes(id) ? { botId: id, kind: 'fighter', state: 'active', sectorKey: SECTOR } : undefined) } as unknown as HunterBotPool;
  const squadPool = { all: () => [squad][Symbol.iterator](), get: (id: string) => (id === 'sq' ? squad : undefined) } as unknown as SquadPool;
  return new SquadHerding({
    rooms: new Map([[SECTOR, room as unknown as LivingWorldRoom]]),
    sectorKeys: [SECTOR], pool, squadPool, rng: () => 0.5,
    opts: { roamIntervalMs: 1_000_000 }, advanceMembersTowardGoal: () => {},
  });
}

describe('SquadHerding — long flock courses warp as a group (bigger sectors Z3)', () => {
  it('a squad far from its flock ring warps together, leader and followers in one tick', () => {
    const room = new HerdRoom();
    const h = herding(room, { x: 300_000, y: 0 }); // e.g. retreated from a wave far out
    h.flockStep();
    expect(room.warps.map((w) => w.id)).toEqual(['b0', 'b1', 'b2']);
    const [lead, f1] = room.warps;
    expect(f1!.x - lead!.x).toBeCloseTo(60, 6); // followers keep their place round the leader
    expect(room.courses.at(-1)).toMatchObject({ id: 'b0', x: lead!.x, y: lead!.y });
    // While the jump is under way the next tick sends no second warp.
    h.flockStep();
    expect(room.warps).toHaveLength(3);
  });

  it('a squad already on its flock ring flies its course (no warp)', () => {
    const room = new HerdRoom();
    const h = herding(room, { x: 1500, y: 0 });
    h.flockStep();
    const c = room.courses.at(-1)!;
    expect(Math.hypot(c.x - 1500, c.y)).toBeLessThan(aiWarpLegMin('fighter'));
    expect(room.warps).toHaveLength(0);
  });
});
