/**
 * Deck only s6 — the defence and coastal showcase bases, laid on the hex deck
 * by the base generator (`prebuiltPoses`), and the room points read off the
 * laid base: spawns on open floor inside the fence, targets beyond the gun
 * bastions. Pure (the base generator only), so the shots and tests import the
 * same poses the rooms seed.
 *
 * Each base is a FENCED deck base (it lists a Shield Pylon), so its guns stand
 * on bastion plates outside the fence. A target keeps its old distance and
 * bearing from its gun, turned so "north of the gun" points out from the base.
 */
import { laidPose, prebuiltPoses, type PrebuiltEntry, type PrebuiltPose } from './prebuiltPoses.js';
import { structureHalfExtents, type StructureKindId } from '../../shared-types/structureKinds.js';
import { getShipKind } from '../../shared-types/shipKinds.js';

type Pt = { x: number; y: number };
type DronePose = { kind: string; x: number; y: number; angle: number };

const k = (kind: StructureKindId): PrebuiltEntry => ({ kind });
const times = (n: number, kind: StructureKindId): PrebuiltEntry[] => Array.from({ length: n }, () => k(kind));

/** The laid pose of the `nth` structure of `kind` (`prebuiltPoses.ts`). */
export { laidPose };

/** Unit vector from the base origin out through `p`. */
function outward(p: Pt): Pt {
  const d = Math.hypot(p.x, p.y) || 1;
  return { x: p.x / d, y: p.y / d };
}

/**
 * A target that stood at `(dx, dy)` from its gun when the gun faced north
 * (+y), re-posed round the laid gun at `gun`: the same offset turned so +y
 * points out from the base. `angle` turns with it.
 */
function aroundGun(gun: Pt, kind: string, dx: number, dy: number, angle: number): DronePose {
  const u = outward(gun);
  // Turn (0, 1) onto u: x' = x·uy + y·ux, y' = -x·ux + y·uy.
  const turn = Math.atan2(u.y, u.x) - Math.PI / 2;
  return {
    kind,
    x: Math.round(gun.x + dx * u.y + dy * u.x),
    y: Math.round(gun.y - dx * u.x + dy * u.y),
    angle: angle + turn,
  };
}

/** Gap from a box of half-size `half` at (x, y) to the nearest laid footprint. */
export function layoutGap(poses: readonly PrebuiltPose[], x: number, y: number, half = 0): number {
  let min = Infinity;
  for (const p of poses) {
    const { hw, hh } = structureHalfExtents(p.kind as StructureKindId, p.rot ?? 0);
    min = Math.min(min, Math.hypot(Math.max(0, Math.abs(x - p.x) - hw - half), Math.max(0, Math.abs(y - p.y) - hh - half)));
  }
  return min;
}

/** `d` pushed out from the base (100 u steps) until its hull clears every
 *  laid footprint by 300 u: a big target never parks on a bastion. */
function clearOf(poses: readonly PrebuiltPose[], d: DronePose): DronePose {
  const u = outward(d);
  const r = getShipKind(d.kind as Parameters<typeof getShipKind>[0]).radius + 300;
  let { x, y } = d;
  while (layoutGap(poses, x, y) < r) { x += u.x * 100; y += u.y * 100; }
  return { ...d, x: Math.round(x), y: Math.round(y) };
}

/** Nearest pylon's distance from the origin less 500 u: a point nearer the
 *  origin is inside the fence. */
export function insideFenceR(poses: readonly PrebuiltPose[]): number {
  let r = Infinity;
  for (const p of poses) if (p.kind === 'shield_pylon') r = Math.min(r, Math.hypot(p.x, p.y));
  return r - 500;
}

/** The open-floor point nearest `p` (a 100 u grid search) inside the fence,
 *  clear of every laid footprint by `clear`: a spawn never lands in a
 *  structure. */
function openFloorNear(poses: readonly PrebuiltPose[], p: Pt, clear = 500, inside = insideFenceR(poses)): Pt {
  for (let ring = 0; ring <= 40; ring++) {
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const x = p.x + i * 100, y = p.y + j * 100;
        if (Math.hypot(x, y) <= inside && layoutGap(poses, x, y) >= clear) return { x: Math.round(x), y: Math.round(y) };
      }
    }
  }
  throw new Error(`showcase layout: no open floor near ${p.x},${p.y}`);
}

/** The point `d` in from `p` toward the base's centre. */
function toward(p: Pt, d: number): Pt {
  const r = Math.hypot(p.x, p.y), k = Math.max(0, r - d) / r;
  return { x: Math.round(p.x * k), y: Math.round(p.y * k) };
}

/** A point `d` from the origin on the far side of the base from `p`. */
function opposite(p: Pt, d: number): Pt {
  const u = outward(p);
  return { x: Math.round(-u.x * d), y: Math.round(-u.y * d) };
}

// ── Defence ─────────────────────────────────────────────────────────────────
/** A powered fenced base: solars and a battery inside the shield wall, the
 *  bolt and missile turrets on bastions outside it. */
export const DEFENCE_PREBUILT: readonly PrebuiltEntry[] = [
  k('capital'), ...times(8, 'solar'), k('battery'), k('shield_pylon'), k('laser_bolt_turret'), k('missile_turret'),
];
export const DEFENCE_POSES = prebuiltPoses(DEFENCE_PREBUILT);
const DEFENCE_GUN = laidPose(DEFENCE_POSES, 'missile_turret');
/** The drone pack, beyond the bastion guns (they stood 440-690 u past the old
 *  wall facing it), facing the base. */
export const DEFENCE_DRONES: readonly DronePose[] = [
  aroundGun(DEFENCE_GUN, 'fighter', -350, 700, -Math.PI / 2),
  aroundGun(DEFENCE_GUN, 'gunship', 0, 800, -Math.PI / 2),
  aroundGun(DEFENCE_GUN, 'interceptor', 350, 700, -Math.PI / 2),
  aroundGun(DEFENCE_GUN, 'fighter', -150, 950, -Math.PI / 2),
  aroundGun(DEFENCE_GUN, 'scout', 150, 950, -Math.PI / 2),
].map((d) => clearOf(DEFENCE_POSES, d));
/** Inside the fence, on open floor between the Capital and the guns. */
export const DEFENCE_SPAWN: Pt = openFloorNear(DEFENCE_POSES, { x: -2600, y: 1200 });

// ── Coastal ─────────────────────────────────────────────────────────────────
/** The power plant every coastal battery runs on: the Capital and two
 *  Reactors inside the fence (fuel and munitions stocked in the Capital). */
const COASTAL_PLANT: readonly PrebuiltEntry[] = [k('capital'), k('reactor'), k('reactor'), k('shield_pylon')];

/** The whole catalogue, smallest to largest. */
export const COASTAL_KINDS: readonly StructureKindId[] = [
  'aa_quad_40mm', 'dp_mount_5in', 'coastal_casemate_8in', 'coastal_turret_11in',
  'coastal_barbette_16in', 'coastal_lindemann', 'siege_gun_80cm',
];
export const COASTAL_PREBUILT: readonly PrebuiltEntry[] = [...COASTAL_PLANT, ...COASTAL_KINDS.map(k)];
export const COASTAL_POSES = prebuiltPoses(COASTAL_PREBUILT);
/** Each battery's laid pose, by kind. */
export const COASTAL_LINE: ReadonlyArray<{ kind: StructureKindId; x: number; y: number }> =
  COASTAL_KINDS.map((kind) => { const p = laidPose(COASTAL_POSES, kind); return { kind, x: p.x, y: p.y }; });
const gun = (kind: StructureKindId): Pt => laidPose(COASTAL_POSES, kind);
/** Parked targets at each gun's reach: fighters for the AA, gunships for the
 *  5", a destroyer for the coastal guns and a battleship for each super-gun
 *  arc. */
export const COASTAL_DRONES: readonly DronePose[] = [
  aroundGun(gun('aa_quad_40mm'), 'fighter', -250, 813, Math.PI / 2),
  aroundGun(gun('aa_quad_40mm'), 'fighter', 0, 913, -Math.PI / 2),
  aroundGun(gun('aa_quad_40mm'), 'fighter', 250, 843, Math.PI / 2),
  aroundGun(gun('dp_mount_5in'), 'gunship', -200, 2050, Math.PI / 2),
  aroundGun(gun('dp_mount_5in'), 'gunship', 400, 2200, -Math.PI / 2),
  // The 11" rests facing +y (a full-circle gun is laid unturned) and swings
  // slowly: its destroyer stands off to the north-east, a quarter turn from
  // rest and out of every arc gun's field, so it lives to draw the 11" fire.
  aroundGun(gun('coastal_turret_11in'), 'destroyer', -3500, -1500, Math.PI / 2),
  // The 8" casemate's ±60° embrasure faces out: a destroyer on its bore.
  aroundGun(gun('coastal_casemate_8in'), 'destroyer', 0, 4000, -Math.PI / 2),
  aroundGun(gun('coastal_lindemann'), 'battleship', 400, 5000, -Math.PI / 2),
  // The siege gun's ±30° embrasure faces out: a battleship on its bore.
  aroundGun(gun('siege_gun_80cm'), 'battleship', 0, 6000, -Math.PI / 2),
].map((d) => clearOf(COASTAL_POSES, d));
export const COASTAL_SPAWN: Pt = openFloorNear(COASTAL_POSES, opposite(gun('coastal_turret_11in'), 2700));
/** Open space beside a laid gun, out past the fence like the gun, for a
 *  watcher: the AA's short bolts ride projectiles[] (the ±3,072 u box) and a
 *  naval salvo reaches only viewers its path crosses. */
export function coastalWatchSpawn(kind: StructureKindId): Pt {
  return openFloorNear(COASTAL_POSES, toward(gun(kind), 1200), 500, Infinity);
}

/** The AA screen: quad Bofors and 5" mounts on the bastions. */
export const COASTAL_AA_PREBUILT: readonly PrebuiltEntry[] = [
  ...COASTAL_PLANT, ...times(4, 'aa_quad_40mm'), ...times(2, 'dp_mount_5in'),
];
export const COASTAL_AA_POSES = prebuiltPoses(COASTAL_AA_PREBUILT);
const AA_GUN = laidPose(COASTAL_AA_POSES, 'aa_quad_40mm', 1);
/** A fighter pack with gunships, ~2 km out past the AA bastions. */
export const COASTAL_AA_DRONES: readonly DronePose[] = [
  [-800, 2100], [-400, 2300], [0, 2150], [400, 2300], [800, 2100],
].map(([dx, dy]) => aroundGun(AA_GUN, 'fighter', dx!, dy!, Math.PI))
  .concat([
    aroundGun(AA_GUN, 'interceptor', -200, 2600, Math.PI),
    aroundGun(AA_GUN, 'gunship', -1200, 3000, Math.PI),
    aroundGun(AA_GUN, 'gunship', 1200, 3000, Math.PI),
  ]).map((d) => clearOf(COASTAL_AA_POSES, d));
/** Behind the guns, inside the fence. */
export const COASTAL_AA_SPAWN: Pt = openFloorNear(COASTAL_AA_POSES, { x: -2600, y: 1200 });

/** The duel battery: an 8" casemate, an 11" turret, a 16" barbette and AA. */
export const COASTAL_DUEL_PREBUILT: readonly PrebuiltEntry[] = [
  ...COASTAL_PLANT, k('coastal_casemate_8in'), k('coastal_turret_11in'), k('coastal_barbette_16in'), k('aa_quad_40mm'),
];
export const COASTAL_DUEL_POSES = prebuiltPoses(COASTAL_DUEL_PREBUILT);
const DUEL_GUN = laidPose(COASTAL_DUEL_POSES, 'coastal_barbette_16in');
/** The battleship stands off 5 km out from the 16" barbette. */
export const COASTAL_DUEL_DRONES: readonly DronePose[] = [aroundGun(DUEL_GUN, 'battleship', 0, 5000, Math.PI / 2)]
  .map((d) => clearOf(COASTAL_DUEL_POSES, d));
export const COASTAL_DUEL_SPAWN: Pt = openFloorNear(COASTAL_DUEL_POSES, opposite(DUEL_GUN, 2700));
