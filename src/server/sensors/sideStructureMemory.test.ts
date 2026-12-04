/**
 * Sensors B2.1: the server keeps, per side, the memory of enemy structures
 * that side has seen (the S8 record and rules, shared code
 * `shared-types/sensors/structureMemory.ts`). Guide:
 * docs/architecture/sensors.md "Phase B".
 */
import { describe, expect, it } from 'vitest';
import type { StructureMemo } from '../../shared-types/sensors/structureMemory.js';
import { EYE, FAR, KIND, structureWorld, type StructureWorld } from './__fixtures__/structureWorld.js';

function remembered(w: StructureWorld, side = 'me'): Map<number, StructureMemo> {
  const out = new Map<number, StructureMemo>();
  w.s.forEachRemembered(side, (memo, id) => { out.set(id, { ...memo }); });
  return out;
}

/** Me far from enemy base 'b1' (entity 101) at x = FAR, angle 0.5. */
function world(enabled = true): StructureWorld {
  const w = structureWorld(enabled);
  w.addStructure('b1', 1, FAR, 0, 0.5);
  w.moveMe(0);
  return w;
}
const near = (w: StructureWorld): void => w.moveMe(FAR - EYE / 2);

describe('sensors B2.1: per-side structure memory on the server', () => {
  it('never seen: not remembered; seen: remembered with kind, pose and state', () => {
    const w = world();
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(0);
    near(w);
    w.health.set('b1', 1); // nearly dead hull
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(1);
    const m = remembered(w).get(101)!;
    expect(m.kind).toBe(KIND);
    expect(m.x).toBe(FAR);
    expect(m.angle).toBeCloseTo(0.5);
    expect(m.built).toBe(true);
    expect(m.buildPct).toBe(1);
    expect(m.hpPct).toBeLessThan(0.05);
  });

  it('the enemy side remembers nothing of its own base', () => {
    const w = world();
    near(w);
    w.beat();
    expect(w.s.rememberedCount('enemy')).toBe(0);
  });

  it('unseen: stays as last seen; seen again: refreshed', () => {
    const w = world();
    near(w);
    w.beat();
    w.moveMe(0);
    w.beat();
    w.health.set('b1', 1);
    w.structures.get('b1')!.isConstructed = false;
    w.beat();
    let m = remembered(w).get(101)!;
    expect(m.hpPct).toBe(1);
    expect(m.built).toBe(true);
    near(w);
    w.beat();
    m = remembered(w).get(101)!;
    expect(m.hpPct).toBeLessThan(0.05);
    expect(m.built).toBe(false);
  });

  it('destroyed out of sight: kept until the side sees the spot, then dropped', () => {
    const w = world();
    near(w);
    w.beat();
    w.moveMe(0);
    w.beat();
    w.structures.delete('b1');
    w.beat();
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(1);
    near(w);
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(0);
  });

  it('destroyed while seen: dropped on the next beat', () => {
    const w = world();
    near(w);
    w.beat();
    w.structures.delete('b1');
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(0);
  });

  it('captured (now on my side): forgotten', () => {
    const w = world();
    near(w);
    w.beat();
    w.moveMe(0);
    w.beat();
    w.structures.get('b1')!.owner = 'me';
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(0);
  });

  it('switch off: nothing kept', () => {
    const w = world(false);
    near(w);
    w.beat();
    expect(w.s.rememberedCount('me')).toBe(0);
  });

  it('steady beats reuse the pooled record', () => {
    const w = world();
    near(w);
    w.beat();
    let first: StructureMemo | undefined;
    w.s.forEachRemembered('me', (memo) => { first = memo; });
    w.beat();
    w.moveMe(0);
    w.beat();
    let again: StructureMemo | undefined;
    w.s.forEachRemembered('me', (memo) => { again = memo; });
    expect(again).toBe(first);
  });
});
