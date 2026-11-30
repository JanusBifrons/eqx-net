/**
 * Cold sectors D4 — a cargo pad's jump lands on a pad in an unloaded sector
 * (owner pick, 2026-11-30): the far pad was recorded at unload with the
 * storage it unloads into (`coldTrade`), the cargo unloads there at once as
 * the live pad's arrival pulse would, what does not fit waits on the pad, and
 * the far pad's old load comes back, all in one hold group.
 */
import { describe, expect, it } from 'vitest';
import { ColdSectorRoom } from './coldSectorRoom.js';
import { StorageService } from '../cargo/StorageService.js';
import { holdCapacityOf, structureUid } from '../cargo/storageHolds.js';
import { HoldStore } from '../cargo/HoldStore.js';
import { padRowUid } from '../cargo/tradeNetwork.js';
import { StructureRegistry, type StructureRecord } from '../structures/StructureRegistry.js';
import { structureKindToIndex, type StructureKindId } from '../../shared-types/structureKinds.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';

const NEAR = GALAXY_SECTORS[1]!.key;
const FAR = GALAXY_SECTORS[2]!.key;
const OWNER = 'face0000-0000-4000-8000-000000000009';
const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

function rec(sector: string, id: string, kind: StructureKindId, x: number): StructureRecord {
  return {
    id, owner: OWNER, kind, subtypeIndex: structureKindToIndex(kind), x, y: 0, radius: 20,
    isConstructed: true, constructionProgress: 0, constructionCost: 0, isDeconstructing: false,
    minerals: 0, storedPower: 0, level: 1, uid: structureUid(sector, OWNER, kind, x, 0),
  };
}

/** A pad and a cargo bay on one grid in `sector`, on the shared hold store. */
function base(holds: HoldStore, sector: string) {
  const registry = new StructureRegistry();
  const svc = new StorageService({ holdStore: holds, registry, sectorKey: () => sector, componentOf: () => ['pad', 'bay'] });
  const pad = rec(sector, 'pad', 'teleporter', 0);
  const bay = rec(sector, 'bay', 'cargo_bay', 100);
  registry.add(pad);
  registry.add(bay);
  return { svc, pad, bay };
}

function setup() {
  const holds = new HoldStore({ persistence: () => SINK });
  const near = base(holds, NEAR);
  const far = base(holds, FAR);
  far.bay.hold = { goods: { alloy: 5 }, blueprints: [] };
  far.svc.flushDirty();
  // The far pad's own load, waiting to come over.
  holds.commit([{
    holderUid: padRowUid(far.pad.uid!), holderType: 'fitted', ownerId: OWNER, sectorKey: FAR,
    x: 0, y: 0, hold: { goods: { core: 2 }, blueprints: [] }, expiresAt: null,
  }], [], true);
  // The far sector unloads: its stand-in reads the record taken then.
  const room = new ColdSectorRoom(FAR, far.svc.coldTrade(), holds);
  return { holds, near, far, room };
}

describe('cold sectors D4: a cargo pad jumps to an unloaded sector', () => {
  it('the cargo unloads into the far storage and the far pad load comes back, in one group', () => {
    const t = setup();
    t.near.pad.padHold = { goods: { alloy: 30 }, blueprints: [] };
    let groups = 0;
    const commit = t.holds.commit.bind(t.holds);
    t.holds.commit = (p, d, c, o) => { groups++; return commit(p, d, c, o); };

    const end = t.room.coldPad(t.far.pad.uid!);
    expect(end).not.toBeNull();
    t.near.svc.padSwapCold(t.near.pad, end!);

    expect(groups).toBe(1);
    expect(t.near.pad.padHold?.goods).toEqual({ core: 2 });
    expect(t.holds.get(padRowUid(t.near.pad.uid!))?.hold.goods).toEqual({ core: 2 });
    expect(t.holds.get(t.far.bay.uid!)?.hold.goods).toEqual({ alloy: 35 });
    expect(t.holds.get(t.far.bay.uid!)?.sectorKey).toBe(FAR);
    expect(t.holds.get(padRowUid(t.far.pad.uid!))).toBeUndefined();
  });

  it('what does not fit waits on the far pad', () => {
    const t = setup();
    const sent = holdCapacityOf(t.far.bay); // more than the bay can weigh in
    t.near.pad.padHold = { goods: { alloy: sent }, blueprints: [] };
    t.near.svc.padSwapCold(t.near.pad, t.room.coldPad(t.far.pad.uid!)!);
    const stored = t.holds.get(t.far.bay.uid!)?.hold.goods.alloy ?? 0;
    const left = t.holds.get(padRowUid(t.far.pad.uid!));
    expect(stored).toBeGreaterThan(5);
    expect(left?.hold.goods.alloy).toBeGreaterThan(0);
    expect(stored + (left?.hold.goods.alloy ?? 0)).toBe(sent + 5); // nothing lost
    expect(left?.sectorKey).toBe(FAR);
  });

  it('an empty near pad still brings the far load back', () => {
    const t = setup();
    t.near.svc.padSwapCold(t.near.pad, t.room.coldPad(t.far.pad.uid!)!);
    expect(t.near.pad.padHold?.goods).toEqual({ core: 2 });
    expect(t.holds.get(padRowUid(t.far.pad.uid!))).toBeUndefined();
    expect(t.holds.get(t.far.bay.uid!)?.hold.goods).toEqual({ alloy: 5 });
  });

  it('only a cargo pad is a cold far end', () => {
    const t = setup();
    expect(t.room.coldPad(t.far.bay.uid!)).toBeNull();
    expect(t.room.coldPad('nope')).toBeNull();
  });
});
