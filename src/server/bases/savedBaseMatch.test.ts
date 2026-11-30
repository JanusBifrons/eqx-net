/**
 * Teleporter roles R4 — a hub saved before link pads became Large Teleporters
 * restores its SMALL link pad as the plan's large one (`adoptPreR4LinkPads`);
 * a link pad destroyed before the save stays gone.
 */
import { describe, it, expect } from 'vitest';
import { adoptPreR4LinkPads, matchSavedBase } from './savedBaseMatch.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import type { GrownPlacement } from '../../core/bases/growBuilder.js';
import type { SectorSnapshotStructure } from '../rooms/SectorSnapshot.js';

const AT = { x: 10_000, y: -4_000 };
const placements: GrownPlacement[] = [
  { kind: 'capital', x: 0, y: 0 },
  { kind: 'solar', x: 1300, y: 0 },
  { kind: 'teleporter_large', x: 0, y: 3440, link: 'L1' },
];
const row = (kind: string, x: number, y: number, extra: Partial<SectorSnapshotStructure> = {}): SectorSnapshotStructure =>
  ({ entityId: `${kind}-${x}`, owner: 'npc:traders:hub', kind, x, y, health: getStructureKind(kind).maxHealth, ...extra }) as SectorSnapshotStructure;

describe('teleporter roles R4: a pre-R4 hub save', () => {
  it('adopts the saved small link pad as the planned Large Teleporter, keeping its state', () => {
    const small = row('teleporter', AT.x + 1300, AT.y + 1300, {
      health: getStructureKind('teleporter').maxHealth / 2, teleport: { charge: 500, rules: { shipBoards: true } },
    });
    const saved = [row('capital', AT.x, AT.y), row('solar', AT.x + 1300, AT.y), small];
    const match = matchSavedBase(placements, saved)!;
    expect(match.rows.has(2)).toBe(false);
    expect(match.unmatched).toBe(1);
    expect(adoptPreR4LinkPads(placements, saved, match)).toBe(1);
    const got = match.rows.get(2)!;
    expect(got.kind).toBe('teleporter_large');
    expect(got.teleport).toEqual(small.teleport);
    expect(got.health).toBe(getStructureKind('teleporter_large').maxHealth / 2);
    expect(match.unmatched).toBe(0);
  });

  it('a link pad destroyed before the save (no small row) stays gone', () => {
    const saved = [row('capital', AT.x, AT.y), row('solar', AT.x + 1300, AT.y)];
    const match = matchSavedBase(placements, saved)!;
    expect(adoptPreR4LinkPads(placements, saved, match)).toBe(0);
    expect(match.rows.has(2)).toBe(false);
  });

  it('a post-R4 save matches its large pad directly and adopts nothing', () => {
    const saved = [row('capital', AT.x, AT.y), row('teleporter_large', AT.x, AT.y + 3440)];
    const match = matchSavedBase(placements, saved)!;
    expect(match.rows.has(2)).toBe(true);
    expect(adoptPreR4LinkPads(placements, saved, match)).toBe(0);
  });
});
