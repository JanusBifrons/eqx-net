/**
 * Ship-kind catalogue — barrel for the family split per the god-file
 * refactor plan (`docs/plans/refactor-god-files.md`, commit 4).
 *
 * Read by:
 *   - `src/core/physics/World.ts` (per-kind damping, max speed, lateral
 *     grip, thrust impulse, etc. when the worker spawns or applies input).
 *   - `src/core/ai/HostileDroneBehaviour.ts` (per-kind AI tuning — drones
 *     pick a random kind on spawn and steer with that kind's tuning).
 *   - `src/server/rooms/SectorRoom.ts` (validates the `shipKind` field on
 *     `JoinOptions`, writes it to `ShipState.kind`, threads it into the
 *     `SPAWN` worker command).
 *   - `src/server/spawn/SwarmSpawner.ts` (picks a random kind per drone).
 *   - `src/client/components/hangar/HangarWindow.tsx` and the in-game renderer
 *     (`shape` drives the polygon and colour so the picker silhouette
 *     and the in-world sprite are guaranteed identical).
 *
 * Adding a new kind: append a record to a family file (or add a new
 * family file) AND append it to `catalogueOrder.ts`'s `SHIP_KINDS_LIST`.
 * The catalogue's u8 wire index is the position in that list — only
 * append, never reorder.
 *
 * Living in `src/shared-types/` (pure TS + zod, no runtime behaviour) is
 * what lets server / core / client all read the same definitions without
 * violating the boundary invariants.
 */

// Re-export schemas + types + legacy mount templates from the family files.
export {
  ShipShapeSchema,
  ShipPolygonShapeSchema,
  ShipCompositeShapeSchema,
  ShipPartSchema,
  MountWeaponIdSchema,
  WeaponMountSchema,
  WeaponSlotSchema,
  ShipKindSchema,
  LEGACY_FORWARD_MOUNT,
  LEGACY_PRIMARY_SLOT,
} from './shipKinds/types.js';
export type {
  ShipShape,
  ShipPolygonShape,
  ShipCompositeShape,
  ShipPart,
  WeaponMount,
  WeaponSlot,
  ShipKind,
  ShipKindId,
} from './shipKinds/types.js';

// Re-export individual kind constants (per-family).
export { SCOUT, FIGHTER } from './shipKinds/fighters.js';
export { HEAVY, INTERCEPTOR, GUNSHIP } from './shipKinds/heavyClass.js';
export { MISSILE_FRIGATE } from './shipKinds/missileFrigate.js';
export { CROSSGUARD } from './shipKinds/crossguard.js';
export { HAVOK } from './shipKinds/composite/havok.js';
export { MINING_SKIFF } from './shipKinds/miningSkiff.js';
export { TORPEDO_BOMBER } from './shipKinds/torpedoBomber.js';

// Re-export the canonical-order list.
export { SHIP_KINDS_LIST } from './shipKinds/catalogueOrder.js';
export { isPilotHullKind, PILOT_HULL_KINDS_LIST, isBaseHullId, BASE_PILOT_HULL_KINDS_LIST } from './shipKinds/pilotHulls.js';

// Build the `SHIP_KINDS` keyed lookup from the canonical list. The list
// is the single source of truth for wire order; this object is a
// convenience for code that wants id-based lookup. Both must agree by
// construction (golden test snapshots both in tests/unit/shipKinds.test.ts).
import { FIGHTER, SCOUT } from './shipKinds/fighters.js';
import { HEAVY, INTERCEPTOR, GUNSHIP } from './shipKinds/heavyClass.js';
import { MISSILE_FRIGATE } from './shipKinds/missileFrigate.js';
import { CROSSGUARD } from './shipKinds/crossguard.js';
import { L_SHAPE } from './shipKinds/lShape.js';
import { HAVOK } from './shipKinds/composite/havok.js';
import { ROBOT_SQUARE, ROBOT_CIRCLE, ROBOT_HEXAGON, ROBOT_NEXUS, ROBOT_HARVESTER } from './shipKinds/robots.js';
import { CARGO_POD } from './shipKinds/cargoPod.js';
import { TRADER_HAULER } from './shipKinds/traders.js';
import { PATROL_FIGHTER } from './shipKinds/patrols.js';
import {
  DESTROYER, LIGHT_CRUISER, HEAVY_CRUISER, BATTLECRUISER, BATTLESHIP,
  DESTROYER_B, DESTROYER_C, LIGHT_CRUISER_B, LIGHT_CRUISER_C, HEAVY_CRUISER_B, HEAVY_CRUISER_C,
  BATTLECRUISER_B, BATTLECRUISER_C, BATTLESHIP_B, BATTLESHIP_C, BATTLESHIP_RAIL, HEAVY_CRUISER_BEAM, BATTLECRUISER_LANCE,
  BARGE, BARGE_LOOK_KIND,
} from './shipKinds/capitals/index.js';
import { MINING_SKIFF } from './shipKinds/miningSkiff.js';
import { TORPEDO_BOMBER } from './shipKinds/torpedoBomber.js';
import { SHIP_KINDS_LIST } from './shipKinds/catalogueOrder.js';
import type { NpcAllegianceId } from './allegiances.js';
import type { ShipKind, ShipKindId } from './shipKinds/types.js';

/**
 * Gameplay-eligible subset of the catalogue — `SHIP_KINDS_LIST` with
 * `engineeringOnly` kinds (currently `crossguard` and `el`) filtered
 * out. Consumed by the random galaxy spawn pool (`pickRandomShipKind`
 * in `src/server/spawn/SwarmSpawner.ts` and the Living World hunter-bot
 * seeder in `src/server/livingworld/director/HunterBotPool.ts`).
 *
 * Player ships and explicit `JoinOption.shipKind` spawns still see the
 * full catalogue — this filter only affects the random pickers used
 * for ambient drone seeding.
 *
 * Added 2026-05-28 after capture ilhqk6 surfaced engineering-only kinds
 * leaking into Sol Prime, producing the "square ship bigger than its
 * shield bubble" smoke report + downstream allocation/GC pressure from
 * heavy-chassis ramming-probe logging.
 */
export const GAMEPLAY_SHIP_KINDS_LIST: readonly ShipKind[] = Object.freeze(
  SHIP_KINDS_LIST.filter((k) => inRandomSpawnPool(k)),
);

/** May the random ambient pickers spawn this kind? Not engineering-only, not
 *  NPC-only, and not opted out with `randomSpawn: false` (an owned-only kind,
 *  e.g. a future mining barge, that players can still pilot). */
export function inRandomSpawnPool(k: ShipKind): boolean {
  return !k.engineeringOnly && !k.npcOnly && k.randomSpawn !== false;
}

/**
 * Kinds a PLAYER may pilot — the full catalogue minus `npcOnly` kinds (robots,
 * haulers, loot pods). Engineering kinds stay pickable (smoke-test rooms rely on
 * them). The ship picker lists this; the server's join validation
 * (`isPlayableShipKindId`) enforces it (plan peppy-jumping-pinwheel P0 —
 * hiding NPC kinds in the UI alone would let a forged join pilot a robot).
 */
export const PLAYABLE_SHIP_KINDS_LIST: readonly ShipKind[] = Object.freeze(
  SHIP_KINDS_LIST.filter((k) => !k.npcOnly),
);

/**
 * The catalogue, frozen so a typo can't mutate it at runtime. Keys are
 * the canonical ids. **The ORDER of this object literal mirrors the
 * `SHIP_KINDS_LIST` order** so `Object.values(SHIP_KINDS)` and
 * `SHIP_KINDS_LIST` agree byte-for-byte (locked by `shipKinds.test.ts`).
 * The list is the source of truth for wire-format order; this object
 * exists for id-based lookup convenience.
 */
const CATALOGUE_KINDS = Object.freeze({
  fighter: FIGHTER,
  scout: SCOUT,
  heavy: HEAVY,
  interceptor: INTERCEPTOR,
  gunship: GUNSHIP,
  'missile-frigate': MISSILE_FRIGATE,
  crossguard: CROSSGUARD,
  el: L_SHAPE,
  havok: HAVOK,
  'robot-square': ROBOT_SQUARE,
  'cargo-pod': CARGO_POD,
  'robot-circle': ROBOT_CIRCLE,
  'robot-hexagon': ROBOT_HEXAGON,
  'trader-hauler': TRADER_HAULER,
  'robot-nexus': ROBOT_NEXUS,
  'robot-harvester': ROBOT_HARVESTER,
  'patrol-fighter': PATROL_FIGHTER,
  destroyer: DESTROYER,
  'light-cruiser': LIGHT_CRUISER,
  'heavy-cruiser': HEAVY_CRUISER,
  battlecruiser: BATTLECRUISER,
  battleship: BATTLESHIP,
  'destroyer-b': DESTROYER_B,
  'destroyer-c': DESTROYER_C,
  'light-cruiser-b': LIGHT_CRUISER_B,
  'light-cruiser-c': LIGHT_CRUISER_C,
  'heavy-cruiser-b': HEAVY_CRUISER_B,
  'heavy-cruiser-c': HEAVY_CRUISER_C,
  'battlecruiser-b': BATTLECRUISER_B,
  'battlecruiser-c': BATTLECRUISER_C,
  'battleship-b': BATTLESHIP_B,
  'battleship-c': BATTLESHIP_C,
  'battleship-rail': BATTLESHIP_RAIL,
  'heavy-cruiser-beam': HEAVY_CRUISER_BEAM,
  'battlecruiser-lance': BATTLECRUISER_LANCE,
  barge: BARGE,
  'mining-skiff': MINING_SKIFF,
  'torpedo-bomber': TORPEDO_BOMBER,
} as const) satisfies Readonly<Record<string, ShipKind>>;

/** The catalogue, plus the mining-barge look kind at the very end when the
 *  dev switch `?bargeLook=` / `EQX_BARGE_LOOK` is set (`bargeLookConfig.ts`;
 *  same order as `SHIP_KINDS_LIST`). Unset, it is the catalogue as is. */
export const SHIP_KINDS: typeof CATALOGUE_KINDS = BARGE_LOOK_KIND
  ? Object.freeze({ ...CATALOGUE_KINDS, [BARGE_LOOK_KIND.id]: BARGE_LOOK_KIND })
  : CATALOGUE_KINDS;

/**
 * Catalogue stat-version. Bumped by hand whenever a kind's numerical stats
 * change (maxSpeed, maxHealth, maxAngvel, damping, grip, thrust, mount
 * positions, etc.) — anything that affects gameplay feel for a stored ship
 * picked up after a long absence.
 *
 * The kind *id* set is append-only (invariant #11), but the numbers attached
 * to each id can drift across releases. Stored `player_ships` rows record
 * the catalogue version they were saved at; on hydrate, if the version is
 * older than this constant, the per-ship `health` is clamped down to the
 * current `maxHealth` (so we never strip earned damage but never gift hull
 * above the new cap either) and other stats are read live from the
 * catalogue. See `src/server/playerShips/PlayerShipStore.ts` for the
 * hydrate path.
 *
 * Bumping rule: any PR that edits a numeric field inside `SHIP_KINDS`
 * MUST bump this value by 1 in the same PR. Mount-layout changes are not
 * auto-handled — they require a separate migration story.
 */
// 24 → 25 (2026-11-13): arcade (Micro Machines) handling + toughness layer
// (`shipScale/arcadeHandling.ts`) changes every non-capital gameplay kind's
// damping, thrust, turn rate, hull, shield and regen.
// 25 → 26 (2026-11-14): fighter, scout, heavy, robot-square, robot-circle and
// robot-hexagon nose guns become small-arc turrets (`noseTurretMount`).
// 26 → 27 (2026-11-14): energy pool ×2 for every kind (`ENERGY_POOL_MUL`,
// shipScale/defineShipKind.ts).
// Not bumped for `cargoCapacity` / `collectsLoot` / `randomSpawn` (salvage PR 13):
// the harvester's cargoCapacity 400 equals its old collector capacity and it is
// npcOnly (never a stored player ship), so no stored stat changes.
// 27 → 28 (2026-11-15): the mining barge kind appended (salvage PR 15).
// Not bumped for the player capitals (2026-11-17: the five classes and three
// fits lose `npcOnly` and gain `randomSpawn: false`): no stat changes, and
// no stored player ship was a capital before.
// 28 → 29 (2026-11-17): cargo-pod gains size classes (16 parts: size × tier).
// 29 → 30 (2026-11-18): the barge's side mounts (lasers and tractor dishes)
// swing ±45° (`SIDE_MOUNT_ARC`), not ±1.6 rad.
// 30 → 31 (2026-11-20): the mining skiff kind appended (playable base loop).
// 31 → 32 (2026-12-01): the missile frigate's two racks carry `cruise-missile`,
// not `heat-seeker` (plan ordnance cruise 4).
// 32 → 33 (2026-12-01): the torpedo bomber kind appended (plan ordnance 3c).
export const SHIP_KIND_CATALOGUE_VERSION = 33;

// The shield bubble pad is `shipTuning(kind).shieldPad` (shipScale/tuning.ts),
// and the bubble radius is `shieldBubbleRadius(kind)`. The fixed
// `SHIELD_RADIUS_PAD = 10` that lived here was removed 2026-11-10: the drawn
// aura still used it after the colliders moved to the size-scaled pad, so the
// drawn bubble matched no collider (#18).

export const DEFAULT_SHIP_KIND: ShipKindId = 'fighter';

/**
 * Legacy export: the previous build hard-coded `BOOST_MULTIPLIER` in
 * `src/core/physics/World.ts` and several tests imported it from there.
 * Re-exported here so those import sites keep resolving without churn while
 * Phase 2 migrates them. The new authoritative value is per-kind.
 */
export const BOOST_MULTIPLIER = FIGHTER.boostMultiplier;

/**
 * Resolve a (possibly missing or malformed) kind id to a concrete `ShipKind`.
 * Falls back to `DEFAULT_SHIP_KIND` on any unknown / invalid input — this is
 * deliberate so a legacy snapshot or a malformed wire packet can never crash
 * the spawn path.
 */
export function getShipKind(id: string | null | undefined): ShipKind {
  if (id != null && Object.prototype.hasOwnProperty.call(SHIP_KINDS, id)) {
    return (SHIP_KINDS as Record<string, ShipKind>)[id]!;
  }
  return (SHIP_KINDS as Record<string, ShipKind>)[DEFAULT_SHIP_KIND]!;
}

/** Does this kind carry a shield at all? `shieldMax` 0 (every capital, owner
 *  2026-11-16) ⇒ no: it is always hit and collides on its hull, its shield is
 *  reported down from spawn. The ONE test for "shieldless", never a
 *  capital branch. */
export function kindHasShield(kind: Pick<ShipKind, 'shieldMax'>): boolean {
  return kind.shieldMax > 0;
}

/** Type guard — narrows a string to `ShipKindId` if it's a known kind. */
export function isShipKindId(id: string): id is ShipKindId {
  return Object.prototype.hasOwnProperty.call(SHIP_KINDS, id);
}

/** A known kind a PLAYER may pilot (not `npcOnly`). The server's join path
 *  MUST use this, never bare `isShipKindId` (a forged join could otherwise
 *  pilot a robot / hauler / loot pod). */
export function isPlayableShipKindId(id: string): id is ShipKindId {
  return isShipKindId(id) && !getShipKind(id).npcOnly;
}

/** The allegiance a swarm entity of this kind fights for (default `'drones'`).
 *  Owner rule: ship kinds are never faction-bound — a ship's side comes from
 *  its OWNER. This kind default only labels ownerless ambient spawns (the
 *  random drone pools and the robot roster); an owned kind such as a future
 *  mining barge opts out of those pools (`randomSpawn: false`) and takes its
 *  side from its owner record, never from here. */
export function allegianceOfKind(id: string | null | undefined): NpcAllegianceId {
  return getShipKind(id).allegiance ?? 'drones';
}

/**
 * Index of a kind in `SHIP_KINDS_LIST`. Used by the swarm wire format to
 * encode a drone's kind as a `u8` byte. Returns 0 (the default kind's slot
 * if the default sits at index 0; otherwise the first kind in the list) on
 * unknown ids, so a malformed encode is decoded back to the first kind
 * rather than crashing — same forgiving stance as `getShipKind`.
 */
export function shipKindToIndex(id: ShipKindId): number {
  for (let i = 0; i < SHIP_KINDS_LIST.length; i++) {
    if (SHIP_KINDS_LIST[i]!.id === id) return i;
  }
  return 0;
}

/** Inverse of `shipKindToIndex`. Out-of-range indices fall back to default. */
export function shipKindFromIndex(index: number): ShipKindId {
  const k = SHIP_KINDS_LIST[index];
  return k ? k.id : DEFAULT_SHIP_KIND;
}
