/**
 * Sensors S9: a base's broadcast (owner-approved design). The main building
 * (the `capital` structure kind) has a Broadcast switch, ON by default; while
 * it is on, that one building is KNOWN to every side: always SEEN on every
 * side's picture on the server (locks, AI and turrets agree) and never fogged
 * on the client. The rest of the base follows the normal rules (S8 memory).
 *
 * One predicate for both sides of the wire (#15): the server reads the
 * record's `broadcastOff`, the client the room-state row's (same name).
 * Guide: docs/architecture/sensors.md "S9 capital broadcast".
 */

/** The structure kind that is a base's main building. */
export const BASE_MAIN_BUILDING_KIND = 'capital';

/** Does structure kind `kind` have the Broadcast switch? */
export function hasBroadcastSwitch(kind: string | null | undefined): boolean {
  return kind === BASE_MAIN_BUILDING_KIND;
}

/** Is this structure a broadcasting main building (KNOWN to every side)?
 *  `broadcastOff` absent = on (the default). */
export function isBroadcastingBase(kind: string | null | undefined, broadcastOff: boolean | undefined): boolean {
  return kind === BASE_MAIN_BUILDING_KIND && broadcastOff !== true;
}

// ── S9b: the galaxy-map marker ───────────────────────────────────────────
// A broadcast is KNOWN to everyone and needs no spotting, so it rides the
// galaxy feed (`SectorLiveState.bases`) whether or not a room's sensors are
// on. One builder for the server, one schema for the client (#15).

/** Rough size of a base, from its owner's building count in the sector. */
export const BASE_SIZE_IDS = ['outpost', 'base', 'citadel'] as const;
export type BaseSize = typeof BASE_SIZE_IDS[number];
/** Fewer buildings than this: an outpost. */
export const BASE_SIZE_BASE_FROM = 8;
/** At least this many buildings: a citadel. */
export const BASE_SIZE_CITADEL_FROM = 40;
/** Most broadcasting bases listed per sector on the feed (the schema's cap). */
export const MAX_BROADCAST_BASES = 8;
/** Longest base name on the feed (the schema's cap). */
export const BROADCAST_NAME_MAX = 60;
/** Longest owner id on the feed (the schema's cap); longer ones are left out. */
export const BROADCAST_OWNER_MAX = 128;

/** One broadcasting base on the galaxy feed. `owner` is the owner's side id
 *  (colour and "is it mine" only, never shown); `name` is its display name. */
export interface BroadcastBaseView {
  name: string;
  owner: string;
  size: BaseSize;
}

/** The rough size class of a base with `buildings` buildings. */
export function baseSizeOf(buildings: number): BaseSize {
  return buildings >= BASE_SIZE_CITADEL_FROM ? 'citadel' : buildings >= BASE_SIZE_BASE_FROM ? 'base' : 'outpost';
}

/** A feed entry for a broadcasting base; null when the owner id is too long
 *  for the schema (never sent, so the feed never fails to parse). */
export function broadcastBaseView(name: string, owner: string, buildings: number): BroadcastBaseView | null {
  if (owner.length === 0 || owner.length > BROADCAST_OWNER_MAX) return null;
  const n = name.length > BROADCAST_NAME_MAX ? name.slice(0, BROADCAST_NAME_MAX) : name;
  return { name: n, owner, size: baseSizeOf(buildings) };
}

const SIZE_LABEL: Record<BaseSize, string> = { outpost: 'outpost', base: 'base', citadel: 'citadel' };

/** The player-facing line for a broadcasting base ("Nova · outpost"). */
export function broadcastBaseLabel(b: BroadcastBaseView, mine: boolean): string {
  return `${mine ? 'Your base' : b.name} · ${SIZE_LABEL[b.size]}`;
}
