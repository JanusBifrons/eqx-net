/**
 * Galaxy feed — the ONE shared `/galaxy/snapshot` body every viewer reads (the
 * galaxy map is the site homepage). Built from the director's existing
 * `galaxyStatsCache` (via `buildGalaxySnapshot`, recomputed on its ~1.5 s
 * control tick) plus each sector's live control meter (`liveSectorControl`),
 * serialized once, and memoised for GALAXY_FEED_INTERVAL_MS: every request in
 * the window gets the same bytes, so a CDN can cache it (`max-age` matches).
 *
 * Rebuilt lazily on the first request after the window ends: no timer, nothing
 * on any tick. The window is real time (it is an HTTP cache lifetime).
 *
 * Sensors S12: a sector whose room has the `sensors` switch on
 * (`sensorSectorKeys`) is left out of the shared body and appended per side
 * (`sideEntry`): each side's part is built at most once per window and cached,
 * so a request costs a lookup and a concatenation. No such sector: the shared
 * body alone, byte for byte as before (`isUniform`).
 */
import { GALAXY_FEED_INTERVAL_MS, type SectorControl, type SectorLiveState } from '../../shared-types/galaxySnapshot.js';
import { buildGalaxySnapshot, getGalaxyStatsProvider, type GalaxyStatsProvider } from './galaxyStatsProvider.js';
import { liveSectorControl } from './RobotTerritory.js';
import { NO_SIDE } from '../sensors/sideCounts.js';

/** Sensors S12: side parts kept per window before the cache starts over. */
const MAX_FEED_SIDES = 4096;

export interface GalaxyFeedDeps {
  provider: () => GalaxyStatsProvider | null;
  control: (sectorKey: string) => SectorControl | null;
  nowMs: () => number;
}

export class GalaxyFeed {
  private body = '';
  private builtAtMs = -Infinity;
  private builds = 0;
  /** Sensors S12: this window's switch-on entries (shared form), kept out of `body`. */
  private sidedEntries: SectorLiveState[] = [];
  private sharedCount = 0;
  private readonly sideBodies = new Map<string, string>();
  private sideBuilds = 0;

  constructor(private readonly deps: GalaxyFeedDeps) {}

  /** The serialized snapshot `side` sees (`NO_SIDE`: logged out); the same
   *  string until the window ends. One shared body when `isUniform`. */
  json(side: string = NO_SIDE): string {
    this.refresh();
    if (this.sidedEntries.length === 0) return this.body;
    let part = this.sideBodies.get(side);
    if (part === undefined) {
      if (this.sideBodies.size >= MAX_FEED_SIDES) this.sideBodies.clear();
      part = this.sidePart(side);
      this.sideBodies.set(side, part);
      this.sideBuilds++;
    }
    return this.body.slice(0, -2) + (this.sharedCount > 0 ? ',' : '') + part + ']}';
  }

  /** Sensors S12: every viewer gets the same body this window (no sector has
   *  the `sensors` switch on), so it may be cached publicly. */
  isUniform(): boolean {
    this.refresh();
    return this.sidedEntries.length === 0;
  }

  /** Side parts built (tests). */
  sideBuildCount(): number {
    return this.sideBuilds;
  }

  private refresh(): void {
    const now = this.deps.nowMs();
    if (now - this.builtAtMs < GALAXY_FEED_INTERVAL_MS) return;
    const { sectors } = this.build();
    const keys = this.deps.provider()?.sensorSectorKeys?.();
    if (keys === undefined || keys.size === 0) {
      this.sidedEntries = [];
      this.body = JSON.stringify({ sectors });
    } else {
      const shared: SectorLiveState[] = [];
      const sided: SectorLiveState[] = [];
      for (const s of sectors) (keys.has(s.key) ? sided : shared).push(s);
      this.sidedEntries = sided;
      this.sharedCount = shared.length;
      this.body = JSON.stringify({ sectors: shared });
    }
    this.sideBodies.clear();
    this.builtAtMs = now;
    this.builds++;
  }

  /** `side`'s switch-on entries, serialized and comma-joined. */
  private sidePart(side: string): string {
    const p = this.deps.provider();
    let out = '';
    for (const s of this.sidedEntries) {
      const e = p?.sideEntry?.(s, side) ?? s;
      out += (out === '' ? '' : ',') + JSON.stringify(e);
    }
    return out;
  }

  /** Rebuild count (tests). */
  buildCount(): number {
    return this.builds;
  }

  private build(): { sectors: SectorLiveState[] } {
    const { sectors } = buildGalaxySnapshot(this.deps.provider());
    const out: SectorLiveState[] = [];
    for (const s of sectors) {
      const control = this.deps.control(s.key);
      out.push(control ? { ...s, control } : s);
    }
    return { sectors: out };
  }
}

let shared: GalaxyFeed | null = null;

/** The process-wide feed `galaxyRouter` serves. */
export function getGalaxyFeed(): GalaxyFeed {
  shared ??= new GalaxyFeed({
    provider: getGalaxyStatsProvider,
    control: liveSectorControl,
    // eslint-disable-next-line no-restricted-properties -- real time: an HTTP cache lifetime, not game time
    nowMs: () => Date.now(),
  });
  return shared;
}
