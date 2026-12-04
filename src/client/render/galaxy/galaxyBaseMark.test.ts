/**
 * Sensors S9b: the galaxy map's broadcasting-base mark. The feed's optional
 * `bases` list is accepted by the client schema (older feeds without it still
 * parse); a change to it marks only that sector's badges (diffed, never a full
 * repaint); the detail pool shows the mark at badge zoom; the sector panel
 * names each base without a raw id. Guide: docs/architecture/sensors.md "S9b".
 */
import { describe, expect, it, vi } from 'vitest';
import { Container } from 'pixi.js';
import { GALAXY_SECTORS } from '@core/galaxy/galaxy';
import { GalaxySnapshotResponseSchema, type SectorLiveState } from '../../../shared-types/galaxySnapshot.js';
import { GalaxyFeedDiff, applyFeedCounts, DIFF_BADGES, type DiffHex } from './galaxyMapDiff';
import { GalaxyDetailPool, type DetailHex } from './galaxyMapDetail';
import { BADGE_MIN_PX } from './galaxyMapLod';
import { buildSectorTooltip } from '../../components/galaxyTooltip';

// Text measuring needs a DOM canvas; the fit itself is not under test here.
vi.mock('./galaxyHexDraw.js', async (orig) => ({ ...(await orig<object>()), fitSectorLabel: () => {} }));

const HEXES: DiffHex[] = GALAXY_SECTORS.map((s, i) => ({ sector: s, territoryIndex: i }));
const N = HEXES.length;
const K = GALAXY_SECTORS[5]!.key;
const BASE = { name: 'Nova', owner: 'nova', size: 'outpost' as const };

function feed(bases?: SectorLiveState['bases']): Map<string, SectorLiveState> {
  const m = new Map<string, SectorLiveState>();
  for (const s of GALAXY_SECTORS) {
    m.set(s.key, { key: s.key, players: 0, enemies: 0, neutrals: 0, structures: 0, owner: null, ...(s.key === K && bases ? { bases } : {}) });
  }
  return m;
}

describe('sensors S9b: the feed schema', () => {
  it('accepts the bases list, and a feed without it', () => {
    const line = { key: K, players: 0, enemies: 0, neutrals: 0, structures: 0, owner: null };
    const withBases = GalaxySnapshotResponseSchema.safeParse({ sectors: [{ ...line, bases: [BASE] }] });
    expect(withBases.success && withBases.data.sectors[0]!.bases).toEqual([BASE]);
    expect(GalaxySnapshotResponseSchema.safeParse({ sectors: [line] }).success).toBe(true);
    expect(GalaxySnapshotResponseSchema.safeParse({ sectors: [{ ...line, bases: [{ ...BASE, size: 'huge' }] }] }).success).toBe(false);
  });
});

describe('sensors S9b: the diff', () => {
  it('a base appearing or going repaints that one sector\'s badges, nothing else', () => {
    const d = new GalaxyFeedDiff(N);
    d.diff(HEXES, feed());
    expect(d.diff(HEXES, feed([BASE]))).toBe(1);
    const i = GALAXY_SECTORS.findIndex((s) => s.key === K);
    expect(d.changed).toEqual([i]);
    expect(d.mask[i]).toBe(DIFF_BADGES);
    expect(d.diff(HEXES, feed([BASE]))).toBe(0); // unchanged poll: no work
    expect(d.diff(HEXES, feed())).toBe(1);
  });

  it('applyFeedCounts copies the mark onto the entry', () => {
    const e = { sector: { key: K }, counts: [0, 0, 0, 0], combat: false, base: false };
    applyFeedCounts(e, feed([BASE]));
    expect(e.base).toBe(true);
    applyFeedCounts(e, feed());
    expect(e.base).toBe(false);
  });
});

describe('sensors S9b: the detail pool draws the mark at badge zoom', () => {
  it('shown with a base, hidden without', () => {
    const hexR = 40;
    const pool = new GalaxyDetailPool(hexR, 100, new Map());
    const container = new Container();
    const e: DetailHex & { base: boolean } = {
      sector: GALAXY_SECTORS[0]!, x: 0, y: 0, territoryIndex: 0, ownerId: '', counts: [0, 0, 0, 0], combat: false, base: true, labelAlpha: 1,
    };
    const scale = (BADGE_MIN_PX * 2) / (hexR * 2);
    pool.update([e], [container], 400, 300, scale, 800, 600);
    expect(pool.boundCount()).toBe(1);
    expect(pool.baseMarkShown(0)).toBe(true);
    e.base = false;
    pool.refresh(0, e);
    expect(pool.baseMarkShown(0)).toBe(false);
    pool.destroy();
  });
});

describe('sensors S9b: the sector panel lines', () => {
  it('names each base and its rough size; mine reads "Your base"', () => {
    const stats = [...feed([BASE, { name: 'Traders base', owner: 'traders', size: 'citadel' }]).values()];
    expect(buildSectorTooltip(K, stats)!.bases).toEqual(['Nova · outpost', 'Traders base · citadel']);
    expect(buildSectorTooltip(K, stats, 'nova')!.bases).toEqual(['Your base · outpost', 'Traders base · citadel']);
    expect(buildSectorTooltip(GALAXY_SECTORS[6]!.key, stats)!.bases).toEqual([]);
  });
});
