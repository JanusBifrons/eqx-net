/** F3 S1: a Shipyard set to Pack comes back set to Pack after a restart. */
import { describe, expect, it } from 'vitest';
import { applySavedStructureFields } from './savedStructureFields.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import type { SectorSnapshotStructure } from './SectorSnapshot.js';

const storage = { restore: () => {}, restorePad: () => {}, restoreSlot: () => {} };
const base = { isConstructed: true, constructionProgress: 1, minerals: 0, storedPower: 0 } as unknown as SectorSnapshotStructure;

describe('saved shipyard output (F3 S1)', () => {
  it('restores Pack; a row without it stays Launch', () => {
    const packed = { id: 'y', kind: 'shipyard' } as StructureRecord;
    applySavedStructureFields(packed, { ...base, packOutput: true }, storage);
    expect(packed.packOutput).toBe(true);
    const launch = { id: 'z', kind: 'shipyard' } as StructureRecord;
    applySavedStructureFields(launch, base, storage);
    expect(launch.packOutput).toBeUndefined();
  });
});
