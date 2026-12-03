/**
 * P2b (plan soft-leaping-truffle v3) — the production step: take inputs from
 * network storage, run a cycle while powered, put outputs back; starved,
 * blocked, unpowered and needs-blueprint states; round-robin under scarcity;
 * conservation; no steady-state allocation.
 */
import { describe, expect, it } from 'vitest';
import { ProductionSubsystem, type ProductionDeps } from './ProductionSubsystem.js';
import type { StructureRecord, StructureRegistry } from './StructureRegistry.js';
import { PROD_STATE, prodStatusLine } from '../../shared-types/production.js';
import { CHUNK_REFINE_BATCH, RECIPES } from '../../shared-types/recipes.js';
import { ROCK_CHUNK_PRODUCT, type BlueprintItem } from '../../shared-types/items.js';
import { unownedOwner, walletOwnerOf } from '../../shared-types/relations.js';

function bp(product: string, over: Partial<BlueprintItem> = {}): BlueprintItem {
  return { uid: 'bp1', product, kind: 'bpc', runs: 10, material: 0, output: 0, research: 0, ...over };
}

function rec(id: string, kind: StructureRecord['kind'], over: Partial<StructureRecord> = {}): StructureRecord {
  return {
    id, owner: 'alice', kind, subtypeIndex: 0, x: 0, y: 0, radius: 10,
    isConstructed: true, constructionProgress: 0, constructionCost: 0,
    isDeconstructing: false, minerals: 0, storedPower: 0, ...over,
  };
}

function world(recs: StructureRecord[], opts: { powered?: boolean; onBlueprintSpent?: ProductionDeps['onBlueprintSpent']; launchHull?: ProductionDeps['launchHull'] } = {}) {
  const byId = new Map(recs.map((r) => [r.id, r]));
  const ids = recs.map((r) => r.id);
  const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
  const prod = new ProductionSubsystem({
    registry,
    powered: () => opts.powered ?? true,
    componentOf: () => ids,
    ...(opts.onBlueprintSpent ? { onBlueprintSpent: opts.onBlueprintSpent } : {}),
    ...(opts.launchHull ? { launchHull: opts.launchHull } : {}),
  });
  const run = (n: number) => { for (let i = 0; i < n; i++) prod.pulse(); };
  return { prod, run };
}

const SMELT = RECIPES.smelt_alloy.cyclePulses;

describe('ProductionSubsystem', () => {
  it('a smelter turns network minerals into alloy, one cycle per cyclePulses', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 25 }, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    const { run } = world([bay, smelter]);
    run(SMELT);
    expect(smelter.prodState).toBe(PROD_STATE.running);
    expect(bay.hold!.goods).toEqual({ minerals: 15, alloy: 1 });
    run(SMELT);
    expect(bay.hold!.goods).toEqual({ minerals: 5, alloy: 2 });
  });

  it('an ownerless base (capture 4E) keeps smelting into its own storage', () => {
    const none = unownedOwner('pstruct-cap');
    const bay = rec('bay', 'cargo_bay', { owner: none, hold: { goods: { minerals: 25 }, blueprints: [] } });
    const smelter = rec('s', 'smelter', { owner: none });
    const { run } = world([bay, smelter]);
    run(SMELT);
    expect(smelter.prodState).toBe(PROD_STATE.running);
    expect(bay.hold!.goods).toEqual({ minerals: 15, alloy: 1 });
  });

  it('a starved processor reports the missing input and takes nothing', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 3 }, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    const { run } = world([bay, smelter]);
    run(1);
    expect(smelter.prodState).toBe(PROD_STATE.starved);
    expect(smelter.prodMissing).toBe('minerals');
    expect(bay.hold!.goods.minerals).toBe(3);
  });

  it('draws minerals from a Capital bank when holds run out', () => {
    const capital = rec('c', 'capital', { minerals: 10 });
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    const { run } = world([capital, bay, smelter]);
    run(SMELT);
    expect(capital.minerals).toBe(0);
    expect((capital.hold?.goods.alloy ?? 0) + (bay.hold?.goods.alloy ?? 0)).toBe(1);
  });

  it('interceptor builds from minerals only', () => {
    // PLAYTEST (owner 2026-11-20): a Capital bank alone pays the Shipyard bill.
    const bill = RECIPES.build_interceptor.inputs;
    expect(Object.keys(bill)).toEqual(['minerals']);
    const capital = rec('c', 'capital', { minerals: bill.minerals! });
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [] } });
    const yard = rec('y', 'shipyard', { recipe: 'build_interceptor', blueprint: bp('hull:interceptor', { kind: 'bpo', runs: null }) });
    world([capital, bay, yard]).run(RECIPES.build_interceptor.cyclePulses);
    expect(capital.minerals).toBe(0);
    const packed = [...(capital.hold?.packed ?? []), ...(bay.hold!.packed ?? [])];
    expect(packed.map((p) => p.product)).toEqual(['hull:interceptor']);
  });

  it('blocks when storage is full, then finishes once there is room', () => {
    // A Cargo Bay holds 2000 weight. After the smelter takes its 10 minerals
    // (weight 1) the bay has 1 weight free: too little for alloy (weight 2).
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { salvage: 1999, minerals: 10 }, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    const { run } = world([bay, smelter]);
    run(SMELT);
    expect(smelter.prodState).toBe(PROD_STATE.blocked);
    expect(bay.hold!.goods.alloy).toBeUndefined();
    expect(bay.hold!.goods.minerals).toBeUndefined(); // inputs stay consumed (loaded)
    run(3);
    expect(smelter.prodState).toBe(PROD_STATE.blocked);
    bay.hold!.goods.salvage = 1000; // make room
    run(1);
    expect(smelter.prodState).toBe(PROD_STATE.running);
    expect(bay.hold!.goods.alloy).toBe(1);
  });

  it('pauses without power and does not consume inputs', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 10 }, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    const { run } = world([bay, smelter], { powered: false });
    run(10);
    expect(smelter.prodState).toBe(PROD_STATE.unpowered);
    expect(bay.hold!.goods.minerals).toBe(10);
  });

  it('an unbuilt processor does nothing', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 10 }, blueprints: [] } });
    const smelter = rec('s', 'smelter', { isConstructed: false });
    const { run } = world([bay, smelter]);
    run(10);
    expect(smelter.prodState).toBe(PROD_STATE.none);
    expect(bay.hold!.goods.minerals).toBe(10);
  });

  it('a blueprint recipe needs a matching blueprint in the slot', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { alloy: 4, polymer: 2 }, blueprints: [] } });
    const fab = rec('f', 'fabricator');
    const { run } = world([bay, fab]);
    run(1);
    expect(fab.prodState).toBe(PROD_STATE.needsBlueprint);
    fab.blueprint = bp('recipe:fab_electronics'); // wrong product
    run(1);
    expect(fab.prodState).toBe(PROD_STATE.needsBlueprint);
    expect(bay.hold!.goods.alloy).toBe(4);
    fab.blueprint = bp('recipe:fab_components');
    run(1);
    expect(fab.prodState).toBe(PROD_STATE.running);
  });

  it('material efficiency trims inputs; a copy spends one run per cycle and leaves the slot when used up', () => {
    // material 10 ⇒ 90 % of inputs, each at least 1: alloy 2 → 2, polymer 1 → 1.
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { alloy: 10, polymer: 10 }, blueprints: [] } });
    const fab = rec('f', 'fabricator', { blueprint: bp('recipe:fab_components', { runs: 2, material: 10 }) });
    let spent = 0;
    const { run } = world([bay, fab], { onBlueprintSpent: () => spent++ });
    run(RECIPES.fab_components.cyclePulses * 2);
    // Two runs spent, then the used-up copy leaves when its last cycle completes.
    expect(spent).toBe(3);
    expect(fab.blueprint).toBeUndefined();
    expect(bay.hold!.goods.components).toBe(2);
    run(1);
    expect(fab.prodState).toBe(PROD_STATE.needsBlueprint);
  });

  it('handing a building cycle back refunds its inputs AND its run, the last run too: a copy only ever leaves as outputs', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { alloy: 10, polymer: 10 }, blueprints: [] } });
    const fab = rec('f', 'fabricator', { blueprint: bp('recipe:fab_components', { runs: 1 }) });
    const w = world([bay, fab]);
    w.run(1);
    expect(fab.prodLoaded).toBe(true);
    expect(fab.blueprint?.runs, 'the last run is spent but the copy stays until it completes').toBe(0);
    expect(w.prod.unload(fab)).toBe(true);
    expect(fab.blueprint?.runs, 'the run is back').toBe(1);
    expect(bay.hold!.goods).toEqual({ alloy: 10, polymer: 10 });
    w.run(RECIPES.fab_components.cyclePulses);
    expect(bay.hold!.goods.components, 'the run still makes its output').toBe(1);
    expect(fab.blueprint, 'used up only by a completed cycle').toBeUndefined();
  });

  it('an original never runs out', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { alloy: 40, polymer: 20 }, blueprints: [] } });
    const fab = rec('f', 'fabricator', { blueprint: bp('recipe:fab_components', { kind: 'bpo', runs: null }) });
    world([bay, fab]).run(RECIPES.fab_components.cyclePulses * 5);
    expect(fab.blueprint).toBeDefined();
    expect(bay.hold!.goods.components).toBe(5);
  });

  it('a pack recipe puts a PACKED structure into storage, carrying the blueprint quality', () => {
    const bill = RECIPES.pack_smelter.inputs;
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ...bill }, blueprints: [] } });
    const fab = rec('f', 'fabricator', { recipe: 'pack_smelter', blueprint: bp('structure:smelter', { output: 80 }) });
    world([bay, fab]).run(RECIPES.pack_smelter.cyclePulses);
    expect(bay.hold!.packed).toEqual([{ product: 'structure:smelter', quality: 80 }]);
    expect(Object.keys(bay.hold!.goods)).toHaveLength(0);
  });

  it('output quality gives extra units, deterministically', () => {
    const make = () => {
      const bay = rec('bay', 'cargo_bay', { hold: { goods: { alloy: 400, polymer: 200 }, blueprints: [] } });
      const fab = rec('f', 'fabricator', { blueprint: bp('recipe:fab_components', { kind: 'bpo', runs: null, output: 100 }) });
      world([bay, fab]).run(RECIPES.fab_components.cyclePulses * 100);
      return bay.hold!.goods.components!;
    };
    const a = make();
    expect(a).toBeGreaterThan(100); // ~12 % bonus at quality 100
    expect(a).toBeLessThan(130);
    expect(make()).toBe(a);
  });

  it('shares scarce inputs round-robin, deterministically', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 10 }, blueprints: [] } });
    const a = rec('a', 'smelter');
    const b = rec('b', 'smelter');
    const { run } = world([bay, a, b]);
    run(1);
    // Only one cycle's worth: exactly one smelter loaded, the other starved.
    expect([a.prodLoaded, b.prodLoaded].filter(Boolean)).toHaveLength(1);
    const first = a.prodLoaded ? 'a' : 'b';
    // Re-run the same setup: the same smelter wins.
    const bay2 = rec('bay', 'cargo_bay', { hold: { goods: { minerals: 10 }, blueprints: [] } });
    const a2 = rec('a', 'smelter');
    const b2 = rec('b', 'smelter');
    world([bay2, a2, b2]).run(1);
    expect(a2.prodLoaded ? 'a' : 'b').toBe(first);
  });

  it('conserves value: inputs consumed equal cycles × recipe inputs', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { gas: 40 }, blueprints: [] } });
    const refinery = rec('r', 'refinery');
    const { prod, run } = world([bay, refinery]);
    expect(prod.setRecipe(refinery, 'refine_gas')).toBe(true);
    run(RECIPES.refine_gas.cyclePulses * 3);
    expect(prod.cyclesCompleted).toBe(3);
    expect(bay.hold!.goods).toEqual({ gas: 40 - 3 * 4, fuel: 3, polymer: 3 });
  });

  it('a freshly built refinery starts on Break down rock chunks', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ice: 10, gas: 10 }, blueprints: [] } });
    const refinery = rec('r', 'refinery');
    const { prod, run } = world([bay, refinery]);
    expect(prod.recipeOf(refinery)).toBe('refine_rock_chunk');
    run(1);
    expect(refinery.prodState).toBe(PROD_STATE.starved); // waiting for a rock chunk
    expect(bay.hold!.goods).toEqual({ ice: 10, gas: 10 }); // ice and gas untouched
  });

  it('changing recipe mid-cycle hands the loaded inputs back', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ice: 10 }, blueprints: [] } });
    const refinery = rec('r', 'refinery', { recipe: 'refine_ice_fuel' });
    const { prod, run } = world([bay, refinery]);
    run(1); // refine_ice_fuel loads 2 ice
    expect(bay.hold!.goods.ice).toBe(8);
    expect(prod.setRecipe(refinery, 'refine_gas')).toBe(true);
    expect(bay.hold!.goods.ice).toBe(10);
    expect(refinery.prodLoaded).toBe(false);
    expect(prod.setRecipe(refinery, 'smelt_alloy')).toBe(false); // not a refinery recipe
  });

  it('only same-owner storage feeds a processor', () => {
    const theirs = rec('bay', 'cargo_bay', { owner: 'bob', hold: { goods: { minerals: 50 }, blueprints: [] } });
    const smelter = rec('s', 'smelter');
    world([theirs, smelter]).run(1);
    expect(smelter.prodState).toBe(PROD_STATE.starved);
    expect(theirs.hold!.goods.minerals).toBe(50);
  });

  it('D1: a Reactor burns one fuel every fuelEveryPulses and is unfuelled (no power) without it', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { fuel: 2 }, blueprints: [] } });
    const reactor = rec('r', 'reactor');
    const byId = new Map([[bay.id, bay], [reactor.id, reactor]]);
    const registry = { all: () => byId.values(), get: (id: string) => byId.get(id), topologyDirty: false } as unknown as StructureRegistry & { topologyDirty: boolean };
    const prod = new ProductionSubsystem({ registry, powered: () => true, componentOf: () => [bay.id, reactor.id] });
    prod.pulse();
    expect(reactor.fueled).toBe(true);
    expect(registry.topologyDirty).toBe(true); // power must be recomputed
    expect(bay.hold!.goods.fuel).toBe(1);
    for (let i = 0; i < 9; i++) prod.pulse(); // the same unit lasts 10 pulses
    expect(bay.hold!.goods.fuel).toBe(1);
    prod.pulse(); // the next unit
    expect(bay.hold!.goods.fuel).toBeUndefined();
    for (let i = 0; i < 10; i++) prod.pulse();
    expect(reactor.fueled).toBe(false);
  });

  it('a citadel pulse scans each component storage once, not once per processor', () => {
    // Deterministic work lock (the wall-clock budget lives in
    // benchmarks/structures-scale.bench.ts — CI runs unit tests with coverage).
    const recs: StructureRecord[] = [rec('cap', 'capital', { minerals: 1_000_000 })];
    for (let i = 0; i < 20; i++) recs.push(rec(`bay${i}`, 'cargo_bay', { hold: { goods: { minerals: 500 }, blueprints: [] } }));
    for (let i = 0; i < 60; i++) recs.push(rec(`s${i}`, 'smelter'));
    const byId = new Map(recs.map((r) => [r.id, r]));
    const ids = recs.map((r) => r.id);
    let gets = 0;
    let comps = 0;
    const registry = {
      all: () => byId.values(),
      get: (id: string) => { gets++; return byId.get(id); },
    } as unknown as StructureRegistry;
    const prod = new ProductionSubsystem({ registry, powered: () => true, componentOf: () => { comps++; return ids; } });
    for (let i = 0; i < 20; i++) prod.pulse(); // warm up
    gets = 0;
    comps = 0;
    prod.pulse();
    expect(comps).toBe(60); // one component lookup per processor (an array ref)
    expect(gets).toBe(ids.length); // but the network itself is collected ONCE
  });
});

describe('ProductionSubsystem — Shipyard hull output', () => {
  const BUILD = RECIPES.build_gunship;
  const yardWith = () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ...BUILD.inputs }, blueprints: [] } });
    const yard = rec('y', 'shipyard', { x: 100, y: -200, recipe: 'build_gunship', blueprint: bp('hull:gunship', { output: 60 }) });
    return { bay, yard };
  };

  it('shipyard hull output spawns a parked owned hull', () => {
    const { bay, yard } = yardWith();
    const calls: Array<{ id: string; owner: string; kind: string; quality: number }> = [];
    const { prod, run } = world([bay, yard], { launchHull: (r, kind, quality) => { calls.push({ id: r.id, owner: r.owner, kind, quality }); return true; } });
    run(BUILD.cyclePulses);
    expect(calls).toEqual([{ id: 'y', owner: 'alice', kind: 'gunship', quality: 60 }]);
    expect(bay.hold!.packed ?? []).toHaveLength(0);
    expect(prod.cyclesCompleted).toBe(1);
    expect(yard.prodState).toBe(PROD_STATE.running);
  });

  it('falls back to a crate when the spawn fails', () => {
    const { bay, yard } = yardWith();
    let calls = 0;
    world([bay, yard], { launchHull: () => { calls++; return false; } }).run(BUILD.cyclePulses);
    expect(calls).toBe(1);
    expect(bay.hold!.packed).toEqual([{ product: 'hull:gunship', quality: 60 }]);
  });

  it('F3 S1: a yard set to Pack stores the hull packed and never launches', () => {
    const { bay, yard } = yardWith();
    yard.packOutput = true;
    let calls = 0;
    world([bay, yard], { launchHull: () => { calls++; return true; } }).run(BUILD.cyclePulses);
    expect(calls).toBe(0);
    expect(bay.hold!.packed).toEqual([{ product: 'hull:gunship', quality: 60 }]);
  });

  it('with no room for the fallback crate the yard blocks and launches nothing', () => {
    const { yard } = yardWith();
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ...BUILD.inputs }, blueprints: [] } });
    let calls = 0;
    const { run } = world([bay, yard], { launchHull: () => { calls++; return true; } });
    run(1); // the cycle loads its inputs
    bay.hold!.goods.salvage = 1_000_000; // then the store fills up
    run(BUILD.cyclePulses);
    expect(calls).toBe(0);
    expect(yard.prodState).toBe(PROD_STATE.blocked);
  });
});

describe('ProductionSubsystem — build count (job 2E)', () => {
  const BUILD = RECIPES.build_gunship;
  const yardWithInputs = (cycles: number) => {
    const goods: Record<string, number> = {};
    for (const [g, n] of Object.entries(BUILD.inputs)) goods[g] = (n ?? 0) * cycles;
    const bay = rec('bay', 'cargo_bay', { hold: { goods, blueprints: [] } });
    const yard = rec('y', 'shipyard', { blueprint: bp('hull:gunship', { kind: 'bpo', runs: null }) });
    let launched = 0;
    const w = world([bay, yard], { launchHull: () => { launched++; return true; } });
    return { yard, ...w, launched: () => launched };
  };

  it('a yard set to 3 builds three and stops', () => {
    const { yard, prod, run, launched } = yardWithInputs(6);
    expect(prod.setRecipe(yard, 'build_gunship', 3)).toBe(true);
    run(BUILD.cyclePulses * 2);
    expect(launched()).toBe(2);
    expect(yard.prodCount).toBe(1);
    run(BUILD.cyclePulses * 4);
    expect(launched()).toBe(3);
    expect(yard.prodCount).toBe(0);
    expect(yard.prodState).toBe(PROD_STATE.done);
    expect(yard.prodLoaded).toBe(false); // nothing taken for a fourth
    // Asking again resets the count and it carries on.
    prod.setRecipe(yard, 'build_gunship', 1);
    run(BUILD.cyclePulses + 1); // the pulse after the last output reads done
    expect(launched()).toBe(4);
    expect(yard.prodState).toBe(PROD_STATE.done);
  });

  it('no count keeps building', () => {
    const { yard, prod, run, launched } = yardWithInputs(5);
    expect(prod.setRecipe(yard, 'build_gunship')).toBe(true);
    run(BUILD.cyclePulses * 5);
    expect(launched()).toBe(5);
    expect(yard.prodCount).toBeUndefined();
    expect(yard.prodState).toBe(PROD_STATE.running);
  });
});

describe('ProductionSubsystem — habitation (D3)', () => {
  const HAB = RECIPES.habitat_upkeep;

  function city(goods: Record<string, number>, owner = 'alice') {
    const bay = rec('bay', 'cargo_bay', { owner, hold: { goods, blueprints: [] } });
    const hab = rec('h', 'habitat_module', { owner });
    const byId = new Map([[bay.id, bay], [hab.id, hab]]);
    const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
    const paid: Array<{ owner: string; n: number }> = [];
    const prod = new ProductionSubsystem({
      registry,
      powered: () => true,
      componentOf: () => ['bay', 'h'],
      payCredits: (r, n) => paid.push({ owner: r.owner, n }),
    });
    const run = (n: number) => { for (let i = 0; i < n; i++) prod.pulse(); };
    return { bay, hab, paid, run };
  }

  it('a habitat uses provisions and consumer goods and pays its owner taxes each cycle', () => {
    const { bay, hab, paid, run } = city({ provisions: 8, consumer_goods: 2 });
    run(HAB.cyclePulses);
    expect(hab.prodState).toBe(PROD_STATE.running);
    expect(paid).toEqual([{ owner: 'alice', n: 300 }]);
    expect(bay.hold!.goods).toEqual({ provisions: 4, consumer_goods: 1 });
    run(HAB.cyclePulses);
    expect(paid.length).toBe(2);
    // Taxes never land in a hold.
    expect(Object.keys(bay.hold!.goods)).not.toContain('credits');
  });

  it('an ownerless base (capture 4E) keeps running its habitats, but the taxes go to no wallet', () => {
    const none = unownedOwner('pstruct-cap');
    const { bay, hab, paid, run } = city({ provisions: 8, consumer_goods: 2 }, none);
    run(HAB.cyclePulses);
    expect(hab.prodState).toBe(PROD_STATE.running);
    expect(bay.hold!.goods).toEqual({ provisions: 4, consumer_goods: 1 });
    // The room pays `walletOwnerOf(owner)`: nobody, so nothing is minted.
    expect(paid).toEqual([{ owner: none, n: 300 }]);
    expect(walletOwnerOf(paid[0]!.owner)).toBeNull();
    expect(Object.keys(bay.hold!.goods)).not.toContain('credits');
  });

  it('a starving habitat station pays nothing and reports what it is missing', () => {
    const { hab, paid, run } = city({ provisions: 8 });
    run(HAB.cyclePulses * 2);
    expect(hab.prodState).toBe(PROD_STATE.starved);
    expect(hab.prodMissing).toBe('consumer_goods');
    expect(paid).toEqual([]);
  });
});

describe('ProductionSubsystem — rock chunks (owner 2026-11-17)', () => {
  const CHUNK = RECIPES.refine_rock_chunk.cyclePulses;
  const chunk = (uid: string, ore: Record<string, number>, weight = 250) =>
    ({ product: ROCK_CHUNK_PRODUCT, quality: 0, uid, weight, ore });

  it('a refinery takes one chunk and pays its hidden ore out a batch per cycle until it is empty', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [], packed: [chunk('rc-1', { minerals: 12_000 })] } });
    const ref = rec('r', 'refinery', { recipe: 'refine_rock_chunk' });
    const { run } = world([bay, ref]);
    run(CHUNK);
    expect(bay.hold!.packed).toBeUndefined(); // the chunk left the bay whole
    expect(bay.hold!.goods.minerals).toBe(CHUNK_REFINE_BATCH);
    expect(ref.prodChunk?.ore).toEqual({ minerals: 12_000 - CHUNK_REFINE_BATCH });
    run(CHUNK * 2);
    expect(bay.hold!.goods.minerals).toBe(12_000); // every unit, none minted
    expect(ref.prodChunk).toBeUndefined();
    expect(ref.prodLoaded).toBe(false);
  });

  it('with no chunk in the network it is starved and takes no other packed item', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { ice: 50 }, blueprints: [], packed: [{ product: 'structure:smelter', quality: 0 }] } });
    const ref = rec('r', 'refinery', { recipe: 'refine_rock_chunk' });
    const { run } = world([bay, ref]);
    run(CHUNK);
    expect(ref.prodState).toBe(PROD_STATE.starved);
    expect(ref.prodMissing).toBeUndefined();
    expect(bay.hold!.packed).toHaveLength(1);
    expect(bay.hold!.goods.ice).toBe(50);
  });

  it('blocks on a full store with the chunk kept loaded, then carries on', () => {
    // 1745 + a 250 chunk = 1995 of 2000: once the chunk is loaded the bay has
    // 255 free, too little for a 5000-mineral batch (500 weight).
    const bay = rec('bay', 'cargo_bay', { hold: { goods: { salvage: 1745 }, blueprints: [], packed: [chunk('rc-1', { minerals: 6_000 })] } });
    const ref = rec('r', 'refinery', { recipe: 'refine_rock_chunk' });
    const { run } = world([bay, ref]);
    run(CHUNK + 2);
    expect(ref.prodState).toBe(PROD_STATE.blocked);
    expect(ref.prodChunk?.ore).toEqual({ minerals: 6_000 });
    bay.hold!.goods.salvage = 0;
    run(1);
    expect(ref.prodState).toBe(PROD_STATE.running);
    expect(bay.hold!.goods.minerals).toBe(CHUNK_REFINE_BATCH);
  });

  it('changing recipe mid-chunk hands the chunk back whole with the ore it has left', () => {
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [], packed: [chunk('rc-1', { minerals: 7_000, ice: 100 })] } });
    const ref = rec('r', 'refinery', { recipe: 'refine_rock_chunk' });
    const { prod, run } = world([bay, ref]);
    run(CHUNK);
    expect(prod.setRecipe(ref, 'refine_ice_fuel')).toBe(true);
    expect(ref.prodChunk).toBeUndefined();
    expect(bay.hold!.packed).toEqual([chunk('rc-1', { minerals: 7_000 - CHUNK_REFINE_BATCH, ice: 100 })]);
    expect(bay.hold!.goods).toEqual({ minerals: CHUNK_REFINE_BATCH });
  });
});

describe('prodStatusLine — chunk recipes', () => {
  it('a starved chunk refinery says it is waiting for a rock chunk', () => {
    expect(prodStatusLine(PROD_STATE.starved, undefined, 'refine_rock_chunk')).toBe("Waiting for a rock chunk: bring one to your Capital");
    expect(prodStatusLine(PROD_STATE.starved, 'ice', 'refine_ice_fuel')).toBe('Waiting for Ice');
  });
});

describe('ProductionSubsystem — mining skiff (playable base loop)', () => {
  it('miner builds from minerals with its blueprint', () => {
    // PLAYTEST (owner 2026-11-20): a Capital bank alone pays the Shipyard bill.
    const bill = RECIPES.build_mining_skiff.inputs;
    expect(Object.keys(bill)).toEqual(['minerals']);
    const capital = rec('c', 'capital', { minerals: bill.minerals! });
    const bay = rec('bay', 'cargo_bay', { hold: { goods: {}, blueprints: [] } });
    const yard = rec('y', 'shipyard', { recipe: 'build_mining_skiff', blueprint: bp('hull:mining-skiff', { kind: 'bpo', runs: null }) });
    world([capital, bay, yard]).run(RECIPES.build_mining_skiff.cyclePulses);
    expect(capital.minerals).toBe(0);
    const packed = [...(capital.hold?.packed ?? []), ...(bay.hold!.packed ?? [])];
    expect(packed.map((p) => p.product)).toEqual(['hull:mining-skiff']);
  });

  it('without the skiff blueprint the Shipyard waits and spends nothing', () => {
    const capital = rec('c', 'capital', { minerals: 400 });
    const yard = rec('y', 'shipyard', { recipe: 'build_mining_skiff' });
    world([capital, yard]).run(RECIPES.build_mining_skiff.cyclePulses);
    expect(yard.prodState).toBe(PROD_STATE.needsBlueprint);
    expect(capital.minerals).toBe(400);
  });
});
