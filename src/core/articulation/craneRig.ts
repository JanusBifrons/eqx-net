/**
 * Shared crane machinery (structure-restyle 2b+, 3a, 3i): the crane bay specs,
 * the bay service rule, the dock dwell constants and `craneRigDef`, the one
 * arm every crane-bay kind carries. The rig defs themselves live in their
 * family's file (`rigs/transport.ts`: the freight dock, the only crane building);
 * `rigCatalogue.ts` assembles the families and re-exports all of this.
 *
 * Frames: host frame = the structure's local frame (origin at its centre,
 * +x along its footprint width, +y along its height), as `structureOutline`
 * uses. Angles: `a` -> `(cos a, sin a)` (same as `ik.ts`).
 */
import { FREIGHT_DOCK, FREIGHT_TERMINAL, structureFootprintHalf, structureLocalToWorld, structureWorldToLocal, type StructureKind } from '../../shared-types/structureKinds.js';
import { structureBApron, structureBBays, structureBCranes } from '../../shared-types/structureKinds/outline.js';
import { box, type ClipDef, type PartDef, type RigDef } from './rig.js';

// ── dock-crane (freight_dock) ────────────────────────────────────────────────
//
// Structure shapes S8b: the freight dock is option B (`STRUCTURE_B_SHAPES`):
// today's dock at half size is the island and three tubs sit round it, and the whole hex round them is the APRON (`structureBApron`,
// inradius 520, a pointy-top hex inside the slot's keep line) ships park on.
// The apron is a zone, never solid: the parts are the collider
// (`structureColliderPolygons`). The bay is that apron, served by ONE arm
// on the island's centre (`structureBCranes`; freight dock D1). It is the only crane
// building: structure-shapes S9 (owner decision 8) took the Capital's bay
// (it takes cargo by hover drop, `takesHoverDeposit`).
//
// A kind may carry several bays (freight dock D4: `craneBaysOf`, each with
// its own apron centre and arms). The server finds the bay a ship is on with
// `structureCraneBayAt` / `craneBayAt`, tests a ship with `inCraneBay`,
// picks the arm with `craneArmServing`; the rig is built by `craneRigDef`.

/** One crane arm on a bay (host frame). Its parts are `plinth`, `boom`,
 *  `jib`, `clamp` + `suffix`, its clips `arm` + `suffix` + `-reach` /
 *  `-hold` / `-retract`; the first arm's suffix is '' (so a one-arm bay
 *  and the dock's first arm keep today's ids). */
export interface CraneArm {
  readonly suffix: string;
  readonly pivotX: number;
  readonly pivotY: number;
  /** The plinth's facing (rad): the boom's joint 0. */
  readonly facing: number;
  readonly boom: number;
  readonly jib: number;
  /** Boom joint limits, stowed and READY values (about `facing`). */
  readonly boomMin: number;
  readonly boomMax: number;
  readonly boomRest: number;
  readonly boomReady: number;
  /** Elbow swing side (`IkChainDef.swingSide`). */
  readonly swingX: number;
  readonly swingY: number;
  readonly reachClip: string;
  readonly holdClip: string;
  readonly retractClip: string;
}

/** One kind's crane bay, in its host frame (centre origin, y-up, rot 0). */
export interface CraneBay {
  readonly kindId: string;
  readonly rigId: string;
  /** Host footprint half extents (the parts' bbox). */
  readonly halfW: number;
  readonly halfH: number;
  /** The first arm's pivot; `towerInset` = halfH − pivotY. */
  readonly towerInset: number;
  readonly pivotX: number;
  readonly pivotY: number;
  /** The arms (two on the dock's apron). */
  readonly arms: readonly CraneArm[];
  /** The apron: a pointy-top hex of this inradius round (ox, oy), the
   *  apron centre in the host frame ((0, 0) on the freight dock: the hex
   *  round the island). */
  readonly apronInradius: number;
  readonly ox: number;
  readonly oy: number;
  /** (cx, cy): the park point (where a convoy hauler parks,
   *  `craneBayWorldCentre`), host frame; padHalfW/H: the apron hex bbox
   *  round the apron centre (ox, oy) (NOT round the park point). */
  readonly cx: number;
  readonly cy: number;
  readonly padHalfW: number;
  readonly padHalfH: number;
}

function arm(
  suffix: string, pivotX: number, pivotY: number, facing: number, len: number,
  boomMin: number, boomMax: number, boomRest: number, boomReady: number, swingX: number, swingY: number,
): CraneArm {
  const id = `arm${suffix}`;
  return {
    suffix, pivotX, pivotY, facing, boom: len, jib: len, boomMin, boomMax, boomRest, boomReady, swingX, swingY,
    reachClip: `${id}-reach`, holdClip: `${id}-hold`, retractClip: `${id}-retract`,
  };
}

// ── Apron bays (structure shapes S8b) ────────────────────────────────────────
//
// A kind with an option-B apron and crane pivots (the freight dock): the bay
// is the apron hex, one arm per pivot. Arms 430 + 430 = 860: an arm reaches
// the whole apron, edge to edge. Freight dock D1: the dock has ONE arm, on
// the island's centre (0, 0); the far corner (520, 300) is 600 away, so it
// serves any ship anywhere on the apron. 360° (boom limits ±π about the
// plinth, which faces the park point, +y; the elbow swings toward the park
// side). Stowed: the boom lies along the island's long axis (+x), 0.2 rad
// toward the park side, the jib folded over it. READY: the boom straight
// out over the apron toward the park point, jib still folded. A side pivot
// (a future kind with crane base boxes) faces OUT from the island instead.
// One ship at a time (one clip record per structure on the wire); with
// several arms the server serves with the arm nearer the ship
// (`craneArmNearest`). The park point (0, 460) is the open strip past the
// top tubs (they end at y 313; the inset apron reaches y 554 there).

const APRON_ARM_LEN = 430;
const STOW_TILT = 0.2;

/** Freight dock D6: the Freight Terminal's stowed boom, about its plinth's
 *  facing (out at the bay): swung a little past square, so the folded arm
 *  (670 long; the seats are 520 apart) lies OUTSIDE the hub's rim in the deck
 *  gap between its bay and the next, clear of the house, the tubs and the
 *  next seat (a pinwheel round the hub; along or across the hub, six booms
 *  would cross). */
const RIM_STOW = 1.72;

/** A kind's crane bays (structure shapes S8b; freight dock D6): one bay on
 *  its apron (`structureBBays`) per apron. One apron (the dock): one bay,
 *  one arm per crane pivot. Several (the Freight Terminal): bay i is apron i,
 *  served by crane pivot i alone, its arm facing the bay centre, long enough
 *  to reach the bay's far corner (`armLenFor`). Arm suffixes run across the
 *  kind ('', '-b', '-c', …), so every part and clip id is the kind's own. */
function craneBaysOfApron(kind: StructureKind, rigId: string): CraneBay[] {
  const centres = structureBBays(kind.id);
  if (centres.length <= 1) return [craneBayOfApron(kind, rigId)];
  const pivots = structureBCranes(kind.id);
  if (pivots.length !== centres.length) throw new Error(`crane bays ${kind.id}: ${pivots.length} cranes for ${centres.length} bays`);
  const half = structureFootprintHalf(kind.id);
  return centres.map((c, i) => {
    const apron = structureBApron(kind.id, i)!;
    const inradius = Math.abs(apron[1]!.x - c.x);
    const p = pivots[i]!;
    const facing = Math.atan2(c.y - p.y, c.x - p.x);
    let far = 0;
    for (const v of apron) far = Math.max(far, Math.hypot(v.x - p.x, v.y - p.y));
    const len = Math.max(APRON_ARM_LEN, Math.ceil(far / 2 / 10) * 10);
    const a = arm(i === 0 ? '' : `-${String.fromCharCode(97 + i)}`, p.x, p.y, facing, len,
      -Math.PI, Math.PI, RIM_STOW, 0, Math.cos(facing), Math.sin(facing));
    return {
      kindId: kind.id, rigId, halfW: half.hw, halfH: half.hh, towerInset: half.hh - p.y,
      pivotX: p.x, pivotY: p.y, arms: [a], apronInradius: inradius, ox: c.x, oy: c.y,
      cx: c.x, cy: c.y, padHalfW: inradius, padHalfH: inradius / (Math.sqrt(3) / 2),
    };
  });
}

function craneBayOfApron(kind: StructureKind, rigId: string): CraneBay {
  const apron = structureBApron(kind.id);
  const pivots = structureBCranes(kind.id);
  if (apron === null || pivots.length === 0) throw new Error(`crane bay ${kind.id}: no option-B apron or crane pivots`);
  const inradius = Math.abs(apron[1]!.x);
  const half = structureFootprintHalf(kind.id);
  const arms = pivots.map((p, i) => {
    const suffix = i === 0 ? '' : `-${String.fromCharCode(97 + i)}`;
    if (Math.abs(p.x) < 1) {
      // A centre arm (freight dock D1): it faces the park point (+y), stows
      // along the island's long axis (+x, tilted 0.2 toward the park side so
      // stow -> READY is under a quarter turn, the arm's design speed), its
      // READY boom points straight out over the apron and its elbow swings
      // toward the park side.
      return arm(suffix, p.x, p.y, Math.PI / 2, APRON_ARM_LEN,
        -Math.PI, Math.PI, STOW_TILT - Math.PI / 2, 0, 0, 1);
    }
    const out = p.x < 0 ? -1 : 1; // the side of the island the arm stands on
    return arm(suffix, p.x, p.y, out < 0 ? Math.PI : 0, APRON_ARM_LEN,
      -Math.PI, Math.PI, STOW_TILT - Math.PI, -Math.PI / 2, out, 0);
  });
  const first = arms[0]!;
  return {
    kindId: kind.id, rigId, halfW: half.hw, halfH: half.hh, towerInset: half.hh - first.pivotY,
    pivotX: first.pivotX, pivotY: first.pivotY, arms, apronInradius: inradius, ox: 0, oy: 0,
    cx: 0, cy: 460, padHalfW: inradius, padHalfH: inradius / (Math.sqrt(3) / 2),
  };
}

/** The freight dock's bay: the option-B apron with one centre arm (D1). */
export const FREIGHT_DOCK_BAY: CraneBay = craneBayOfApron(FREIGHT_DOCK, 'dock-crane');
/** Freight dock D6: the Freight Terminal's six bays (one arm each). */
export const FREIGHT_TERMINAL_BAYS: readonly CraneBay[] = craneBaysOfApron(FREIGHT_TERMINAL, 'terminal-crane');
/** Every crane bay of every kind (a kind's bays in its list order). */
export const CRANE_BAYS: readonly CraneBay[] = [FREIGHT_DOCK_BAY, ...FREIGHT_TERMINAL_BAYS];

const NO_BAYS: readonly CraneBay[] = Object.freeze([]);
const BAYS_BY_KIND = new Map<string, readonly CraneBay[]>();
for (const b of CRANE_BAYS) BAYS_BY_KIND.set(b.kindId, [...(BAYS_BY_KIND.get(b.kindId) ?? NO_BAYS), b]);

/** Freight dock D4: every crane bay a structure kind carries (empty for a
 *  kind with none). Alloc-free. */
export function craneBaysOf(kindId: string): readonly CraneBay[] {
  return BAYS_BY_KIND.get(kindId) ?? NO_BAYS;
}

/** Does a structure kind carry a crane bay? Alloc-free. */
export function hasCraneBay(kindId: string): boolean {
  return BAYS_BY_KIND.has(kindId);
}

/** The bay of a `kindId` host whose apron holds host-frame (lx, ly) at least
 *  `inset` inside its edge (`onCraneBayArea`; the first in list order), or
 *  null. Alloc-free. */
export function craneBayAt(kindId: string, lx: number, ly: number, inset: number = DOCK_BAY_INSET): CraneBay | null {
  const bays = craneBaysOf(kindId);
  for (let i = 0; i < bays.length; i++) if (onCraneBayArea(bays[i]!, lx, ly, inset)) return bays[i]!;
  return null;
}

/** The arm of a `kindId` host that serves host-frame (lx, ly): the nearest
 *  arm (`craneArmNearest`) of the bay holding the point (whole apron, edge
 *  to edge), else of the kind's first bay; null for a kind with no bay. Alloc-free. */
export function craneArmServing(kindId: string, lx: number, ly: number): CraneArm | null {
  const bay = craneBayAt(kindId, lx, ly, 0) ?? craneBaysOf(kindId)[0] ?? null;
  return bay === null ? null : craneArmNearest(bay, lx, ly);
}

/** The arm of any bay of a `kindId` host that plays clip `clipId`, or
 *  null. Alloc-free. */
export function craneArmOfKindClip(kindId: string, clipId: string): CraneArm | null {
  const bays = craneBaysOf(kindId);
  for (let i = 0; i < bays.length; i++) {
    const a = craneArmOfClip(bays[i]!, clipId);
    if (a !== null) return a;
  }
  return null;
}

/** Freight dock D5: the movement slot of `kindId`'s crane arm that plays
 *  `clipId`: the arm's place in the kind's bay list, bay by bay, arm by arm
 *  (slot 0 = the first arm, on the structure's main clip). 0 for any other
 *  clip (doors, turrets, the idle clip). Alloc-free. */
export function craneArmSlotOfClip(kindId: string, clipId: string): number {
  const bays = craneBaysOf(kindId);
  let slot = 0;
  for (let i = 0; i < bays.length; i++) {
    const arms = bays[i]!.arms;
    for (let k = 0; k < arms.length; k++, slot++) {
      const a = arms[k]!;
      if (a.reachClip === clipId || a.holdClip === clipId || a.retractClip === clipId) return slot;
    }
  }
  return 0;
}

/** The arm of `bay` whose pivot is nearest host-frame (lx, ly) (the first
 *  on a tie). Alloc-free. */
export function craneArmNearest(bay: CraneBay, lx: number, ly: number): CraneArm {
  let best = bay.arms[0]!;
  let bestD = Infinity;
  for (let i = 0; i < bay.arms.length; i++) {
    const a = bay.arms[i]!;
    const d = (lx - a.pivotX) ** 2 + (ly - a.pivotY) ** 2;
    if (d < bestD - 1e-6) { best = a; bestD = d; }
  }
  return best;
}

/** The arm of `bay` that plays clip `clipId`, or null. Alloc-free. */
export function craneArmOfClip(bay: CraneBay, clipId: string): CraneArm | null {
  for (let i = 0; i < bay.arms.length; i++) {
    const a = bay.arms[i]!;
    if (a.reachClip === clipId || a.holdClip === clipId || a.retractClip === clipId) return a;
  }
  return null;
}

/** A structure kind's first crane bay (`craneBaysOf`), or null. Alloc-free. */
export function craneBayFor(kindId: string): CraneBay | null {
  return craneBaysOf(kindId)[0] ?? null;
}

export const FREIGHT_DOCK_HALF_W = FREIGHT_DOCK_BAY.halfW;
export const FREIGHT_DOCK_HALF_H = FREIGHT_DOCK_BAY.halfH;
/** The first arm's pivot inset from the footprint's +y edge. */
export const DOCK_CRANE_TOWER_INSET = FREIGHT_DOCK_BAY.towerInset;
export const DOCK_CRANE_PIVOT_X = FREIGHT_DOCK_BAY.pivotX;
export const DOCK_CRANE_PIVOT_Y = FREIGHT_DOCK_BAY.pivotY;
/** The dock's arm lengths (each arm). */
export const DOCK_CRANE_BOOM = FREIGHT_DOCK_BAY.arms[0]!.boom;
export const DOCK_CRANE_JIB = FREIGHT_DOCK_BAY.arms[0]!.jib;
/** The dock's apron bbox half extents. */
export const DOCK_BAY_HALF_W = FREIGHT_DOCK_BAY.padHalfW;
export const DOCK_BAY_HALF_H = FREIGHT_DOCK_BAY.padHalfH;
/** The dock's park point in its host frame (game units, y-up): on the apron. */
export const DOCK_BAY_CX = FREIGHT_DOCK_BAY.cx;
export const DOCK_BAY_CY = FREIGHT_DOCK_BAY.cy;
/** Clip reach / retract time: ~1 s of game time. */
export const DOCK_CRANE_REACH_TICKS = 60;

// ── Bay service rule: "stop = go" (structure-restyle 3a) ─────────────────────
//
// A ship is served when its centre is on the apron and it has come to rest.
// These are pure host-frame helpers; the server (3b) transforms the ship into
// the dock's frame and calls them.

/** Inset from the apron edge a ship's centre must clear to count as parked.
 *  40 = half a trader-hauler's beam (≈ 80 wide): a centre that far in puts
 *  most of the hull on the apron, so a ship nosing the edge or drifting off
 *  it is not served. */
export const DOCK_BAY_INSET = 40;

/** True when host-frame point (lx, ly) is on the freight dock's apron, at
 *  least `DOCK_BAY_INSET` inside its edges (`inCraneBay`). */
export function inDockBay(lx: number, ly: number): boolean {
  return inCraneBay(FREIGHT_DOCK_BAY, lx, ly);
}

/** The same rule on any kind's bay (`craneBayFor`): host-frame point
 *  (lx, ly) on `bay`'s apron, at least `DOCK_BAY_INSET` inside its edges. */
export function inCraneBay(bay: CraneBay, lx: number, ly: number): boolean {
  return onCraneBayArea(bay, lx, ly, DOCK_BAY_INSET);
}

/** Host-frame point (lx, ly) at least `inset` inside `bay`'s apron, a
 *  pointy-top hex round (ox, oy) (flat sides at x = ox ± inradius). The
 *  island, tubs and crane bases inside it are solid, so no ship centre is
 *  ever on them. Alloc-free. */
export function onCraneBayArea(bay: CraneBay, lx: number, ly: number, inset: number): boolean {
  const r = bay.apronInradius - inset;
  const ax = Math.abs(lx - bay.ox);
  return ax <= r && ax * 0.5 + Math.abs(ly - bay.oy) * (Math.sqrt(3) / 2) <= r;
}

/** structure-restyle 3h — the world centre of `bay` on a host at (x, y)
 *  turned `rotDeg` degrees CCW (the inverse of the host-frame transform
 *  `worldToRigHost`): where a convoy hauler parks to be served. `mirror`
 *  (build mirror): the shared `structureLocalToWorld`. */
export function craneBayWorldCentre(bay: CraneBay, x: number, y: number, rotDeg: number, mirror?: boolean): { x: number; y: number } {
  const a = (rotDeg * Math.PI) / 180;
  return structureLocalToWorld(bay.cx, bay.cy, x, y, Math.cos(a), Math.sin(a), mirror, { x: 0, y: 0 });
}

const bayLocal = { x: 0, y: 0 };

/** The crane bay (`inCraneBay`) of a `kindId` structure centred at
 *  (hostX, hostY), rotated `rotDeg`, `mirror`ed, that world point (x, y) is
 *  parked on, or null (none, or a kind with no bay). The world → host-frame
 *  transform is the shared `structureWorldToLocal` (as `worldToRigHost`), alloc-free. */
export function structureCraneBayAt(
  kindId: string, hostX: number, hostY: number, rotDeg: number, x: number, y: number, mirror?: boolean,
): CraneBay | null {
  if (!hasCraneBay(kindId)) return null;
  const a = (rotDeg * Math.PI) / 180;
  structureWorldToLocal(x, y, hostX, hostY, Math.cos(a), Math.sin(a), mirror, bayLocal);
  return craneBayAt(kindId, bayLocal.x, bayLocal.y);
}

/** World point (x, y) on any crane bay of a `kindId` structure
 *  (`structureCraneBayAt`); false for a kind with no bay. Alloc-free. */
export function onStructureCraneBay(
  kindId: string, hostX: number, hostY: number, rotDeg: number, x: number, y: number, mirror?: boolean,
): boolean {
  return structureCraneBayAt(kindId, hostX, hostY, rotDeg, x, y, mirror) !== null;
}

/** Speed (game units / s) below which a ship on the bay counts as stopped.
 *  Ship top speeds run 420 (trader-hauler) .. 950; the helm's own "arrived"
 *  gate is 5 % of top speed (21 .. 48). 25 is met by a ship hovering on the
 *  apron (linear damping 0.45 takes a hauler from full speed to 25 in ≈ 6 s
 *  hands-off, faster on reverse thrust), but a ship crossing the apron
 *  (≈ 1000 across) at 25 would take 20 s: nothing flying through qualifies. Fixed, the same
 *  for every ship. */
export const DOCK_STILL_SPEED = 25;

/** True when velocity (vx, vy) is below `DOCK_STILL_SPEED` (strict). */
export function isStillForDock(vx: number, vy: number): boolean {
  return vx * vx + vy * vy < DOCK_STILL_SPEED * DOCK_STILL_SPEED;
}

/** Settle before the crane reaches: a ship must sit still on the bay this
 *  long (0.75 s of game time) first, so a ship braking through doesn't. */
export const DOCK_SETTLE_TICKS = 45;

/** Unload hold base: 3 s of game time (60 ticks / s). */
export const DOCK_UNLOAD_HOLD_MIN_TICKS = 3 * 60;
/** Extra hold for a full hold: +7 s (so 3 .. 10 s). */
export const DOCK_UNLOAD_HOLD_LOAD_TICKS = 7 * 60;

/** Ticks the crane holds at the ship before retracting (owner: "slow, scales
 *  with load"): 3 s + 7 s × clamp(load / capacity, 0, 1), rounded to a whole
 *  tick. A non-positive or non-finite capacity, or a non-finite load, counts
 *  as empty (3 s). The full cycle is reach (~1 s) + this + retract (~1 s). */
export function dockUnloadHoldTicks(load: number, capacity: number): number {
  let f = capacity > 0 && Number.isFinite(capacity) ? load / capacity : 0;
  if (!(f > 0)) f = 0; // NaN, negatives
  else if (f > 1) f = 1;
  return Math.round(DOCK_UNLOAD_HOLD_MIN_TICKS + DOCK_UNLOAD_HOLD_LOAD_TICKS * f);
}
const JIB_FOLD = 3.0;
/** A freight dock's deposit circle (around its centre): covers the whole
 *  apron (its corner), rounded up to 50 (= 650 for inradius 520). */
export const DOCK_DEPOSIT_RANGE = Math.ceil(FREIGHT_DOCK_BAY.apronInradius / (Math.sqrt(3) / 2) / 50) * 50;

const lockedHinge = { type: 'hinge', min: 0, max: 0 } as const;

/** One arm's parts: plinth, boom, jib, clamp (ids + `a.suffix`). */
function armParts(a: CraneArm): PartDef[] {
  const s = a.suffix;
  return [
    // Plinth: the fixed slewing base on its tower / crane base (the style C
    // art draws that under it), facing `a.facing`.
    {
      id: `plinth${s}`, parent: null, anchorX: a.pivotX, anchorY: a.pivotY,
      baseAngle: a.facing, joint: lockedHinge, rest: 0, layer: 'over', kind: 'cosmetic',
      outline: [-24, -24, 24, -24, 30, 0, 24, 24, -24, 24, -30, 0],
    },
    {
      id: `boom${s}`, parent: `plinth${s}`, anchorX: 0, anchorY: 0,
      joint: { type: 'hinge', min: a.boomMin, max: a.boomMax }, rest: a.boomRest, layer: 'over', kind: 'cosmetic',
      outline: box(-10, -17, a.boom + 8, 17),
    },
    {
      id: `jib${s}`, parent: `boom${s}`, anchorX: a.boom, anchorY: 0,
      joint: { type: 'hinge', min: 0, max: 2 * Math.PI }, rest: JIB_FOLD, layer: 'over', kind: 'cosmetic',
      outline: box(-8, -13, a.jib, 13),
    },
    // Clamp head at the jib tip (its origin IS the IK end effector).
    {
      id: `clamp${s}`, parent: `jib${s}`, anchorX: a.jib, anchorY: 0,
      joint: lockedHinge, rest: 0, layer: 'over', kind: 'cosmetic',
      outline: [-6, -18, 15, -18, 21, -9, 12, -9, 12, 9, 21, 9, 15, 18, -6, 18],
    },
  ];
}

/** The crane parts on `bay`: every arm (the dock art paints the apron:
 *  `structureDeckZones.ts`). */
function craneParts(bay: CraneBay): readonly PartDef[] {
  return bay.arms.flatMap(armParts);
}

// Path (structure-restyle 2g). A crane never passes through its own dock:
//  - swing side out from the island: per target the elbow takes the fold that
//    puts it out over the apron, away from the island. A fixed fold
//    sent the boom back across the roof for targets on the other side;
//  - the jib may slew over its boom (limits [0, 2π]), so going from the
//    stowed CCW fold to a CW reach passes the fold (tip over the tower), never
//    straight out (860 long always pokes past the apron);
//  - a READY waypoint halfway: the boom first swings out from the island
//    with the jib still folded, then reaches. A straight blend from the stow
//    unfolded the jib while the boom swung, so the jib swept down through the
//    dock house (the far-corner bug). READY's jib is `foldMirror`: on a CW
//    reach it is the mirrored fold, so the jib slews over the boom in this
//    first half (ease 'out': it crosses the exact fold, tip on the pivot,
//    between ticks, so an abort never catches the one pose with no unique IK);
//  - READY -> target is a straight TIP path (`tipPath`, smoothstep): the
//    clamp runs straight at the target on the target's fold and stops at rest
//    on it, so the reach's end IS the hold pose with no pop. The smoothstep is
//    timed in joint travel (`evaluate.ts retimeTipPath`): the line leaves
//    READY by the pivot, where an evenly eased tip whipped the boom. The old joint
//    blend (jib linear, boom cubic 'in') swung the clamp out sideways and away
//    from the ship first, then whipped it across at full speed into the hold
//    (the Capital bay take);
//  - retract is the exact reverse (straight back to READY, then the boom
//    down). An aborted reach retracts from its current tip, which lies on the
//    reach's line, so it retraces the same path.
//  holds the zone property for reach, retract and abort.
const READY = DOCK_CRANE_REACH_TICKS / 2;

/** One arm's three clips (reach, hold, retract) on its own chain. */
function armClips(a: CraneArm): ClipDef[] {
  const boom = `boom${a.suffix}`, jib = `jib${a.suffix}`;
  const ik = { chain: [boom, jib], tipX: a.jib, tipY: 0, bend: 1, swingSide: { x: a.swingX, y: a.swingY } } as const;
  /** Reach / retract: the tip runs straight between READY and the target. */
  const pathIk = { ...ik, tipPath: true } as const;
  return [
    {
      id: a.reachClip, ik: pathIk,
      tracks: [
        { part: boom, keys: [{ tick: READY, value: a.boomReady }, { tick: DOCK_CRANE_REACH_TICKS, fromTarget: true }] },
        { part: jib, keys: [{ tick: READY, value: JIB_FOLD, foldMirror: true, ease: 'out' }, { tick: DOCK_CRANE_REACH_TICKS, fromTarget: true }] },
      ],
    },
    {
      id: a.holdClip, ik,
      tracks: [
        { part: boom, keys: [{ tick: 0, fromTarget: true }] },
        { part: jib, keys: [{ tick: 0, fromTarget: true }] },
      ],
    },
    {
      id: a.retractClip, ik: pathIk,
      tracks: [
        { part: boom, keys: [{ tick: 0, fromTarget: true }, { tick: READY, value: a.boomReady }, { tick: DOCK_CRANE_REACH_TICKS, value: a.boomRest }] },
        { part: jib, keys: [{ tick: 0, fromTarget: true }, { tick: READY, value: JIB_FOLD, foldMirror: true }, { tick: DOCK_CRANE_REACH_TICKS, value: JIB_FOLD, ease: 'in' }] },
      ],
    },
  ];
}

/** The crane rig on `bay`: every arm with its own clips (the same arm and
 *  clip shapes on every kind). A clip moves only its own arm; the others
 *  rest stowed. */
export function craneRigDef(bay: CraneBay): RigDef {
  return { id: bay.rigId, parts: craneParts(bay), clips: bay.arms.flatMap(armClips) };
}

/** Freight dock D6: one rig over all of a kind's bays (`bays` share one
 *  `rigId`): every bay's arms, parts and clips, in bay order. */
export function craneKindRigDef(bays: readonly CraneBay[]): RigDef {
  return { id: bays[0]!.rigId, parts: bays.flatMap(craneParts), clips: bays.flatMap((b) => b.arms.flatMap(armClips)) };
}

/**
 * How an aborted reach retracts (structure shapes S8b). The retract IS the
 * reach played backwards: its first half runs the reach's straight line
 * (target → READY) and its second half the reach's swing (READY → stow),
 * eases mirrored (`ease` out ↔ in). So an abort `el` ticks into a reach
 * starts the retract on the same target, back-dated so its clock stands at
 * `REACH_TICKS − el`: the arm reverses in place, whatever the fold. (A
 * retract solved from the tip took the swing-side fold, which the stowed
 * arm, its boom back over the island, is not on: a one-frame boom flip.)
 * A hold (or any non-reach clip of `arm`) retracts from its target now.
 * Null when `clipId` is already `arm`'s retract.
 */
export function craneAbortRetract(
  arm: CraneArm, clipId: string, startTick: number, target: { readonly x: number; readonly y: number } | undefined, nowTick: number,
): { clipId: string; startTick: number; target: { readonly x: number; readonly y: number } | undefined } | null {
  if (clipId === arm.retractClip) return null;
  const el = Math.min(DOCK_CRANE_REACH_TICKS, Math.max(0, nowTick - startTick));
  if (clipId === arm.reachClip) return { clipId: arm.retractClip, startTick: nowTick - (DOCK_CRANE_REACH_TICKS - el), target };
  return { clipId: arm.retractClip, startTick: nowTick, target };
}
