/**
 * A structure wreck piece's share of what the live structure draws OVER its
 * bake (structure break-up: "what you see alive = what breaks"). A live
 * structure draws its bake (`structHandleFor`) PLUS its rig's parts as live
 * Graphics (`StructureRigView`: solar panels, crane boom and pad, hatch
 * leaves, the turret riser, fan blades) PLUS its gun(s) (the mount cluster,
 * `MountVisualManager`); the bake alone has none of them, so a piece
 * wearing only the bake lost them.
 *
 * Not a second rig or mount system: the piece gets one ordinary
 * `StructureRigView` of the kind's rig, posed once in its idle pose (no
 * clip, no sun: aiming parts at rest, lights off, spinners stopped: it is
 * dead), and its guns built by the mount code's own builders (`gunLayers`
 * for a ready gun bake, else today's bar, `buildTurretGfx`), static at the
 * mount's rest angle and placed on the rig's mount part (`placeMount`) as
 * the live cluster is. No `MountVisualManager` entry. All of it sits in the
 * structure's local Pixi frame offset to the piece exactly as the piece's
 * art meshes are (`-cx, cy`), clipped to the piece outline by a mask, so
 * each part breaks with the piece it sits on. Built once per piece sprite;
 * nothing per frame (invariant #14). The caller tints it with the art
 * (burnt like the dead hull) and destroys it with the sprite.
 */
import { Container, Graphics } from 'pixi.js';
import { rigForStructureKind } from '../../../core/articulation/rigCatalogue.js';
import { getStructureKind } from '../../../shared-types/structureKinds.js';
import type { ShipArt } from '../art/ArtService.js';
import { shipTurrets, structureTurrets, type TurretPlace } from '../art/turretLayout.js';
import { buildTurretGfx, gunLayers } from '../MountVisualManager.js';
import { StructureRigView } from './structureRigs.js';
import { structureRigScale } from './structurePartsArt.js';
import { structureWreckSource } from '../../../core/destruction/wreckSource.js';
import { getShipKind, isShipKindId } from '../../../shared-types/shipKinds.js';
import { shipPrimaryColor } from '../../../core/geometry/shipHullOutline.js';
import { pointInRing } from './wreckGlowStrip.js';
import { wreckAimFromU16 } from '../../../shared-types/messages/wreckDescriptor.js';

/** The piece geometry this needs: centroid and outline (body-local math-up). */
export interface WreckRigPiece {
  cx: number;
  cy: number;
  outline: ReadonlyArray<{ x: number; y: number }>;
}

/**
 * The rig parts and guns of structure kind `kindId` that fall on `piece`, as
 * one masked container in the piece's local Pixi frame; null when the kind
 * has neither (its bake is all it draws). `guns[i]`: the ready gun bake of
 * `structureTurrets(kindId)[i]` (the live gun's own), null/absent = the bar.
 */
export function structureWreckRigArt(
  kindId: string, piece: WreckRigPiece, guns: ReadonlyArray<ShipArt | null> | null = null,
): Container | null {
  const rig = rigForStructureKind(kindId);
  const places = structureTurrets(kindId);
  if (rig === null && places.length === 0) return null;
  const root = new Container();
  root.label = 'wreck-rig';
  const body = new Container();
  body.label = 'wreck-rig-body';
  // The structure's local Pixi frame → the piece's (as `litPieceGeometry`'s mesh offset).
  body.position.set(-piece.cx, piece.cy);
  root.addChild(body);
  let view: StructureRigView | null = null;
  if (rig !== null) {
    view = new StructureRigView(rig, structureRigScale(kindId));
    view.running = false; // dead: lit overlays off, spinners hold
    view.update(null, 0, 0, 0, 0, 1, undefined);
    view.over.zIndex = 0; // the game's layer bands mean nothing inside one piece
    view.under.zIndex = 0;
    body.addChild(view.under, view.plane);
  }
  let pivots: Container[] = [];
  if (places.length > 0) {
    // The live cluster: over the plane parts, under the lifted ones.
    const cluster = wreckGuns(places, getStructureKind(kindId).color, guns);
    pivots = cluster.children as Container[];
    view?.placeMount(cluster);
    body.addChild(cluster);
  }
  if (view !== null) body.addChild(view.over);
  // The structure's hull, body frame (Pixi) → the piece's.
  const hull = structureWreckSource({ k: getStructureKind(kindId).id }).outline.map(([x, y]) => ({ x: x - piece.cx, y: y + piece.cy }));
  const { mask, ring } = pieceMask(piece);
  if (pivots.length > 0) addBarrelOverhangs(mask, root, hull, ring, places, pivots);
  if (view !== null) addPartOverhangs(mask, root, body, view, hull, ring);
  root.addChild(mask);
  root.mask = mask;
  return root;
}

/**
 * A ship wreck piece's share of the dead hull's guns (filmed in the trailer's
 * rail-follow take 7: a dying capital's turrets all turned into empty sockets
 * in the one frame its wreck replaced it, because the bake has the sockets
 * and the guns are the live mount cluster drawn over it). The mount code's
 * own builders, static at each mount's rest angle, in the hull's local frame
 * offset to the piece. Unlike a structure's piece, a gun is never clipped or
 * shared: it rides whole on the one piece its pivot sits on (a gun on a cut
 * line has no piece: it went with the hull). No mask, so the pieces still
 * batch (a stencil mask per piece costs a phone draw calls). Null for a
 * kind with no turrets or a piece holding none. Build time only (#14).
 */
export function shipWreckGunArt(
  kindId: string, piece: WreckRigPiece, guns: ReadonlyArray<ShipArt | null> | null = null,
  aim?: ReadonlyArray<number>,
): Container | null {
  if (!isShipKindId(kindId)) return null;
  const all = shipTurrets(kindId);
  if (all.length === 0) return null;
  const ring = piece.outline.map((v) => ({ x: v.x, y: -v.y })); // the piece's Pixi frame
  const places: TurretPlace[] = [], gunArts: Array<ShipArt | null> = [], offs: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const p = all[i]!;
    if (!pointInRing(ring, p.px - piece.cx, p.py + piece.cy)) continue;
    places.push(p);
    gunArts.push(guns?.[i] ?? null);
    // The descriptor's aims are per catalogue mount, as `shipTurrets` places.
    offs.push(aim?.[i] !== undefined ? wreckAimFromU16(aim[i]!) : 0);
  }
  if (places.length === 0) return null;
  const cluster = wreckGuns(places, shipPrimaryColor(getShipKind(kindId)), gunArts, offs);
  cluster.label = 'wreck-rig';
  cluster.position.set(-piece.cx, piece.cy); // the hull's local Pixi frame → the piece's
  return cluster;
}

/** The live cluster's guns, static at each mount's rest angle plus its aim
 *  offset (`aim[i]`, radians, as `applyMountAngles`; absent = rest): the
 *  ready gun bake (`guns[i]`), else the bar. One pivot child per place. */
function wreckGuns(
  places: readonly TurretPlace[], color: number, guns: ReadonlyArray<ShipArt | null> | null, aim: ReadonlyArray<number> | null = null,
): Container {
  const cluster = new Container();
  cluster.label = 'wreck-guns';
  for (let i = 0; i < places.length; i++) {
    const p = places[i]!;
    const pivot = new Container();
    pivot.label = 'wreck-gun';
    pivot.position.set(p.px, p.py);
    pivot.rotation = -(p.mount.baseAngle + (aim?.[i] ?? 0));
    const art = guns?.[i] ?? null;
    if (art !== null) gunLayers(art, pivot, 0);
    else pivot.addChild(buildTurretGfx(p.mount, color));
    cluster.addChild(pivot);
  }
  return cluster;
}

/** The piece's outline as a mask (root = piece Pixi frame) and its ring. */
function pieceMask(piece: WreckRigPiece): { mask: Graphics; ring: Array<{ x: number; y: number }> } {
  const mask = new Graphics();
  mask.label = 'wreck-rig-mask';
  const ring = piece.outline.map((v) => ({ x: v.x, y: -v.y }));
  mask.poly(ring).fill({ color: 0xffffff }); // once per piece
  return { mask, ring };
}

/** Marching steps along a barrel when finding where it leaves the hull. */
const EXIT_STEPS = 32;
/** Where the overhang's owner is decided, in barrel widths: this far back
 *  from the hull exit along the barrel, this far off its axis (a generic
 *  point, never on a cut through the mount or along the barrel). */
const OWNER_BACK = 0.5, OWNER_SIDE = 0.3;

/**
 * A live turret's barrel reaches its muzzle (`structureTurretMuzzle`: 1.6 ×
 * the turret radius), past the hull; the piece mask (its outline) cut it at
 * the hull side, leaving a stub. The barrel past the hull goes with the
 * piece the barrel leaves the hull from (the piece holding the barrel just
 * inside the hull side): that piece's mask adds the barrel strip from there
 * to its tip, so the overhang carries on from the barrel that piece draws.
 * Not the piece holding the PIVOT: a cut through the mount leaves the pivot
 * on a corner shared by every piece around it, so the strip went to a piece
 * the barrel does not lie on and hung off it in space (r3 stills). Inside the
 * hull the barrel still breaks with the pieces it lies on. Root (piece Pixi)
 * frame; build time only.
 */
function addBarrelOverhangs(
  mask: Graphics, root: Container, hull: ReadonlyArray<{ x: number; y: number }>,
  ring: ReadonlyArray<{ x: number; y: number }>, places: readonly TurretPlace[], pivots: readonly Container[],
): void {
  for (let i = 0; i < pivots.length; i++) {
    const pv = pivots[i]!, pl = places[i]!;
    const hw = pl.wid, len = Math.max(pl.muzzle, pl.len) + pl.wid;
    const inHull = (lat: number, t: number): boolean => {
      const p = root.toLocal({ x: lat, y: -t }, pv);
      return pointInRing(hull, p.x, p.y);
    };
    // Where the barrel's sides and axis first leave the hull (the earliest).
    let t0 = len;
    for (const lat of [-hw, 0, hw]) {
      let lo = 0, hi = -1;
      for (let k = 1; k <= EXIT_STEPS; k++) { const t = (len * k) / EXIT_STEPS; if (!inHull(lat, t)) { hi = t; break; } lo = t; }
      if (hi < 0) continue;
      for (let k = 0; k < 12; k++) { const m = (lo + hi) / 2; if (inHull(lat, m)) lo = m; else hi = m; }
      t0 = Math.min(t0, lo);
    }
    if (t0 >= len) continue; // all inside the hull (a rack): the outline mask keeps it
    const own = root.toLocal({ x: OWNER_SIDE * hw, y: -Math.max(0, t0 - OWNER_BACK * hw) }, pv);
    if (!pointInRing(ring, own.x, own.y)) continue; // the barrel leaves the hull from another piece
    mask.poly([[-hw, -t0], [hw, -t0], [hw, -len], [-hw, -len]].map(([x, y]) => root.toLocal({ x: x!, y: y! }, pv))).fill({ color: 0xffffff });
  }
}

/** Bisection steps finding where a part past the hull meets it. */
const MEET_STEPS = 16;
/** Where a part overhang's owner is decided, as fractions of the part's
 *  distance from the structure centre: this far in from where it meets the
 *  hull, this far off that line (a generic point, never on a cut). */
const PART_OWNER_IN = 0.05, PART_OWNER_SIDE = 0.01;

/**
 * A rig part drawn past the hull (the freight dock's landing pad: the crane rig's
 * `lip` apron beyond the open edge) was clipped away by every piece's mask,
 * so a dead dock (then the Capital too) lost its pad. As a barrel past the hull
 * (`addBarrelOverhangs`), the part goes whole with the piece it attaches to:
 * the piece holding the hull just inside where the line from the part's
 * centre to the structure's centre meets it; no other piece draws it. A part
 * whose centre is on the hull keeps breaking with the pieces it lies on.
 * Root (piece Pixi) frame; build time only.
 */
function addPartOverhangs(
  mask: Graphics, root: Container, body: Container, view: StructureRigView,
  hull: ReadonlyArray<{ x: number; y: number }>, ring: ReadonlyArray<{ x: number; y: number }>,
): void {
  const origin = root.toLocal({ x: 0, y: 0 }, body);
  if (!pointInRing(hull, origin.x, origin.y)) return;
  for (let i = 0; i < view.rig.partCount; i++) {
    const o = view.rig.parts[i]!.outline;
    if (o === undefined || o.length < 6) continue;
    const g = view.parts[i]!;
    const pts: Array<{ x: number; y: number }> = [];
    let cx = 0, cy = 0;
    for (let j = 0; j < o.length; j += 2) {
      const p = root.toLocal({ x: o[j]!, y: -o[j + 1]! }, g); // the part's art frame (`outlinePts`' flip)
      pts.push({ x: p.x, y: p.y });
      cx += p.x; cy += p.y;
    }
    cx /= pts.length; cy /= pts.length;
    if (pointInRing(hull, cx, cy)) continue; // on the hull: the outline masks keep it
    const dx = origin.x - cx, dy = origin.y - cy, d = Math.hypot(dx, dy);
    let lo = 0, hi = 1;
    for (let k = 0; k < MEET_STEPS; k++) { const m = (lo + hi) / 2; if (pointInRing(hull, cx + dx * m, cy + dy * m)) hi = m; else lo = m; }
    const ux = dx / d, uy = dy / d;
    const ox = cx + dx * hi + (ux * PART_OWNER_IN - uy * PART_OWNER_SIDE) * d;
    const oy = cy + dy * hi + (uy * PART_OWNER_IN + ux * PART_OWNER_SIDE) * d;
    if (!pointInRing(ring, ox, oy)) continue; // it attaches to another piece
    mask.poly(pts).fill({ color: 0xffffff });
  }
}
