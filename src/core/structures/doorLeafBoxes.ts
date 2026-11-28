/**
 * Solid doors on the server hit path (docs/plans/door-power.md, slice 10b).
 *
 * The server tests weapons against a gate with main-thread geometry, not the
 * worker's Rapier bodies: a gate's swarm record carries `hitParts`, CCW
 * polygons in the KIND frame (`gateColliderParts`: posts and towers, gap
 * open), hit on the one turned-polygon path (`wreckRayHit` / `wreckSweepHit`,
 * the body's turn applied there). This module appends one polygon per
 * PHYSICAL door leaf of the kind's rig (`rigs/fences.ts` GATE_DOORS_DEF /
 * AIRLOCK_DOORS_DEF) and re-poses them in place from the door positions, so a
 * shut leaf covers the gap and blocks shots (the hit lands on the gate
 * through the normal structure-damage path) while a fully open leaf sits in
 * its tower pocket and the gap is clear.
 *
 * Leaf size and travel come only from the rig def: each leaf is posed by the
 * shared rig evaluator at the door's clip time (`doorClipTime`), and its
 * polygon is its outline's bounds turned to that pose. Nothing is copied from
 * the def. Door rigs are left-right symmetric, so a mirrored building's leaves
 * are not flipped (the same union).
 */
import { rigForStructureKind } from '../articulation/rigCatalogue.js';
import { createRigPose, evaluateRig, type RigPose } from '../articulation/evaluate.js';
import type { Rig } from '../articulation/rig.js';
import type { Vec2 } from '../swarm/asteroidShape.js';
import { doorClipTime } from './doorMotion.js';
import { DOOR_POS_MAX, DOOR_POWER_LEVELS, boxPolygon, gateColliderParts } from './gateGeometry.js';

/** One kind's leaf layout, built once per kind. */
interface LeafLayout {
  readonly rig: Rig;
  readonly pose: RigPose;
  /** Reused scrub record for `evaluateRig` (rate 0: hold at `from`). */
  readonly playing: { clipId: string; startTick: number; from: number; rate: number };
  /** Rig part index per leaf (physical parts with an outline, rig order). */
  readonly part: Int16Array;
  /** Clip index that moves each leaf (0 when none does: it stays at rest). */
  readonly clipOf: Int16Array;
  /** Which door position drives each clip: 0 = A (`door`, `door-a`), 1 = B. */
  readonly clipDoor: Uint8Array;
  /** Leaf outline bounds in its own frame: x0, y0, x1, y1 per leaf. */
  readonly bounds: Float64Array;
  /** The kind has gate hit parts (`gateHitParts` non-null): only those lists
   *  carry leaf polygons (a turret's barrels are outlined parts too). */
  readonly gate: boolean;
}

const layouts = new Map<string, LeafLayout | null>();

function layoutFor(kind: string): LeafLayout | null {
  const hit = layouts.get(kind);
  if (hit !== undefined) return hit;
  const rig = rigForStructureKind(kind);
  let layout: LeafLayout | null = null;
  if (rig !== null) {
    const leaves: number[] = [];
    for (let i = 0; i < rig.partCount; i++) {
      const p = rig.parts[i]!;
      if (p.kind === 'physical' && p.outline !== undefined && p.outline.length >= 6) leaves.push(i);
    }
    if (leaves.length > 0) {
      const n = leaves.length;
      const part = Int16Array.from(leaves);
      const clipOf = new Int16Array(n);
      const bounds = new Float64Array(n * 4);
      for (let j = 0; j < n; j++) {
        const i = part[j]!;
        for (let c = 0; c < rig.clips.length; c++) {
          if (rig.clips[c]!.trackOfPart[i]! >= 0) { clipOf[j] = c; break; }
        }
        const o = rig.parts[i]!.outline!;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = 0; k + 1 < o.length; k += 2) {
          if (o[k]! < x0) x0 = o[k]!;
          if (o[k]! > x1) x1 = o[k]!;
          if (o[k + 1]! < y0) y0 = o[k + 1]!;
          if (o[k + 1]! > y1) y1 = o[k + 1]!;
        }
        bounds[j * 4] = x0; bounds[j * 4 + 1] = y0; bounds[j * 4 + 2] = x1; bounds[j * 4 + 3] = y1;
      }
      const clipDoor = new Uint8Array(rig.clips.length);
      for (let c = 0; c < rig.clips.length; c++) clipDoor[c] = rig.clips[c]!.id === 'door-b' ? 1 : 0;
      layout = {
        rig, pose: createRigPose(rig), playing: { clipId: '', startTick: 0, from: 0, rate: 0 },
        part, clipOf, clipDoor, bounds, gate: gateColliderParts(kind) !== null,
      };
    }
  }
  layouts.set(kind, layout);
  return layout;
}

/** Number of door-leaf polygons a kind's hit parts carry (0 = not a door kind). */
export function doorLeafCount(kind: string | null | undefined): number {
  if (!kind) return 0;
  const l = layoutFor(kind);
  return l === null ? 0 : l.part.length;
}

/**
 * The kind's rig is a door driven by a door segment (`doorMotion.ts`) and its
 * room-state row carries that segment, not a plain clip: a rig with a door
 * clip (`door` / `door-a`). The shield gate, the airlock and the teleporter
 * chambers. Not `doorLeafCount > 0`: a turret's barrels are outlined parts too.
 */
export function hasDoorRig(kind: string | null | undefined): boolean {
  const l = kind ? layoutFor(kind) : null;
  if (l === null) return false;
  for (const c of l.rig.clips) if (c.id === 'door' || c.id === 'door-a') return true;
  return false;
}

/**
 * The door position (0 shut .. DOOR_POS_MAX open) a kind's leaves stand at
 * with no clip record: the end of its rig's `idleClip` (a teleporter
 * chamber's doors rest OPEN), else 0 (a gate's doors rest shut).
 */
export function doorRestPos(kind: string | null | undefined): number {
  const l = kind ? layoutFor(kind) : null;
  if (l === null || l.rig.idleClip < 0) return 0;
  return Math.min(DOOR_POS_MAX, Math.round(l.rig.clips[l.rig.idleClip]!.endTick * DOOR_POWER_LEVELS));
}

/**
 * A gate's hit parts for its swarm record (spawn time, allocates once): the
 * shared static `gateColliderParts` followed by one fresh polygon per door
 * leaf (this record's own, re-posed in place), posed at rest (`doorRestPos`:
 * shut on a gate, open on a teleporter chamber). Kind frame. null ⇒ not a gate.
 */
export function gateHitParts(kind: string | null | undefined, mirror?: boolean): Vec2[][] | null {
  const fixed = gateColliderParts(kind, mirror);
  if (fixed === null) return null;
  const out = fixed.slice() as Vec2[][];
  const leaves = doorLeafCount(kind);
  if (leaves === 0) return out;
  for (let j = 0; j < leaves; j++) out.push(boxPolygon(0, 0, 0, 0));
  const rest = doorRestPos(kind);
  writeDoorLeafParts(kind!, rest, rest, out);
  return out;
}

/**
 * Re-pose the leaf polygons at the tail of `parts` (from `gateHitParts`) for
 * door positions `posA` / `posB` (0..DOOR_POS_MAX; a gate uses `posA` only).
 * Kind frame: the structure's turn is applied by the hit test. Allocation-free.
 */
export function writeDoorLeafParts(kind: string, posA: number, posB: number, parts: ReadonlyArray<ReadonlyArray<Vec2>>): void {
  const l = layoutFor(kind);
  if (l === null || !l.gate) return;
  const n = l.part.length;
  const base = parts.length - n;
  if (base < 0) return;
  const clips = l.rig.clips;
  for (let c = 0; c < clips.length; c++) {
    l.playing.clipId = clips[c]!.id;
    l.playing.from = doorClipTime(l.clipDoor[c] === 1 ? posB : posA);
    evaluateRig(l.rig, l.playing, 0, l.pose);
    for (let j = 0; j < n; j++) {
      if (l.clipOf[j] !== c) continue;
      writeLeaf(l, j, parts[base + j]!);
    }
  }
}

/** Leaf `j`'s outline bounds turned to its posed frame, as a CCW quad. */
function writeLeaf(l: LeafLayout, j: number, poly: ReadonlyArray<Vec2>): void {
  const i = l.part[j]!;
  const { x, y, cos, sin } = l.pose;
  const c = cos[i]!, s = sin[i]!, px = x[i]!, py = y[i]!;
  const b = l.bounds;
  const bx0 = b[j * 4]!, by0 = b[j * 4 + 1]!, bx1 = b[j * 4 + 2]!, by1 = b[j * 4 + 3]!;
  for (let k = 0; k < 4; k++) {
    const lx = k === 0 || k === 3 ? bx0 : bx1, ly = k < 2 ? by0 : by1;
    const v = poly[k]!;
    v.x = px + lx * c - ly * s;
    v.y = py + lx * s + ly * c;
  }
}

/** Farthest any door leaf's corner reaches from the kind's centre, shut or
 *  fully open (leaves slide in a line, so the ends bound the travel). 0 for
 *  a kind with no leaves. Built once per kind. */
export function doorLeafReach(kind: string | null | undefined): number {
  if (!kind) return 0;
  const hit = reachCache.get(kind);
  if (hit !== undefined) return hit;
  let r = 0;
  const parts = gateHitParts(kind);
  const n = doorLeafCount(kind);
  if (parts !== null && n > 0) {
    for (const pos of [0, DOOR_POS_MAX]) {
      writeDoorLeafParts(kind, pos, pos, parts);
      for (let j = parts.length - n; j < parts.length; j++) {
        for (const v of parts[j]!) r = Math.max(r, Math.hypot(v.x, v.y));
      }
    }
  }
  reachCache.set(kind, r);
  return r;
}
const reachCache = new Map<string, number>();
