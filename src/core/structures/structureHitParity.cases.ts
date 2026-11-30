/**
 * The ray set and targets the structure hit parity test pins (structure
 * shapes S1a). Before S1a, gates, pads and door leaves were hit as axis
 * boxes and plain structures as their footprint box; from S1a every
 * structure is hit as turned polygons. `structureHitParity.golden.ts` holds
 * the answers the box path gave for these exact rays (generated once, on the
 * box path), so the polygon path must give the same hits, misses and
 * distances. Deterministic: a seeded LCG, no Math.random.
 */
import { DOOR_POS_MAX } from './gateGeometry.js';

export interface ParityTarget {
  readonly name: string;
  readonly kind: string;
  readonly deg: number;
  readonly mirror: boolean;
  /** Door positions A / B (0 shut .. DOOR_POS_MAX open); null ⇒ the rest pose. */
  readonly posA: number | null;
  readonly posB: number | null;
  /** Rays sized to this footprint (w, h) instead of the catalogue box: a
   *  live option-B kind whose parts reach far past it (S6, the turrets). */
  readonly fp?: readonly [number, number];
}

/** A plain (non-gate) kind with a non-square footprint (400 × 300) that keeps its outline (no option-B shape). */
export const PLAIN_KIND = 'munitions_works';

const H = DOOR_POS_MAX / 2;
export const PARITY_TARGETS: readonly ParityTarget[] = [
  ...[0, 90].flatMap((deg): ParityTarget[] => [
    { name: `gate shut ${deg}`, kind: 'shield_gate', deg, mirror: false, posA: 0, posB: 0 },
    { name: `gate half ${deg}`, kind: 'shield_gate', deg, mirror: false, posA: H, posB: 0 },
    { name: `gate open ${deg}`, kind: 'shield_gate', deg, mirror: false, posA: DOOR_POS_MAX, posB: 0 },
    { name: `airlock A open ${deg}`, kind: 'shield_airlock', deg, mirror: false, posA: DOOR_POS_MAX, posB: 0 },
    { name: `teleporter rest ${deg}`, kind: 'teleporter', deg, mirror: false, posA: null, posB: null },
    { name: `teleporter shut ${deg}`, kind: 'teleporter', deg, mirror: false, posA: 0, posB: 0 },
    { name: `teleporter half ${deg}`, kind: 'teleporter', deg, mirror: false, posA: H, posB: H },
    { name: `shipyard ${deg}`, kind: 'shipyard', deg, mirror: false, posA: null, posB: null },
    { name: `plain ${deg}`, kind: PLAIN_KIND, deg, mirror: false, posA: null, posB: null },
  ]),
  { name: 'shipyard mirrored 0', kind: 'shipyard', deg: 0, mirror: true, posA: null, posB: null },
  ...[0, 90, 30].map((deg): ParityTarget => ({ name: `solar ${deg}`, kind: 'solar', deg, mirror: false, posA: null, posB: null })),
  { name: 'gate shut 180', kind: 'shield_gate', deg: 180, mirror: false, posA: 0, posB: 0 },
  { name: 'teleporter shut 270', kind: 'teleporter', deg: 270, mirror: false, posA: 0, posB: 0 },
  { name: 'plain 30', kind: PLAIN_KIND, deg: 30, mirror: false, posA: null, posB: null },
  { name: 'plain 240', kind: PLAIN_KIND, deg: 240, mirror: false, posA: null, posB: null },
  // S6, turrets + defence: hit as their option-B parts, rays over the parts' box.
  { name: 'bolt turret 0', kind: 'laser_bolt_turret', deg: 0, mirror: false, posA: null, posB: null, fp: [652, 242] },
  { name: 'bolt turret 30', kind: 'laser_bolt_turret', deg: 30, mirror: false, posA: null, posB: null, fp: [652, 242] },
  { name: 'territory lock 0', kind: 'territory_lock', deg: 0, mirror: false, posA: null, posB: null, fp: [858, 876] },
  { name: 'barbette 90', kind: 'coastal_barbette_16in', deg: 90, mirror: false, posA: null, posB: null, fp: [962, 884] },
];

/** Structure centre for every case (off the origin on purpose). */
export const PARITY_CX = 1234.5;
export const PARITY_CY = -678.25;
/** Rays per target. */
export const PARITY_RAYS = 160;
/** Rays per target down the kind's local y axis. */
export const PARITY_AXIS_RAYS = 80;
/** A wide beam's half-width and a projectile's radius. */
export const PARITY_BEAM_HW = 6;
export const PARITY_PROJ_R = 4;

export interface ParityRay { fx: number; fy: number; dx: number; dy: number; max: number }

/** The deterministic rays for a target whose footprint is `w` × `h` turned
 *  `deg`: from a ring outside the structure (and a few from inside), aimed at
 *  points in and around the footprint, plus a fan down the kind's local y
 *  axis (through a gate's gap and a chamber's doorways), so many hit parts
 *  and many pass through gaps. */
export function parityRays(w: number, h: number, deg: number): ParityRay[] {
  let s = 0x9e3779b9 >>> 0;
  const rnd = (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const R = Math.hypot(w, h) * 0.75 + 40;
  const out: ParityRay[] = [];
  for (let i = 0; i < PARITY_RAYS; i++) {
    const inside = i % 10 === 0;
    const a = rnd() * Math.PI * 2;
    const fx = PARITY_CX + (inside ? (rnd() - 0.5) * w : Math.cos(a) * R);
    const fy = PARITY_CY + (inside ? (rnd() - 0.5) * h : Math.sin(a) * R);
    const tx = PARITY_CX + (rnd() - 0.5) * w * 1.3;
    const ty = PARITY_CY + (rnd() - 0.5) * h * 1.3;
    const l = Math.hypot(tx - fx, ty - fy) || 1;
    out.push({ fx, fy, dx: (tx - fx) / l, dy: (ty - fy) / l, max: R * 2 });
  }
  // Down the local y axis, both ways, a little off straight.
  const c = Math.cos((deg * Math.PI) / 180), sn = Math.sin((deg * Math.PI) / 180);
  for (let i = 0; i < PARITY_AXIS_RAYS; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const lx = (rnd() - 0.5) * w * 0.5, ly = side * R;
    const ldx = (rnd() - 0.5) * 0.2, ldy = -side;
    const l = Math.hypot(ldx, ldy);
    out.push({
      fx: PARITY_CX + lx * c - ly * sn, fy: PARITY_CY + lx * sn + ly * c,
      dx: (ldx * c - ldy * sn) / l, dy: (ldx * sn + ldy * c) / l, max: R * 2,
    });
  }
  return out;
}
