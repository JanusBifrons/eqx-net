/**
 * F3 S2 — unpacking at a Shipyard: the yard pick (idle first, least work,
 * lowest id, owner + built + room only); readying takes a tenth of the build
 * time; a launch that can't happen waits ready (blocked) and is retried,
 * never repacked; a loaded build cycle finishes before the unpack starts.
 */
import { describe, expect, it } from 'vitest';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import { MAX_UNPACK_WAITING, MIN_UNPACK_PULSES, pickUnpackYard, stepUnpack, unpackPulses } from './shipyardUnpack.js';
import { ProductionSubsystem } from './ProductionSubsystem.js';
import { PROD_STATE } from '../../shared-types/production.js';
import { RECIPES } from '../../shared-types/recipes.js';

const rec = (id: string, kind: string, extra: Partial<StructureRecord> = {}): StructureRecord =>
  ({ id, kind, owner: 'alice', isConstructed: true, x: 0, y: 0, ...extra }) as StructureRecord;

function reg(recs: StructureRecord[]): { registry: Pick<StructureRegistry, 'get'>; componentOf: () => string[] } {
  const byId = new Map(recs.map((r) => [r.id, r]));
  return { registry: { get: (id: string) => byId.get(id) }, componentOf: () => recs.map((r) => r.id) };
}

describe('picking the Shipyard to unpack at (F3 S2)', () => {
  it('idle first, then least work, then lowest id; only my built yards with room', () => {
    const bay = rec('bay', 'cargo_bay');
    const busy = rec('a', 'shipyard', { prodLoaded: true });
    const idle = rec('b', 'shipyard');
    const idle2 = rec('c', 'shipyard');
    const foreign = rec('0', 'shipyard', { owner: 'bob' });
    const ghost = rec('1', 'shipyard', { isConstructed: false });
    const { registry, componentOf } = reg([bay, busy, idle2, idle, foreign, ghost]);
    expect(pickUnpackYard(bay, registry, componentOf)?.id).toBe('b');
    idle.unpacking = [{ product: 'hull:gunship', quality: 50 }];
    idle2.unpacking = [{ product: 'hull:gunship', quality: 50 }];
    expect(pickUnpackYard(bay, registry, componentOf)?.id).toBe('a'); // busy (1) beats one waiting (2)
  });

  it('none when there is no yard or every yard is full', () => {
    const bay = rec('bay', 'cargo_bay');
    expect(pickUnpackYard(bay, reg([bay]).registry, reg([bay]).componentOf)).toBeNull();
    const full = rec('y', 'shipyard', { unpacking: Array.from({ length: MAX_UNPACK_WAITING }, () => ({ product: 'hull:gunship', quality: 1 })) });
    const r = reg([bay, full]);
    expect(pickUnpackYard(bay, r.registry, r.componentOf)).toBeNull();
  });
});

describe('readying and launching (F3 S2)', () => {
  it('a tenth of the build time, at least the minimum', () => {
    expect(unpackPulses('gunship')).toBe(Math.max(MIN_UNPACK_PULSES, Math.round(RECIPES.build_gunship.cyclePulses / 10)));
    expect(unpackPulses('interceptor')).toBe(Math.max(MIN_UNPACK_PULSES, Math.round(RECIPES.build_interceptor.cyclePulses / 10)));
  });

  it('readies, launches from the yard, and a failed launch waits ready', () => {
    const yard = rec('y', 'shipyard', { unpacking: [{ product: 'hull:gunship', quality: 70 }] });
    let ok = false;
    const calls: Array<{ id: string; kind: string; q: number }> = [];
    const d = { powered: () => true, launchHull: (r: StructureRecord, kind: string, q: number) => { calls.push({ id: r.id, kind, q }); return ok; } };
    for (let i = 0; i < unpackPulses('gunship') - 1; i++) stepUnpack(yard, d);
    expect(calls).toHaveLength(0);
    expect(yard.prodState).toBe(PROD_STATE.running);
    stepUnpack(yard, d);
    expect(calls).toEqual([{ id: 'y', kind: 'gunship', q: 70 }]);
    expect(yard.prodState).toBe(PROD_STATE.blocked);
    expect(yard.unpacking).toHaveLength(1); // never repacked: still waiting at the yard
    ok = true;
    stepUnpack(yard, d);
    expect(calls).toHaveLength(2);
    expect(yard.unpacking).toBeUndefined();
    expect(yard.unpackProgress).toBeUndefined();
  });

  it('unpowered: nothing moves', () => {
    const yard = rec('y', 'shipyard', { unpacking: [{ product: 'hull:gunship', quality: 70 }] });
    stepUnpack(yard, { powered: () => false });
    expect(yard.prodState).toBe(PROD_STATE.unpowered);
    expect(yard.unpackProgress).toBeUndefined();
  });

  it('a loaded build cycle finishes before the unpack starts (Pack mode never repacks an unpack)', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [] } });
    const yard = rec('y', 'shipyard', { recipe: 'build_interceptor', packOutput: true, unpacking: [{ product: 'hull:gunship', quality: 50 }] });
    const byId = new Map([bay, yard].map((r) => [r.id, r]));
    const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
    const launched: string[] = [];
    const prod = new ProductionSubsystem({ registry, powered: () => true, componentOf: () => ['bay', 'y'], launchHull: (_r, kind) => { launched.push(kind); return true; } });
    yard.prodLoaded = true; // a build mid-cycle (inputs already taken)
    yard.prodProgress = 0;
    prod.pulse();
    expect(yard.unpackProgress).toBeUndefined(); // still building
    for (let i = 0; i < RECIPES.build_interceptor.cyclePulses + unpackPulses('gunship') + 1 && launched.length === 0; i++) prod.pulse();
    expect(launched).toEqual(['gunship']);
    expect(bay.hold!.packed?.filter((p) => p.product === 'hull:gunship') ?? []).toHaveLength(0);
  });
});
