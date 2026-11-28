/**
 * Warp route check, slice S3 (client): the client's adapter onto the shared
 * warp-target rules (`core/galaxy/warpTarget.ts`), the mirror of the server's
 * `rooms/warpRouteCheck.ts`.
 *
 * Structures come from the structure mirror: every row of `mirror.structures`
 * (room state holds ALL of a sector's structures) with its pose and kind from
 * its `mirror.swarm` entry (structure swarm entries are never swept while the
 * row lives). Never predWorld bodies: those are streamed by distance. Each
 * footprint goes through the one shared fill (`fillWarpStructureFootprint`)
 * with the structure's hit parts from the shared `structureHitParts` (what
 * `SwarmSpawner` puts on the server's swarm record: a plain kind's
 * `structureParts`, a gate's collider parts + door leaves), a gate's leaves
 * re-posed by `writeDoorLeafParts` with the LIVE door positions (`doorPosAt` of the row's decoded door segments
 * at the mirror's rig clock), the same parts `GateController` re-poses on the
 * server's swarm record, so both sides test the same shapes (#15).
 *
 * The field's rock body is ONE `CoarseFieldMap` per sector, built on first use
 * from the cut field's own options (`CutFieldClient.fieldOpts`, the same
 * `cutFieldOpts(seed, clearings)` the server's map is built from) and reused.
 * Gathering reuses its lists (no allocation per recompute once warm, #14).
 */
import { CoarseFieldMap } from '../../core/nav/coarseField.js';
import type { WarpStructureFootprint, WarpStructureSource } from '../../core/nav/warpLineStop.js';
import { fillWarpStructureFootprint } from '../../core/galaxy/warpTarget.js';
import { doorLeafCount, doorRestPos, writeDoorLeafParts } from '../../core/structures/doorLeafBoxes.js';
import { structureHitParts } from '../../core/structures/structureHitParts.js';
import type { Vec2 } from '../../core/swarm/asteroidShape.js';
import { doorPosAt, type DoorSegment } from '../../core/structures/doorMotion.js';
import type { ChunkOpts } from '../../core/terrain/fieldLayout.js';

/** A structure's swarm entry: the fields the footprint reads. */
export interface WarpRouteSwarmEntry { x: number; y: number; angle: number; shipKind?: string }

/** A structure row: the build mirror and a door kind's decoded door segments. */
export interface WarpRouteRow { mirror?: boolean; doorA?: DoorSegment; doorB?: DoorSegment }

/** The slice of the render mirror the adapter reads. */
export interface WarpRouteMirror {
  structures?: ReadonlyMap<number, WarpRouteRow>;
  swarm?: ReadonlyMap<number, WarpRouteSwarmEntry>;
  /** The rig clip clock (server tick numbering) the doors are posed at. */
  rigTick?: number;
}

/** A structure's hit parts (kind frame) and whether door leaves ride at
 *  their tail (re-posed per gather). */
interface GateBoxEntry { kind: string; mirror: boolean; parts: ReadonlyArray<ReadonlyArray<Vec2>>; leaves: boolean }

const RAD_TO_DEG = 180 / Math.PI;

export class WarpRouteClient implements WarpStructureSource {
  private field: CoarseFieldMap | null = null;
  private fieldFrom: ChunkOpts | null = null;
  private readonly list: WarpRouteSwarmEntry[] = [];
  private readonly rowList: WarpRouteRow[] = [];
  private readonly ids: number[] = [];
  private tick = 0;
  /** The rows the last `gather` walked (for the prune), and its swarm. */
  private rows: ReadonlyMap<number, WarpRouteRow> | null = null;
  private swarm: ReadonlyMap<number, WarpRouteSwarmEntry> | null = null;
  private n = 0;
  /** Hit parts per structure id (kind frame), rebuilt only when its kind or
   *  mirror changes (a plain kind's list is the shared frozen one). */
  private readonly gateBoxes = new Map<number, GateBoxEntry>();

  /** `WarpStructureSource`: the structures gathered by the last `gather`. */
  get count(): number { return this.list.length; }

  footprint(i: number, out: WarpStructureFootprint): void {
    const e = this.list[i]!;
    fillWarpStructureFootprint(e.shipKind, e.x, e.y, e.angle * RAD_TO_DEG, this.partsFor(this.ids[i]!, e, this.rowList[i]!), out);
  }

  /** The sector's field map, built once per field (generation-time cost). */
  fieldMap(opts: ChunkOpts | null): CoarseFieldMap | null {
    if (opts === null) return null;
    if (this.fieldFrom !== opts) {
      const m = this.field ?? new CoarseFieldMap();
      m.build(opts);
      this.field = m;
      this.fieldFrom = opts;
    }
    return this.field;
  }

  /** Collect the mirror's structures (rows with a known pose and kind). */
  gather(mirror: WarpRouteMirror | null | undefined): this {
    this.n = 0;
    this.tick = mirror?.rigTick ?? 0;
    const rows = mirror?.structures ?? null, swarm = mirror?.swarm ?? null;
    this.rows = rows; this.swarm = swarm;
    if (rows !== null && swarm !== null) rows.forEach(this.collect);
    const n = this.n;
    this.list.length = n; this.ids.length = n; this.rowList.length = n;
    // Forget the hit parts of structures that are gone (alloc-free walk).
    this.gateBoxes.forEach(this.prune);
    return this;
  }

  private readonly collect = (row: WarpRouteRow, id: number): void => {
    const e = this.swarm!.get(id);
    if (e === undefined || e.shipKind === undefined) return;
    const n = this.n++;
    this.list[n] = e; this.ids[n] = id; this.rowList[n] = row;
  };

  private readonly prune = (_g: GateBoxEntry, id: number, m: Map<number, GateBoxEntry>): void => {
    if (this.rows === null || !this.rows.has(id)) m.delete(id);
  };

  /** The structure's hit parts (`structureHitParts`, as the server's swarm
   *  record), a gate's door leaves posed live (at rest when the row carries
   *  no door: `doorRestPos`, a chamber open, a gate shut). Rebuilt only when
   *  the kind/mirror changes. */
  private partsFor(id: number, e: WarpRouteSwarmEntry, row: WarpRouteRow): ReadonlyArray<ReadonlyArray<Vec2>> {
    const kind = e.shipKind ?? '';
    const mirror = row.mirror === true;
    let g = this.gateBoxes.get(id);
    if (g === undefined || g.kind !== kind || g.mirror !== mirror) {
      g = { kind, mirror, parts: structureHitParts(kind, mirror), leaves: doorLeafCount(kind) > 0 };
      this.gateBoxes.set(id, g);
    }
    if (g.leaves) {
      const rest = doorRestPos(kind);
      const posA = row.doorA !== undefined ? doorPosAt(row.doorA, this.tick) : rest;
      const posB = row.doorB !== undefined ? doorPosAt(row.doorB, this.tick) : rest;
      writeDoorLeafParts(kind, posA, posB, g.parts);
    }
    return g.parts;
  }

  /** Hit-part cache size (tests: the prune). */
  get cachedGateBoxes(): number { return this.gateBoxes.size; }
}
