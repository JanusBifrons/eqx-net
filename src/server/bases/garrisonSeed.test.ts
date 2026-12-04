/**
 * F3 S3 — a seeded military base: its garrison Shipyard is built, packs what
 * it builds, holds its bound interceptor blueprint, and the base starts with
 * one packed interceptor per patrol ship. A saved base from before garrison
 * yards gains its yard in place (with that first stock); on a newer save a
 * missing yard was destroyed and stays gone.
 */
import { describe, expect, it } from 'vitest';
import { StructureRegistry } from '../structures/StructureRegistry.js';
import { StructurePlacementSubsystem } from '../structures/StructurePlacementSubsystem.js';
import { isGarrisonYard, isRaidYard } from '../../core/bases/growBase.js';
import { MINOR_FACTIONS } from '../../shared-types/factions.js';
import type { SectorSnapshotStructure } from '../rooms/SectorSnapshot.js';
import { NpcBaseSubsystem, garrisonShipCount, type NpcBaseSpec } from './NpcBaseSubsystem.js';
import { GARRISON_HULL } from './garrisonStock.js';
import { adoptBaseYards, adoptGarrisonYards } from './savedBaseMatch.js';

function rig() {
  const registry = new StructureRegistry();
  registry.deck = true;
  let n = 0;
  const placement = new StructurePlacementSubsystem({
    spawnStructure: () => true,
    seedHealth: () => undefined,
    despawn: () => undefined,
    clamp: (x, y) => ({ x, y }),
    nextId: () => `s${n++}`,
    structureUid: (_o, kind, x, y) => `uid-${kind}-${x}-${y}`,
    registry,
  });
  const sub = new NpcBaseSubsystem({
    registry,
    place: (owner, kind, x, y, rot) => placement.place(owner, kind, x, y, { skipAutoConnect: true, rot }),
    setHealth: () => undefined,
  });
  const spec: NpcBaseSpec = { baseId: 'mil', role: 'military', tier: 'settlement', seed: 11, x: 0, y: 0, side: 'core', features: [] };
  return { registry, sub, spec };
}

const crates = (registry: StructureRegistry): number => {
  let k = 0;
  for (const r of registry.all()) k += r.hold?.packed?.filter((p) => p.product === GARRISON_HULL).length ?? 0;
  return k;
};

describe('a seeded garrison (F3 S3)', () => {
  it('builds its garrison Shipyard in Pack mode, with its blueprint, and starts with a patrol of crates', () => {
    const { registry, sub, spec } = rig();
    const r = sub.seed(spec);
    expect(r.rejectedPlace).toBe(0);
    const yards = [...registry.all()].filter((x) => x.kind === 'shipyard');
    expect(yards).toHaveLength(1);
    expect(yards[0]!.isConstructed).toBe(true);
    expect(yards[0]!.packOutput).toBe(true);
    expect(yards[0]!.recipe).toBe('build_interceptor');
    expect(yards[0]!.blueprint?.bound).toBe(true);
    expect(crates(registry)).toBe(garrisonShipCount('settlement'));
  });

  it('a pre-yard save gains the yard and its first crates; a newer save keeps a lost yard gone', () => {
    // Saved rows for every piece but the yard (as an older save has them).
    const first = rig();
    const grown = first.sub.grow(first.spec);
    const yardAt = grown.placements.findIndex(isGarrisonYard);
    expect(yardAt).toBeGreaterThanOrEqual(0);
    const rows = new Map<number, SectorSnapshotStructure>();
    grown.placements.forEach((p, i) => { if (i !== yardAt) rows.set(i, { kind: p.kind, x: p.x, y: p.y, health: 1 } as unknown as SectorSnapshotStructure); });
    const match = { at: { x: 0, y: 0 }, rows, unmatched: 0 };

    expect([...adoptGarrisonYards(grown.placements, match, false)], 'newer save: stays gone').toEqual([]);
    const fresh = adoptGarrisonYards(grown.placements, match, true);
    expect([...fresh]).toEqual([yardAt]);

    const old = rig();
    old.sub.seed(old.spec, grown, rows, fresh);
    const yard = [...old.registry.all()].find((x) => x.kind === 'shipyard');
    expect(yard?.packOutput).toBe(true);
    expect(crates(old.registry)).toBe(garrisonShipCount('settlement'));

    const lost = rig();
    lost.sub.seed(lost.spec, grown, rows);
    expect([...lost.registry.all()].some((x) => x.kind === 'shipyard')).toBe(false);
    expect(crates(lost.registry), 'a saved base never mints stock').toBe(0);
  });

  it('F6 R3: a raider hideout seeds a raid Shipyard in Pack mode; a pre-R3 save gains it in place', () => {
    const band = MINOR_FACTIONS.find((f) => f.specialty === 'raider')!.id;
    const first = rig();
    const spec: NpcBaseSpec = { ...first.spec, side: band };
    const grown = first.sub.grow(spec);
    const raidAt = grown.placements.findIndex(isRaidYard);
    expect(raidAt, 'a hideout grows a raid yard').toBeGreaterThanOrEqual(0);
    first.sub.seed(spec);
    const raid = [...first.registry.all()].find((x) => x.kind === 'shipyard' && x.recipe === 'build_gunship');
    expect(raid?.packOutput).toBe(true);
    expect(rig().sub.grow(first.spec).placements.some(isRaidYard), 'a non-raider garrison has none').toBe(false);

    const rows = new Map<number, SectorSnapshotStructure>();
    grown.placements.forEach((p, i) => { if (i !== raidAt) rows.set(i, { kind: p.kind, x: p.x, y: p.y, health: 1 } as unknown as SectorSnapshotStructure); });
    const match = { at: { x: 0, y: 0 }, rows, unmatched: 0 };
    expect([...adoptBaseYards(grown.placements, match, false, false)], 'newer save: stays gone').toEqual([]);
    expect([...adoptBaseYards(grown.placements, match, false, true)], 'pre-R3 save: gains it').toEqual([raidAt]);
  });
});
