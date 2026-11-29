/**
 * Deck only s6 — the defence and coastal showcase bases are fenced deck bases
 * with their guns on bastions. Each room's spawn must be open floor inside the
 * fence, and each parked target clear of the base (hull and all) and inside
 * its gun's reach, else the shot films a pilot in a wall or a silent gun.
 */
import { describe, it, expect } from 'vitest';
import {
  COASTAL_AA_DRONES, COASTAL_AA_POSES, COASTAL_AA_SPAWN, COASTAL_DRONES, COASTAL_DUEL_DRONES, COASTAL_DUEL_POSES,
  COASTAL_DUEL_SPAWN, COASTAL_LINE, COASTAL_POSES, COASTAL_SPAWN, DEFENCE_DRONES, DEFENCE_POSES, DEFENCE_SPAWN,
  insideFenceR, laidPose, layoutGap,
} from './showcaseDefenceLayouts.js';
import type { PrebuiltPose } from './prebuiltPoses.js';
import { getStructureKind, type StructureKindId } from '../../shared-types/structureKinds.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

type Room = [string, readonly PrebuiltPose[], { x: number; y: number }, ReadonlyArray<{ kind: string; x: number; y: number }>];
const ROOMS: Room[] = [
  ['defence', DEFENCE_POSES, DEFENCE_SPAWN, DEFENCE_DRONES],
  ['coastal', COASTAL_POSES, COASTAL_SPAWN, COASTAL_DRONES],
  ['coastal-aa', COASTAL_AA_POSES, COASTAL_AA_SPAWN, COASTAL_AA_DRONES],
  ['coastal-duel', COASTAL_DUEL_POSES, COASTAL_DUEL_SPAWN, COASTAL_DUEL_DRONES],
];

describe('defence and coastal showcase bases (deck only s6)', () => {
  for (const [name, poses, spawn, drones] of ROOMS) {
    it(`${name}: spawns on open floor inside the fence`, () => {
      expect(layoutGap(poses, spawn.x, spawn.y)).toBeGreaterThanOrEqual(500);
      expect(Math.hypot(spawn.x, spawn.y)).toBeLessThanOrEqual(insideFenceR(poses));
    });

    it(`${name}: parks every target clear of the base, hull and all`, () => {
      for (const d of drones) {
        const r = getShipKind(d.kind as Parameters<typeof getShipKind>[0]).radius;
        expect(layoutGap(poses, d.x, d.y), `${d.kind} ${d.x},${d.y}`).toBeGreaterThan(r + 200);
      }
    });
  }

  it('puts every gun on a bastion outside the fence', () => {
    for (const [, poses] of ROOMS) {
      const inside = insideFenceR(poses) + 500;
      for (const p of poses) {
        if (getStructureKind(p.kind as StructureKindId).weaponRange > 0 && p.kind !== 'capital') {
          expect(Math.hypot(p.x, p.y), p.kind).toBeGreaterThan(inside);
        }
      }
    }
  });

  it('parks the range targets inside their guns\' reach', () => {
    const reach = (kind: StructureKindId, d: { x: number; y: number }): number => {
      const g = COASTAL_LINE.find((l) => l.kind === kind)!;
      return Math.hypot(d.x - g.x, d.y - g.y) - getStructureKind(kind).weaponRange;
    };
    for (const d of COASTAL_DRONES.filter((q) => q.kind === 'fighter')) expect(reach('aa_quad_40mm', d)).toBeLessThan(0);
    for (const d of COASTAL_DRONES.filter((q) => q.kind === 'gunship')) expect(reach('dp_mount_5in', d)).toBeLessThan(0);
    expect(reach('coastal_turret_11in', COASTAL_DRONES.find((q) => q.kind === 'destroyer')!)).toBeLessThan(0);
    expect(reach('coastal_lindemann', COASTAL_DRONES.find((q) => q.kind === 'battleship')!)).toBeLessThan(0);
    const barbette = laidPose(COASTAL_DUEL_POSES, 'coastal_barbette_16in');
    const bs = COASTAL_DUEL_DRONES[0]!;
    expect(Math.hypot(bs.x - barbette.x, bs.y - barbette.y)).toBeLessThan(getStructureKind('coastal_barbette_16in').weaponRange);
  });
});
