/**
 * Factions F6 R3b — a raid party flies only ships its hideout has: it takes
 * packed gunships from storage on its raid yard's network, all or none,
 * leaving from the yard; the garrison's interceptors are never touched; a
 * ship home again is packed back into stock at its quality.
 */
import { describe, expect, it } from 'vitest';
import { MILITARY_BASE_ID } from '../../core/bases/galaxyBases.js';
import { npcOwner } from '../../shared-types/relations.js';
import type { StorageService } from '../cargo/StorageService.js';
import type { StructureRecord, StructureRegistry } from '../structures/StructureRegistry.js';
import { GARRISON_HULL, bankRaidHull, takeRaidHulls, unloadRaidHolds } from './garrisonStock.js';

const BAND = 'band-a';
const OWNER = npcOwner(BAND, MILITARY_BASE_ID);
const RAID = 'hull:gunship';

const rec = (id: string, kind: string, extra: Partial<StructureRecord> = {}): StructureRecord =>
  ({ id, kind, owner: OWNER, isConstructed: true, x: 0, y: 0, minerals: 0, ...extra }) as StructureRecord;

function rig(gunships: number, interceptors = 3) {
  const packed = [
    ...Array.from({ length: gunships }, (_, i) => ({ product: RAID, quality: 50 + i })),
    ...Array.from({ length: interceptors }, () => ({ product: GARRISON_HULL, quality: 60 })),
  ];
  const bay = rec('bay', 'cargo_bay', { uid: 'bay-uid', hold: { goods: {}, blueprints: [], packed } });
  const garrisonYard = rec('gy', 'shipyard', { recipe: 'build_interceptor', x: -5000, packOutput: true });
  const raidYard = rec('ry', 'shipyard', { recipe: 'build_gunship', x: 9000, y: 100, packOutput: true });
  const byId = new Map([bay, garrisonYard, raidYard].map((r) => [r.id, r]));
  const registry = { all: () => byId.values(), get: (id: string) => byId.get(id) } as unknown as StructureRegistry;
  const commits: string[][] = [];
  const transfers: Array<{ owner: string; uid: string; release: readonly string[] }> = [];
  const storage = {
    networkFor: () => [bay],
    commitChanged: (t: readonly StructureRecord[]) => { commits.push(t.map((r) => r.id)); },
    tradeTransfer: (owner: string, uid: string, spec: { release?: readonly string[] }) => { transfers.push({ owner, uid, release: spec.release ?? [] }); return { taken: { goods: {}, blueprints: [] }, overflow: { goods: { alloy: 2 }, blueprints: [] }, x: 1, y: 2 }; },
  } as unknown as StorageService;
  const h = { registry: () => registry, componentOf: () => [...byId.keys()], storage: () => storage, sectorKey: () => 'g-1-1' };
  const count = (product: string): number => bay.hold!.packed!.filter((p) => p.product === product).length;
  return { h, count, commits, raidYard, transfers };
}

describe('raid hulls from stock (F6 R3b)', () => {
  it('takes N gunships from the raid yard\'s network, all or none, leaving from that yard; the garrison keeps its interceptors', () => {
    const { h, count, commits, raidYard } = rig(3);
    expect(takeRaidHulls(BAND, 'gunship', 4, h), 'too few: nothing taken').toBeNull();
    expect(count(RAID)).toBe(3);
    expect(commits).toHaveLength(0);
    const take = takeRaidHulls(BAND, 'gunship', 2, h)!;
    expect(take.qualities, 'best crates first (takePacked)').toEqual([52, 51]);
    expect(count(RAID)).toBe(1);
    expect(count(GARRISON_HULL), 'the garrison floor is never touched').toBe(3);
    expect(commits).toEqual([['bay']]);
    expect(Math.hypot(take.x - raidYard.x, take.y - raidYard.y), 'leaves from the raid yard, not the garrison yard').toBeLessThan(5000);
  });

  it('another band, or no storage, takes nothing', () => {
    const { h, count } = rig(3);
    expect(takeRaidHulls('band-b', 'gunship', 1, h)).toBeNull();
    expect(takeRaidHulls(BAND, 'gunship', 1, { ...h, storage: () => undefined })).toBeNull();
    expect(count(RAID)).toBe(3);
  });

  it('a ship home again is packed back at its quality', () => {
    const { h, count } = rig(0, 0);
    bankRaidHull(BAND, 'gunship', 77, h);
    expect(count(RAID)).toBe(1);
    expect(takeRaidHulls(BAND, 'gunship', 1, h)!.qualities).toEqual([77]);
  });

  it('R6: a party home unloads every hold into the hideout storage in one transfer; overflow comes back to drop there', () => {
    const { h, transfers } = rig(0, 0);
    const r = unloadRaidHolds(BAND, ['s1', 's2'], h)!;
    expect(transfers).toEqual([{ owner: OWNER, uid: 'bay-uid', release: ['s1', 's2'] }]);
    expect(r).toEqual({ overflow: { goods: { alloy: 2 }, blueprints: [] }, x: 1, y: 2 });
    expect(unloadRaidHolds('band-b', ['s1'], h), 'another band has no yard here').toBeNull();
    expect(unloadRaidHolds(BAND, [], h)).toBeNull();
    expect(transfers).toHaveLength(1);
  });
});
