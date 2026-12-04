/**
 * Bigger sectors Z3 — AI pilots warp their long legs (`aiWarpLegs.ts`): the
 * threshold, the leg move, the group warp and the leg budgets.
 */
import { describe, expect, it } from 'vitest';
import { WARP_MIN_DISTANCE } from '../../core/galaxy/warpTarget.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { sectorSites } from '../../core/galaxy/sectorSites.js';
import { engagementProfile } from '../../core/ai/pilot/engagementProfile.js';
import { roleSensorRange } from '../../shared-types/sensors/sensorRanges.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import {
  AI_WARP_FLY_BUDGET_CAP, AI_WARP_LEG_RADAR_MUL, aiLegBudgetMs, aiWarpDetour, aiWarpFieldBlock, aiWarpFieldShort, aiLegTravelMs, aiLegWarps, aiTravelTo, aiWarpGroup, aiWarpLegMin,
  type AiGroupLegRoom,
} from './aiWarpLegs.js';

/** A room that records warps and move targets; `refuse` makes warpBot fail. */
class LegRoom implements AiGroupLegRoom {
  readonly warps: Array<{ id: string; x: number; y: number }> = [];
  readonly moves: Array<{ id: string; x: number; y: number }> = [];
  readonly phase = new Map<string, 0 | 1 | 2 | 3>();
  readonly poses = new Map<string, { x: number; y: number; angle: number }>();
  refuse = false;
  setBotMoveTarget(id: string, x: number, y: number): void { this.moves.push({ id, x, y }); }
  warpBot(id: string, x: number, y: number): boolean {
    if (this.refuse) return false;
    this.warps.push({ id, x, y });
    this.phase.set(id, 1);
    return true;
  }
  botWarpPhase(id: string): 0 | 1 | 2 | 3 { return this.phase.get(id) ?? 0; }
  getBotPose(id: string) { return this.poses.get(id) ?? null; }
}

const HAULER = 'trader-hauler';

describe('aiWarpLegMin (bigger sectors Z3)', () => {
  it('is twice the ship\'s radar range, never under the warp\'s own minimum', () => {
    for (const id of [HAULER, 'fighter']) {
      const k = getShipKind(id);
      const radar = roleSensorRange(k.aiRole, engagementProfile(k).fireRange);
      expect(aiWarpLegMin(id)).toBe(Math.max(WARP_MIN_DISTANCE, AI_WARP_LEG_RADAR_MUL * radar));
      expect(aiWarpLegMin(id)).toBeGreaterThanOrEqual(WARP_MIN_DISTANCE);
    }
  });
});

describe('aiTravelTo', () => {
  it('a long leg warps toward the destination and points the move target at it', () => {
    const r = new LegRoom();
    const far = aiWarpLegMin(HAULER) * 3;
    expect(aiTravelTo(r, 'h', HAULER, 0, 0, far, 0)).toBe('warp');
    expect(r.warps).toEqual([{ id: 'h', x: far, y: 0 }]);
    expect(r.moves).toEqual([{ id: 'h', x: far, y: 0 }]);
  });

  it('a short leg is flown (no warp)', () => {
    const r = new LegRoom();
    const near = aiWarpLegMin(HAULER) * 0.5;
    expect(aiTravelTo(r, 'h', HAULER, 0, 0, near, 0)).toBe('fly');
    expect(r.warps).toHaveLength(0);
    expect(r.moves).toEqual([{ id: 'h', x: near, y: 0 }]);
  });

  it('a warp under way is left alone (no second warp, no new order)', () => {
    const r = new LegRoom();
    r.phase.set('h', 2);
    expect(aiTravelTo(r, 'h', HAULER, 0, 0, 1e6, 0)).toBe('warping');
    expect(r.warps).toHaveLength(0);
    expect(r.moves).toHaveLength(0);
  });

  it('a refused warp (blocked too close / unreachable) flies instead', () => {
    const r = new LegRoom();
    r.refuse = true;
    expect(aiTravelTo(r, 'h', HAULER, 0, 0, 1e6, 0)).toBe('fly');
    expect(r.moves).toHaveLength(1);
  });

  it('a room without the warp flies every leg', () => {
    const moves: number[] = [];
    expect(aiTravelTo({ setBotMoveTarget: (_i, x) => { moves.push(x); } }, 'h', HAULER, 0, 0, 1e6, 0)).toBe('fly');
    expect(moves).toEqual([1e6]);
  });
});

/** A real sector whose rock field blocks a long warp between two of its own
 *  sites by more than the fly budget, where a third site clears both lines. */
function blockedLeg() {
  for (const s of GALAXY_SECTORS) {
    const sites = sectorSites(s.key);
    for (const a of sites) for (const b of sites) {
      if (a === b || aiWarpFieldShort(s.key, 'gunship', a.x, a.y, b.x, b.y) !== 0) continue;
      const out = { x: 0, y: 0 };
      if (!aiWarpDetour(s.key, 'gunship', a.x, a.y, b.x, b.y, out)) continue;
      if (aiWarpFieldBlock(s.key, 'gunship', a.x, a.y, b.x, b.y) > AI_WARP_FLY_BUDGET_CAP && (out.x !== b.x || out.y !== b.y)) return { key: s.key, a, b, via: out };
    }
  }
  return null;
}

describe('aiWarpDetour (F6 R8: a leg the rock field blocks goes round by an open site)', () => {
  const leg = blockedLeg();

  it('finds a sector where a warp line is field-blocked and a site clears both lines', () => {
    expect(leg, 'a solar sector with a field between two of its sites').not.toBeNull();
  });

  it('the long leg warps to the site first, then on to the destination; the move target stays the destination', () => {
    const { key, a, b, via } = leg!;
    const r = new LegRoom();
    expect(aiTravelTo(r, 'g', 'gunship', a.x, a.y, b.x, b.y, key)).toBe('warp');
    expect(r.warps).toEqual([{ id: 'g', x: via.x, y: via.y }]);
    expect(r.moves).toEqual([{ id: 'g', x: b.x, y: b.y }]);
    r.phase.set('g', 0);
    expect(aiTravelTo(r, 'g', 'gunship', via.x, via.y, b.x, b.y, key)).toBe('warp');
    expect(r.warps.at(-1), 'from the site the line is clear: straight on').toEqual({ id: 'g', x: b.x, y: b.y });
  });

  it('without its sector the leg warps straight at the destination, as before', () => {
    const { a, b } = leg!;
    const r = new LegRoom();
    aiTravelTo(r, 'g', 'gunship', a.x, a.y, b.x, b.y);
    expect(r.warps).toEqual([{ id: 'g', x: b.x, y: b.y }]);
  });
});

describe('aiWarpGroup', () => {
  it('a long leg warps the whole group together, each member keeping its place round the leader', () => {
    const r = new LegRoom();
    r.poses.set('a', { x: 0, y: 0, angle: 0 });
    r.poses.set('b', { x: 100, y: 0, angle: 0 });
    r.poses.set('c', { x: 0, y: -80, angle: 0 });
    expect(aiWarpGroup(r, ['a', 'b', 'c'], 'fighter', 0, 0, 200_000, 50_000)).toBe(true);
    expect(r.warps).toEqual([
      { id: 'a', x: 200_000, y: 50_000 },
      { id: 'b', x: 200_100, y: 50_000 },
      { id: 'c', x: 200_000, y: 49_920 },
    ]);
  });

  it('a short leg warps nobody; a refused leader warp sends nobody', () => {
    const r = new LegRoom();
    r.poses.set('b', { x: 100, y: 0, angle: 0 });
    expect(aiWarpGroup(r, ['a', 'b'], 'fighter', 0, 0, aiWarpLegMin('fighter') * 0.5, 0)).toBe(false);
    r.refuse = true;
    expect(aiWarpGroup(r, ['a', 'b'], 'fighter', 0, 0, 1e6, 0)).toBe(false);
    expect(r.warps).toHaveLength(0);
  });
});

describe('leg budgets', () => {
  it('a short leg keeps its flying budget', () => {
    const d = aiWarpLegMin(HAULER) * 0.9;
    expect(aiLegBudgetMs(HAULER, d, 200)).toBeCloseTo((d / 200) * 1000, 6);
  });

  it('a long leg is budgeted as a warp: sane today (170 km) and at 10× (1,700 km)', () => {
    const today = aiLegBudgetMs(HAULER, 170_000, 200);
    const tenX = aiLegBudgetMs(HAULER, 1_700_000, 200);
    expect(today).toBeLessThan((170_000 / 200) * 1000); // under the old 14 min
    expect(tenX).toBeLessThan(10 * 60_000); // not the old 2.4 h
    expect(tenX).toBeGreaterThan(today); // the run itself still counts
    expect(today).toBeGreaterThan(60_000); // room for a detour round a field
  });

  it('a sleeping sector paces a long leg at warp time, a short one at top speed', () => {
    const v = getShipKind(HAULER).maxSpeed;
    const short = aiWarpLegMin(HAULER) * 0.5;
    expect(aiLegTravelMs(HAULER, short)).toBeCloseTo((short / v) * 1000, 6);
    expect(aiLegTravelMs(HAULER, 1_700_000)).toBeLessThan(120_000);
    expect(aiLegWarps(HAULER, 1_700_000)).toBe(true);
  });
});
