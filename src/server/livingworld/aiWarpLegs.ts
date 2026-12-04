/**
 * Bigger sectors Z3 — AI pilots warp their long legs (owner 2026-12-02: "That's
 * crazy that they don't use warp inside a sector?! They absolutely should").
 *
 * One rule for every director that sends a ship somewhere far inside a sector
 * (trade haulers, convoy haulers, roaming hunter squads): a leg longer than
 * `aiWarpLegMin(kind)` goes through the SAME bot warp the flagship fleets use
 * (`LivingWorldRoom.warpBot`: route check with its near-side stop, landing
 * point, spool → run → drop, the ship out of the world while it runs); a
 * shorter one is flown. No second warp: this only decides WHEN to ask for it.
 *
 * Control cadence only (the directors' ~1 s loops), never the 60 Hz tick.
 */
import { engagementProfile } from '../../core/ai/pilot/engagementProfile.js';
import { sectorCutField, sectorSites, type SectorSite } from '../../core/galaxy/sectorSites.js';
import { newWarpTarget, warpStopMargin, warpTargetFor, WARP_MIN_DISTANCE } from '../../core/galaxy/warpTarget.js';
import { CoarseFieldMap } from '../../core/nav/coarseField.js';
import { cutFieldOpts } from '../../core/terrain/chunkStreamer.js';
import { WARP_MIN_TURN, WARP_SPEED, WARP_SPOOL_TICKS } from '../../core/physics/warpDrive.js';
import { SOLAR_SECTORS } from '../../shared-types/sectorBounds.js';
import { roleSensorRange } from '../../shared-types/sensors/sensorRanges.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

/** A leg warps when it is longer than this many times the ship's own radar
 *  range (`roleSensorRange`, the AI pilot's sighting range). Twice its radar:
 *  the destination is well out of sight, so this is a trip, not a hop within
 *  the area the pilot is watching or fighting in (those stay flown). */
export const AI_WARP_LEG_RADAR_MUL = 2;

/** Worst-case wind-up of an AI warp (s): the spool (`WARP_SPOOL_TICKS`) plus a
 *  half turn at the slowest spool turn rate (`WARP_MIN_TURN`), which is how
 *  long the slowest hull can hold its spool to face the jump. */
export const AI_WARP_WINDUP_S = WARP_SPOOL_TICKS / 60 + Math.PI / WARP_MIN_TURN;

/** The most of a warped leg its time budget lets the ship fly at sub-light
 *  (u): a leg's own short last stretch, or a detour round a rock field or a
 *  base that stopped the warp at its near side. 50 km is the width of a deck
 *  base's whole pocket four times over (`DECK_BASE_POCKET_HALF_EXTENT`), so a
 *  detour round anything in the way fits; past it the leg would be a second
 *  trip, and a new leg (with its own warp) starts from wherever it is. */
export const AI_WARP_FLY_BUDGET_CAP = 50_000;

const legMinCache = new Map<string, number>();

/** The shortest leg a ship of `kindId` warps (u): `AI_WARP_LEG_RADAR_MUL` ×
 *  its radar, and never under the warp's own `WARP_MIN_DISTANCE`. Cached. */
export function aiWarpLegMin(kindId: string): number {
  let v = legMinCache.get(kindId);
  if (v === undefined) {
    const k = getShipKind(kindId);
    v = Math.max(WARP_MIN_DISTANCE, AI_WARP_LEG_RADAR_MUL * roleSensorRange(k.aiRole, engagementProfile(k).fireRange));
    legMinCache.set(kindId, v);
  }
  return v;
}

/** Is a leg of `dist` (u) long enough for a ship of `kindId` to warp? */
export function aiLegWarps(kindId: string, dist: number): boolean {
  return dist > aiWarpLegMin(kindId);
}

/**
 * Time budget (ms) for a leg of `dist` (u) by a ship of `kindId`, flown at
 * `flySpeed` (u/s, a director's deliberately slow budget speed): a short leg
 * is `dist / flySpeed`; a long one is the warp's wind-up and run plus at most
 * `AI_WARP_FLY_BUDGET_CAP` flown. So a 1,700 km leg (10× sectors) gets about
 * 5 min, not 2.4 h, and a 170 km one (today) about 5 min, not 14 min.
 */
export function aiLegBudgetMs(kindId: string, dist: number, flySpeed: number, fieldShort = 0): number {
  if (!aiLegWarps(kindId, dist)) return (dist / flySpeed) * 1000;
  const flown = Math.max(Math.min(dist, AI_WARP_FLY_BUDGET_CAP), fieldShort);
  return (AI_WARP_WINDUP_S + dist / WARP_SPEED + flown / flySpeed) * 1000;
}

/** Expected travel time (ms) of a leg at the ship's top speed, warping when
 *  long: the paced leg of a sector nobody is simulating (its ships don't fly). */
export function aiLegTravelMs(kindId: string, dist: number, fieldShort = 0): number {
  const v = getShipKind(kindId).maxSpeed;
  if (!aiLegWarps(kindId, dist)) return (dist / v) * 1000;
  return (WARP_SPOOL_TICKS / 60 + dist / WARP_SPEED + fieldShort / v) * 1000;
}

/** Sector field maps by key, a few at a time (~300 KB each; built in ms). */
const FIELD_MAPS = new Map<string, CoarseFieldMap | null>();
const FIELD_MAPS_MAX = 16;
const fieldShortScratch = newWarpTarget();

function fieldMapOf(sectorKey: string): CoarseFieldMap | null {
  let m = FIELD_MAPS.get(sectorKey);
  if (m !== undefined) { FIELD_MAPS.delete(sectorKey); FIELD_MAPS.set(sectorKey, m); return m; }
  const cf = SOLAR_SECTORS ? sectorCutField(sectorKey, true) : null;
  m = null;
  if (cf !== null) { m = new CoarseFieldMap(); m.build(cutFieldOpts(cf.seed, cf.clearings)); }
  if (FIELD_MAPS.size >= FIELD_MAPS_MAX) FIELD_MAPS.delete(FIELD_MAPS.keys().next().value!);
  FIELD_MAPS.set(sectorKey, m);
  return m;
}

/**
 * How far short of (toX, toY) a `kindId` ship's warp from (fromX, fromY) in
 * sector `sectorKey` stops at the near side of the sector's rock field (u):
 * the stretch it flies after the drop (a warp never crosses rock, owner rule;
 * the same `warpTargetFor` and field map as the room's `WarpRouteCheck`).
 * 0 for a clear line, a short leg, or a sector without a field. Control
 * cadence only (a leg's start), never per tick.
 */
export function aiWarpFieldShort(sectorKey: string | null, kindId: string, fromX: number, fromY: number, toX: number, toY: number): number {
  if (sectorKey === null || !aiLegWarps(kindId, Math.hypot(toX - fromX, toY - fromY))) return 0;
  const field = fieldMapOf(sectorKey);
  if (field === null) return 0;
  const short = fieldShortOf(field, kindId, fromX, fromY, toX, toY);
  // A leg that goes round by an open site (`aiWarpDetour`) flies nothing.
  return short > AI_WARP_FLY_BUDGET_CAP && aiWarpDetour(sectorKey, kindId, fromX, fromY, toX, toY, detourScratch) ? 0 : short;
}

/** The raw stretch the field cuts off a warp from (fromX, fromY) to (toX, toY) (u), detours aside. */
export function aiWarpFieldBlock(sectorKey: string, kindId: string, fromX: number, fromY: number, toX: number, toY: number): number {
  const field = fieldMapOf(sectorKey);
  return field === null ? 0 : fieldShortOf(field, kindId, fromX, fromY, toX, toY);
}

function fieldShortOf(field: CoarseFieldMap, kindId: string, fromX: number, fromY: number, toX: number, toY: number): number {
  const t = warpTargetFor(toX, toY, fromX, fromY, field, null, warpStopMargin(getShipKind(kindId)), fieldShortScratch);
  return t.blocked ? Math.hypot(toX - t.x, toY - t.y) : 0;
}

const SITES = new Map<string, readonly SectorSite[]>();
const detourScratch = { x: 0, y: 0 };

/**
 * F6 R8 (take 5: a raid party crawled 900 km through a hideout sector's rock
 * field at sub-light, 28 min): a long leg whose warp line the field blocks
 * goes round by one of the sector's own open sites (its gates and pockets,
 * `sectorSites`), as a pilot would plot it: the site with a clear warp line
 * from here AND a clear one on to (toX, toY), shortest way round first.
 * Writes the site to `out`; false when no site clears both lines (the ship
 * flies the field, as before) or the sector has no field. Field only: the
 * room's own route check still stops each warp short of a structure. Leg
 * starts on the control cadence, never per tick.
 */
export function aiWarpDetour(sectorKey: string | null, kindId: string, fromX: number, fromY: number, toX: number, toY: number, out: { x: number; y: number }): boolean {
  if (sectorKey === null) return false;
  const field = fieldMapOf(sectorKey);
  if (field === null) return false;
  let sites = SITES.get(sectorKey);
  if (sites === undefined) { sites = sectorSites(sectorKey); SITES.set(sectorKey, sites); }
  const min = aiWarpLegMin(kindId);
  let best = Infinity;
  for (const s of sites) {
    const a = Math.hypot(s.x - fromX, s.y - fromY);
    const b = Math.hypot(toX - s.x, toY - s.y);
    if (a <= min || a + b >= best) continue;
    if (fieldShortOf(field, kindId, fromX, fromY, s.x, s.y) > 0) continue;
    if (b > min && fieldShortOf(field, kindId, s.x, s.y, toX, toY) > 0) continue;
    best = a + b; out.x = s.x; out.y = s.y;
  }
  return best < Infinity;
}

/** The room calls a leg needs (SectorRoom and the cold stand-in answer them). */
export interface AiLegRoom {
  setBotMoveTarget(botId: string, x: number, y: number): void;
  warpBot?(botId: string, x: number, y: number): boolean;
  botWarpPhase?(botId: string): 0 | 1 | 2 | 3;
}

/** What `aiTravelTo` did: sent a warp, left one running, or flew. */
export type AiLegMove = 'warp' | 'warping' | 'fly';

/** Is `botId` spooling or on its run (an NPC warp under way)? */
export function aiWarpUnderWay(room: AiLegRoom, botId: string): boolean {
  const p = room.botWarpPhase?.(botId) ?? 0;
  return p === 1 || p === 2;
}

/**
 * Send `botId` (a `kindId` ship at (fromX, fromY)) on its leg to (x, y): while
 * a warp is under way, leave it be; a long leg asks for the room's bot warp
 * (which may stop at the near side of a field or structure, or refuse when
 * that is too close) and points the move target at the real destination so
 * the ship flies the rest after the drop; otherwise (short, refused, or no
 * warp in this room) it flies. Re-called every control tick, so a leg that a
 * near-side stop cut short warps again once its line is clear. Given its
 * `sectorKey`, a leg the field blocks by more than `AI_WARP_FLY_BUDGET_CAP`
 * warps first to an open site round it (`aiWarpDetour`); the next call warps
 * on from there.
 */
export function aiTravelTo(room: AiLegRoom, botId: string, kindId: string, fromX: number, fromY: number, x: number, y: number, sectorKey: string | null = null): AiLegMove {
  if (aiWarpUnderWay(room, botId)) return 'warping';
  let move: AiLegMove = 'fly';
  if (room.warpBot !== undefined && aiLegWarps(kindId, Math.hypot(x - fromX, y - fromY))) {
    const field = sectorKey !== null ? fieldMapOf(sectorKey) : null;
    const via = field !== null && fieldShortOf(field, kindId, fromX, fromY, x, y) > AI_WARP_FLY_BUDGET_CAP
      && aiWarpDetour(sectorKey, kindId, fromX, fromY, x, y, detourScratch);
    if (room.warpBot(botId, via ? detourScratch.x : x, via ? detourScratch.y : y)) move = 'warp';
  }
  room.setBotMoveTarget(botId, x, y);
  return move;
}

/** A room that can also read a ship's pose (a group warp keeps its shape). */
export interface AiGroupLegRoom extends AiLegRoom {
  getBotPose(botId: string): { x: number; y: number; angle: number } | null;
}

/**
 * A group's long leg (a roaming hunter squad's flock): the leader (`members[0]`,
 * a `kindId` ship at (leaderX, leaderY)) warps to (x, y) and, in the same
 * control tick, every other member warps to the spot it holds from the leader
 * now, round (x, y), so the group spools together and drops in its own shape,
 * as a flagship's escorts drop round their flagship. Each drop still goes
 * through the room's route check and landing point. False (nothing sent) for
 * a short leg, a room without the warp, or a leader whose warp was refused.
 */
export function aiWarpGroup(
  room: AiGroupLegRoom, members: readonly string[], kindId: string,
  leaderX: number, leaderY: number, x: number, y: number,
): boolean {
  const leaderId = members[0];
  if (leaderId === undefined || room.warpBot === undefined) return false;
  if (!aiLegWarps(kindId, Math.hypot(x - leaderX, y - leaderY))) return false;
  if (!room.warpBot(leaderId, x, y)) return false;
  for (let i = 1; i < members.length; i++) {
    const id = members[i]!;
    const p = room.getBotPose(id);
    if (p === null || aiWarpUnderWay(room, id)) continue;
    // Its flock follow stays: after the drop it flocks on the leader again.
    room.warpBot(id, x + p.x - leaderX, y + p.y - leaderY);
  }
  return true;
}
