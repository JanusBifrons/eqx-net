/**
 * Sensors S2 client fog: the render mirror's side of `sensorFogDraw`
 * (`@shared-types/sensors/sensorFog`). The world (`FarZoomIcons`, which runs
 * right after the ship and swarm sprite passes), the labels, the edge radar
 * (`HaloRadar`) and the Contacts list (`contactRows.ts`) all ask here, so the
 * rule lives once. Guide: docs/architecture/sensors.md "S2 client fog".
 *
 * Mirror-only and allocation-free per call (#14): one Map read per entity,
 * results in a caller-owned `FogLook`. Reads only plain fields of the table
 * (`swarm`, `ships`, `elapsed`, `ghosts`), so it works on the worker
 * renderer's structured clone of the mirror too.
 */
import type { RenderMirror, ShipRenderState, SwarmRenderState } from '@core/contracts/IRenderer';
import { isCapitalKindId } from '@core/combat/capitalHits';
import { getShipKind } from '@shared-types/shipKinds';
import {
  FOG_GHOST, FOG_LIVE, ghostAlpha, ghostRingRadius, sensorFogDraw, type FogDraw,
} from '@shared-types/sensors/sensorFog';
import type { SensorGhost, SensorGhosts } from '@shared-types/sensors/sensorGhosts';
import { codeAgeSec, isFadingCode, type SensorContactTable } from '@shared-types/sensors/sensorWire';
import { isOwnedByMe } from '../render/shipOwnership';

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

function fogged(kind: string | undefined): boolean {
  return kind === undefined || !isCapitalKindId(kind); // enemy capitals stay visible until M5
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

/** A swarm entity: only NPC ships (kind 1) are ever fogged. */
export function fogOfSwarm(mirror: RenderMirror, id: number, e: SwarmRenderState, out: FogLook): FogDraw {
  out.draw = FOG_LIVE;
  const t = mirror.sensors === true && e.kind === 1 ? mirror.sensorContacts : undefined;
  if (t === undefined) return FOG_LIVE;
  const code = t.swarm.get(id);
  const d = sensorFogDraw(true, fogged(e.shipKind), code, t.elapsed);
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
  const d = sensorFogDraw(true, fogged(s.kind), code, t.elapsed);
  if (d === FOG_GHOST) fillGhost(out, t.ghosts.ships.get(key), s.x, s.y, s.angle, s.vx, s.vy, getShipKind(s.kind ?? null).radius, code!, t.elapsed);
  out.draw = d;
  return d;
}

// ── Ghost freeze: once per received list (1 Hz), never per frame ────────
let _m: RenderMirror | null = null;
let _g: SensorGhosts | null = null;
let _t: SensorContactTable | null = null;

function freezeSwarm(code: number, id: number): void {
  if (!isFadingCode(code) || _g!.swarm.has(id)) return;
  const e = _m!.swarm?.get(id);
  if (e === undefined || e.kind !== 1) return;
  _g!.swarm.set(id, _g!.take(e.x, e.y, e.angle, e.vx, e.vy, codeAgeSec(code)));
}

function freezeShip(code: number, key: string): void {
  if (!isFadingCode(code) || _g!.ships.has(key)) return;
  const s = _m!.ships.get(key);
  if (s === undefined) return;
  _g!.ships.set(key, _g!.take(s.x, s.y, s.angle, s.vx, s.vy, codeAgeSec(code)));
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
 * its current pose wound back by its fade age (where it was lost), and drop
 * the ghosts of contacts SEEN again or GONE. Off: nothing to do.
 */
export function freezeSensorGhosts(mirror: RenderMirror): void {
  const t = mirror.sensorContacts;
  if (mirror.sensors !== true || t === undefined) return;
  _m = mirror; _t = t; _g = t.ghosts;
  t.ghosts.swarm.forEach(pruneSwarm);
  t.ghosts.ships.forEach(pruneShip);
  t.swarm.forEach(freezeSwarm);
  t.ships.forEach(freezeShip);
  _m = null; _t = null; _g = null;
}
