import { describe, it, expect } from 'vitest';
import { GALAXY_SECTORS } from '@core/galaxy/galaxy';
import type { SectorControl, SectorLiveState } from '../../../shared-types/galaxySnapshot.js';
import {
  GalaxyFeedDiff, applyFeedDiff, applyFeedCounts, markNeighbourTerritories, regroupFlippedHex,
  type RegroupHex, type RegroupTerritory,
  DIFF_OWNER, DIFF_CONTROL, DIFF_BADGES, type DiffHex, type FeedRepaintSink,
} from './galaxyMapDiff';

/** Every sector in its own territory, so territory flags name sectors. */
const HEXES: DiffHex[] = GALAXY_SECTORS.map((s, i) => ({ sector: s, territoryIndex: i }));
const N = HEXES.length;

function line(key: string, over: Partial<SectorLiveState> = {}): SectorLiveState {
  return { key, players: 0, enemies: 0, neutrals: 0, structures: 0, owner: { factionId: 'f1', contested: false }, ...over };
}
function feed(over: Record<string, Partial<SectorLiveState>> = {}): Map<string, SectorLiveState> {
  const m = new Map<string, SectorLiveState>();
  for (const s of GALAXY_SECTORS) m.set(s.key, line(s.key, over[s.key]));
  return m;
}
const CONTROL: SectorControl = { holderShare: 60, challenger: 'f2', challengerShare: 30, trend: 0, threat: 1, flippedAtMs: null, locked: false };

/** Counts every repaint call. */
function countingSink(): FeedRepaintSink & { calls: Record<string, number>; painted: Set<number> } {
  const calls = { owner: 0, paint: 0, badges: 0, overlays: 0, outlines: 0 };
  const painted = new Set<number>();
  return {
    calls, painted,
    owner: (i) => { calls.owner++; painted.add(i); },
    paint: (i) => { calls.paint++; painted.add(i); },
    badges: (i) => { calls.badges++; painted.add(i); },
    overlays: () => { calls.overlays++; },
    outlines: () => { calls.outlines++; },
  };
}

describe('GalaxyFeedDiff', () => {
  it('marks nothing on an identical poll', () => {
    const d = new GalaxyFeedDiff(N);
    d.diff(HEXES, feed());
    expect(d.diff(HEXES, feed())).toBe(0);
    expect(d.changed).toEqual([]);
    expect(d.ownersChanged).toBe(false);
  });

  it('a poll with one changed sector repaints exactly one sector', () => {
    const d = new GalaxyFeedDiff(N);
    d.diff(HEXES, feed());
    const k = GALAXY_SECTORS[5]!.key;
    expect(d.diff(HEXES, feed({ [k]: { enemies: 3 } }))).toBe(1);
    const sink = countingSink();
    applyFeedDiff(d, HEXES, sink, new Uint8Array(N), new Uint8Array(N));
    expect([...sink.painted]).toEqual([5]);
    expect(sink.calls).toEqual({ owner: 0, paint: 0, badges: 1, overlays: 0, outlines: 0 });
  });

  it('first poll marks only sectors that differ from the freshly built (neutral, empty) look', () => {
    const d = new GalaxyFeedDiff(N);
    const m = new Map<string, SectorLiveState>();
    m.set(GALAXY_SECTORS[0]!.key, line(GALAXY_SECTORS[0]!.key, { owner: null, neutrals: 2 }));
    expect(d.diff(HEXES, m)).toBe(1);
    expect(d.mask[0]).toBe(DIFF_BADGES);
  });

  it('a control change repaints that hex fill and its territory marks only', () => {
    const d = new GalaxyFeedDiff(N);
    d.diff(HEXES, feed());
    const k = GALAXY_SECTORS[2]!.key;
    d.diff(HEXES, feed({ [k]: { control: CONTROL } }));
    expect(d.mask[2]).toBe(DIFF_CONTROL);
    const sink = countingSink();
    const overlay = new Uint8Array(N);
    applyFeedDiff(d, HEXES, sink, overlay, new Uint8Array(N));
    expect(sink.calls).toEqual({ owner: 0, paint: 1, badges: 0, overlays: 1, outlines: 0 });
    expect(overlay.reduce((a, b) => a + b, 0)).toBe(1);
    // Same meter again: unchanged. A new share: changed.
    expect(d.diff(HEXES, feed({ [k]: { control: { ...CONTROL } } }))).toBe(0);
    expect(d.diff(HEXES, feed({ [k]: { control: { ...CONTROL, holderShare: 61 } } }))).toBe(1);
    expect(d.diff(HEXES, feed())).toBe(1); // meter gone
  });

  it('an owner flip recolours that hex in place and redraws only nearby outlines', () => {
    const d = new GalaxyFeedDiff(N);
    d.diff(HEXES, feed());
    const k = GALAXY_SECTORS[7]!.key;
    d.diff(HEXES, feed({ [k]: { owner: { factionId: 'f2', contested: false } } }));
    expect(d.ownersChanged).toBe(true);
    expect(d.mask[7]).toBe(DIFF_OWNER);
    expect(d.ownerOf(7)).toBe('f2');
    const sink = countingSink();
    const outline = new Uint8Array(N);
    applyFeedDiff(d, HEXES, sink, new Uint8Array(N), outline);
    expect([...sink.painted]).toEqual([7]);
    expect(sink.calls).toEqual({ owner: 1, paint: 1, badges: 1, overlays: 1, outlines: 1 });
    const expected = new Uint8Array(N);
    markNeighbourTerritories(HEXES, HEXES[7]!, expected);
    expect(Array.from(outline)).toEqual(Array.from(expected));
    expect(outline.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(7); // the hex + at most six neighbours
    expect(outline[7]).toBe(1);
  });

  it('applyFeedCounts copies hostiles, neutrals and the combat mark', () => {
    const k = GALAXY_SECTORS[0]!.key;
    const e = { sector: { key: k }, counts: [0, 0, 4, 5], combat: false };
    applyFeedCounts(e, feed({ [k]: { enemies: 1, neutrals: 2, recentCombat: { shipsDestroyed: 1, structuresDestroyed: 0, lastEventMs: 0 } } }));
    expect(e.counts).toEqual([1, 2, 4, 5]);
    expect(e.combat).toBe(true);
  });
});

describe('regroupFlippedHex', () => {
  /** Sectors 0..2 (A) and the rest (B), linked as one chain per owner. */
  function world(): { hexes: RegroupHex[]; terr: RegroupTerritory[] } {
    const keys = ['s0', 's1', 's2', 's3', 's4', 's5'];
    const nb = (i: number) => [keys[i - 1], keys[i + 1]].filter((k): k is string => !!k);
    const hexes: RegroupHex[] = keys.map((key, i) => ({
      sector: { key, neighbours: nb(i) }, x: i * 10, y: 0, ownerId: i < 3 ? 'A' : 'B', territoryIndex: i < 3 ? 0 : 1,
    }));
    const terr: RegroupTerritory[] = [
      { ownerId: 'A', sectorKeys: ['s0', 's1', 's2'], centroid: { x: 10, y: 0 } },
      { ownerId: 'B', sectorKeys: ['s3', 's4', 's5'], centroid: { x: 40, y: 0 } },
    ];
    return { hexes, terr };
  }

  it('a flipped sector joins the new owner hover group and leaves the old one', () => {
    const { hexes, terr } = world();
    const out = { from: 0, to: 0 };
    hexes[2]!.ownerId = 'B'; // s2 sits next to B's s3
    regroupFlippedHex(2, hexes, terr, out);
    expect(out).toEqual({ from: 0, to: 1 });
    expect(terr[1]!.sectorKeys).toContain('s2');
    expect(terr[0]!.sectorKeys).not.toContain('s2');
    expect(hexes[2]!.territoryIndex).toBe(1);
    expect(terr).toHaveLength(2); // only the two affected groups changed
  });

  it('a flip touching none of the new owner sectors starts a one-hex group', () => {
    const { hexes, terr } = world();
    const out = { from: 0, to: 0 };
    hexes[0]!.ownerId = 'C';
    regroupFlippedHex(0, hexes, terr, out);
    expect(out.to).toBe(2);
    expect(terr[2]).toMatchObject({ ownerId: 'C', sectorKeys: ['s0'], centroid: { x: 0, y: 0 } });
    expect(terr[0]!.sectorKeys).toEqual(['s1', 's2']);
  });

  it('no move when the group already belongs to the owner', () => {
    const { hexes, terr } = world();
    const out = { from: 9, to: 9 };
    regroupFlippedHex(4, hexes, terr, out);
    expect(out).toEqual({ from: 1, to: 1 });
    expect(terr[1]!.sectorKeys).toEqual(['s3', 's4', 's5']);
  });
});
