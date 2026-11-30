/**
 * Command-view Target lines for SELECTED own ships (ship intent S3, owner-
 * approved plan grammar): red from the ship to its Target, solid with an
 * arrowhead while any weapon group fires at it, dashed while it does not yet;
 * when the Target is gone the line fades over
 * {@link FLEET_TARGET_LOST_FADE_SECS} to an amber cross at the last-seen
 * point. A ship with no Target slot but a LOCKED lock (a stance fight) shows
 * that lock as its Target. Replaces the white fleet lock marks.
 *
 * Drawn by `FleetOverlay` on its ONE Graphics. Data: the owner-only
 * `fleet_status` stream (`FleetOverlayShip.targetId` / `locks` /
 * `targetFiring` / `lost*`), poses from the mirror. One stroke per style
 * (one per fading mark); alloc-free per frame (#14): a mark object is made
 * only the first time a ship's Target is lost, then reused.
 */
import type { Graphics } from 'pixi.js';
import type { FleetOverlayShip, RenderMirror } from '@core/contracts/IRenderer';
import { FLEET_TARGET_LOST_FADE_SECS } from '@shared-types/messages/fleetStatusMessages';
import type { ResolvePosFn } from './selectionTargetLine.js';

/** Target line colour (the attack order red). */
export const TARGET_LINE_COLOUR = 0xff5a4a;
/** The gone-Target cross colour. */
export const TARGET_LOST_COLOUR = 0xffc23d;
export const TARGET_LINE_WIDTH = 2;
/** Not-yet-firing dash and gap, screen px. */
export const TARGET_DASH_PX = 8;
export const TARGET_GAP_PX = 6;
/** The line stops this far short of both ends, screen px. */
export const TARGET_END_TRIM_PX = 10;
/** Arrowhead length and half-width, screen px. */
const ARROW_LEN_PX = 9;
const ARROW_HALF_PX = 5;
/** Cross half-size, screen px. */
const CROSS_HALF_PX = 6;
/** Gone-Target fade, ms (UI real time; the server sends the mark this long). */
export const TARGET_LOST_FADE_MS = FLEET_TARGET_LOST_FADE_SECS * 1000;
/**
 * Longest a gone mark waits for its old Target to leave the screen before
 * the fade starts anyway, ms. The server notes the Target gone ~1.2 s before
 * this client stops drawing it (the display delay); this caps a stuck sprite.
 */
export const TARGET_LOST_HOLD_MAX_MS = 3000;
/** Draw-cost guard: segments (lines, dashes, arrow / cross strokes) per frame. */
export const MAX_TARGET_SEGMENTS = 256;

const STROKE_FIRING = { width: TARGET_LINE_WIDTH, color: TARGET_LINE_COLOUR, alpha: 0.9 };
const STROKE_WAITING = { width: TARGET_LINE_WIDTH, color: TARGET_LINE_COLOUR, alpha: 0.7 };
/** Fading strokes: alpha written per mark (one stroke each). */
const STROKE_FADE = { width: TARGET_LINE_WIDTH, color: TARGET_LINE_COLOUR, alpha: 1 };
const STROKE_CROSS = { width: TARGET_LINE_WIDTH, color: TARGET_LOST_COLOUR, alpha: 1 };

type ProjectFn = (pixiWorldX: number, pixiWorldY: number, out: { x: number; y: number }) => void;

/** Counts from the last {@link drawFleetTargetLines} pass (test / diag hook). */
export interface TargetLineCounts {
  firingLines: number;
  waitingLines: number;
  lostMarks: number;
  /** Gone marks still waiting for their old Target to leave the screen. */
  heldLines: number;
  segments: number;
}

/** `held`: the server says gone but `tid` is still drawn here; the fade
 *  (`startMs`) starts when it leaves the screen. */
interface LostMark { x: number; y: number; startMs: number; held: boolean; heldSinceMs: number; tid: string | undefined }

const _pos = { x: 0, y: 0 };
const _a = { x: 0, y: 0 };
const _b = { x: 0, y: 0 };
const _held = { x: 0, y: 0 };

/** The id the line points at: the Target slot, else a LOCKED lock. */
export function targetLineId(o: FleetOverlayShip): string | undefined {
  if (o.targetId !== undefined) return o.targetId;
  const locks = o.locks;
  if (locks === undefined) return undefined;
  for (let i = 0; i < locks.length; i++) if (locks[i]!.locked) return locks[i]!.targetId;
  return undefined;
}

/**
 * The live gone-Target marks, stamped (real-time ms) the first frame the
 * model carries a new last-seen point, so the fade runs its whole length
 * even after the server stops sending it. A new Target ends a mark.
 * The server notes a Target gone before this client stops drawing it, so a
 * mark whose old Target is still on screen is HELD (line to the Target, no
 * cross) and its fade starts the frame the Target leaves the screen, capped
 * at {@link TARGET_LOST_HOLD_MAX_MS}.
 */
export class FleetTargetMarks {
  private readonly marks = new Map<string, LostMark>();
  /** Each ship's last line target (set only on change: no per-frame alloc). */
  private readonly lastTarget = new Map<string, string>();

  /** Stamp new marks, release held ones, drop finished ones. Alloc-free unless a mark is new. */
  note(
    orders: ReadonlyMap<string, FleetOverlayShip> | null, nowMs: number,
    mirror?: RenderMirror, resolve?: ResolvePosFn,
  ): void {
    for (const id of this.marks.keys()) {
      const m = this.marks.get(id)!;
      const o = orders?.get(id);
      if (o === undefined || o.targetId !== undefined) { this.marks.delete(id); continue; }
      if (m.held) {
        const drawn = m.tid !== undefined && mirror !== undefined && resolve !== undefined && resolve(mirror, m.tid, _held);
        if (!drawn || nowMs - m.heldSinceMs >= TARGET_LOST_HOLD_MAX_MS) { m.held = false; m.startMs = nowMs; }
        continue;
      }
      if (nowMs - m.startMs >= TARGET_LOST_FADE_MS) this.marks.delete(id);
    }
    if (orders === null) return;
    for (const o of orders.values()) {
      const line = targetLineId(o);
      if (line !== undefined && this.lastTarget.get(o.id) !== line) this.lastTarget.set(o.id, line);
      if (o.lostX === undefined || o.lostY === undefined || o.targetId !== undefined) continue;
      const m = this.marks.get(o.id);
      if (m !== undefined && m.x === o.lostX && m.y === o.lostY) continue;
      const tid = this.lastTarget.get(o.id);
      const held = tid !== undefined && mirror !== undefined && resolve !== undefined && resolve(mirror, tid, _held);
      const startMs = held ? nowMs : nowMs - Math.max(0, o.lostAgeSecs ?? 0) * 1000;
      if (!held && nowMs - startMs >= TARGET_LOST_FADE_MS) continue;
      if (m === undefined) this.marks.set(o.id, { x: o.lostX, y: o.lostY, startMs, held, heldSinceMs: nowMs, tid });
      else { m.x = o.lostX; m.y = o.lostY; m.startMs = startMs; m.held = held; m.heldSinceMs = nowMs; m.tid = tid; }
    }
  }

  get(id: string): LostMark | undefined { return this.marks.get(id); }

  get size(): number { return this.marks.size; }
}

/** Pure: is there anything to draw for `selected`? (Cheap visibility test.) */
export function anyTargetLines(
  selected: ReadonlySet<string>, orders: ReadonlyMap<string, FleetOverlayShip> | null, marks: FleetTargetMarks,
): boolean {
  if (orders === null || selected.size === 0) return false;
  for (const id of selected) {
    const o = orders.get(id);
    if (o !== undefined && targetLineId(o) !== undefined) return true;
    if (marks.get(id) !== undefined) return true;
  }
  return false;
}

/**
 * Queue and stroke the Target lines of the `selected` ships: the firing pass,
 * the waiting (dashed) pass, then each fading gone-Target mark. Fills `out`.
 */
export function drawFleetTargetLines(
  g: Graphics, mirror: RenderMirror, selected: ReadonlySet<string>,
  orders: ReadonlyMap<string, FleetOverlayShip>, marks: FleetTargetMarks, nowMs: number,
  resolve: ResolvePosFn, project: ProjectFn, out: TargetLineCounts,
): void {
  out.firingLines = 0;
  out.waitingLines = 0;
  out.lostMarks = 0;
  out.heldLines = 0;
  out.segments = 0;
  pass(g, mirror, selected, orders, resolve, project, true, out);
  pass(g, mirror, selected, orders, resolve, project, false, out);
  if (marks.size > 0) lostPass(g, mirror, selected, marks, nowMs, resolve, project, out);
}

/** Trim the screen segment _a→_b at both ends into _a/_b; false when too short. */
function trimEnds(trimEnd: boolean): boolean {
  const dx = _b.x - _a.x;
  const dy = _b.y - _a.y;
  const len = Math.hypot(dx, dy);
  const span = len - TARGET_END_TRIM_PX - (trimEnd ? TARGET_END_TRIM_PX : 0);
  if (span <= 1) return false;
  const ux = dx / len;
  const uy = dy / len;
  _a.x += ux * TARGET_END_TRIM_PX;
  _a.y += uy * TARGET_END_TRIM_PX;
  _b.x = _a.x + ux * span;
  _b.y = _a.y + uy * span;
  return true;
}

function pass(
  g: Graphics, mirror: RenderMirror, selected: ReadonlySet<string>,
  orders: ReadonlyMap<string, FleetOverlayShip>, resolve: ResolvePosFn, project: ProjectFn,
  firing: boolean, out: TargetLineCounts,
): void {
  const start = out.segments;
  for (const id of selected) {
    if (out.segments >= MAX_TARGET_SEGMENTS) break;
    const o = orders.get(id);
    if (o === undefined || (o.targetFiring === true) !== firing) continue;
    const tid = targetLineId(o);
    if (tid === undefined || !resolve(mirror, id, _pos)) continue;
    project(_pos.x, -_pos.y, _a);
    if (!resolve(mirror, tid, _pos)) continue;
    project(_pos.x, -_pos.y, _b);
    if (!trimEnds(true)) continue;
    const dx = _b.x - _a.x;
    const dy = _b.y - _a.y;
    const span = Math.hypot(dx, dy);
    const ux = dx / span;
    const uy = dy / span;
    if (firing) {
      g.moveTo(_a.x, _a.y).lineTo(_b.x, _b.y);
      // Arrowhead at the Target end: two strokes back from the tip.
      const bx = _b.x - ux * ARROW_LEN_PX;
      const by = _b.y - uy * ARROW_LEN_PX;
      g.moveTo(bx - uy * ARROW_HALF_PX, by + ux * ARROW_HALF_PX).lineTo(_b.x, _b.y)
        .lineTo(bx + uy * ARROW_HALF_PX, by - ux * ARROW_HALF_PX);
      out.segments += 2;
      out.firingLines++;
      continue;
    }
    for (let d = 0; d < span && out.segments < MAX_TARGET_SEGMENTS; d += TARGET_DASH_PX + TARGET_GAP_PX) {
      const e = Math.min(span, d + TARGET_DASH_PX);
      g.moveTo(_a.x + ux * d, _a.y + uy * d).lineTo(_a.x + ux * e, _a.y + uy * e);
      out.segments++;
    }
    out.waitingLines++;
  }
  if (out.segments > start) g.stroke(firing ? STROKE_FIRING : STROKE_WAITING);
}

function lostPass(
  g: Graphics, mirror: RenderMirror, selected: ReadonlySet<string>, marks: FleetTargetMarks,
  nowMs: number, resolve: ResolvePosFn, project: ProjectFn, out: TargetLineCounts,
): void {
  for (const id of selected) {
    if (out.segments + 3 > MAX_TARGET_SEGMENTS) break;
    const m = marks.get(id);
    if (m === undefined) continue;
    if (m.held) {
      // The server says gone, but the Target is still drawn here: keep the line to it, no cross yet.
      if (m.tid === undefined || !resolve(mirror, id, _pos)) continue;
      project(_pos.x, -_pos.y, _a);
      if (!resolve(mirror, m.tid, _pos)) continue;
      project(_pos.x, -_pos.y, _b);
      if (!trimEnds(true)) continue;
      g.moveTo(_a.x, _a.y).lineTo(_b.x, _b.y);
      STROKE_FADE.alpha = 0.9;
      g.stroke(STROKE_FADE);
      out.segments++;
      out.heldLines++;
      continue;
    }
    const t = (nowMs - m.startMs) / TARGET_LOST_FADE_MS;
    if (t < 0 || t >= 1) continue;
    project(m.x, -m.y, _b);
    const cx = _b.x;
    const cy = _b.y;
    // The line fades out over the window; the cross holds, then fades in its last half.
    if (resolve(mirror, id, _pos)) {
      project(_pos.x, -_pos.y, _a);
      if (trimEnds(true)) {
        g.moveTo(_a.x, _a.y).lineTo(_b.x, _b.y);
        STROKE_FADE.alpha = 0.9 * (1 - t);
        g.stroke(STROKE_FADE);
        out.segments++;
      }
    }
    g.moveTo(cx - CROSS_HALF_PX, cy - CROSS_HALF_PX).lineTo(cx + CROSS_HALF_PX, cy + CROSS_HALF_PX);
    g.moveTo(cx - CROSS_HALF_PX, cy + CROSS_HALF_PX).lineTo(cx + CROSS_HALF_PX, cy - CROSS_HALF_PX);
    STROKE_CROSS.alpha = Math.min(1, 2 * (1 - t));
    g.stroke(STROKE_CROSS);
    out.segments += 2;
    out.lostMarks++;
  }
}
