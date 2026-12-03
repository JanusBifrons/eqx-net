/**
 * Factions F4 M3 — the powers' border forts: a saved list, only ever added
 * to, whose fort is appended after a sector's planned bases (so they never
 * change), and a fort is bought: its materials, no free patrol crates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { galaxyBasePlan } from '../../core/bases/galaxyBases.js';
import { FORT_BASE_ID, fortPlan, fortSites } from '../../core/bases/fortSites.js';
import { StructureRegistry } from '../structures/StructureRegistry.js';
import { StructurePlacementSubsystem } from '../structures/StructurePlacementSubsystem.js';
import { NpcBaseSubsystem } from './NpcBaseSubsystem.js';
import { GARRISON_HULL } from './garrisonStock.js';
import { FortList, basePlansFor, setFortList } from './fortList.js';

afterEach(() => setFortList(null));

const P = 'verdant-reach';

describe('the powers\' border forts (F4 M3)', () => {
  it('is saved on every add, restored, and refuses a second fort or a sector with no room', () => {
    const k = fortSites(P)[0]!;
    const saves: string[] = [];
    const list = new FortList({ save: (j) => saves.push(j) });
    expect(list.add(k, P, 1000)).toBe(true);
    expect(list.add(k, P, 2000), 'one fort per sector').toBe(false);
    expect(list.add(fortSites('azure-deep')[0]!, P, 2000), 'not its region').toBe(false);
    expect(saves).toHaveLength(1);
    const again = new FortList({ restore: saves[0]! });
    expect(again.get(k)).toEqual({ owner: P, builtAtMs: 1000 });
    expect(again.ownedBy(P)).toEqual([k]);
    expect(new FortList({ restore: JSON.stringify({ [k]: { owner: 'traders', builtAtMs: 1 } }) }).get(k), 'powers only').toBeUndefined();
    expect(new FortList({ restore: '{nope' }).readout()).toEqual({});
  });

  it('a sector\'s fort is appended after its planned bases, which stay exactly as planned', () => {
    const k = fortSites(P)[0]!;
    const planned = galaxyBasePlan(k);
    expect(basePlansFor(k), 'no list: just the plan').toEqual(planned);
    const list = new FortList();
    setFortList(list);
    list.add(k, P, 0);
    const withFort = basePlansFor(k);
    expect(withFort.slice(0, planned.length)).toEqual(planned);
    expect(withFort.at(-1)).toEqual(fortPlan(k, P));
  });

  it('a seeded fort has its packing shipyard and bought materials, but no free patrol crates', () => {
    const registry = new StructureRegistry();
    registry.deck = true;
    let n = 0;
    const placement = new StructurePlacementSubsystem({
      spawnStructure: () => true, seedHealth: () => undefined, despawn: () => undefined, clamp: (x, y) => ({ x, y }),
      nextId: () => `s${n++}`, structureUid: (_o, kind, x, y) => `uid-${kind}-${x}-${y}`, registry,
    });
    const sub = new NpcBaseSubsystem({
      registry, place: (owner, kind, x, y, rot) => placement.place(owner, kind, x, y, { skipAutoConnect: true, rot }), setHealth: () => undefined,
    });
    const k = fortSites(P)[0]!;
    const plan = fortPlan(k, P);
    const r = sub.seed({ baseId: FORT_BASE_ID, role: 'military', tier: plan.profile.tier, seed: plan.seed, x: 0, y: 0, side: P, features: [], profile: plan.profile });
    expect(r.rejectedPlace).toBe(0);
    const recs = [...registry.all()];
    const yard = recs.find((x) => x.kind === 'shipyard');
    expect(yard?.packOutput).toBe(true);
    let crates = 0;
    let minerals = 0;
    for (const x of recs) { crates += x.hold?.packed?.filter((p) => p.product === GARRISON_HULL).length ?? 0; minerals += x.minerals ?? 0; }
    expect(crates, 'no free ships').toBe(0);
    expect(minerals, 'its shipyard has materials to build the patrol').toBeGreaterThan(0);
  });
});
