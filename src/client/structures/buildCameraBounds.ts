/**
 * Sensors S11a, build-mode camera (owner-approved design, docs/architecture/
 * sensors.md "S11a build camera"). Not a new camera: build mode already pulls
 * the camera back and restores it (`buildModeView.ts`); this only BOUNDS that
 * camera while a structure is being placed, in a sensors room:
 *
 * - Placing near your own base: the box is that base's deck (the island of
 *   your plates, `PlateSet`, the area the `off-deck` rule lets you build on)
 *   plus {@link BUILD_BOUND_MARGIN}, so the next ring of plates is reachable.
 * - Placing a new Capital: the box is centred on your ship each frame
 *   ({@link CAPITAL_LOCK_HALF}); "Screen locked until capital placed"
 *   (`CapitalLockBanner`). The strip's ✕ (`cancelPlacement`) clears
 *   `placementKind`, which unlocks it.
 *
 * Written per frame by `gameRafLoop` onto `mirror.buildCameraBounds` (GAME
 * space); the renderer's camera director hands it to `Camera.setBounds`.
 * The steady state allocates nothing (#14); the island flood fill runs only
 * when placement starts or the plates change.
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import { PLATE_DIRS, PLATE_REACH, plateCentreWorldInto } from '../../core/hex/plates.js';
import type { HexPoint } from '../../core/hex/hex.js';
import { localCameraKey } from '../render/camera/localCameraKey.js';

/** The structure kind that starts a new base. */
export const CAPITAL_PLACE_KIND = 'capital';
/** Margin round a base's deck: covers the centre of a new neighbouring plate
 *  (3440 u from an edge plate's centre, so ~1390 u past its edge). */
export const BUILD_BOUND_MARGIN = PLATE_REACH;
/** Half the capital lock box: one plate (the Capital lays one) plus the margin. */
export const CAPITAL_LOCK_HALF = PLATE_REACH + BUILD_BOUND_MARGIN;

/** A game-space box. */
export interface BoundBox { x0: number; y0: number; x1: number; y1: number }

/** The plate queries the bound needs (`PlateSet`). */
export interface BoundPlates {
  readonly version: number;
  hasPlate(owner: string, i: number, j: number): boolean;
  forEachPlate(owner: string, visit: (i: number, j: number) => void): void;
}

/** This frame's camera view (renderer feedback, game space). */
export interface BoundView { readonly viewX: number; readonly viewY: number; readonly viewHalf: number }

/** Does the screen lock for a new Capital (banner + lock)? Pure. */
export function capitalLockOn(sensors: boolean, buildMode: boolean, placementKind: string | null): boolean {
  return sensors && buildMode && placementKind === CAPITAL_PLACE_KIND;
}

/** The capital lock box round (x, y). Pure; writes `out`. */
export function capitalLockBoxInto(x: number, y: number, out: BoundBox): BoundBox {
  out.x0 = x - CAPITAL_LOCK_HALF; out.x1 = x + CAPITAL_LOCK_HALF;
  out.y0 = y - CAPITAL_LOCK_HALF; out.y1 = y + CAPITAL_LOCK_HALF;
  return out;
}

const PT: HexPoint = { x: 0, y: 0 };
/** Nearest-plate search state (module scratch, one visitor made once). */
const near = { x: 0, y: 0, best: Infinity, i: 0, j: 0 };
function visitNear(i: number, j: number): void {
  plateCentreWorldInto(i, j, PT);
  const dx = PT.x - near.x, dy = PT.y - near.y, d2 = dx * dx + dy * dy;
  if (d2 < near.best) { near.best = d2; near.i = i; near.j = j; }
}

/** `owner`'s plate whose centre is nearest (x, y) within `range`, into `out`;
 *  false when none is. */
export function nearestPlateInto(plates: BoundPlates, owner: string, x: number, y: number, range: number, out: { i: number; j: number }): boolean {
  near.x = x; near.y = y; near.best = Infinity;
  plates.forEachPlate(owner, visitNear);
  if (near.best > range * range) return false;
  out.i = near.i; out.j = near.j;
  return true;
}

/** Packed plate key for the flood fill. */
function key(i: number, j: number): number {
  return (i + 1048576) * 2097152 + (j + 1048576);
}
const seen = new Set<number>();
const stack: number[] = [];

/**
 * The box of the island of `owner`'s plates joined to plate (si, sj) (the
 * base's deck: plates touching side to side), each plate out to
 * {@link PLATE_REACH}, grown by `margin`. False when (si, sj) is not a plate.
 * Cold path (placement start, plate change): reuses its scratch.
 */
export function plateIslandBoxInto(plates: BoundPlates, owner: string, si: number, sj: number, margin: number, out: BoundBox): boolean {
  if (!plates.hasPlate(owner, si, sj)) return false;
  seen.clear();
  stack.length = 0;
  stack.push(si, sj);
  seen.add(key(si, sj));
  out.x0 = Infinity; out.y0 = Infinity; out.x1 = -Infinity; out.y1 = -Infinity;
  while (stack.length > 0) {
    const j = stack.pop()!, i = stack.pop()!;
    plateCentreWorldInto(i, j, PT);
    if (PT.x < out.x0) out.x0 = PT.x;
    if (PT.x > out.x1) out.x1 = PT.x;
    if (PT.y < out.y0) out.y0 = PT.y;
    if (PT.y > out.y1) out.y1 = PT.y;
    for (let d = 0; d < PLATE_DIRS.length; d++) {
      const ni = i + PLATE_DIRS[d]!.i, nj = j + PLATE_DIRS[d]!.j, k = key(ni, nj);
      if (seen.has(k) || !plates.hasPlate(owner, ni, nj)) continue;
      seen.add(k);
      stack.push(ni, nj);
    }
  }
  const grow = PLATE_REACH + margin;
  out.x0 -= grow; out.y0 -= grow; out.x1 += grow; out.y1 += grow;
  return true;
}

const MODE_NONE = 0, MODE_BASE = 1, MODE_CAPITAL = 2;
const st = {
  mode: MODE_NONE,
  /** Base mode: a base was found (seed plate valid). */
  hasBase: false,
  seed: { i: 0, j: 0 },
  version: -1,
  /** Capital mode: the last lock centre (ship, else the view at start). */
  ax: 0,
  ay: 0,
};
const box: BoundBox = { x0: 0, y0: 0, x1: 0, y1: 0 };

/** Forget the bound (teardown, tests). */
export function resetBuildCameraBounds(): void {
  st.mode = MODE_NONE;
  st.hasBase = false;
  st.version = -1;
}

let shipsOf: RenderMirror['ships'] | null = null;
const hasShip = (k: string): boolean => shipsOf !== null && shipsOf.has(k);

/** The hull the capital lock frames: the ship flown before Build, else the
 *  pilot's ship or own parked hull (`localCameraKey`). */
function lockShip(mirror: RenderMirror, flyShipId: string | null): { x: number; y: number } | undefined {
  const fly = flyShipId !== null ? mirror.ships.get(flyShipId) : undefined;
  if (fly) return fly;
  shipsOf = mirror.ships;
  const k = localCameraKey(mirror, hasShip);
  shipsOf = null;
  return k === null ? undefined : mirror.ships.get(k.key);
}

/** (Re)find the base the view is on: nearest own plate within the view. */
function pickBase(plates: BoundPlates, owner: string, view: BoundView): void {
  st.version = plates.version;
  st.hasBase = view.viewHalf > 0
    && nearestPlateInto(plates, owner, view.viewX, view.viewY, view.viewHalf + PLATE_REACH, st.seed)
    && plateIslandBoxInto(plates, owner, st.seed.i, st.seed.j, BUILD_BOUND_MARGIN, box);
}

/**
 * Per frame. Returns the bound (shared scratch, game space) or null. The
 * base is picked when placement starts (and again when the plates change);
 * with no own plate in view, no bound.
 */
export function stepBuildCameraBounds(
  sensors: boolean,
  buildMode: boolean,
  placementKind: string | null,
  view: BoundView,
  mirror: RenderMirror,
  plates: BoundPlates | null,
  flyShipId: string | null,
): BoundBox | null {
  if (!sensors || !buildMode || placementKind === null) {
    if (st.mode !== MODE_NONE) resetBuildCameraBounds();
    return null;
  }
  if (placementKind === CAPITAL_PLACE_KIND) {
    if (st.mode !== MODE_CAPITAL) { st.mode = MODE_CAPITAL; st.ax = view.viewX; st.ay = view.viewY; }
    const ship = lockShip(mirror, flyShipId);
    if (ship) { st.ax = ship.x; st.ay = ship.y; }
    return capitalLockBoxInto(st.ax, st.ay, box);
  }
  const owner = mirror.localPlayerId;
  if (plates === null || !owner) return null;
  if (st.mode !== MODE_BASE) { st.mode = MODE_BASE; pickBase(plates, owner, view); }
  else if (plates.version !== st.version) {
    // The deck changed (a plate laid or lost): the same island, else re-pick.
    st.version = plates.version;
    st.hasBase = st.hasBase && plateIslandBoxInto(plates, owner, st.seed.i, st.seed.j, BUILD_BOUND_MARGIN, box);
    if (!st.hasBase) pickBase(plates, owner, view);
  }
  return st.hasBase ? box : null;
}
