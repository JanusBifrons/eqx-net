/**
 * Sensors S11b (server): a player's placement in a sensors room must be in
 * sight of one of the placer's eyes; refused `out-of-sight` with nothing
 * spawned and no crate taken. Switch off (the hook says no rule): unchanged.
 */
import { describe, expect, it } from 'vitest';
import { StructurePlacementSubsystem, type PackedGateResult, type StructurePlacementHooks } from './StructurePlacementSubsystem.js';
import { StructureRegistry } from './StructureRegistry.js';
import type { EyeCircles } from '../../core/sensors/placementSight.js';
import type { PlaceRefusalCode } from '../../shared-types/messages.js';

function harness(eyes: [number, number, number][] | null) {
  const registry = new StructureRegistry();
  const spawned: string[] = [];
  let n = 0, commits = 0;
  const gate: PackedGateResult = { ok: true, available: 9, commit: () => { commits++; return { product: 'structure:refinery', quality: 1 } as never; } };
  const hooks: StructurePlacementHooks = {
    spawnStructure: (s) => { spawned.push(s.shipKind); return true; },
    seedHealth: () => {},
    despawn: () => {},
    clamp: (x, y) => ({ x, y }),
    nextId: () => `p-${n++}`,
    registry,
    packedGateForBuild: () => gate,
    // The room's `SensorSubsystem.listOwnerEyes`: false = switch off.
    listEyes: (_owner: string, into: EyeCircles) => {
      if (eyes === null) return false;
      into.reset();
      for (const [x, y, r] of eyes) into.add(x, y, r);
      return true;
    },
  };
  return { sub: new StructurePlacementSubsystem(hooks), registry, spawned, commits: () => commits };
}

describe('StructurePlacementSubsystem — no placing into fog (sensors S11b)', () => {
  it('a player placement outside every eye is refused out-of-sight: nothing spawned, no crate used', () => {
    const h = harness([[0, 0, 1400]]);
    expect(h.sub.place('alice', 'refinery', 5000, 0, { requirePacked: true, sight: true })).toBeNull();
    expect(h.sub.lastRefusalCode).toBe('out-of-sight');
    expect(h.sub.lastRefusal).toBe("Can't build here: not in sight of your ships or buildings");
    expect(h.spawned).toEqual([]);
    expect(h.commits()).toBe(0);
  });

  it('inside an eye it places as before', () => {
    const h = harness([[0, 0, 1400]]);
    expect(h.sub.place('alice', 'refinery', 900, 0, { requirePacked: true, sight: true })).not.toBeNull();
    expect(h.commits()).toBe(1);
  });

  it('switch off (no rule from the hook): anywhere, as before', () => {
    const h = harness(null);
    expect(h.sub.place('alice', 'refinery', 50_000, 0, { requirePacked: true, sight: true })).not.toBeNull();
  });

  it('system placements (no sight flag) are never checked', () => {
    const h = harness([]);
    expect(h.sub.place('npc:robots', 'connector', 50_000, 0)).not.toBeNull();
  });

  it('first Capital: a placer with no eyes may place it anywhere; a connector it may not', () => {
    const h = harness([]);
    expect(h.sub.place('alice', 'connector', 50_000, 0, { requirePacked: true, sight: true })).toBeNull();
    expect(h.sub.lastRefusalCode).toBe('out-of-sight');
    expect(h.sub.place('alice', 'capital', 50_000, 0, { requirePacked: true, sight: true })).not.toBeNull();
  });

  it('a batch: a Capital first sees for the rest; past its eye is refused, and nothing lands', () => {
    const h = harness([]);
    const idx: number[] = [], code: PlaceRefusalCode[] = [];
    const ok = h.sub.checkBatch('alice', [
      { kind: 'capital', x: 50_000, y: 0, rot: 0 },
      { kind: 'connector', x: 53_000, y: 0, rot: 0 },
      { kind: 'connector', x: 60_000, y: 0, rot: 0 },
    ], false, idx, code, true);
    expect(ok).toBe(false);
    expect(idx).toEqual([2]);
    expect(code).toEqual(['out-of-sight']);
    expect(h.spawned).toEqual([]);
    // Without the sight flag (switch off path) the same batch passes.
    expect(h.sub.checkBatch('alice', [{ kind: 'connector', x: 60_000, y: 0, rot: 0 }], false, idx, code)).toBe(true);
  });
});
