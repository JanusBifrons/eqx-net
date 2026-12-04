/**
 * The snapshot's per-recipient swarm slices (drones' turret / shield / hp
 * slice, mined asteroids' resources): their pooled entry shapes and the
 * slot-reuse writers. Moved out of `SnapshotBroadcaster` (god-file cap, sensors
 * B1). Optional fields are cleared with `delete` on reuse so a prior
 * occupant never leaks onto the wire (#14: mutate in place).
 */

/**
 * Write `v` into a pooled wire object, or REMOVE the key when `v` is
 * undefined. Emit-when-non-default (#16) needs the key absent: both snapshot
 * encoders (Colyseus's msgpackr on the WebSocket, the WebRTC `Packr`) write an
 * own property whose value is `undefined` as the key name plus a 3-byte ext.
 * The old comments here assumed notepack.io, which skipped them; it doesn't
 * run any more. Those keys were ~8 of capital-fleet's 13 KB/s snapshot JSON
 * (2026-11-14). Alloc-free (#14); the client reads absent and undefined alike.
 */
export function setOrDrop<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined): void {
  if (v !== undefined) o[k] = v as T[K];
  else if (k in o) delete (o as Record<PropertyKey, unknown>)[k as PropertyKey];
}

export type MutableDroneEntry = {
  id: number;
  mountAngles?: number[];
  shieldDown?: boolean;
  hp?: number;
  hostile?: boolean;
  /** Per-mount charge bits + the earliest charge's start tick (emit-when-non-zero). */
  chargingMask?: number;
  chargeStartTick?: number;
  /** Per-mount charge start offsets (emit-when-non-default). */
  chargeOffsets?: number[];
  /** The AI pilot holds boost (emit-when-true). */
  boost?: boolean;
  elite?: string;
  fac?: string;
  /** W2a NPC warp-to: 1 spool, 2 run, 3 just arrived (emit-when-non-zero). */
  warp?: 1 | 2 | 3;
};

export type MutableAsteroidEntry = {
  id: number;
  resources?: number;
  resourcesMax?: number;
  mass?: number;
};

/** Write a drone slot (pooled, mutate-in-place). */
export function writeDroneSlot(
  arr: MutableDroneEntry[], i: number,
  id: number, mountAngles: number[] | undefined, shieldDown: boolean,
  hp: number | undefined, hostile: boolean, chargingMask = 0, chargeStartTick = 0, elite?: string, fac?: string,
  warp: 0 | 1 | 2 | 3 = 0, boost = false, chargeOffsets?: number[],
): void {
  const slot = arr[i];
  if (!slot) {
    const fresh: MutableDroneEntry = { id };
    if (mountAngles !== undefined) fresh.mountAngles = mountAngles;
    if (shieldDown) fresh.shieldDown = true;
    if (hp !== undefined) fresh.hp = hp;
    if (hostile) fresh.hostile = true;
    if (chargingMask !== 0) { fresh.chargingMask = chargingMask; fresh.chargeStartTick = chargeStartTick; }
    if (chargeOffsets !== undefined) fresh.chargeOffsets = chargeOffsets;
    if (boost) fresh.boost = true;
    if (elite !== undefined) fresh.elite = elite;
    if (fac !== undefined) fresh.fac = fac;
    if (warp !== 0) fresh.warp = warp;
    arr[i] = fresh;
    return;
  }
  if (chargingMask !== 0) { slot.chargingMask = chargingMask; slot.chargeStartTick = chargeStartTick; }
  else { delete slot.chargingMask; delete slot.chargeStartTick; }
  setOrDrop(slot, 'chargeOffsets', chargeOffsets);
  if (boost) slot.boost = true;
  else delete slot.boost;
  if (elite !== undefined) slot.elite = elite;
  else delete slot.elite;
  if (fac !== undefined) slot.fac = fac;
  else delete slot.fac;
  if (warp !== 0) slot.warp = warp;
  else delete slot.warp;
  slot.id = id;
  // Absent, never `undefined`: msgpackr encodes an undefined property (see
  // `setOrDrop`). Far drones carry no angles, so this was 15 B each.
  setOrDrop(slot, 'mountAngles', mountAngles);
  if (shieldDown) slot.shieldDown = true;
  else delete slot.shieldDown;
  if (hp !== undefined) slot.hp = hp;
  else delete slot.hp;
  if (hostile) slot.hostile = true;
  else delete slot.hostile;
}

/** WS-4 Phase 6 — write a MINED-asteroid resource slot (pooled, mutate-in-
 *  place, invariant #14). Mirrors `writeDroneSlot`: optional fields are
 *  cleared via `delete` on reuse so a prior occupant can't leak onto the
 *  wire. `mass` is carried but the loop omits it for now (reserved). */
export function writeAsteroidSlot(
  arr: MutableAsteroidEntry[], i: number,
  id: number, resources: number | undefined, resourcesMax: number | undefined,
  mass: number | undefined,
): void {
  const slot = arr[i];
  if (!slot) {
    const fresh: MutableAsteroidEntry = { id };
    if (resources !== undefined) fresh.resources = resources;
    if (resourcesMax !== undefined) fresh.resourcesMax = resourcesMax;
    if (mass !== undefined) fresh.mass = mass;
    arr[i] = fresh;
    return;
  }
  slot.id = id;
  if (resources !== undefined) slot.resources = resources;
  else delete slot.resources;
  if (resourcesMax !== undefined) slot.resourcesMax = resourcesMax;
  else delete slot.resourcesMax;
  if (mass !== undefined) slot.mass = mass;
  else delete slot.mass;
}
