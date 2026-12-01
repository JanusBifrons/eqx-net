import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CAPITAL, STRUCTURE_KINDS_LIST, getStructureKind } from '../../shared-types/structureKinds.js';
import { structureBApron, structureBCranes, structureFootprintHalf } from '../../shared-types/structureKinds/outline.js';
import { buildRig, liftProgress, rigPartIndex, JOINT_LIFT, type Rig } from './rig.js';
import { createRigPose, evaluateRig, rigDeployed, type PlayingClip } from './evaluate.js';
import { twoBoneIkSolve } from './ikAdapter.js';
import {
  DOCK_BAY_CX, DOCK_BAY_CY, DOCK_BAY_HALF_H, DOCK_BAY_HALF_W, DOCK_CRANE_BOOM, DOCK_CRANE_JIB, DOCK_CRANE_REACH_TICKS,
  DOCK_BAY_INSET, DOCK_DEPOSIT_RANGE, DOCK_STILL_SPEED, DOCK_UNLOAD_HOLD_LOAD_TICKS, DOCK_UNLOAD_HOLD_MIN_TICKS, DOOR_TURRET_LEAF_TRAVEL, DOOR_TURRET_LIFT, DOOR_TURRET_MOUNT, FREIGHT_DOCK_HALF_H, FREIGHT_DOCK_HALF_W,
  CRANE_BAYS, FREIGHT_DOCK_BAY, FREIGHT_TERMINAL_BAYS, RIG_DEFS, SANDBOX_DOOR_TURRET_DEF, craneArmNearest, craneArmOfClip, craneBayFor, craneBayWorldCentre, dockUnloadHoldTicks, inCraneBay, inDockBay, isStillForDock, onCraneBayArea, onStructureCraneBay, rigById, rigForStructureKind,
} from './rigCatalogue.js';

/** Freight dock D1: points this close to the centre arm's pivot are on the
 *  solid island (half height 100) under the tower, where no ship can park,
 *  and the two-bone IK has no unique answer at the pivot itself. */
const ISLAND_CLEAR = 100;
const play = (clipId: string, startTick: number, target?: { x: number; y: number }): PlayingClip =>
  target ? { clipId, startTick, target } : { clipId, startTick };

describe('rig catalogue (structure-restyle 2b+)', () => {
  it('every catalogue rig builds, is cached, and every part but an art-drawn aiming, spinning or light part has an outline', () => {
    for (const def of RIG_DEFS) {
      expect(() => buildRig(def)).not.toThrow();
      const rig = rigById(def.id)!;
      expect(rig.id).toBe(def.id);
      expect(rigById(def.id)).toBe(rig);
      for (const p of rig.parts) if (p.aim !== true && p.spin === undefined && p.light !== true) expect(p.outline?.length ?? 0).toBeGreaterThanOrEqual(6);
    }
    expect(rigById('nope')).toBeNull();
  });

  it('freight_dock: the crane is sized from the option-B parts footprint; the catalogue box stays the core art box', () => {
    const dock = STRUCTURE_KINDS_LIST.find((k) => k.id === 'freight_dock')!;
    const half = structureFootprintHalf('freight_dock');
    expect([FREIGHT_DOCK_HALF_W, FREIGHT_DOCK_HALF_H]).toEqual([half.hw, half.hh]);
    // The island is today's 1000 × 400 dock at half size (the outline box the parts scale).
    expect(dock.footprint.w).toBe(1000);
    expect(dock.radius).toBeGreaterThanOrEqual(Math.hypot(FREIGHT_DOCK_HALF_W, FREIGHT_DOCK_HALF_H));
  });

  it('authored clip values sit within joint limits and clips never leave them', () => {
    for (const def of RIG_DEFS) {
      const rig = rigById(def.id)!;
      const pose = createRigPose(rig);
      for (const clip of rig.clips) {
        for (const tr of clip.tracks) {
          for (let k = 0; k < tr.values.length; k++) {
            expect(tr.values[k]!).toBeGreaterThanOrEqual(rig.min[tr.part]!);
            expect(tr.values[k]!).toBeLessThanOrEqual(rig.max[tr.part]!);
          }
        }
        for (let tick = 0; tick <= clip.endTick + 10; tick += 2.5) {
          evaluateRig(rig, play(clip.id, 0, { x: 40, y: -10 }), tick, pose, twoBoneIkSolve);
          for (let i = 0; i < rig.partCount; i++) {
            expect(pose.value[i]!).toBeGreaterThanOrEqual(rig.min[i]!);
            expect(pose.value[i]!).toBeLessThanOrEqual(rig.max[i]!);
          }
        }
      }
    }
  });

  it('maps kinds by id: freight_dock and turret; null for unrelated kinds', () => {
    expect(rigForStructureKind('freight_dock')!.id).toBe('dock-crane');
    expect(rigForStructureKind('turret')!.id).toBe('sandbox-door-turret');
    for (const id of ['solar_array', 'missile_turret', 'cargo_bay', 'constructor', 'toString', '']) {
      expect(rigForStructureKind(id)).toBeNull();
    }
    const known = new Set(STRUCTURE_KINDS_LIST.map((k) => k.id as string));
    expect(known.has('freight_dock') && known.has('turret')).toBe(true);
  });
});

describe('dock-crane (freight dock D1: the apron, one centre arm)', () => {
  const rig = rigForStructureKind('freight_dock')!;
  const pose = createRigPose(rig);
  const bay = FREIGHT_DOCK_BAY;
  const arms = bay.arms;
  const R = bay.apronInradius / (Math.sqrt(3) / 2);
  const reachTo = (suffix: string, x: number, y: number): { reached: boolean; err: number } => {
    evaluateRig(rig, play(`arm${suffix}-reach`, 0, { x, y }), DOCK_CRANE_REACH_TICKS, pose, twoBoneIkSolve);
    const c = rigPartIndex(rig, `clamp${suffix}`);
    return { reached: pose.ikReached, err: Math.hypot(pose.x[c]! - x, pose.y[c]! - y) };
  };

  it('one arm on the island centre, every part over-layer, no lip', () => {
    expect(arms.map((a) => [a.pivotX, a.pivotY])).toEqual(structureBCranes('freight_dock').map((p) => [p.x, p.y]));
    expect(arms.map((a) => [a.pivotX, a.pivotY])).toEqual([[0, 0]]);
    expect(arms.map((a) => a.suffix)).toEqual(['']);
    for (const id of ['plinth', 'boom', 'jib', 'clamp']) expect(rig.parts[rigPartIndex(rig, id)]!.layer).toBe('over');
    expect(rigPartIndex(rig, 'lip')).toBe(-1);
    expect(rigPartIndex(rig, 'boom-b'), 'no second arm').toBe(-1);
    // The plinth faces the park point (+y); the elbow swings that way too.
    expect(arms[0]!.facing).toBeCloseTo(Math.PI / 2, 12);
    expect([arms[0]!.swingX, arms[0]!.swingY]).toEqual([0, 1]);
  });

  it('each arm reaches the park point, both flat sides and every apron vertex', () => {
    const pts: Array<readonly [number, number]> = [[DOCK_BAY_CX, DOCK_BAY_CY], [0, -DOCK_BAY_CY], [bay.apronInradius - 1, 0], [-(bay.apronInradius - 1), 0],
      ...structureBApron('freight_dock')!.map((p) => [p.x * 0.999, p.y * 0.999] as const)];
    for (const a of arms) for (const [x, y] of pts) {
      const r = reachTo(a.suffix, x, y);
      expect(r.reached, `arm${a.suffix} (${x}, ${y})`).toBe(true);
      expect(r.err).toBeLessThan(1e-6);
    }
  });

  it('either arm reaches the far apron corner with margin', () => {
    for (const a of arms) {
      let far = 0;
      for (const p of structureBApron('freight_dock')!) far = Math.max(far, Math.hypot(p.x - a.pivotX, p.y - a.pivotY));
      expect(DOCK_CRANE_BOOM + DOCK_CRANE_JIB - far).toBeGreaterThan(5);
    }
  });

  it('property: every point of the apron off the island is reached by the arm', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -bay.apronInradius, max: bay.apronInradius, noNaN: true }),
        fc.double({ min: -R, max: R, noNaN: true }),
        (x, y) => {
          // Under the tower (on the solid island) no ship can park.
          if (!onCraneBayArea(bay, x, y, 0) || Math.hypot(x, y) < ISLAND_CLEAR) return true;
          return arms.every((a) => { const r = reachTo(a.suffix, x, y); return r.reached && r.err < 1e-6; });
        },
      ),
      { numRuns: 300 },
    );
  });

  it('the apron holds three trader-haulers side by side (nose-in, 80 wide, 136 long)', () => {
    expect(2 * (bay.apronInradius - DOCK_BAY_INSET)).toBeGreaterThanOrEqual(3 * 80 + 4 * 60);
    expect(DOCK_BAY_HALF_W).toBe(bay.apronInradius);
    expect(DOCK_BAY_HALF_H).toBeCloseTo(R, 9);
  });

  it('the deposit circle covers the whole apron', () => {
    for (const p of structureBApron('freight_dock')!) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(DOCK_DEPOSIT_RANGE);
    expect(DOCK_DEPOSIT_RANGE).toBe(650);
  });

  it('reports not-reached well outside the apron', () => {
    for (const a of arms) {
      for (const [x, y] of [[1300, 0], [-1300, 0], [0, 1100], [0, -1100], [1000, 800], [-1000, 800]] as const) {
        expect(reachTo(a.suffix, x, y).reached, `arm${a.suffix} (${x}, ${y})`).toBe(false);
      }
    }
  });

  it('rest is stowed over the island, every vertex inside the parts footprint', () => {
    evaluateRig(rig, null, 0, pose);
    for (const a of arms) {
      for (const id of ['plinth', 'boom', 'jib', 'clamp']) {
        const i = rigPartIndex(rig, id + a.suffix);
        const o = rig.parts[i]!.outline!;
        const c = Math.cos(pose.angle[i]!), sn = Math.sin(pose.angle[i]!);
        for (let k = 0; k < o.length; k += 2) {
          const vx = pose.x[i]! + o[k]! * c - o[k + 1]! * sn;
          const vy = pose.y[i]! + o[k]! * sn + o[k + 1]! * c;
          expect(Math.abs(vx), `${id}${a.suffix} x`).toBeLessThanOrEqual(FREIGHT_DOCK_HALF_W);
          expect(Math.abs(vy), `${id}${a.suffix} y`).toBeLessThanOrEqual(FREIGHT_DOCK_HALF_H);
        }
      }
      const boom = rigPartIndex(rig, `boom${a.suffix}`);
      expect(pose.x[boom]).toBeCloseTo(a.pivotX, 9);
      expect(pose.y[boom]).toBeCloseTo(a.pivotY, 9);
      // The boom lies along the island's long axis, tilted to the park side.
      expect(Math.cos(pose.angle[boom]!)).toBeGreaterThan(0.95);
      expect(Math.sin(pose.angle[boom]!)).toBeGreaterThan(0);
    }
  });

  it('arm-hold sits on the target; arm-retract returns to rest (both arms)', () => {
    const target = { x: 120, y: DOCK_BAY_CY };
    for (const a of arms) {
      const clamp = rigPartIndex(rig, `clamp${a.suffix}`);
      evaluateRig(rig, play(a.holdClip, 0, target), 5, pose, twoBoneIkSolve);
      expect(Math.hypot(pose.x[clamp]! - target.x, pose.y[clamp]! - target.y)).toBeLessThan(1e-6);
      evaluateRig(rig, play(a.retractClip, 0, target), 0, pose, twoBoneIkSolve);
      expect(Math.hypot(pose.x[clamp]! - target.x, pose.y[clamp]! - target.y)).toBeLessThan(1e-6);
      evaluateRig(rig, play(a.retractClip, 0, target), DOCK_CRANE_REACH_TICKS, pose, twoBoneIkSolve);
      for (let i = 0; i < rig.partCount; i++) expect(pose.value[i]).toBe(rig.rest[i]);
    }
  });

  it('the one arm serves every ship; its clips name it', () => {
    expect(craneArmOfClip(bay, 'arm-hold')).toBe(arms[0]);
    expect(craneArmOfClip(bay, 'arm-reach')).toBe(arms[0]);
    expect(craneArmOfClip(bay, 'arm-b-hold'), 'no second arm').toBeNull();
    expect(craneArmOfClip(bay, 'nope')).toBeNull();
    for (const [x, y] of [[200, 300], [-200, -300], [0, 460]] as const) expect(craneArmNearest(bay, x, y)).toBe(arms[0]);
  });
});

describe('sandbox-door-turret', () => {
  const rig: Rig = rigForStructureKind('turret')!;
  const pose = createRigPose(rig);
  const P = (id: string): number => rigPartIndex(rig, id);

  it('all parts are plane-layer physical; the mount rides the turret lift', () => {
    for (const p of rig.parts) {
      expect(p.layer).toBe('plane');
      expect(p.kind).toBe('physical');
    }
    expect(P(DOOR_TURRET_MOUNT.partId)).toBeGreaterThanOrEqual(0);
    const turret = STRUCTURE_KINDS_LIST.find((k) => k.id === 'turret')!;
    expect(turret.mounts?.some((m) => m.id === DOOR_TURRET_MOUNT.mountId)).toBe(true);
  });

  /** Host-frame box of part `id` in the current pose, its outline scaled by `k` about the part origin. */
  const boxOf = (id: string, k = 1): { x0: number; x1: number; y0: number; y1: number } => {
    const i = P(id), o = rig.parts[i]!.outline!;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let j = 0; j < o.length; j += 2) {
      // Parts here have angle 0: host = pose origin + outline.
      const x = pose.x[i]! + o[j]! * k, y = pose.y[i]! + o[j + 1]! * k;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { x0, x1, y0, y1 };
  };
  /** The drawn riser grows up to ~1.14x (client `liftScaleUp`); check with margin. */
  const RISEN = 1.15;

  it('the turret is a lift part over the socket (0, 0): no in-plane motion through deploy and retract', () => {
    const t = P('turret-lift');
    expect(rig.jointType[t]).toBe(JOINT_LIFT);
    for (const clip of ['turret-deploy', 'turret-retract']) {
      for (let tick = 0; tick <= 70; tick += 5) {
        evaluateRig(rig, play(clip, 0), tick, pose);
        expect(pose.x[t]).toBe(0);
        expect(pose.y[t]).toBe(0);
        expect(pose.angle[t]).toBe(0);
      }
    }
    evaluateRig(rig, play('turret-deploy', 0), 100, pose);
    expect(liftProgress(rig, t, pose.value[t]!)).toBe(1);
    expect(pose.value[t]).toBe(DOOR_TURRET_LIFT);
    evaluateRig(rig, play('turret-retract', 0), 100, pose);
    expect(liftProgress(rig, t, pose.value[t]!)).toBe(0);
  });

  it('closed, the leaves meet at the centre and cover the riser (even fully risen in size)', () => {
    evaluateRig(rig, play('door-close', 0), 100, pose);
    const l = boxOf('door-left'), r = boxOf('door-right'), riser = boxOf('turret-lift', RISEN);
    expect(l.x1).toBeCloseTo(0, 9);
    expect(r.x0).toBeCloseTo(0, 9);
    expect(l.x0).toBeLessThanOrEqual(riser.x0);
    expect(r.x1).toBeGreaterThanOrEqual(riser.x1);
    for (const leaf of [l, r]) {
      expect(leaf.y0).toBeLessThanOrEqual(riser.y0);
      expect(leaf.y1).toBeGreaterThanOrEqual(riser.y1);
    }
  });

  it('open, both leaves are clear of the fully risen riser and still on the 140 x 140 roof', () => {
    for (const [clip, tick] of [['door-open', 100], ['turret-deploy', 100], ['turret-retract', 45]] as const) {
      evaluateRig(rig, play(clip, 0), tick, pose);
      const riser = boxOf('turret-lift', RISEN);
      expect(boxOf('door-left').x1).toBeLessThan(riser.x0);
      expect(boxOf('door-right').x0).toBeGreaterThan(riser.x1);
      expect(boxOf('door-left').x0).toBeGreaterThan(-70);
      expect(boxOf('door-right').x1).toBeLessThan(70);
    }
  });

  it('the turret only rises once the hatch is (nearly) clear of it', () => {
    const t = P('turret-lift');
    for (let tick = 0; tick <= 60; tick++) {
      evaluateRig(rig, play('turret-deploy', 0), tick, pose);
      if (liftProgress(rig, t, pose.value[t]!) > 0) {
        expect(boxOf('door-left').x1).toBeLessThan(boxOf('turret-lift', 0.9).x0);
      }
    }
  });

  it('door-open slides the leaves apart; turret-deploy opens and raises; turret-retract closes over it', () => {
    evaluateRig(rig, play('door-open', 0), 100, pose);
    expect(pose.x[P('door-left')]!).toBeLessThan(-40);
    expect(pose.x[P('door-right')]!).toBeGreaterThan(40);
    evaluateRig(rig, play('door-close', 0), 100, pose);
    expect(pose.x[P('door-left')]).toBeCloseTo(-12, 9);

    evaluateRig(rig, play('turret-deploy', 0), 100, pose);
    expect(pose.value[P('turret-lift')]).toBeCloseTo(DOOR_TURRET_LIFT, 9);
    expect(pose.x[P('door-right')]!).toBeGreaterThan(40);

    evaluateRig(rig, play('turret-retract', 0), 45, pose);
    expect(pose.value[P('turret-lift')]).toBeCloseTo(0, 9);
    expect(pose.x[P('door-right')]!).toBeGreaterThan(40); // still open as it sinks
    evaluateRig(rig, play('turret-retract', 0), 100, pose);
    expect(pose.x[P('door-right')]).toBeCloseTo(12, 9);
  });
});

describe('dock bay service rule (structure-restyle 3a; S8b: the apron)', () => {
  const r = FREIGHT_DOCK_BAY.apronInradius - DOCK_BAY_INSET;
  const e = 1e-6;

  it('the bay is the option-B apron: a pointy-top hex of inradius 520, the park point on it', () => {
    expect(FREIGHT_DOCK_BAY.apronInradius).toBeCloseTo(520, 9);
    expect([DOCK_BAY_CX, DOCK_BAY_CY]).toEqual([0, 460]);
    expect(inDockBay(DOCK_BAY_CX, DOCK_BAY_CY)).toBe(true);
  });

  it('the inset edges are in; the outer inset band is out', () => {
    const top = r / (Math.sqrt(3) / 2);
    for (const [x, y] of [[r, 0], [-r, 0], [0, top - e], [0, -top + e]] as const) {
      expect(inDockBay(x, y), `(${x}, ${y})`).toBe(true);
    }
    for (const [x, y] of [[r + e, 0], [-r - e, 0], [0, top + e], [0, -top - e]] as const) {
      expect(inDockBay(x, y), `(${x}, ${y})`).toBe(false);
    }
    // The raw apron edge is inside the inset band: a centre there is not parked.
    expect(inDockBay(FREIGHT_DOCK_BAY.apronInradius, 0)).toBe(false);
  });

  it('points outside the apron are out', () => {
    for (const [x, y] of [[0, -700], [0, 700], [-600, 0], [600, 0], [450, 400], [2000, 2000]] as const) {
      expect(inDockBay(x, y), `(${x}, ${y})`).toBe(false);
    }
  });

  it('a hauler-sized hull (80 wide) parked with its centre in the bay is mostly on the apron', () => {
    expect(DOCK_BAY_INSET).toBeGreaterThanOrEqual(40);
    expect(2 * r).toBeGreaterThan(3 * 80);
  });

  it('stillness: strictly below DOCK_STILL_SPEED in any direction', () => {
    expect(isStillForDock(0, 0)).toBe(true);
    expect(isStillForDock(DOCK_STILL_SPEED - e, 0)).toBe(true);
    expect(isStillForDock(0, -(DOCK_STILL_SPEED - e))).toBe(true);
    expect(isStillForDock(DOCK_STILL_SPEED, 0)).toBe(false);
    const d = DOCK_STILL_SPEED / Math.SQRT2;
    expect(isStillForDock(d * 0.99, d * 0.99)).toBe(true);
    expect(isStillForDock(d * 1.01, -d * 1.01)).toBe(false);
    // A slow pass across the pad (50 u/s, 10 s to cross) is not still.
    expect(isStillForDock(50, 0)).toBe(false);
  });

  it('hold time: 3 s empty, 10 s full, linear between, clamped', () => {
    expect(DOCK_UNLOAD_HOLD_MIN_TICKS).toBe(180);
    expect(DOCK_UNLOAD_HOLD_MIN_TICKS + DOCK_UNLOAD_HOLD_LOAD_TICKS).toBe(600);
    expect(dockUnloadHoldTicks(0, 100)).toBe(180);
    expect(dockUnloadHoldTicks(100, 100)).toBe(600);
    expect(dockUnloadHoldTicks(50, 100)).toBe(390);
    expect(dockUnloadHoldTicks(1, 3)).toBe(320);
    expect(dockUnloadHoldTicks(500, 100)).toBe(600);
    expect(dockUnloadHoldTicks(-5, 100)).toBe(180);
    expect(dockUnloadHoldTicks(10, 0)).toBe(180);
    expect(dockUnloadHoldTicks(10, -1)).toBe(180);
    expect(dockUnloadHoldTicks(NaN, 100)).toBe(180);
    expect(dockUnloadHoldTicks(10, Infinity)).toBe(180);
    expect(dockUnloadHoldTicks(Infinity, 100)).toBe(600);
  });

  it('hold time is monotonic in load and always a whole tick in [180, 600]', () => {
    fc.assert(fc.property(fc.double({ min: -1e6, max: 1e6, noNaN: true }), fc.double({ min: 1e-3, max: 1e6, noNaN: true }), (load, cap) => {
      const t = dockUnloadHoldTicks(load, cap);
      expect(Number.isInteger(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(180);
      expect(t).toBeLessThanOrEqual(600);
      expect(dockUnloadHoldTicks(load + cap / 10, cap)).toBeGreaterThanOrEqual(t);
    }));
  });
});

describe('rigDeployed + idle pose (structure-restyle 2h)', () => {
  const rig: Rig = rigForStructureKind('turret')!;
  const pose = createRigPose(rig);
  const P = (id: string): number => rigPartIndex(rig, id);

  it('no clip record: the turret idles deployed (hatch open, gun fully up)', () => {
    evaluateRig(rig, null, 0, pose);
    expect(liftProgress(rig, P('turret-lift'), pose.value[P('turret-lift')]!)).toBe(1);
    expect(pose.value[P('door-left')]).toBeCloseTo(DOOR_TURRET_LEAF_TRAVEL, 9);
    expect(pose.value[P('door-right')]).toBeCloseTo(DOOR_TURRET_LEAF_TRAVEL, 9);
    expect(rigDeployed(rig, null, 0, pose)).toBe(true);
    expect(rigDeployed(rig, null, 123_456, pose)).toBe(true);
  });

  it('stowed, rising or sinking holds; only fully raised is deployed', () => {
    expect(rigDeployed(rig, play('turret-retract', 0), 1000, pose)).toBe(false); // packed away
    expect(rigDeployed(rig, play('turret-retract', 0), 20, pose)).toBe(false); // sinking
    expect(rigDeployed(rig, play('door-open', 0), 1000, pose)).toBe(false); // hatch open over a sunk gun
    expect(rigDeployed(rig, play('door-close', 0), 1000, pose)).toBe(false);
    expect(rigDeployed(rig, play('turret-deploy', 0), 59, pose)).toBe(false); // rising
    expect(rigDeployed(rig, play('turret-deploy', 0), 60, pose)).toBe(true);
    expect(rigDeployed(rig, play('turret-deploy', 0), 1000, pose)).toBe(true);
    // A clip scheduled but not started: rest (sunk).
    expect(rigDeployed(rig, play('turret-deploy', 500), 100, pose)).toBe(false);
  });

  it('a rig with no lift joint is always deployed', () => {
    const crane = rigForStructureKind('freight_dock')!;
    const cp = createRigPose(crane);
    expect(rigDeployed(crane, null, 0, cp)).toBe(true);
    expect(rigDeployed(crane, play('arm-retract', 0), 5, cp)).toBe(true);
  });

  it('a rig without idleClip rests with no clip; a bad idleClip fails the build', () => {
    const { idleClip: _omit, ...plain } = SANDBOX_DOOR_TURRET_DEF;
    const r = buildRig(plain);
    expect(r.idleClip).toBe(-1);
    const p = createRigPose(r);
    expect(rigDeployed(r, null, 0, p)).toBe(false);
    expect(() => buildRig({ ...SANDBOX_DOOR_TURRET_DEF, idleClip: 'nope' })).toThrow(/unknown idle clip/);
    const dock = RIG_DEFS.find((d) => d.id === 'dock-crane')!;
    const targeted = dock.clips.find((c) => c.ik !== undefined)!;
    expect(() => buildRig({ ...dock, idleClip: targeted.id })).toThrow(/targeted/);
  });
});
describe('crane bays per kind (structure-restyle 3i)', () => {
  it('only the freight docks carry crane bays and their crane rigs (structure-shapes S9: not the Capital)', () => {
    expect(craneBayFor('freight_dock')).toBe(FREIGHT_DOCK_BAY);
    expect(CRANE_BAYS).toEqual([FREIGHT_DOCK_BAY, ...FREIGHT_TERMINAL_BAYS]);
    expect(FREIGHT_TERMINAL_BAYS).toHaveLength(6);
    for (const id of ['capital', 'cargo_bay', 'turret', 'toString', '']) expect(craneBayFor(id)).toBeNull();
    expect(rigForStructureKind('capital'), 'the Capital has no crane rig').toBeNull();
    for (const bay of CRANE_BAYS) {
      expect(rigForStructureKind(bay.kindId)!.id).toBe(bay.rigId);
      const clips = rigById(bay.rigId)!.clips.map((c) => c.id);
      for (const a of bay.arms) expect(clips).toEqual(expect.arrayContaining([a.reachClip, a.holdClip, a.retractClip]));
    }
    expect(rigById(FREIGHT_DOCK_BAY.rigId)!.clips.map((c) => c.id)).toEqual(['arm-reach', 'arm-hold', 'arm-retract']);
    // Freight dock D6: the terminal's crane is six arms, three clips each.
    expect(rigById('terminal-crane')!.clips).toHaveLength(18);
  });

  it('each bay IS an option-B apron of its kind (no keepClear pad), the pivots on the crane bases', () => {
    const seen = new Map<string, number>();
    for (const bay of CRANE_BAYS) {
      const k = getStructureKind(bay.kindId as 'freight_dock');
      expect(k.keepClear).toBeUndefined();
      // Freight dock D6: a kind's i-th bay is its i-th apron (the terminal's six).
      const i = seen.get(bay.kindId) ?? 0;
      seen.set(bay.kindId, i + 1);
      expect(bay.apronInradius).toBeCloseTo(Math.abs(structureBApron(bay.kindId, i)![1]!.x - bay.ox), 9);
      const half = structureFootprintHalf(bay.kindId);
      expect([bay.halfW, bay.halfH]).toEqual([half.hw, half.hh]);
      for (const a of bay.arms) {
        expect(Math.abs(a.pivotX)).toBeLessThan(bay.halfW);
        expect(Math.abs(a.pivotY)).toBeLessThan(bay.halfH);
      }
    }
    // The Capital has no pad (structure-shapes S9: hover drop).
    expect(CAPITAL.keepClear).toBeUndefined();
  });

  it('inDockBay is the dock bay rule: inCraneBay on its apron', () => {
    for (const [x, y] of [[0, 460], [0, 0], [400, 700], [0, 410], [210, 330], [470, 0], [490, 0]] as const) {
      expect(inDockBay(x, y)).toBe(inCraneBay(FREIGHT_DOCK_BAY, x, y));
    }
    const b = FREIGHT_DOCK_BAY;
    expect(inCraneBay(b, b.cx, b.cy)).toBe(true);
    expect(inCraneBay(b, b.apronInradius - DOCK_BAY_INSET, 0)).toBe(true);
    expect(inCraneBay(b, b.apronInradius - DOCK_BAY_INSET + 1e-6, 0)).toBe(false);
    expect(inCraneBay(b, 0, -700), 'past the far side').toBe(false);
  });

  it('onStructureCraneBay: the bay rule on a placed, rotated host in world space', () => {
    const b = FREIGHT_DOCK_BAY;
    expect(onStructureCraneBay('freight_dock', 100, 50, 0, 100, 50 + b.cy)).toBe(true);
    expect(onStructureCraneBay('freight_dock', 100, 50, 0, 100, 50 + 700)).toBe(false);
    // rot 90 turns the host's +y to world -x (host frame y-up, rot counter-clockwise).
    expect(onStructureCraneBay('freight_dock', 0, 0, 90, -b.cy, 0)).toBe(true);
    // The host's flat sides (x = ±520) lie across world y at rot 90.
    expect(onStructureCraneBay('freight_dock', 0, 0, 90, 0, 600)).toBe(false);
    expect(onStructureCraneBay('freight_dock', 0, 0, 0, 600, 0)).toBe(false);
    expect(onStructureCraneBay('cargo_bay', 0, 0, 0, 0, b.cy), 'no bay, never on it').toBe(false);
    expect(onStructureCraneBay('capital', 0, 0, 0, 0, 410), 'the Capital has no bay (S9)').toBe(false);
  });
});

describe('craneBayWorldCentre (structure-restyle 3h)', () => {
  it('maps the bay centre through the host pose: rot 0, 90 and 180', () => {
    const near = (p: { x: number; y: number }, x: number, y: number): void => {
      expect(p.x).toBeCloseTo(x, 6);
      expect(p.y).toBeCloseTo(y, 6);
    };
    near(craneBayWorldCentre(FREIGHT_DOCK_BAY, 0, 0, 0), DOCK_BAY_CX, DOCK_BAY_CY);
    near(craneBayWorldCentre(FREIGHT_DOCK_BAY, 100, -50, 0), 100 + DOCK_BAY_CX, -50 + DOCK_BAY_CY);
    // 90° CCW: host +y points to world -x.
    near(craneBayWorldCentre(FREIGHT_DOCK_BAY, 0, 0, 90), -DOCK_BAY_CY, DOCK_BAY_CX);
    near(craneBayWorldCentre(FREIGHT_DOCK_BAY, 10, 20, 180), 10 - DOCK_BAY_CX, 20 - DOCK_BAY_CY);
  });

  it('is the inverse of the host-frame bay test: the centre is always on the bay', () => {
    fc.assert(fc.property(
      fc.integer({ min: -5000, max: 5000 }), fc.integer({ min: -5000, max: 5000 }), fc.integer({ min: 0, max: 359 }),
      (x, y, rot) => {
        for (const bay of CRANE_BAYS) {
          const w = craneBayWorldCentre(bay, x, y, rot);
          const a = (rot * Math.PI) / 180;
          const dx = w.x - x, dy = w.y - y;
          if (!inCraneBay(bay, dx * Math.cos(a) + dy * Math.sin(a), -dx * Math.sin(a) + dy * Math.cos(a))) return false;
        }
        return true;
      },
    ));
  });
});
