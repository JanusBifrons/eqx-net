/**
 * A gun group's range outline drawn from its turrets (owner 2026-11-28):
 * every gun measures its range from its own mount (`mountInReach`), so the
 * outline is the outer boundary of the mounts' reach circles. Drawn as the
 * convex hull of the mount points offset outward by the reach: an arc round
 * each hull vertex joined by straight tangent segments. Exact for a group
 * whose guns share one reach (every group today); with mixed reaches the
 * group's longest is used, so the outline never undersells a gun.
 *
 * Cold path `reachOutlineInto` (a kind / activation change, sprite-local);
 * per frame `drawReachOutline` turns it with the hull, allocation-free (#14).
 * Arcs go through `arcSubpath`, never moveTo + arc() (LESSONS).
 */
import type { GunGroupModel } from '../../core/combat/gunGroupModel.js';
import { convexHullCCW, type Vec2 } from '../../core/swarm/asteroidShape.js';
import { arcSubpath, type ArcPathSink } from './arcSubpath.js';

const TWO_PI = Math.PI * 2;

/**
 * `mounts`' outline into `out`, flat [localX, localY, aIn, sweep, …]: hull
 * vertices in clockwise (game, Y-up) order, each with the game-local angle
 * of its incoming edge's outward normal and the clockwise sweep to the
 * outgoing one. Returns the vertex count (0: no mounts). Cold path.
 */
export function reachOutlineInto(out: number[], mounts: GunGroupModel['groups'][number]['mounts']): number {
  out.length = 0;
  const pts: Vec2[] = [];
  for (const m of mounts) {
    const x = m.mount.localX, y = m.mount.localY;
    if (!pts.some((p) => Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9)) pts.push({ x, y });
  }
  if (pts.length === 0) return 0;
  const hull = convexHullCCW(pts).reverse(); // clockwise
  const n = hull.length;
  if (n === 1) { out.push(hull[0]!.x, hull[0]!.y, 0, TWO_PI); return 1; }
  for (let i = 0; i < n; i++) {
    const p = hull[(i + n - 1) % n]!, v = hull[i]!, q = hull[(i + 1) % n]!;
    // Clockwise polygon: the outward normal is the edge direction + 90°.
    const aIn = Math.atan2(v.y - p.y, v.x - p.x) + Math.PI / 2;
    const aOut = Math.atan2(q.y - v.y, q.x - v.x) + Math.PI / 2;
    let sweep = aIn - aOut;
    while (sweep <= 0) sweep += TWO_PI;
    while (sweep > TWO_PI) sweep -= TWO_PI;
    out.push(v.x, v.y, aIn, sweep);
  }
  return n;
}

/** `arcSubpath`'s opening moveTo becomes a lineTo, so each arc joins the
 *  previous one by its tangent segment and the outline is one closed path. */
export class OutlineJoin implements ArcPathSink {
  g: ArcPathSink | null = null;
  moveTo(x: number, y: number): void { this.g!.lineTo(x, y); }
  lineTo(x: number, y: number): void { this.g!.lineTo(x, y); }
}

/**
 * Add the outline (`count` vertices of `o`) offset by `reach` to `g` as one
 * subpath, for a hull at Pixi (cx, cy) facing game `angle` (cos `ca`, sin
 * `sa`). The caller closes and strokes. Allocates nothing.
 */
export function drawReachOutline(
  g: ArcPathSink, join: OutlineJoin, o: ReadonlyArray<number>, count: number,
  cx: number, cy: number, angle: number, ca: number, sa: number, reach: number,
): void {
  join.g = g;
  for (let i = 0; i < count; i++) {
    const lx = o[i * 4]!, ly = o[i * 4 + 1]!;
    // Sprite turns by -angle: a game-local point lands at (cx + lx·cos − ly·sin, cy − (lx·sin + ly·cos)),
    // and a game angle φ is Pixi angle −φ; a clockwise game sweep is a positive Pixi sweep.
    const vx = cx + lx * ca - ly * sa, vy = cy - (lx * sa + ly * ca);
    const a0 = -(o[i * 4 + 2]! + angle);
    if (i === 0) g.moveTo(vx + Math.cos(a0) * reach, vy + Math.sin(a0) * reach);
    arcSubpath(join, vx, vy, reach, a0, a0 + o[i * 4 + 3]!);
  }
}
