/**
 * Solid doors slice 10b: a shut door's leaves block gunfire on the server hit
 * path (the gate's `hitParts` gain one polygon per rig leaf, re-posed from the door
 * position by the GateController). Leaf geometry is read from the rig defs,
 * never copied, so these tests follow the def too.
 */
import { describe, expect, it } from 'vitest';
import { doorLeafCount, gateHitParts, writeDoorLeafParts } from './doorLeafBoxes.js';
import { GateController } from './GateController.js';
import { StructureRegistry, type StructureRecord } from './StructureRegistry.js';
import { wreckRayHit } from '../../core/destruction/wreckHits.js';
import { structureHitBound } from '../../core/structures/structureHitParts.js';
import type { Vec2 } from '../../core/swarm/asteroidShape.js';
import { AIRLOCK_DOORS_DEF, GATE_DOORS_DEF } from '../../core/articulation/rigs/fences.js';
import type { RigDef } from '../../core/articulation/rig.js';
import { DOOR_POS_MAX, DOOR_TRAVEL_TICKS, gateColliderParts } from '../../core/structures/gateGeometry.js';

const physicalLeaves = (def: RigDef): number => def.parts.filter((p) => p.kind === 'physical').length;
/** Slide travel of a def's first leaf (its joint max), read from the def. */
const travel = (def: RigDef): number => {
  const j = def.parts[0]!.joint;
  return j.type === 'slide' ? j.max : NaN;
};
/** Anchor y of a def's leaves for the clip named `clip`. */
const endY = (def: RigDef, clip: string): number => {
  const part = def.clips.find((c) => c.id === clip)!.tracks[0]!.part;
  return def.parts.find((p) => p.id === part)!.anchorY;
};

type Parts = ReadonlyArray<ReadonlyArray<Vec2>>;
/** A thin shot along +y at x = `x`, from far below a structure at the origin
 *  turned `angle` (the one turned-polygon path every weapon uses). */
function shotUp(kind: string, parts: Parts, x: number, angle = 0): number | null {
  return wreckRayHit(parts, structureHitBound(kind), x, -1000, 0, 1, 2000, 0, 0, angle);
}

describe('door-leaf hit parts', () => {
  it('a gate carries one leaf polygon per physical rig leaf (2), an airlock 4', () => {
    expect(doorLeafCount('shield_gate')).toBe(physicalLeaves(GATE_DOORS_DEF));
    expect(doorLeafCount('shield_airlock')).toBe(physicalLeaves(AIRLOCK_DOORS_DEF));
    expect(doorLeafCount('shield_pylon')).toBe(0);
    const fixed = gateColliderParts('shield_gate')!;
    expect(gateHitParts('shield_gate')!.length).toBe(fixed.length + physicalLeaves(GATE_DOORS_DEF));
  });

  it('a shut gate blocks a shot through its gap; a fully open one lets it through', () => {
    const boxes = gateHitParts('shield_gate')!; // spawned shut
    expect(shotUp('shield_gate', boxes, 0)).not.toBeNull();
    // Without the leaves the gap is open (the static boxes alone).
    expect(shotUp('shield_gate', gateColliderParts('shield_gate')!, 0)).toBeNull();
    writeDoorLeafParts('shield_gate', DOOR_POS_MAX, 0, boxes);
    expect(shotUp('shield_gate', boxes, 0)).toBeNull();
    expect(shotUp('shield_gate', boxes, travel(GATE_DOORS_DEF) * 0.5)).toBeNull();
  });

  it('a half-open gate blocks only the part its leaves still cover', () => {
    const boxes = gateHitParts('shield_gate')!;
    writeDoorLeafParts('shield_gate', DOOR_POS_MAX / 2, 0, boxes);
    const len = travel(GATE_DOORS_DEF);
    expect(shotUp('shield_gate', boxes, 0)).toBeNull(); // centre: uncovered
    expect(shotUp('shield_gate', boxes, len * 0.25)).toBeNull();
    expect(shotUp('shield_gate', boxes, len * 0.75)).not.toBeNull(); // still covered
    expect(shotUp('shield_gate', boxes, -len * 0.75)).not.toBeNull();
  });

  it('a rotated gate turns its leaves with it', () => {
    const parts = gateHitParts('shield_gate')!;
    const R = structureHitBound('shield_gate');
    // Turned a quarter the gap runs along world x: a shot along +x through the centre.
    expect(wreckRayHit(parts, R, -1000, 0, 1, 0, 2000, 0, 0, Math.PI / 2)).not.toBeNull();
    writeDoorLeafParts('shield_gate', DOOR_POS_MAX, 0, parts);
    expect(wreckRayHit(parts, R, -1000, 0, 1, 0, 2000, 0, 0, Math.PI / 2)).toBeNull();
  });

  it('an airlock: the shut end blocks, the open end passes', () => {
    const boxes = gateHitParts('shield_airlock')!;
    const yA = endY(AIRLOCK_DOORS_DEF, 'door-a');
    const yB = endY(AIRLOCK_DOORS_DEF, 'door-b');
    const near = Math.min(yA, yB);
    const far = Math.max(yA, yB);
    // Both shut: the shot stops at the near (lower) end.
    const both = shotUp('shield_airlock', boxes, 0)!;
    expect(both).toBeLessThan(1000 + near);
    // Open the near end only: the shot passes it and stops at the far end.
    const nearIsB = yB < yA;
    writeDoorLeafParts('shield_airlock', nearIsB ? 0 : DOOR_POS_MAX, nearIsB ? DOOR_POS_MAX : 0, boxes);
    const d = shotUp('shield_airlock', boxes, 0)!;
    expect(d).toBeGreaterThan(1000 + near);
    expect(d).toBeLessThan(1000 + far);
    // Both open: through.
    writeDoorLeafParts('shield_airlock', DOOR_POS_MAX, DOOR_POS_MAX, boxes);
    expect(shotUp('shield_airlock', boxes, 0)).toBeNull();
  });
});

describe('GateController re-poses the leaf parts', () => {
  it('a gate opening for its owner clears the gap; shut it blocks', () => {
    const registry = new StructureRegistry();
    const g: StructureRecord = {
      id: 'g', owner: 'p1', kind: 'shield_gate', subtypeIndex: 0, x: 0, y: 0, radius: 100,
      isConstructed: true, constructionProgress: 1, constructionCost: 1,
      isDeconstructing: false, minerals: 0, storedPower: 0, level: 1,
    };
    registry.add(g);
    const boxes = gateHitParts('shield_gate')!;
    let tick = 0;
    const ship = { y: -2000 };
    const gates = new GateController({
      registry,
      serverTick: () => tick,
      supplyFrac: () => 1,
      setActive: () => {},
      post: () => {},
      hitParts: (id) => (id === 'g' ? boxes : undefined),
      collectShips: (out) => {
        out.count = 1;
        out.playerIds[0] = 'p1'; out.xs[0] = 0; out.ys[0] = ship.y; out.radii[0] = 14;
      },
      relationOf: () => 'self',
    });
    gates.update(0);
    expect(shotUp('shield_gate', boxes, 0)).not.toBeNull();
    ship.y = -200; // approach: the door starts opening
    gates.update(100);
    tick = DOOR_TRAVEL_TICKS + 1;
    gates.update(200);
    expect(shotUp('shield_gate', boxes, 0)).toBeNull();
  });
});
