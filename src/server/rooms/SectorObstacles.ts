/**
 * The room's one obstacle gatherer (navigation plan, Stage E slice 2).
 *
 * Every question of the form "what solid things are near here?" reads this:
 * structure placement and connection line of sight (`rocks`; placement alone
 * opts in to wreck pieces, loaded and not), warp / trip /
 * fleet landing (`landing`), join spawns (`structureBoxes`, `hullCircles`) and
 * convoy spawns. It replaced four hand-written gathers in `SectorRoom` that
 * each saw a different subset (landing missed field rocks with no body and
 * shield walls).
 *
 * Outputs are scratch: each call refills the same arrays with the same pooled
 * records, so a caller must use the result before its next call and never
 * keep it. Field rocks whose chunk is not loaded come from the cut field's
 * `dormantObstacles` (a layout cut; it allocates, discrete actions only).
 */
import type { GridObstacle, ObstacleBox } from '../../core/structures/Grid.js';
import { rockObstacleParts } from '../../core/structures/Grid.js';
import type { SiteBox, SiteCircle, SiteSegment } from '../../core/bases/baseSite.js';
import type { SwarmEntityRecord } from '../net/SwarmEntityRegistry.js';
import type { StructureRecord } from '../structures/StructureRegistry.js';
import { SLOT_ANGLE_OFF, SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import { isTeleporterKind } from '../../shared-types/teleport.js';
import { gateWorldAxisBoxes } from '../../core/structures/gateGeometry.js';
import { SWARM_KIND_WRECK } from '../../shared-types/swarmWireFormat.js';
import { STRUCTURE_PLACE_BY_PARTS, structureColliderPolygons } from '../../core/structures/structureHitParts.js';

/** Receives each pilot hull (active ship or parked hull). */
export interface HullSink {
  /** `shipId` is set for a parked (lingering) hull, unset for an active ship;
   *  `pending` marks a pilot still joining (not in the world yet). */
  hull(x: number, y: number, kind: string | undefined, playerId: string | undefined, shipId: string | undefined, pending: boolean): void;
}

/** Receives each blocking shield wall. */
export interface WallSink {
  wall(ax: number, ay: number, bx: number, by: number, halfThickness: number): void;
}

export interface SectorObstacleSources {
  structures: { all(): Iterable<StructureRecord> };
  swarm: { all(): Iterable<SwarmEntityRecord> };
  sab(): Float32Array;
  /** Field rocks reaching into `box` that have no body now (cut field only);
   *  with `wrecks`, also the wreck field's unloaded hull pieces, or with
   *  `'footprints'` each unloaded hull as one footprint circle. */
  dormantRocks?(box: ObstacleBox, out: GridObstacle[], wrecks?: boolean | 'footprints'): void;
  /** Every pilot's active ship and parked hull. */
  forEachHull(sink: HullSink): void;
  /** Every wall that blocks right now. */
  forEachWall?(sink: WallSink): void;
  /** A ship kind's clearance against other hulls and walls (#18). */
  clearanceOf(kind: string | undefined): number;
  /** A ship kind's extent for join spacing (hull radius + shield pad, #18);
   *  undefined for an id that is not a ship kind. */
  extentOf(kind: string): number | undefined;
}

/** Which hulls `landing` / `hullCircles` skip. */
interface HullFilter {
  mode: 'landing' | 'join';
  playerId: string;
  skipOwn: boolean;
  onlySkipShipId: string | undefined;
  x: number;
  y: number;
  near: number;
}

/** A rock's narrow-phase parts by outline, built once per outline (a field
 *  rock's convex hull, or an asteroid's outline wrapped as one part). */
const partsCache = new WeakMap<object, NonNullable<GridObstacle['parts']>>();

export function rockParts(rec: SwarmEntityRecord): GridObstacle['parts'] {
  if (rec.wreckParts) return rec.wreckParts;
  if (!rec.vertices) return undefined;
  let p = partsCache.get(rec.vertices);
  if (!p) { p = rockObstacleParts(rec.vertices, null, rec.fieldRock === true)!; partsCache.set(rec.vertices, p); }
  return p;
}

/** A teleporter's world-axis collider boxes per kind, by 30° turn (+12 when
 *  mirrored; S7: the hex chamber turns 30° + 60°·k on a deck): built once
 *  each, so `structureBoxes` allocates nothing after. */
const padBoxCache = new Map<string, Float32Array[]>();
const NO_BOXES = new Float32Array(0);

function padBoxes(r: StructureRecord): Float32Array {
  const q = (((Math.round((r.rot ?? 0) / 30) % 12) + 12) % 12) + (r.mirror === true ? 12 : 0);
  let byTurn = padBoxCache.get(r.kind);
  if (byTurn === undefined) { byTurn = []; padBoxCache.set(r.kind, byTurn); }
  return byTurn[q] ??= gateWorldAxisBoxes(r.kind, ((q % 12) * 30 * Math.PI) / 180, q >= 12) ?? NO_BOXES;
}

/** A parts-placed kind's (the Capital's) solid collider parts as world-axis
 *  boxes (x, y offsets, half w, h; 4 per part), turned `rot` degrees.
 *  Cached per kind, turn and mirror (discrete landings only). */
const solidPartBoxCache = new Map<string, Float32Array>();

function solidPartBoxes(r: StructureRecord): Float32Array {
  const rot = r.rot ?? 0, key = r.kind + '|' + rot + '|' + (r.mirror === true ? 1 : 0);
  let out = solidPartBoxCache.get(key);
  if (out !== undefined) return out;
  const parts = structureColliderPolygons(r.kind, r.mirror) ?? [];
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const boxes = new Float32Array(parts.length * 4);
  parts.forEach((p, i) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const v of p) {
      const wx = v.x * c - v.y * s, wy = v.x * s + v.y * c;
      x0 = Math.min(x0, wx); x1 = Math.max(x1, wx); y0 = Math.min(y0, wy); y1 = Math.max(y1, wy);
    }
    boxes[i * 4] = (x0 + x1) / 2; boxes[i * 4 + 1] = (y0 + y1) / 2; boxes[i * 4 + 2] = (x1 - x0) / 2; boxes[i * 4 + 3] = (y1 - y0) / 2;
  });
  solidPartBoxCache.set(key, boxes);
  return boxes;
}

export class SectorObstacles implements HullSink, WallSink {
  /** Rocks (live + dormant) from the last `rocks` call. */
  readonly rockList: GridObstacle[] = [];
  /** Structure solid boxes from the last `landing` / `structureBoxes` call. */
  readonly boxes: SiteBox[] = [];
  /** Bodies and hulls as circles from the last `landing` / `hullCircles` call. */
  readonly circles: SiteCircle[] = [];
  /** Blocking walls from the last `landing` call. */
  readonly walls: SiteSegment[] = [];

  private readonly rockPool: GridObstacle[] = [];
  private readonly boxPool: SiteBox[] = [];
  private readonly circlePool: SiteCircle[] = [];
  private readonly wallPool: SiteSegment[] = [];
  private readonly dormant: GridObstacle[] = [];
  private readonly filter: HullFilter = { mode: 'landing', playerId: '', skipOwn: true, onlySkipShipId: undefined, x: 0, y: 0, near: Infinity };
  private readonly nearBox: ObstacleBox = { x0: 0, y0: 0, x1: 0, y1: 0 };
  /** Structure ids `structureBoxes(true)` gave as solid parts (their swarm
   *  circle is skipped by `landing`). */
  private readonly byPartsIds = new Set<string>();

  constructor(private readonly src: SectorObstacleSources) {}

  /** Live asteroids and field rocks (swarm kind 0, SAB pose, collider parts),
   *  plus with `near` the field rocks in that box that have no body. Placement
   *  and connection line of sight. `wrecks` (placement and its preview only,
   *  wreck fields 7 / plan R13): also wreck pieces (kind 4, battle and field,
   *  by their parts) and, with `near`, the wreck field's unloaded hulls. Off
   *  for the link line-of-sight sweep, so links never change. */
  rocks(near?: ObstacleBox, wrecks = false): GridObstacle[] {
    const out = this.rockList, f = this.src.sab();
    let n = 0;
    for (const rec of this.src.swarm.all()) {
      if (rec.kind !== 0 && !(wrecks && rec.kind === SWARM_KIND_WRECK)) continue;
      const b = slotBase(rec.slot);
      const o = this.rockPool[n] ??= { x: 0, y: 0, radius: 0 };
      o.x = f[b + SLOT_X_OFF]!; o.y = f[b + SLOT_Y_OFF]!; o.radius = rec.radius; o.angle = f[b + SLOT_ANGLE_OFF]!;
      o.parts = rockParts(rec);
      out[n++] = o;
    }
    out.length = n;
    if (near && this.src.dormantRocks) this.src.dormantRocks(near, out, wrecks);
    return out;
  }

  /** Solid structure boxes (a teleporter's pad is open: only its collider
   *  parts, `gateWorldAxisBoxes`: the gate's posts, a chamber's walls turned
   *  with the pad). `solidParts`: a kind placed by its parts
   *  (`STRUCTURE_PLACE_BY_PARTS`, the Capital's ring fortress) gives its solid
   *  collider parts too, not its whole plate: what a ship really hits.
   *  `'all'`: EVERY kind with collider parts gives its parts (a ship restored
   *  from the save on a dock's open apron stays on the bay, `joinFreshSpawn`). */
  structureBoxes(solidParts: boolean | 'all' = false): SiteBox[] {
    const out = this.boxes;
    this.byPartsIds.clear();
    let n = 0;
    for (const r of this.src.structures.all()) {
      const b = solidParts === 'all' || (solidParts && STRUCTURE_PLACE_BY_PARTS.has(r.kind)) ? solidPartBoxes(r) : NO_BOXES;
      if (b.length > 0) {
        for (let i = 0; i + 3 < b.length; i += 4) n = this.pushBox(n, r.x + b[i]!, r.y + b[i + 1]!, b[i + 2]!, b[i + 3]!);
        this.byPartsIds.add(r.id);
      } else if (isTeleporterKind(r.kind)) {
        const b = padBoxes(r);
        for (let i = 0; i + 3 < b.length; i += 4) n = this.pushBox(n, r.x + b[i]!, r.y + b[i + 1]!, b[i + 2]!, b[i + 3]!);
      } else {
        n = this.pushBox(n, r.x, r.y, r.halfW ?? r.radius, r.halfH ?? r.radius);
      }
    }
    out.length = n;
    return out;
  }

  /** Everything a landing ship must stay clear of within `near` of (x, y):
   *  structure boxes, every swarm body (rocks, drones, scrap, wrecks, pods),
   *  field rocks with no body and wreck-field hulls not loaded (each its
   *  footprint, wreck fields 14: a warp drop is computed while the ship is
   *  still far off, before the hulls round the drop load), other pilots' ships and parked hulls (the
   *  pilot's own are skipped; with `onlySkipShipId` only that ship is), and
   *  blocking walls. Fills `boxes`, `circles`, `walls`. `solidParts`: a
   *  parts-placed structure is its solid parts only (`structureBoxes`), its
   *  whole-plate swarm circle skipped (a Shipyard's new hull parks in the open
   *  water between its bow and a Capital, `launchNewHull`). */
  landing(playerId: string, x: number, y: number, near: number, onlySkipShipId?: string, solidParts = false): void {
    this.structureBoxes(solidParts);
    const f = this.src.sab(), circles = this.circles;
    let n = 0;
    for (const rec of this.src.swarm.all()) {
      if (rec.kind === 2 && this.byPartsIds.has(rec.id)) continue;
      const b = slotBase(rec.slot);
      const ex = f[b + SLOT_X_OFF]!, ey = f[b + SLOT_Y_OFF]!;
      if (Math.abs(ex - x) > near || Math.abs(ey - y) > near) continue;
      n = this.pushCircle(n, ex, ey, rec.radius);
    }
    if (this.src.dormantRocks) {
      const box = this.nearBox, d = this.dormant;
      box.x0 = x - near; box.y0 = y - near; box.x1 = x + near; box.y1 = y + near;
      d.length = 0;
      this.src.dormantRocks(box, d, 'footprints');
      for (const o of d) n = this.pushCircle(n, o.x, o.y, o.radius);
    }
    circles.length = n;
    const flt = this.filter;
    flt.mode = 'landing'; flt.playerId = playerId; flt.skipOwn = onlySkipShipId === undefined;
    flt.onlySkipShipId = onlySkipShipId; flt.x = x; flt.y = y; flt.near = near;
    this.src.forEachHull(this);
    this.walls.length = 0;
    this.src.forEachWall?.(this);
  }

  /** Every other hull in the sector as a circle of its own extent: AI-flown
   *  ships (swarm kind 1), other pilots' ships and parked hulls. The joining
   *  pilot's own hulls and pilots still joining are skipped. Fills `circles`. */
  hullCircles(playerId: string): SiteCircle[] {
    const f = this.src.sab();
    let n = 0;
    for (const rec of this.src.swarm.all()) {
      if (rec.kind !== 1) continue;
      const b = slotBase(rec.slot);
      n = this.pushCircle(n, f[b + SLOT_X_OFF]!, f[b + SLOT_Y_OFF]!, (rec.shipKind ? this.src.extentOf(rec.shipKind) : undefined) ?? rec.radius);
    }
    this.circles.length = n;
    const flt = this.filter;
    flt.mode = 'join'; flt.playerId = playerId; flt.skipOwn = true; flt.onlySkipShipId = undefined; flt.near = Infinity;
    this.src.forEachHull(this);
    return this.circles;
  }

  /** @internal HullSink: applies the current filter. */
  hull(x: number, y: number, kind: string | undefined, playerId: string | undefined, shipId: string | undefined, pending: boolean): void {
    const flt = this.filter;
    if (flt.mode === 'join') {
      if (!kind || playerId === flt.playerId || (shipId === undefined && pending)) return;
      const e = this.src.extentOf(kind);
      if (e !== undefined) this.circles[this.circles.length] = this.circleAt(this.circles.length, x, y, e);
      return;
    }
    if (Math.abs(x - flt.x) > flt.near || Math.abs(y - flt.y) > flt.near) return;
    if (shipId === undefined) {
      if (flt.skipOwn && playerId === flt.playerId) return;
    } else if (shipId === flt.onlySkipShipId || (flt.skipOwn && playerId === flt.playerId)) {
      return;
    }
    this.circles[this.circles.length] = this.circleAt(this.circles.length, x, y, this.src.clearanceOf(kind));
  }

  /** @internal WallSink. */
  wall(ax: number, ay: number, bx: number, by: number, halfThickness: number): void {
    const i = this.walls.length;
    const s = this.wallPool[i] ??= { ax: 0, ay: 0, bx: 0, by: 0, r: 0 };
    s.ax = ax; s.ay = ay; s.bx = bx; s.by = by; s.r = halfThickness;
    this.walls[i] = s;
  }

  private pushBox(n: number, x: number, y: number, hw: number, hh: number): number {
    const o = this.boxPool[n] ??= { x: 0, y: 0, hw: 0, hh: 0 };
    o.x = x; o.y = y; o.hw = hw; o.hh = hh;
    this.boxes[n] = o;
    return n + 1;
  }

  private pushCircle(n: number, x: number, y: number, r: number): number {
    this.circles[n] = this.circleAt(n, x, y, r);
    return n + 1;
  }

  private circleAt(i: number, x: number, y: number, r: number): SiteCircle {
    const o = this.circlePool[i] ??= { x: 0, y: 0, r: 0 };
    o.x = x; o.y = y; o.r = r;
    return o;
  }
}
