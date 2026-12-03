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
