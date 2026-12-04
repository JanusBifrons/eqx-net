/**
 * Sensors B2.5: prediction bodies for remembered structures (sensors rooms
 * only). Guide: docs/architecture/sensors.md "B2.5 prediction for hidden
 * structures + netgate".
 *
 * Once B2.4 withholds a hidden structure's swarm record (and B2.2 its row),
 * a client that never had the record (a late joiner, or one that met the
 * structure only through the B2.3 list) would hold no prediction body for
 * it, while the server still collides with it: the local ship flies through
 * and is snapped back. This pass is the second half of
 * `syncSwarmIntoPredWorld`: for every structure in the side's adopted memory
 * (`SensorContactTable.memory`, `memoryFromServer`) that has NO swarm entry,
 * it spawns / keeps the same structure-leaf body, under the same
 * `swarm-<id>` key, at the REMEMBERED pose and shape (kind, pose, radius;
 * solid unless the memo is an unbuilt blueprint). The swarm pass owns any
 * structure that has an entry, so a body is never made twice: when the
 * structure is seen again its record arrives, the swarm pass takes the same
 * key and re-poses it to the live pose.
 *
 * A structure the side never saw has no memo and no body: hitting it is a
 * normal misprediction the Reconciler corrects (accepted: you learn it is
 * there). Switch off, or no server list yet: nothing runs.
 *
 * No per-sync allocation once warm (#14): one scratch entry and facts
 * record, the key cache shared with the swarm pass, `Map.forEach` with a
 * bound visitor.
 */
import type { SwarmRenderState } from '@core/contracts/IRenderer';
import { SWARM_KIND_STRUCTURE } from '@shared-types/swarmWireFormat';
import type { StructureMemo } from '../../../shared-types/sensors/structureMemory.js';
import { PREDWORLD_STRUCTURE_RADIUS } from '../../../shared-types/structureBudgets.js';
import { wantPredBody } from '../../structures/predStructureStreaming.js';
import type { ClientStructureFacts, IClientEntityLeaf } from '../entity/IClientEntityLeaf.js';
import type { PredictionStepCtx } from './predictionStepCtx.js';

/** The streaming centre (`streamCentreShip`), or null: keep all. */
interface StreamCentre { x: number; y: number }

/** Work counters (tests read them). */
export interface RememberedBodyStats {
  /** Bodies spawned from memory. */
  spawned: number;
  /** Memos skipped because the swarm pass owns the structure. */
  live: number;
}

class RememberedStructurePass {
  private c: PredictionStepCtx | null = null;
  private leaf: IClientEntityLeaf | null = null;
  private seen: Set<string> | null = null;
  private centre: StreamCentre | null = null;
  readonly stats: RememberedBodyStats = { spawned: 0, live: 0 };
  /** The leaf's `entry` for a remembered structure (only the pose, radius
   *  and kind are read by the structure leaf). */
  private readonly entry = {
    x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0,
    prevX: 0, prevY: 0, prevAngle: 0, prevArrivalMs: 0, latestArrivalMs: 0,
    poseRing: [], ringHead: 0, radius: 0, kind: SWARM_KIND_STRUCTURE, shipKind: '',
    sleeping: true, lastUpdateTick: 0,
  } as unknown as SwarmRenderState;
  private readonly facts: ClientStructureFacts = { ghostBody: false };
  private readonly visit = (memo: StructureMemo, entityId: number): void => this.one(memo, entityId);

  run(c: PredictionStepCtx, seen: Set<string>, centre: StreamCentre | null): void {
    const t = c.mirror.sensorContacts;
    if (c.mirror.sensors !== true || t === undefined || !t.memoryFromServer || !c.predWorld) return;
    const leaf = c.entityFactory.leafFor(SWARM_KIND_STRUCTURE);
    if (leaf === null) return;
    this.c = c; this.leaf = leaf; this.seen = seen; this.centre = centre;
    t.memory.structures.forEach(this.visit);
    c.clientSpawnCtx.rememberedFacts = undefined;
    this.c = null; this.leaf = null; this.seen = null; this.centre = null;
  }

  private one(memo: StructureMemo, entityId: number): void {
    const c = this.c!;
    // The swarm pass owns every structure that has an entry (live, or the
    // frozen last record of one now hidden): never a second body.
    if (c.mirror.swarm?.has(entityId) === true) { this.stats.live++; return; }
    const world = c.predWorld!;
    let key = c.swarmBodyKeyCache.get(entityId);
    if (key === undefined) {
      key = `swarm-${entityId}`; // once per id (cached, as the swarm pass)
      c.swarmBodyKeyCache.set(entityId, key);
    }
    const me = this.centre;
    if (me !== null) {
      const edge = Math.hypot(memo.x - me.x, memo.y - me.y) - memo.radius;
      if (!wantPredBody(world.hasShip(key), edge, PREDWORLD_STRUCTURE_RADIUS)) return; // swept by the caller
    }
    const e = this.entry;
    e.x = memo.x; e.y = memo.y; e.angle = memo.angle; e.radius = memo.radius; e.shipKind = memo.kind;
    this.facts.ghostBody = !memo.built;
    const ctx = c.clientSpawnCtx;
    ctx.entityId = entityId;
    ctx.key = key;
    ctx.entry = e;
    ctx.rememberedFacts = this.facts;
    this.seen!.add(key);
    if (!world.hasShip(key)) {
      ctx.registeredAiId = null;
      this.leaf!.spawnBody(ctx);
      c.predSwarmKeys.add(key);
      this.stats.spawned++;
    }
    this.leaf!.onSync(ctx);
  }
}

const pass = new RememberedStructurePass();

/** The remembered-structure half of `syncSwarmIntoPredWorld`: run after the
 *  swarm loop and before its sweep (bodies not visited here or there are
 *  swept). `seen` is the swarm pass's visited-key set. */
export function syncRememberedStructureBodies(
  c: PredictionStepCtx,
  seen: Set<string>,
  centre: StreamCentre | null,
): void {
  pass.run(c, seen, centre);
}

/** Test hook: the pass's counters. */
export function rememberedBodyStats(): RememberedBodyStats {
  return pass.stats;
}

