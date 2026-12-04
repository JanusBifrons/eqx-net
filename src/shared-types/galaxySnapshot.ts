/**
 * Live per-sector galaxy state — the shape returned by `GET /galaxy/snapshot`
 * (Living Galaxy Phase 3) and consumed by the client's galaxy-map poll.
 *
 * Cross-zone contract: pure TS + zod only. The COUNTS are live (aggregated by
 * the `LivingWorldDirector` from every galaxy room on its ~1.5 s control tick).
 * OWNERSHIP is **cosmetic/static in v1** — `owner.factionId` is the sector's
 * static region faction baked in `galaxy.ts`, `contested` is always `false`.
 *
 * FUTURE (the stable seam — do not change the shape, fill it in):
 *   - derive `owner` from the StructureRegistry (the dominant Capital holder);
 *   - set `contested` when >1 base owner holds structures in a sector;
 *   - then named NPC factions; then a conquest flip.
 * See docs/architecture/living-galaxy.md for the expansion ladder.
 */
import { z } from 'zod';
import { WorldEventViewSchema, type WorldEventView } from './worldEvents.js';
import {
  BASE_SIZE_IDS, BROADCAST_NAME_MAX, BROADCAST_OWNER_MAX, MAX_BROADCAST_BASES, type BroadcastBaseView,
} from './sensors/baseBroadcast.js';

/** Ownership/control of a sector. Cosmetic/static in v1 (see file header). */
export interface SectorOwner {
  /** v1: the static per-region faction id from `galaxy.ts` (a GALAXY_FACTIONS id). */
  factionId: string;
  /** v1: always false. FUTURE: true when multiple base owners coexist. */
  contested: boolean;
}

/**
 * Recent-combat tally for a sector (Equinox Phase 9 item 5) — the galaxy map's
 * "fighting happened here recently" indicator + the drawer event breakdown. The
 * SERVER windows this (default 5 min) and sends `null`/omits it when quiet, so
 * the client shows the icon purely on `recentCombat` being present.
 */
export interface RecentCombat {
  /** Player + drone (NPC ship) hulls destroyed within the recent window. */
  shipsDestroyed: number;
  /** Structures (incl. bases) destroyed within the recent window. */
  structuresDestroyed: number;
  /** Server epoch ms of the most recent event (best-effort recency; cross-clock,
   *  so don't use for precise client timing — the field's presence already means
   *  "within the window"). */
  lastEventMs: number;
}

/** One shared feed cadence (ms): the server rebuilds the `/galaxy/snapshot`
 *  body this often (and sends `Cache-Control: max-age` of the same), and the
 *  client polls the snapshot + presence on it. Never real-time. */
export const GALAXY_FEED_INTERVAL_MS = 10_000;

/** Galaxy feed — a sector's live control meter (`core/territory/sectorControl`),
 *  omitted when no meter is running. Shares are 0..100. */
export interface SectorControl {
  /** The holder's share (0 when neutral). */
  holderShare: number;
  /** The strongest side working against the holder (the leader when neutral), or null. */
  challenger: string | null;
  challengerShare: number;
  /** −1 holder losing ground, 0 steady, +1 gaining. */
  trend: -1 | 0 | 1;
  /** 0 calm … 3 about to fall (`controlThreat`). */
  threat: 0 | 1 | 2 | 3;
  /** Server game-time ms of the last holder change this process saw, or null. */
  flippedAtMs: number | null;
  /** The holder has a live lock here (Territory Lock or the robot nexus). */
  locked: boolean;
}

export interface SectorLiveState {
  /** Stable sector key (matches `GalaxySector.key`). */
  key: string;
  /** Active player hulls in the sector room. */
  players: number;
  /** Hostile drones (kind 1) — drones hostile to a present player (an active
   *  wave). Roaming neutral squads are NOT counted here (they're `neutrals`). */
  enemies: number;
  /** Neutral roaming drones (kind 1, not hostile to any present player). */
  neutrals: number;
  /** Placed structures (StructureRegistry count). */
  structures: number;
  /** Ownership/faction control. v1: the static region faction (never null while
   *  every sector has a region); the seam supports `null` = unclaimed for the
   *  future derived-ownership model. */
  owner: SectorOwner | null;
  /** Recent-combat tally, or null/absent when the sector has been quiet within
   *  the window. Additive (optional) — pre-Phase-9 producers simply omit it. */
  recentCombat?: RecentCombat | null;
  /** Living World P4a — the name of a named ELITE roaming this sector, or
   *  null/absent. Additive (optional). */
  elite?: string | null;
  /** W2a — a flagship fleet in this sector (capital sighted): its name and
   *  class. Additive (optional). */
  capital?: { name: string; kind: string } | null;
  /** Living World P4b — the world event running in this sector, or null/absent. */
  event?: WorldEventView | null;
  /** Galaxy feed — the live control meter; absent with no meter. Additive. */
  control?: SectorControl;
  /** Sensors S9b — broadcasting bases here (main building's Broadcast on):
   *  KNOWN to everyone, so listed whatever the room's sensors switch. Absent
   *  with none. Additive (optional). */
  bases?: BroadcastBaseView[];
}

export interface GalaxySnapshotResponse {
  sectors: SectorLiveState[];
}

// Response schemas (server OUTPUT, parsed by the client) use zod's default strip,
// never .strict(): an older client ignores fields added after it was built
// instead of rejecting the whole snapshot (which blanks the map).
export const SectorOwnerSchema = z
  .object({
    factionId: z.string(),
    contested: z.boolean(),
  });

export const RecentCombatSchema = z
  .object({
    shipsDestroyed: z.number().int().nonnegative(),
    structuresDestroyed: z.number().int().nonnegative(),
    lastEventMs: z.number().nonnegative(),
  });

export const SectorControlSchema = z
  .object({
    holderShare: z.number().min(0).max(100),
    challenger: z.string().max(64).nullable(),
    challengerShare: z.number().min(0).max(100),
    trend: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
    threat: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    flippedAtMs: z.number().nullable(),
    locked: z.boolean(),
  });

export const BroadcastBaseViewSchema = z
  .object({
    name: z.string().max(BROADCAST_NAME_MAX),
    owner: z.string().min(1).max(BROADCAST_OWNER_MAX),
    size: z.enum(BASE_SIZE_IDS),
  });

export const SectorLiveStateSchema = z
  .object({
    key: z.string(),
    players: z.number().int().nonnegative(),
    enemies: z.number().int().nonnegative(),
    neutrals: z.number().int().nonnegative(),
    structures: z.number().int().nonnegative(),
    owner: SectorOwnerSchema.nullable(),
    // Additive (Equinox Phase 9 item 5) — optional + nullable so pre-Phase-9
    // producers (and the quiet case) validate unchanged.
    recentCombat: RecentCombatSchema.nullable().optional(),
    // P4a — additive, optional.
    elite: z.string().max(60).nullable().optional(),
    // W2a — additive, optional.
    capital: z.object({ name: z.string().max(60), kind: z.string().max(40) }).nullable().optional(),
    // P4b — additive, optional.
    event: WorldEventViewSchema.nullable().optional(),
    // Galaxy feed — additive, optional.
    control: SectorControlSchema.optional(),
    // Sensors S9b — additive, optional (accepted before any server sends it).
    bases: z.array(BroadcastBaseViewSchema).max(MAX_BROADCAST_BASES).optional(),
  });

export const GalaxySnapshotResponseSchema = z
  .object({
    sectors: z.array(SectorLiveStateSchema),
  });

/** One minute-sample of a sector's control (`GET /galaxy/sector/:key/history`). */
export interface SectorHistorySample {
  /** Server game-time ms of the sample. */
  atMs: number;
  holder: string | null;
  holderShare: number;
}

/** Oldest first; at most an hour (60 one-minute samples). */
export interface SectorHistoryResponse {
  key: string;
  samples: SectorHistorySample[];
}

export const SectorHistoryResponseSchema = z
  .object({
    key: z.string(),
    samples: z.array(
      z.object({ atMs: z.number(), holder: z.string().nullable(), holderShare: z.number().min(0).max(100) }),
    ),
  });
