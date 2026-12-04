/**
 * Where on its target a homing missile aims (owner 2026-12-01: "spread through
 * random parts of the hull for capitals"). A missile that locks a CAPITAL picks
 * one random point inside that kind's hull polygon (`shipCollisionParts`, the
 * physics collider, so the size comes from the hull itself, #18) in the target's
 * LOCAL frame, once per lock (launch and re-acquire). Each tick the server turns
 * that offset by the target's current heading and steers / proximity-fuses at
 * it, so a salvo spreads along a battleship instead of converging on its centre.
 * Anything else (fighters, drones, structures) keeps the centre: offset 0, 0.
 *
 * Pure. The pick writes two numbers onto the caller's record and allocates
 * nothing after the first pick per kind (the hull's bounding box is cached);
 * the per-tick turn is two plain-number functions (#14).
 */
import { isCapitalKindId } from './capitalHits.js';
import { shipCollisionParts, type ConvexPart } from '../geometry/shipHullDecomp.js';

/** The record fields the aim offset lives in (target-local, math frame). */
export interface MissileAimOffset {
  aimLx: number;
  aimLy: number;
}

/** Rejection-sample tries before falling back to the centre. A hull fills a
 *  large share of its bounding box, so 24 misses in a row never happen in practice. */
const MAX_TRIES = 24;

/** Per-kind bounding box of the hull parts: [minX, minY, maxX, maxY]. */
const BOX = new Map<string, readonly [number, number, number, number]>();

function hullBox(kindId: string, parts: readonly ConvexPart[]): readonly [number, number, number, number] {
  let box = BOX.get(kindId);
  if (box !== undefined) return box;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const part of parts) {
    for (const v of part) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
  }
  box = [minX, minY, maxX, maxY];
  BOX.set(kindId, box);
  return box;
}

/** True when the local point lies inside any convex CCW part of the hull. */
export function insideHull(lx: number, ly: number, parts: readonly ConvexPart[]): boolean {
  for (const poly of parts) {
    const n = poly.length;
    if (n < 3) continue;
    let inside = true;
    for (let i = 0; i < n && inside; i++) {
      const a = poly[i]!;
      const b = poly[i + 1 < n ? i + 1 : 0]!;
      // Outward normal of a CCW edge is (ey, -ex): positive ⇒ outside it.
      if ((lx - a.x) * (b.y - a.y) - (ly - a.y) * (b.x - a.x) > 0) inside = false;
    }
    if (inside) return true;
  }
  return false;
}

/**
 * Pick the aim offset for a fresh lock on a target of kind `kindId` and write
 * it to `out`. A capital gets a uniformly random point inside its hull polygon
 * (`rng` returns [0, 1)); anything else, or an unknown kind, gets 0, 0.
 */
export function pickMissileAimOffset(
  kindId: string | null | undefined, rng: () => number, out: MissileAimOffset,
): void {
  out.aimLx = 0;
  out.aimLy = 0;
  if (!isCapitalKindId(kindId)) return;
  const parts = shipCollisionParts(kindId);
  const [minX, minY, maxX, maxY] = hullBox(kindId!, parts);
  for (let t = 0; t < MAX_TRIES; t++) {
    const lx = minX + (maxX - minX) * rng();
    const ly = minY + (maxY - minY) * rng();
    if (insideHull(lx, ly, parts)) {
      out.aimLx = lx;
      out.aimLy = ly;
      return;
    }
  }
}

/** World x-offset of the local aim point on a target turned by `angle`. */
export function aimOffsetX(lx: number, ly: number, angle: number): number {
  return lx * Math.cos(angle) - ly * Math.sin(angle);
}

/** World y-offset of the local aim point on a target turned by `angle`. */
export function aimOffsetY(lx: number, ly: number, angle: number): number {
  return lx * Math.sin(angle) + ly * Math.cos(angle);
}
