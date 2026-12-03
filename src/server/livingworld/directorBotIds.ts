/**
 * Director-owned bot id prefixes (Living World P1b, plan peppy-jumping-pinwheel).
 *
 * Every allegiance director mints its bots under its own prefix so squads,
 * persisted rows and incoming banners never collide. Code that classifies an
 * id as "an NPC bot" (attacker classification, missile splash kind, XP) MUST go
 * through `isDirectorBotId` rather than a hard-coded `lwbot-` check, or a new
 * director's bots would be mistaken for players.
 */

export const DRONE_BOT_ID_PREFIX = 'lwbot-';
export const ROBOT_BOT_ID_PREFIX = 'rbot-';
/** P2 — trade haulers (owned by the `TradeDirector`, not a squad director). */
export const HAULER_ID_PREFIX = 'hauler-';
/** T2 — NPC base-to-base convoy haulers. Starts with `hauler-` on purpose:
 *  every hauler rule (spill on death, director-bot classification) applies. */
export const CONVOY_HAULER_ID_PREFIX = 'hauler-convoy-';

/** P4a — named elites (owned by the `EliteDirector`); mirrors `ELITE_ID_PREFIX`. */
export const ELITE_BOT_ID_PREFIX = 'elite-';
/** P4b — world-event NPCs (owned by the `EventDirector`); mirrors `EVENT_ID_PREFIX`. */
export const EVENT_BOT_ID_PREFIX = 'event-';
/** v4 M2 — a garrison's patrol ships (owned by the room's `PatrolSubsystem`). */
export const PATROL_BOT_ID_PREFIX = 'patrol-';
/** W2a — a flagship fleet's capital + escorts (owned by the `FlagshipDirector`). */
export const FLAGSHIP_BOT_ID_PREFIX = 'flagship-';

/** True for any director-owned NPC id (drone, robot, trade hauler, elite or event NPC). Alloc-free. */
export function isDirectorBotId(id: string): boolean {
  return id.startsWith(DRONE_BOT_ID_PREFIX) || id.startsWith(ROBOT_BOT_ID_PREFIX)
    || id.startsWith(HAULER_ID_PREFIX) || id.startsWith(ELITE_BOT_ID_PREFIX)
    || id.startsWith(EVENT_BOT_ID_PREFIX) || id.startsWith(PATROL_BOT_ID_PREFIX)
    || id.startsWith(FLAGSHIP_BOT_ID_PREFIX);
}

/** A flagship fleet's ship (capital or escort). Alloc-free. */
export function isFlagshipBotId(id: string): boolean {
  return id.startsWith(FLAGSHIP_BOT_ID_PREFIX);
}

export function isHaulerId(id: string): boolean {
  return id.startsWith(HAULER_ID_PREFIX);
}

/** A squad director's bot (drone or robot hunter): the ships a
 *  `LivingWorldDirector` pool owns. Alloc-free. */
export function isSquadBotId(id: string): boolean {
  return id.startsWith(DRONE_BOT_ID_PREFIX) || id.startsWith(ROBOT_BOT_ID_PREFIX);
}
