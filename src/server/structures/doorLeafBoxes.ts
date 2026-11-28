/**
 * Door-leaf hit parts moved to core (`core/structures/doorLeafBoxes.ts`) so
 * the client's warp route check builds a gate's parts with the same code as
 * the server (#15). Re-exported here for the server's existing importers.
 */
export { doorLeafCount, gateHitParts, hasDoorRig, writeDoorLeafParts } from '../../core/structures/doorLeafBoxes.js';
