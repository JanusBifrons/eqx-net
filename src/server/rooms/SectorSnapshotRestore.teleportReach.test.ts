/**
 * Teleporter roles R3 — a saved pair that breaks the reach rule comes back
 * UNPAIRED (both ends when both are here) and the owner is told; a valid
 * saved pair stays paired; NPC link pads are left to `findLinkTwin` (R4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The unit config has no decorator transform: a plain stand-in for the schema class.
vi.mock('./schema/SectorState.js', () => ({ ShipState: class {} }));
vi.mock('../db/PersistenceWorker.js', () => ({ getPlayerShipStore: () => ({ get: () => null }) }));
vi.mock('../auth/AuthService.js', () => ({ getUser: () => null }));
const notify = vi.fn((_owner: string) => undefined);
const remote = new Map<string, StructureRecord>();

import { SectorSnapshotRestore, type SectorSnapshotRestoreHost } from './SectorSnapshotRestore.js';
import type { SectorSnapshotStructure } from './SectorSnapshot.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { TeleporterSubsystem, type TeleporterHooks } from '../structures/TeleporterSubsystem.js';
import { dropUnreachableSavedPairs } from '../structures/teleportReachRestore.js';

const HERE = 's1';

/** Restore `rows` into sector s1; a partner in another sector is found in
 *  `remote` (keyed `sector/uid`) as a live room would be. */
function restoreRows(rows: SectorSnapshotStructure[]): StructureRecord[] {
  const recs = new Map<string, StructureRecord>();
  let n = 0;
  const tp = new TeleporterSubsystem({
    registry: { all: () => recs.values() },
    storage: {},
    sectorKey: () => HERE,
    isPowered: () => true,
    cycleScale: () => 1,
    shipsOnPad: () => 0,
    onChanged: () => undefined,
    remoteFind: (sk: string, uid: string) => {
      const r = remote.get(`${sk}/${uid}`);
      return r ? { rec: r, sys: tp } : null;
    },
    hopsTo: () => 1,
  } as unknown as TeleporterHooks);
  const host = {
    structurePlacement: () => ({
      place: (owner: string, kind: StructureRecord['kind'], x: number) => {
        const id = `s${n++}`;
        recs.set(id, { id, uid: `u${x}`, owner, kind, x, y: 0 } as StructureRecord);
        return id;
      },
    }),
    structureRegistry: { get: (id: string) => recs.get(id), topologyDirty: false },
    storage: () => ({ restore: () => undefined, restoreSlot: () => undefined, restorePad: () => undefined }),
    teleporters: () => tp,
    notifyUnpaired: (o: string) => notify(o),
    sectorKey: () => HERE,
    swarmHealth: () => new Map(),
    structureGridTick: () => undefined,
    logger: { warn: () => undefined, error: () => undefined },
  } as unknown as SectorSnapshotRestoreHost;
  new SectorSnapshotRestore(host).restoreStructures(rows);
  return [...recs.values()];
}

/** A saved pad at x (uid `u<x>`) paired with `partner` in `sector`. */
function padRow(kind: string, x: number, sector: string, partner: string, owner = 'alice'): SectorSnapshotStructure {
  return {
    entityId: `e${x}`, owner, kind, x, y: 0, health: 100,
    isConstructed: true, constructionProgress: 100, minerals: 0, storedPower: 0,
    teleport: { partner: { sectorKey: sector, uid: partner } },
  } as SectorSnapshotStructure;
}

beforeEach(() => {
  notify.mockClear();
  remote.clear();
});

describe('restoreStructures: saved pairs obey the reach rule (teleporter roles R3)', () => {
  it('a small pad paired across sectors loads unpaired and its owner is told', () => {
    const [pad] = restoreRows([padRow('teleporter', 1, 's2', 'far')]);
    expect(pad!.tpPartner).toBeUndefined();
    expect(notify.mock.calls).toEqual([['alice']]);
  });

  it('two large pads paired in one sector both load unpaired, one notice', () => {
    const [a, b] = restoreRows([padRow('teleporter_large', 1, HERE, 'u2'), padRow('teleporter_large', 2, HERE, 'u1')]);
    expect(a!.tpPartner).toBeUndefined();
    expect(b!.tpPartner).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a small and a large pad paired in one sector both load unpaired', () => {
    const [a, b] = restoreRows([padRow('teleporter', 1, HERE, 'u2'), padRow('teleporter_large', 2, HERE, 'u1')]);
    expect(a!.tpPartner).toBeUndefined();
    expect(b!.tpPartner).toBeUndefined();
  });

  it('a large pad whose live far partner is small loads unpaired, and the far end is cleared', () => {
    const far = { id: 'f', uid: 'far', kind: 'teleporter', owner: 'alice', tpPartner: { sectorKey: HERE, uid: 'u1' } } as StructureRecord;
    remote.set('s2/far', far);
    const [pad] = restoreRows([padRow('teleporter_large', 1, 's2', 'far')]);
    expect(pad!.tpPartner).toBeUndefined();
    expect(far.tpPartner).toBeUndefined();
  });

  it('valid saved pairs stay paired: small↔small in one sector, large↔large across sectors', () => {
    remote.set('s2/far', { id: 'f', uid: 'far', kind: 'teleporter_large', owner: 'alice', tpPartner: { sectorKey: HERE, uid: 'u3' } } as StructureRecord);
    const [a, b, l] = restoreRows([
      padRow('teleporter', 1, HERE, 'u2'), padRow('teleporter', 2, HERE, 'u1'),
      padRow('teleporter_large', 3, 's2', 'far'),
    ]);
    expect(a!.tpPartner).toEqual({ sectorKey: HERE, uid: 'u2' });
    expect(b!.tpPartner).toEqual({ sectorKey: HERE, uid: 'u1' });
    expect(l!.tpPartner).toEqual({ sectorKey: 's2', uid: 'far' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a large pad with an unreachable far partner keeps its pair (its own reach fits)', () => {
    const [pad] = restoreRows([padRow('teleporter_large', 1, 's9', 'gone')]);
    expect(pad!.tpPartner).toEqual({ sectorKey: 's9', uid: 'gone' });
  });

  it('an NPC link pad is not touched (R4 re-finds its twin)', () => {
    const link = { id: 'n', uid: 'n', kind: 'teleporter', owner: 'npc:x:b1', npcLink: 'L1', tpPartner: { sectorKey: 's2', uid: 'far' } } as unknown as StructureRecord;
    const unpair = vi.fn();
    expect(dropUnreachableSavedPairs({ link: () => null, unpair }, [link], HERE, () => undefined)).toBe(0);
    expect(unpair).not.toHaveBeenCalled();
    expect(link.tpPartner).toEqual({ sectorKey: 's2', uid: 'far' });
  });
});
