/**
 * Sensors S2 client fog: the render mirror's side of `sensorFogDraw`
 * (`@shared-types/sensors/sensorFog`). The world (`FarZoomIcons`, which runs
 * right after the ship and swarm sprite passes), the labels, the edge radar
 * (`HaloRadar`) and the Contacts list (`contactRows.ts`) all ask here, so the
 * rule lives once. Guide: docs/architecture/sensors.md "S2 client fog";
 * S8 adds other sides' structures (`fogOfStructure`, drawn from memory).
 *
 * Mirror-only and allocation-free per call (#14): one Map read per entity,
 * results in a caller-owned `FogLook`. Reads only plain fields of the table
 * (`swarm`, `ships`, `elapsed`, `ghosts`), so it works on the worker
 * renderer's structured clone of the mirror too.
 */
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import { getShipKind } from '@shared-types/shipKinds';
import {
  FOG_GHOST, FOG_HIDDEN, FOG_LIVE, STALE_STRUCTURE_ALPHA, ghostAlpha, ghostRingRadius, sensorFogDraw, type FogDraw,
} from '@shared-types/sensors/sensorFog';
import { SensorGhosts, writeSensorGhost, type SensorGhost } from '@shared-types/sensors/sensorGhosts';
import { codeAgeSec, isFadingCode, type SensorContactTable } from '@shared-types/sensors/sensorWire';
import { shooterWireEntityId } from '@shared-types/sensors/shooterWireId';
import { parseOwner } from '@shared-types/relations';
import { isBroadcastingBase } from '@shared-types/sensors/baseBroadcast';
import { isOwnedByMe } from '../render/shipOwnership';
import { rememberStructures } from './structureMemoryUpdate';
import { rememberBaseBlips } from './baseBlipUpdate';

/** Caller-owned result: how to draw, and for a ghost where and how faint. */
export interface FogLook {
  draw: FogDraw;
  /** Ghost only: the frozen last-seen pose (game space). */
  x: number;
  y: number;
  angle: number;
  /** Ghost only: the "could be here" ring radius (u). */
  ring: number;
  /** Ghost only: the pip's alpha (fades to 0 over FADE_SECONDS). */
  alpha: number;
}

export function newFogLook(): FogLook {
  return { draw: FOG_LIVE, x: 0, y: 0, angle: 0, ring: 0, alpha: 1 };
}

function fillGhost(
  out: FogLook, g: SensorGhost | undefined, x: number, y: number, angle: number, vx: number, vy: number,
  radius: number, code: number, elapsed: number,
): void {
  const age = codeAgeSec(code) + elapsed;
  out.x = g ? g.x : x;
  out.y = g ? g.y : y;
  out.angle = g ? g.angle : angle;
  out.ring = ghostRingRadius(g ? g.speed : Math.hypot(vx, vy), age, radius);
  out.alpha = ghostAlpha(age);
}

/** Sensors S8: is structure `id` on the local player's side (its owner's
 *  side, `parseOwner(owner).faction`, as the server's picture counts it)?
 *  No row yet, or no local player: not ours. */
export function structureOnMySide(mirror: RenderMirror, id: number): boolean {
  const local = mirror.localPlayerId;
  const owner = mirror.structures?.get(id)?.owner;
  return local !== null && owner !== undefined && (owner === local || parseOwner(owner).faction === parseOwner(local).faction);
}

/** Sensors S9: is structure `id` a broadcasting main building (KNOWN to
 *  every side, never fogged)? Kind from the swarm entry, switch from its
 *  room-state row (`broadcastOff`). Allocation-free. */
export function structureBroadcasting(mirror: RenderMirror, id: number): boolean {
  const st = mirror.structures?.get(id);
  return st !== undefined && isBroadcastingBase(mirror.swarm?.get(id)?.shipKind, st.broadcastOff);
}

/**
 * Sensors S8: a structure (live, or only remembered) by swarm entityId.
 * Yours, a broadcasting main building (S9), and anything your side SEES now, draw LIVE. Another side's that you
 * do not see draws as its remembered snapshot (GHOST: `out` holds the frozen
 * pose, alpha `STALE_STRUCTURE_ALPHA`, no ring); one never seen is HIDDEN.
 */
export function fogOfStructure(mirror: RenderMirror, id: number, out: FogLook): FogDraw {
  out.draw = FOG_LIVE;
  const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
  if (t === undefined || t.swarm.get(id) === 0 || structureOnMySide(mirror, id) || structureBroadcasting(mirror, id)) return FOG_LIVE;
  const m = t.memory.structures.get(id);
  if (m === undefined) { out.draw = FOG_HIDDEN; return FOG_HIDDEN; }
  out.x = m.x; out.y = m.y; out.angle = m.angle; out.ring = 0; out.alpha = STALE_STRUCTURE_ALPHA;
  out.draw = FOG_GHOST;
  return FOG_GHOST;
}

/** A swarm entity: NPC ships (kind 1) fade (S2), structures (kind 2) are
 *  remembered (S8); nothing else is ever fogged. */
export function fogOfSwarm(mirror: RenderMirror, id: number, e: SwarmRenderState, out: FogLook): FogDraw {
  if (e.kind === 2) return fogOfStructure(mirror, id, out);
  out.draw = FOG_LIVE;
  const t = mirror.sensors === true && e.kind === 1 ? mirror.sensorContacts : undefined;
  if (t === undefined) return FOG_LIVE;
  const code = t.swarm.get(id);
  const d = sensorFogDraw(true, true, code, t.elapsed);
  if (d === FOG_GHOST) fillGhost(out, t.ghosts.swarm.get(id), e.x, e.y, e.angle, e.vx, e.vy, e.radius, code!, t.elapsed);
  out.draw = d;
  return d;
}

/** A pilot hull (ACTIVE or LINGERING): yours are never fogged. Alliances have
 *  no client carrier yet (none exist), so every other player's ship is
 *  another side's, as the server's picture counts it. */
export function fogOfShip(mirror: RenderMirror, key: string, s: ShipRenderState, out: FogLook): FogDraw {
  out.draw = FOG_LIVE;
  const t = mirror.sensors === true ? mirror.sensorContacts : undefined;
  if (t === undefined || isOwnedByMe(mirror, key, s)) return FOG_LIVE;
  const code = t.ships.get(key);
  const d = sensorFogDraw(true, true, code, t.elapsed);
  if (d === FOG_GHOST) fillGhost(out, t.ghosts.ships.get(key), s.x, s.y, s.angle, s.vx, s.vy, getShipKind(s.kind ?? null).radius, code!, t.elapsed);
  out.draw = d;
  return d;
}

const _hide = newFogLook();

/** Not drawn live: hidden (GONE) or a ghost. Per-ship overlays (shield
 *  bubble, health bar, selection, tactical brackets) skip these, so nothing
 *  shows a fogged ship's real position. Allocation-free. */
export function fogHidesShip(mirror: RenderMirror, key: string, s: ShipRenderState): boolean {
  return mirror.sensors === true && fogOfShip(mirror, key, s, _hide) !== FOG_LIVE;
}

/** As `fogHidesShip`, for a swarm entity (NPC ships, and structures: a
 *  remembered one counts, since what draws is its stale snapshot, not it). */
export function fogHidesSwarm(mirror: RenderMirror, id: number, e: SwarmRenderState): boolean {
  return mirror.sensors === true && (e.kind === 1 || e.kind === 2) && fogOfSwarm(mirror, id, e, _hide) !== FOG_LIVE;
}

/** Sensors S8: how structure `id` draws (FOG_LIVE / FOG_GHOST / FOG_HIDDEN),
 *  for the passes that gate everything a structure carries (body, rig, deck
 *  paint, plates). Sensors off: FOG_LIVE. Allocation-free. */
export function structureFog(mirror: RenderMirror, id: number): FogDraw {
  return mirror.sensors === true ? fogOfStructure(mirror, id, _hide) : FOG_LIVE;
}
export { FOG_GHOST, FOG_HIDDEN, FOG_LIVE };

/** As `fogHidesShip` / `fogHidesSwarm`, by pick id (a `mirror.ships` key or
 *  `swarm-<n>`); false for an unknown id. Alloc-free (the id is parsed by hand). */
export function fogHidesId(mirror: RenderMirror, id: string): boolean {
  if (mirror.sensors !== true) return false;
  const s = mirror.ships.get(id);
  if (s !== undefined) return fogHidesShip(mirror, id, s);
  if (mirror.swarm === undefined || id.length <= 6 || !id.startsWith('swarm-')) return false;
  let n = 0;
  for (let i = 6; i < id.length; i++) {
    const c = id.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return false;
    n = n * 10 + c;
  }
  const e = mirror.swarm.get(n);
  return e !== undefined && fogHidesSwarm(mirror, n, e);
}

/**
 * Shots from the dark A: is the shooter of a shot or beam not drawn LIVE?
 * Every shooter id shape: mine (`localPlayerId`, `localShipInstanceId`)
 * never; a `mirror.ships` key (pilot playerId, parked hull shipInstanceId)
 * per `fogHidesShip`; `swarm-<eid>` or bare `<eid>` (`shooterWireEntityId`)
 * per `fogHidesSwarm`. Anything unresolved FAILS CLOSED (hidden) in a
 * sensors room. Switch off: false. Allocation-free.
 */
export function fogHidesShooter(mirror: RenderMirror, id: string): boolean {
  if (mirror.sensors !== true || id === mirror.localPlayerId || id === mirror.localShipInstanceId) return false;
  const s = mirror.ships.get(id);
  if (s !== undefined) return fogHidesShip(mirror, id, s);
  const n = shooterWireEntityId(id);
  const e = n >= 0 ? mirror.swarm?.get(n) : undefined;
  return e === undefined || fogHidesSwarm(mirror, n, e);
}

// ── Ghost freeze: once per received list (1 Hz), never per frame ────────
/** Per table: each SEEN contact's pose on its latest SEEN beat (client only,
 *  not on the mirror, so the worker clone does not carry it). */
const LAST_SEEN = new WeakMap<SensorContactTable, SensorGhosts>();
let _m: RenderMirror | null = null;
let _g: SensorGhosts | null = null;
let _l: SensorGhosts | null = null;
let _t: SensorContactTable | null = null;

/** The ghost of a newly FADING contact: its last SEEN pose when we had one;
 *  else (it arrived already FADING, e.g. a late joiner) the current pose
 *  wound back by its fade age. */
function freezeAt(last: SensorGhost | undefined, x: number, y: number, angle: number, vx: number, vy: number, code: number): SensorGhost {
  return last !== undefined
    ? _g!.take(last.x, last.y, last.angle, last.vx, last.vy, 0)
    : _g!.take(x, y, angle, vx, vy, codeAgeSec(code));
}

function freezeSwarm(code: number, id: number): void {
  if (!isFadingCode(code) || _g!.swarm.has(id)) return;
  const e = _m!.swarm?.get(id);
  if (e === undefined || e.kind !== 1) return;
  _g!.swarm.set(id, freezeAt(_l!.swarm.get(id), e.x, e.y, e.angle, e.vx, e.vy, code));
}

function freezeShip(code: number, key: string): void {
  if (!isFadingCode(code) || _g!.ships.has(key)) return;
  const s = _m!.ships.get(key);
  if (s === undefined) return;
  _g!.ships.set(key, freezeAt(_l!.ships.get(key), s.x, s.y, s.angle, s.vx, s.vy, code));
}

function recordSwarm(code: number, id: number): void {
  if (code !== 0) return;
  const e = _m!.swarm?.get(id);
  if (e === undefined || e.kind !== 1) return;
  const r = _l!.swarm.get(id);
  if (r !== undefined) writeSensorGhost(r, e.x, e.y, e.angle, e.vx, e.vy, 0);
  else _l!.swarm.set(id, _l!.take(e.x, e.y, e.angle, e.vx, e.vy, 0));
}

function recordShip(code: number, key: string): void {
  if (code !== 0) return;
  const s = _m!.ships.get(key);
  if (s === undefined) return;
  const r = _l!.ships.get(key);
  if (r !== undefined) writeSensorGhost(r, s.x, s.y, s.angle, s.vx, s.vy, 0);
  else _l!.ships.set(key, _l!.take(s.x, s.y, s.angle, s.vx, s.vy, 0));
}

function dropUnseenSwarm(r: SensorGhost, id: number): void {
  if (_t!.swarm.get(id) === 0) return;
  _l!.release(r);
  _l!.swarm.delete(id);
}

function dropUnseenShip(r: SensorGhost, key: string): void {
  if (_t!.ships.get(key) === 0) return;
  _l!.release(r);
  _l!.ships.delete(key);
}

function pruneSwarm(g: SensorGhost, id: number): void {
  const code = _t!.swarm.get(id);
  if (code !== undefined && isFadingCode(code)) return;
  _g!.release(g);
  _g!.swarm.delete(id);
}

function pruneShip(g: SensorGhost, key: string): void {
  const code = _t!.ships.get(key);
  if (code !== undefined && isFadingCode(code)) return;
  _g!.release(g);
  _g!.ships.delete(key);
}

/**
 * After a list is applied: freeze a ghost for each newly FADING contact at
 * its last SEEN pose (`freezeAt`), drop the ghosts of contacts SEEN again or
 * GONE, then record this beat's SEEN poses. Off: nothing to do.
 */
export function freezeSensorGhosts(mirror: RenderMirror): void {
  const t = mirror.sensorContacts;
  if (mirror.sensors !== true || t === undefined) return;
  let last = LAST_SEEN.get(t);
  if (last === undefined) { last = new SensorGhosts(); LAST_SEEN.set(t, last); } // once per table
  _m = mirror; _t = t; _g = t.ghosts; _l = last;
  t.ghosts.swarm.forEach(pruneSwarm);
  t.ghosts.ships.forEach(pruneShip);
  t.swarm.forEach(freezeSwarm);
  t.ships.forEach(freezeShip);
  last.swarm.forEach(dropUnseenSwarm);
  last.ships.forEach(dropUnseenShip);
  t.swarm.forEach(recordSwarm);
  t.ships.forEach(recordShip);
  _m = null; _t = null; _g = null; _l = null;
  rememberStructures(mirror); // S8: the same once-a-list cadence
  rememberBaseBlips(mirror); // S10: after S8 (a remembered building breaks a blip out)
}
