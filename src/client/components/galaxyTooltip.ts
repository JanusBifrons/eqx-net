import { getSector } from '../../core/galaxy/galaxy';
import type { SectorFeature } from '../../core/galaxy/galaxy';
import type { SectorControl, SectorLiveState } from '../../shared-types/galaxySnapshot.js';
import type { RosterEntry } from '../state/storeTypes';
import { factionDisplayName } from '../../shared-types/factions.js';
import { splitChallenger } from '../render/galaxy/galaxyTerritories';
import { NEUTRAL_OWNER } from '../render/galaxy/sectorOwnership';
import { broadcastBaseLabel } from '../../shared-types/sensors/baseBroadcast.js';

/**
 * Living Galaxy Phase 6 — the content of the galaxy-map sector tooltip, derived
 * from the static graph (name / faction / features — bundled, no wire cost) plus
 * the live snapshot slice (counts / ownership). Pure + unit-tested so the React
 * tooltip stays a thin presenter. There are no raw ids here: `faction` is the
 * readable region label, never a player/entity id (UI-scope rule).
 */
export interface SectorTooltipData {
  name: string;
  /** Readable region/faction label (title-cased), never a raw id. */
  faction: string;
  status: 'Neutral' | 'Held' | 'Contested';
  /** The power pushing in (the hex's split, `splitChallenger`), by name, or null. */
  challenger: string | null;
  features: readonly SectorFeature[];
  players: number;
  enemies: number;
  neutrals: number;
  structures: number;
  /** Living World P4a — a named elite roaming here (its name), or null. */
  elite: string | null;
  /** W2a — a flagship fleet here: its name, or null. */
  capital: string | null;
  /** Sensors S9b — broadcasting bases here, one line each ("Nova · outpost",
   *  "Your base · citadel"); never a raw id. */
  bases: string[];
  /** Living World P4b — the title of the world event running here, or null. */
  event: string | null;
  /** Holder owner id (livery colour lookups only, never shown), or null. */
  holderId: string | null;
  /** The split's challenger owner id (as `challenger`), or null. */
  challengerId: string | null;
  /** The feed's live control meter, or null when the feed has none. */
  control: SectorControl | null;
}

/** Title-case a kebab/underscore/space region key for display. */
/**
 * Who holds the sector, by name. Living World P3: a robot-held sector reads as
 * robot territory. Factions F2: a power's heartland shows the power; most
 * sectors are neutral ground (the region is geography only).
 */
function factionLabel(owner: string | null, region: string): string {
  if (owner !== null) return powerName(owner);
  return `Neutral ground, ${titleCase(region)}`;
}

/** A power's display name from its owner id (never the raw id). */
export function powerName(id: string): string {
  if (id === 'robots') return 'Robot Dominion';
  return factionDisplayName(id) ?? titleCase(id);
}

/**
 * The owner line under a sector name (panel header, desktop tooltip). Reads
 * the same feed fields the hex draws from: `owner` for the holder and
 * `control` (via `splitChallenger`) for the split, so text and hex agree.
 */
export function ownerLine(tip: Pick<SectorTooltipData, 'faction' | 'status' | 'challenger'>): string {
  const holder = tip.status === 'Neutral' ? 'Neutral' : tip.faction;
  return tip.challenger !== null ? `${holder} · contested by ${tip.challenger}` : holder;
}

function challengerId(live: SectorLiveState | null): string | null {
  return splitChallenger(live?.control, live?.owner?.factionId ?? NEUTRAL_OWNER);
}

function titleCase(s: string): string {
  return s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Build the tooltip content for `sectorKey`. Returns null for an unknown key.
 * `stats` is the live `/galaxy/snapshot` slice (may be empty before the first
 * poll — counts then read 0 and status is Neutral, which is correct).
 */
export function buildSectorTooltip(
  sectorKey: string,
  stats: readonly SectorLiveState[],
  /** The viewer's playerId ("Your base"), or null. */
  me: string | null = null,
): SectorTooltipData | null {
  const sector = getSector(sectorKey);
  if (!sector) return null;
  let live: SectorLiveState | null = null;
  for (const s of stats) {
    if (s.key === sectorKey) {
      live = s;
      break;
    }
  }
  const status: SectorTooltipData['status'] = live?.owner
    ? live.owner.contested
      ? 'Contested'
      : 'Held'
    : 'Neutral';
  const challenger = challengerId(live);
  return {
    name: sector.name,
    faction: factionLabel(live?.owner?.factionId ?? null, sector.region),
    status,
    challenger: challenger !== null ? powerName(challenger) : null,
    features: sector.features,
    players: live?.players ?? 0,
    enemies: live?.enemies ?? 0,
    neutrals: live?.neutrals ?? 0,
    structures: live?.structures ?? 0,
    elite: live?.elite ?? null,
    capital: live?.capital?.name ?? null,
    bases: (live?.bases ?? []).map((b) => broadcastBaseLabel(b, me !== null && me !== '' && b.owner === me)),
    event: live?.event?.title ?? null,
    holderId: live?.owner?.factionId ?? null,
    challengerId: challenger,
    control: live?.control ?? null,
  };
}

/** One of the player's ships in a sector — the galaxy popover's clickable
 *  sub-list (Equinox Phase 7 / Item 4). `kind` is a ship-kind name (e.g.
 *  "fighter"), never a raw id (UI-scope rule). */
export interface SectorShipEntry {
  shipId: string;
  kind: string;
  isActive: boolean;
  /** Current hull (raw; the drawer card derives a % vs the kind's maxHealth). */
  health: number;
  /** Last-known sector-local position (low-cadence roster poll — NOT per-frame). */
  x: number;
  y: number;
}

/**
 * The logged-in player's ships in `sectorKey`, for the galaxy popover's
 * sub-list (the roster the top-bar panel used to show). The ACTIVE ship is
 * matched against the LIVE `currentSectorKey` — its roster `sectorKey` can be
 * stale across a transit (the server doesn't refresh it on markActive). Pure.
 */
export function shipsInSector(
  roster: readonly RosterEntry[],
  sectorKey: string,
  currentSectorKey: string | null,
): SectorShipEntry[] {
  const out: SectorShipEntry[] = [];
  for (const s of roster) {
    const key = s.isActive && currentSectorKey ? currentSectorKey : s.sectorKey;
    if (key === sectorKey) {
      out.push({ shipId: s.shipId, kind: s.kind, isActive: s.isActive, health: s.health, x: s.x, y: s.y });
    }
  }
  return out;
}
