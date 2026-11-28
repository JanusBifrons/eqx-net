/**
 * A gun group's coverage stencil (owner 2026-11-28): the area its guns can
 * hit is the UNION of each mount's swing sector, measured from the mount
 * (never the ship centre): apex at the mount, radius its reach, over its
 * arc. Built once as exact boundary pieces (straight limit edges + reach
 * arcs), so the overlay fills it with ONE subtle fill (overlaps never stack)
 * and strokes ONE hairline edge round it. The same union at a smaller radius
 * gives the distance markers: its reach-arc pieces, inside the stencil.
 *
 * Cold path only (a kind / activation change); allocation is fine here. All
 * geometry is hull-local game space (Y-up, math angles: 0 = +x, CCW).
 * A mount at bearing b fires along (-sin b, cos b), i.e. math angle b + π/2.
 */
import type { GunGroupModel } from '../../core/combat/gunGroupModel.js';

const TWO_PI = Math.PI * 2;
const EPS = 1e-3;
const JOIN_TOL = 1e-2;

/** One swing sector: apex (x, y), radius r, math angles [lo, lo + span]; span ≥ 2π = all round. */
export interface Sector { x: number; y: number; r: number; lo: number; span: number }

/** Piece kinds in a flat piece list (stride `PIECE_STRIDE`). */
export const PIECE_SEG = 0;
export const PIECE_ARC = 1;
/** [kind, a, b, c, d, e]: seg = x0, y0, x1, y1, -; arc = cx, cy, r, a0, sweep (CCW > 0). */
export const PIECE_STRIDE = 6;
/** Loop records, flat [firstPiece, pieceCount, isHole (0/1), outerLoop], stride 4.
 *  Each outer loop is followed by its holes. */
export const LOOP_STRIDE = 4;

/** A union's closed boundary, hull-local. */
export interface StencilShape { readonly pieces: number[]; readonly loops: number[]; loopCount: number }

type Mounts = GunGroupModel['groups'][number]['mounts'];

const mod2pi = (a: number): number => { const m = a % TWO_PI; return m < 0 ? m + TWO_PI : m; };

/**
 * `mounts`' sectors at radius `radius` (null: each mount's own reach; a
 * mount whose reach is ≤ `radius` is left out). Mounts on one spot are
 * merged into one sector per disjoint arc run.
 */
export function groupSectors(mounts: Mounts, radius: number | null): Sector[] {
  const spots: Array<{ x: number; y: number; r: number; arcs: Array<[number, number]>; full: boolean }> = [];
  for (const m of mounts) {
    if (radius !== null && m.reach <= radius) continue;
    const r = radius ?? m.reach;
    if (r <= 0) continue;
    const x = m.mount.localX, y = m.mount.localY;
    let s = spots.find((p) => Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9);
    if (!s) { s = { x, y, r, arcs: [], full: false }; spots.push(s); }
    if (r > s.r) s.r = r;
    if (m.arcMax - m.arcMin >= TWO_PI - 1e-6) { s.full = true; continue; }
    if (m.arcMax - m.arcMin < 1e-6) continue; // a fixed gun covers a line, no area (its aim wedge still shows)
    const lo = mod2pi(m.baseAngle + m.arcMin + Math.PI / 2);
    s.arcs.push([lo, lo + (m.arcMax - m.arcMin)]);
  }
  const out: Sector[] = [];
  for (const s of spots) {
    if (s.full) { out.push({ x: s.x, y: s.y, r: s.r, lo: 0, span: TWO_PI }); continue; }
    const a = s.arcs.sort((p, q) => p[0] - q[0]);
    const merged: Array<[number, number]> = [];
    for (const [lo, hi] of a) {
      const last = merged[merged.length - 1];
      if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
      else merged.push([lo, hi]);
    }
    // Across the 2π seam.
    while (merged.length > 1 && merged[merged.length - 1]![1] - TWO_PI >= merged[0]![0]) {
      const [lo, hi] = merged.pop()!;
      merged[0] = [lo - TWO_PI, Math.max(merged[0]![1], hi - TWO_PI)];
    }
    if (merged.some(([lo, hi]) => hi - lo >= TWO_PI - 1e-6)) { out.push({ x: s.x, y: s.y, r: s.r, lo: 0, span: TWO_PI }); continue; }
    for (const [lo, hi] of merged) out.push({ x: s.x, y: s.y, r: s.r, lo, span: hi - lo });
  }
  return out;
}

/** A boundary piece of one sector, CCW round it. */
interface Piece { kind: number; v: [number, number, number, number, number]; sector: number }

function sectorPieces(s: Sector, si: number): Piece[] {
  if (s.span >= TWO_PI) return [{ kind: PIECE_ARC, v: [s.x, s.y, s.r, 0, TWO_PI], sector: si }];
  const hi = s.lo + s.span;
  const ax = s.x + Math.cos(s.lo) * s.r, ay = s.y + Math.sin(s.lo) * s.r;
  const bx = s.x + Math.cos(hi) * s.r, by = s.y + Math.sin(hi) * s.r;
  return [
    { kind: PIECE_SEG, v: [s.x, s.y, ax, ay, 0], sector: si },
    { kind: PIECE_ARC, v: [s.x, s.y, s.r, s.lo, s.span], sector: si },
    { kind: PIECE_SEG, v: [bx, by, s.x, s.y, 0], sector: si },
  ];
}

function pointAt(p: Piece, t: number): [number, number] {
  const v = p.v;
  if (p.kind === PIECE_SEG) return [v[0] + (v[2] - v[0]) * t, v[1] + (v[3] - v[1]) * t];
  const a = v[3] + v[4] * t;
  return [v[0] + Math.cos(a) * v[2], v[1] + Math.sin(a) * v[2]];
}

/** Arc parameter of a point on the arc's circle, or NaN when off the arc. */
function arcParam(p: Piece, x: number, y: number): number {
  const v = p.v;
  const off = mod2pi(Math.atan2(y - v[1], x - v[0]) - v[3]);
  const tol = 1e-9;
  if (off <= v[4] + tol) return Math.min(1, off / v[4]);
  if (off >= TWO_PI - tol) return 0;
  return NaN;
}

/** Parameters along `a` where it crosses `b`. */
function crossings(a: Piece, b: Piece, out: number[]): void {
  const u = a.v, w = b.v;
  if (a.kind === PIECE_SEG && b.kind === PIECE_SEG) {
    const rx = u[2] - u[0], ry = u[3] - u[1], sx = w[2] - w[0], sy = w[3] - w[1];
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-12) return;
    const qx = w[0] - u[0], qy = w[1] - u[1];
    const t = (qx * sy - qy * sx) / den, s = (qx * ry - qy * rx) / den;
    if (t > -1e-9 && t < 1 + 1e-9 && s > -1e-9 && s < 1 + 1e-9) out.push(t);
    return;
  }
  if (a.kind === PIECE_SEG) {
    // Segment a vs circle of arc b.
    const dx = u[2] - u[0], dy = u[3] - u[1], fx = u[0] - w[0], fy = u[1] - w[1];
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - w[2] * w[2];
    const disc = B * B - 4 * A * C;
    if (A < 1e-18 || disc < 0) return;
    const sq = Math.sqrt(disc);
    for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
      if (t < -1e-9 || t > 1 + 1e-9) continue;
      const [x, y] = pointAt(a, t);
      if (!Number.isNaN(arcParam(b, x, y))) out.push(t);
    }
    return;
  }
  if (b.kind === PIECE_SEG) {
    const back: number[] = [];
    crossings(b, a, back);
    for (const s of back) { const [x, y] = pointAt(b, s); const t = arcParam(a, x, y); if (!Number.isNaN(t)) out.push(t); }
    return;
  }
  // Arc vs arc: circle-circle.
  const dx = w[0] - u[0], dy = w[1] - u[1], d = Math.hypot(dx, dy);
  if (d < 1e-9 || d > u[2] + w[2] || d < Math.abs(u[2] - w[2])) return;
  const l = (u[2] * u[2] - w[2] * w[2] + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, u[2] * u[2] - l * l));
  const mx = u[0] + (dx * l) / d, my = u[1] + (dy * l) / d;
  for (const sg of [1, -1]) {
    const x = mx - (sg * dy * h) / d, y = my + (sg * dx * h) / d;
    const t = arcParam(a, x, y);
    if (!Number.isNaN(t) && !Number.isNaN(arcParam(b, x, y))) out.push(t);
  }
}

/** True when (x, y) is strictly inside sector `s` (not on its edge). */
export function insideSector(s: Sector, x: number, y: number, eps = EPS): boolean {
  const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy);
  if (d >= s.r - eps) return false;
  if (s.span >= TWO_PI) return true;
  if (d < eps) return false;
  const off = mod2pi(Math.atan2(dy, dx) - s.lo), ae = eps / d;
  return off > ae && off < s.span - ae;
}

function distToSeg(x: number, y: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2)) : 0;
  return Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
}

function onSectorEdge(s: Sector, x: number, y: number): boolean {
  const off = mod2pi(Math.atan2(y - s.y, x - s.x) - s.lo);
  if ((s.span >= TWO_PI || off <= s.span) && Math.abs(Math.hypot(x - s.x, y - s.y) - s.r) < EPS) return true;
  if (s.span >= TWO_PI) return false;
  const hi = s.lo + s.span;
  return distToSeg(x, y, s.x, s.y, s.x + Math.cos(s.lo) * s.r, s.y + Math.sin(s.lo) * s.r) < EPS
    || distToSeg(x, y, s.x, s.y, s.x + Math.cos(hi) * s.r, s.y + Math.sin(hi) * s.r) < EPS;
}

/** The union's boundary pieces: each sector's edge where no other sector covers it. */
function unionPieces(sectors: Sector[]): Piece[] {
  const all = sectors.flatMap((s, i) => sectorPieces(s, i));
  const kept: Piece[] = [];
  for (const p of all) {
    const ts = [0, 1];
    for (const q of all) if (q.sector !== p.sector) crossings(p, q, ts);
    ts.sort((a, b) => a - b);
    let runStart = -1;
    const flush = (end: number): void => {
      if (runStart < 0) return;
      const t0 = ts[runStart]!;
      if (end - t0 > 1e-9) kept.push(subPiece(p, t0, end));
      runStart = -1;
    };
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k]!, t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-12) continue;
      const [mx, my] = pointAt(p, (t0 + t1) / 2);
      let keep = true;
      for (let j = 0; j < sectors.length && keep; j++) {
        if (j === p.sector) continue;
        if (insideSector(sectors[j]!, mx, my)) keep = false;
        else if (j < p.sector && onSectorEdge(sectors[j]!, mx, my)) keep = false; // coincident edge: the first sector's copy stays
      }
      if (keep) { if (runStart < 0) runStart = k; }
      else flush(t0);
    }
    flush(1);
  }
  return kept;
}

function subPiece(p: Piece, t0: number, t1: number): Piece {
  if (p.kind === PIECE_SEG) {
    const [x0, y0] = pointAt(p, t0), [x1, y1] = pointAt(p, t1);
    return { kind: PIECE_SEG, v: [x0, y0, x1, y1, 0], sector: p.sector };
  }
  return { kind: PIECE_ARC, v: [p.v[0], p.v[1], p.v[2], p.v[3] + p.v[4] * t0, p.v[4] * (t1 - t0)], sector: p.sector };
}

/** Sampled points of a loop (for area / containment). */
function loopPoints(loop: Piece[]): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const p of loop) {
    const n = p.kind === PIECE_ARC ? Math.max(2, Math.ceil(Math.abs(p.v[4]) / 0.05)) : 1;
    for (let k = 0; k < n; k++) pts.push(pointAt(p, k / n));
  }
  return pts;
}

function signedArea(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j]![0] * pts[i]![1] - pts[i]![0] * pts[j]![1];
  return a / 2;
}

function inPoly(pts: Array<[number, number]>, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!, b = pts[j]!;
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * The union of `sectors` as closed loops into `out`: outer loops CCW, each
 * followed by its holes (blind spots it encloses, CW). Pieces that do not
 * chain into a closed loop (degenerate touching sectors) are dropped.
 */
export function stencilInto(out: StencilShape, sectors: Sector[]): StencilShape {
  out.pieces.length = 0; out.loops.length = 0; out.loopCount = 0;
  const free = unionPieces(sectors);
  const used = free.map(() => false);
  const loops: Piece[][] = [];
  for (let i = 0; i < free.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const loop = [free[i]!];
    const [sx, sy] = pointAt(free[i]!, 0);
    let [ex, ey] = pointAt(free[i]!, 1);
    let closed = Math.hypot(ex - sx, ey - sy) < JOIN_TOL && free[i]!.kind === PIECE_ARC;
    while (!closed) {
      let next = -1;
      for (let j = 0; j < free.length; j++) {
        if (used[j]) continue;
        const [qx, qy] = pointAt(free[j]!, 0);
        if (Math.hypot(qx - ex, qy - ey) < JOIN_TOL) { next = j; break; }
      }
      if (next < 0) break;
      used[next] = true;
      loop.push(free[next]!);
      [ex, ey] = pointAt(free[next]!, 1);
      closed = Math.hypot(ex - sx, ey - sy) < JOIN_TOL;
    }
    if (closed) loops.push(loop);
  }
  const pts = loops.map(loopPoints);
  const area = pts.map(signedArea);
  const order: number[] = [];
  const parentOf: number[] = [];
  for (let i = 0; i < loops.length; i++) {
    if (area[i]! <= 0) continue;
    order.push(i); parentOf.push(-1);
    for (let h = 0; h < loops.length; h++) {
      if (area[h]! >= 0) continue;
      const [hx, hy] = pts[h]![0]!;
      if (inPoly(pts[i]!, hx, hy)) { order.push(h); parentOf.push(i); }
    }
  }
  let outerAt = -1;
  for (let k = 0; k < order.length; k++) {
    const loop = loops[order[k]!]!;
    const isHole = parentOf[k]! >= 0;
    if (!isHole) outerAt = out.loopCount;
    out.loops.push(out.pieces.length / PIECE_STRIDE, loop.length, isHole ? 1 : 0, outerAt);
    for (const p of loop) out.pieces.push(p.kind, ...p.v);
    out.loopCount++;
  }
  return out;
}

/** The reach-arc pieces of `sectors`' union, flat [cx, cy, r, a0, sweep, …]
 *  (the distance markers: only where the union reaches that far). */
export function markerArcsInto(out: number[], sectors: Sector[]): void {
  for (const p of unionPieces(sectors)) if (p.kind === PIECE_ARC) out.push(p.v[0], p.v[1], p.v[2], p.v[3], p.v[4]);
}
