/**
 * Unit lock for `pickEntityAt` (structures follow-up Item B1, invariant #13).
 *
 * The pick is the entry point for click-to-inspect: tap a world point, get the
 * nearest selectable entity (or null). These cases assert the load-bearing
 * rules from the handoff:
 *   - tap inside a drone → that drone (`swarm-<id>`)
 *   - tap on the OWN active ship → null (excluded via the localPlayerId key)
 *   - empty space → null
 *   - overlapping candidates → the NEAREST centre wins
 *   - asteroids (kind 0) ARE selectable (WS-9/R2.23)
 *   - structures (kind 2) ARE selectable
 *   - lingering hulls ARE selectable (WS-9/R2.23, by shipInstanceId)
 */
import { describe, it, expect } from 'vitest';
import type {
  RenderMirror,
  ShipRenderState,
  SwarmRenderState,
} from '@core/contracts/IRenderer';
import { FINGER_SLOP_PX, fingerSlopWorld, pickEntityAt, TAP_SLOP } from './pickEntity.js';
import { getStructureKind, structureFootprintHalf } from '@shared-types/structureKinds';
import { STRUCTURE_B_SHAPES_LIVE } from '../../shared-types/structureKinds/outline.js';

function ship(x: number, y: number, kind = 'fighter'): ShipRenderState {
  return { x, y, angle: 0, vx: 0, vy: 0, kind };
}

function swarm(x: number, y: number, kind: number, radius = 30): SwarmRenderState {
  // Only the fields pickEntityAt reads are populated; the rest are filler.
  return {
    x, y, vx: 0, vy: 0, angle: 0, angvel: 0,
    prevX: x, prevY: y, prevAngle: 0, prevArrivalMs: 0, latestArrivalMs: 0,
    poseRing: [], ringHead: 0, radius, kind, sleeping: false, lastUpdateTick: 0,
  } as SwarmRenderState;
}

function lingering(x: number, y: number, ownerPlayerId: string, kind = 'fighter'): ShipRenderState & { ownerPlayerId: string } {
  return { x, y, angle: 0, vx: 0, vy: 0, kind, ownerPlayerId, isActive: false };
}

function mirror(over: Partial<RenderMirror>): RenderMirror {
  return {
    ships: new Map(),
    swarm: new Map(),
    localPlayerId: null,
    ...over,
  } as RenderMirror;
}

describe('pickEntityAt', () => {
  it('tap inside a drone selects that drone', () => {
    const m = mirror({ swarm: new Map([[42, swarm(100, 100, 1, 30)]]) });
    const hit = pickEntityAt(105, 95, m);
    expect(hit).toEqual({ id: 'swarm-42', kind: 'drone' });
  });

  it('tap on the OWN active ship returns null (own ship excluded)', () => {
    const m = mirror({
      ships: new Map([['me', ship(0, 0)]]),
      localPlayerId: 'me',
    });
    // Dead-centre on the own ship — still not selectable.
    const hit = pickEntityAt(0, 0, m);
    expect(hit).toBeNull();
  });

  it('tap on a REMOTE ship selects it (only the own ship is excluded)', () => {
    const m = mirror({
      ships: new Map([
        ['me', ship(0, 0)],
        ['them', ship(500, 0)],
      ]),
      localPlayerId: 'me',
    });
    const hit = pickEntityAt(503, 2, m);
    expect(hit).toEqual({ id: 'them', kind: 'ship' });
  });

  it('empty space returns null', () => {
    const m = mirror({ swarm: new Map([[1, swarm(0, 0, 1, 20)]]) });
    const hit = pickEntityAt(10_000, 10_000, m);
    expect(hit).toBeNull();
  });

  it('overlapping candidates return the nearest centre', () => {
    // Two drones whose hit-discs both contain the tap; the closer centre wins.
    const m = mirror({
      swarm: new Map([
        [1, swarm(100, 100, 1, 60)], // centre 0 units from tap below
        [2, swarm(140, 100, 1, 60)], // centre 40 units from tap
      ]),
    });
    const hit = pickEntityAt(100, 100, m);
    expect(hit).toEqual({ id: 'swarm-1', kind: 'drone' });
  });

  it('asteroids (kind 0) ARE selectable (WS-9/R2.23)', () => {
    const m = mirror({ swarm: new Map([[7, swarm(0, 0, 0, 50)]]) });
    const hit = pickEntityAt(0, 0, m);
    expect(hit).toEqual({ id: 'swarm-7', kind: 'asteroid' });
  });

  it('a cargo pod is selectable as a pod; plain scrap is not (cargo pods 15)', () => {
    const pod = { ...swarm(0, 0, 3, 20), shipKind: 'cargo-pod' } as SwarmRenderState;
    const scrap = { ...swarm(200, 0, 3, 20), shipKind: 'fighter' } as SwarmRenderState;
    const m = mirror({ swarm: new Map([[5, pod], [6, scrap]]) });
    expect(pickEntityAt(0, 0, m)).toEqual({ id: 'swarm-5', kind: 'pod' });
    expect(pickEntityAt(200, 0, m)).toBeNull();
  });

  describe('salvage picks (Command only: scrap and wreck pieces)', () => {
    const pod = { ...swarm(0, 0, 3, 20), shipKind: 'cargo-pod' } as SwarmRenderState;
    const scrap = { ...swarm(200, 0, 3, 20), shipKind: 'fighter' } as SwarmRenderState;
    const wreck = { ...swarm(400, 0, 4, 60), shipKind: 'cruiser' } as SwarmRenderState;
    const rock = swarm(800, 0, 0, 50);
    const m = mirror({ swarm: new Map([[5, pod], [6, scrap], [7, wreck], [8, rock]]) });

    it('with salvage on, a scrap piece (kind 3) picks as salvage', () => {
      expect(pickEntityAt(200, 0, m, TAP_SLOP, true)).toEqual({ id: 'swarm-6', kind: 'salvage' });
    });

    it('with salvage on, a wreck piece (kind 4) picks as salvage, using its own radius', () => {
      expect(pickEntityAt(400, 0, m, TAP_SLOP, true)).toEqual({ id: 'swarm-7', kind: 'salvage' });
      // Inside radius + slop (60 + 24) hits; just outside misses.
      expect(pickEntityAt(400 + 83, 0, m, TAP_SLOP, true)).toEqual({ id: 'swarm-7', kind: 'salvage' });
      expect(pickEntityAt(400 + 85, 0, m, TAP_SLOP, true)).toBeNull();
    });

    it('pods and rocks are unchanged with salvage on', () => {
      expect(pickEntityAt(0, 0, m, TAP_SLOP, true)).toEqual({ id: 'swarm-5', kind: 'pod' });
      expect(pickEntityAt(800, 0, m, TAP_SLOP, true)).toEqual({ id: 'swarm-8', kind: 'asteroid' });
    });

    it('Fly (salvage off, the default) still skips scrap and wreck pieces', () => {
      expect(pickEntityAt(200, 0, m)).toBeNull();
      expect(pickEntityAt(400, 0, m)).toBeNull();
      expect(pickEntityAt(0, 0, m)).toEqual({ id: 'swarm-5', kind: 'pod' });
    });
  });

  it('lingering hulls ARE selectable by shipInstanceId (WS-9/R2.23)', () => {
    const m = mirror({
      ships: new Map([['linger-xyz', lingering(300, 300, 'owner-1')]]),
    });
    const hit = pickEntityAt(302, 298, m);
    expect(hit).toEqual({ id: 'linger-xyz', kind: 'lingering' });
  });

  it('a closer drone beats a lingering hull across buckets', () => {
    const m = mirror({
      swarm: new Map([[1, swarm(10, 0, 1, 40)]]), // drone centre 10 from origin
      ships: new Map([['linger-far', lingering(100, 0, 'owner-2')]]), // 100 away
    });
    const hit = pickEntityAt(0, 0, m);
    expect(hit).toEqual({ id: 'swarm-1', kind: 'drone' });
  });

  it('structures (kind 2) ARE selectable', () => {
    const m = mirror({ swarm: new Map([[9, swarm(0, 0, 2, 50)]]) });
    const hit = pickEntityAt(0, 0, m);
    expect(hit).toEqual({ id: 'swarm-9', kind: 'structure' });
  });

  it('a structure closer than a drone wins across buckets', () => {
    const m = mirror({
      ships: new Map(),
      swarm: new Map([
        [1, swarm(100, 0, 1, 40)], // drone, centre 100 from tap origin
        [2, swarm(10, 0, 2, 40)], // structure, centre 10 from tap origin
      ]),
    });
    const hit = pickEntityAt(0, 0, m);
    expect(hit).toEqual({ id: 'swarm-2', kind: 'structure' });
  });
});

describe('pickEntityAt — touch slop (fingerSlopWorld)', () => {
  it('converts the finger slop to world units at the zoom, never below TAP_SLOP', () => {
    expect(fingerSlopWorld(0.1)).toBeCloseTo(FINGER_SLOP_PX / 0.1);
    expect(fingerSlopWorld(1)).toBe(TAP_SLOP);
    expect(fingerSlopWorld(4)).toBe(TAP_SLOP);
    expect(fingerSlopWorld(0)).toBe(TAP_SLOP);
  });

  it('zoomed out, a structure 100 units off is missed with TAP_SLOP and hit with the finger slop', () => {
    const fp = getStructureKind('turret').footprint;
    const mirror = {
      localPlayerId: 'me', ships: new Map(),
      swarm: new Map([[5, { kind: 2, shipKind: 'turret', radius: 20, x: 0, y: 0, angle: 0 }]]),
    } as unknown as RenderMirror;
    const x = fp.w / 2 + 100;
    expect(pickEntityAt(x, 0, mirror)).toBeNull();
    expect(pickEntityAt(x, 0, mirror, fingerSlopWorld(0.1))).toEqual({ id: 'swarm-5', kind: 'structure' });
  });
});

// Structure shapes C1: a live B-shape kind's pick box is its parts box
// (`structureFootprintHalf`); a non-live kind keeps its catalogue box.
describe('pickEntityAt — structure pick box reads the shared footprint', () => {
  const at = (kind: string, angle = 0) => ({
    localPlayerId: 'me', ships: new Map(),
    swarm: new Map([[4, { kind: 2, shipKind: kind, radius: 20, x: 0, y: 0, angle }]]),
  } as unknown as RenderMirror);
  const HIT = { id: 'swarm-4', kind: 'structure' };

  it('a live kind is hit just inside its parts box and missed just past it, both quarter turns', () => {
    for (const kind of STRUCTURE_B_SHAPES_LIVE) {
      const fp = structureFootprintHalf(kind);
      expect(pickEntityAt(fp.hw - 1, 0, at(kind), 0), kind).toEqual(HIT);
      expect(pickEntityAt(0, fp.hh - 1, at(kind), 0), kind).toEqual(HIT);
      expect(pickEntityAt(fp.hw + 1, 0, at(kind), 0), kind).toBeNull();
      expect(pickEntityAt(0, fp.hh + 1, at(kind), 0), kind).toBeNull();
      expect(pickEntityAt(fp.hh - 1, 0, at(kind, Math.PI / 2), 0), kind).toEqual(HIT);
      expect(pickEntityAt(fp.hh + 1, 0, at(kind, Math.PI / 2), 0), kind).toBeNull();
    }
  });

  it('a non-live kind keeps its catalogue footprint box', () => {
    expect(STRUCTURE_B_SHAPES_LIVE.has('shield_pylon')).toBe(false);
    const { w, h } = getStructureKind('shield_pylon').footprint;
    expect(pickEntityAt(w / 2 - 1, 0, at('shield_pylon'), 0)).toEqual(HIT);
    expect(pickEntityAt(w / 2 + 1, 0, at('shield_pylon'), 0)).toBeNull();
    expect(pickEntityAt(0, h / 2 + 1, at('shield_pylon'), 0)).toBeNull();
  });
});
