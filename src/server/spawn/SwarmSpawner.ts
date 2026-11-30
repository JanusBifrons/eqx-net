import type { AsteroidResourceId } from '../../shared-types/asteroidResources.js';
import { SLOT_X_OFF, SLOT_Y_OFF, SLOT_VX_OFF, SLOT_VY_OFF, SLOT_ANGLE_OFF, SLOT_ANGVEL_OFF, SLOT_FLAGS_OFF, FLAG_IS_SWARM, FLAG_KIND_DRONE, slotBase } from '../../shared-types/sabLayout.js';
import { SwarmEntityRegistry, SWARM_KIND_WRECK, type SwarmKind } from '../net/SwarmEntityRegistry.js';
import type { IAiBehaviour } from '../../core/contracts/IAiBehaviour.js';
import type { SpatialGrid } from '../interest/SpatialGrid.js';
import { generateAsteroidVertices, asteroidResources, asteroidShapeSeed, convexHullCCW, type Vec2 } from '../../core/swarm/asteroidShape.js';
import { ASTEROID_DEFAULT_MASS } from '../../core/swarm/asteroidConstants.js';
import { STRUCTURE_DEFAULT_MASS } from '../../core/swarm/structureConstants.js';
import { SCRAP_DEFAULT_MASS, SCRAP_LINEAR_DAMPING } from '../../core/swarm/scrapConstants.js';
import { BLUEPRINT_COLLISION_GROUPS, DEFAULT_COLLISION_GROUPS, SCRAP_COLLISION_GROUPS, WRECK_COLLISION_GROUPS } from '../../core/physics/collisionGroups.js';
import { SWARM_KIND_SCRAP } from '../../shared-types/swarmWireFormat.js';
import { SHIP_KINDS_LIST, GAMEPLAY_SHIP_KINDS_LIST, kindHasShield, shipKindToIndex, type ShipKind, type ShipKindId } from '../../shared-types/shipKinds.js';
import { structureHalfExtents, structureHullPoints } from '../../shared-types/structureKinds.js';
import { boxHitParts, structureColliderPolygons, structureHitBound, structureHitParts } from '../../core/structures/structureHitParts.js';
import { shipBodyMass } from '../../shared-types/shipScale/tuning.js';
import { rigForStructureKind } from '../../core/articulation/rigCatalogue.js';

export interface AsteroidSpec {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  /** Optional — defaults to `ASTEROID_DEFAULT_MASS`. Asteroids are intentionally
   *  very heavy; per-spec overrides exist for tests and special-case rocks. */
  mass?: number;
  /** P2c — what a Miner gets from it (absent ⇒ rock). Asteroids only. */
  resource?: AsteroidResourceId;
  /** Cut-field rock: its outline (relative to x, y), instead of the seeded
   *  `generateAsteroidVertices` shape. Asteroids only. */
  vertices?: ReadonlyArray<Vec2>;
  /** Too massive to move: a locked body, like a structure. Asteroids only. */
  fixed?: boolean;
  /** Cut-field rock: every client cuts it from the field seed, so it stays off
   *  the swarm wire and out of the sector save (macro terrain plan v2). */
  fieldRock?: boolean;
  /** Its rock key (`rockKey`): an awake field rock carries it on the wire. */
  fieldKey?: number;
  /** Cut-field rock: its collider's convex parts (`FieldRockBody.parts`,
   *  plan C1), so it follows the rock's dents; absent ⇒ one convex hull. */
  parts?: ReadonlyArray<ReadonlyArray<Vec2>>;
  /** Spawn angle (radians), for a field rock re-cut where it was left (C2
   *  deep sleep). Absent ⇒ 0, as every other asteroid. */
  angle?: number;
  /** Cut-field rock: its rest frame (where the field cut it) when it spawns
   *  away from it (C2 deep sleep). Absent ⇒ the spawn point. */
  restX?: number;
  restY?: number;
  /** Collider groups override (structures: a blueprint spawns in
   *  `BLUEPRINT_COLLISION_GROUPS`). Absent ⇒ the kind's default. */
  collisionGroups?: number;
}

export interface DroneSpec {
  id: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  /** Force a specific ship kind for this drone. Wins over the
   *  `pickDroneKind` hook and the random fallback — used by the Living
   *  World Director to carry a bot's kind across an inter-sector warp /
   *  preserve it on respawn. Absent ⇒ legacy hook/random path (no
   *  behavioural change for existing seed callers). */
  kind?: ShipKindId;
}

export interface SpawnerHooks {
  /** Pop a free SAB slot, or return undefined when full. */
  takeSlot: () => number | undefined;
  /** Send a SPAWN_OBSTACLE-shape command to the physics worker. The optional
   *  `vertices` array carries the asteroid polygon's local-space points so the
   *  worker can build a `convexHull` collider. Drones (kind=1) pass `undefined`
   *  and remain ball colliders. `staticBody` (structures, kind=2) locks the
   *  body so a ram can't move it (P3.10). `collisionGroups` (scrap, kind=3)
   *  carries a Rapier collision-group mask so scrap doesn't collide with other
   *  scrap but does collide with everything else (scrap-on-death Phase 2b-i).
   *  `angle` (scrap, kind=3) rotates the body at spawn so a recentred scrap
   *  collider is oriented to match the dying ship; every other caller passes 0
   *  / undefined (legacy axis-aligned spawn). `shipKindId` (drones only) is
   *  the drone kind's catalogue index (`shipKindToIndex`): the worker flies the
   *  body as that kind when the AI drives it with control keys (AI_INPUTS). */
  postSpawnObstacle: (slot: number, id: string, x: number, y: number, vx: number, vy: number, radius: number, mass: number, vertices?: ReadonlyArray<Vec2>, linearDamping?: number, staticBody?: boolean | 'fixed', collisionGroups?: number, angle?: number, parts?: ReadonlyArray<ReadonlyArray<Vec2>>, shieldKindId?: string, spin?: { angvel: number; angularDamping: number; settleSpeed?: number; settleSpin?: number }, shipKindId?: number, sleeping?: boolean) => void;
  /** Structure-restyle 2d: give a just-spawned structure body its rig's
   *  solid (plane-layer) parts in the worker (`RIG_ATTACH`). Posted right
   *  after the structure's SPAWN_OBSTACLE, so the host body exists. Optional:
   *  test fixtures without a worker omit it. */
  postRigAttach?: (id: string, rigId: string) => void;
  /** Hologram pass-through: swap a body's collider groups in the worker
   *  (`SET_COLLISION_GROUPS`). Optional: test fixtures without a worker. */
  postSetCollisionGroups?: (id: string, groups: number) => void;
  /** Direct write into the SAB so the first update() tick reads a sane pose. */
  sabF32: Float32Array;
  sabU32: Uint32Array;
  /** Optional: register the entity with the AI controller (drones only). */
  registerAi?: (id: string, slot: number, behaviour: IAiBehaviour) => void;
  /** Per-entity AI behaviour factory. The spawner does not import concrete behaviours. */
  asteroidBehaviour?: () => IAiBehaviour;
  /** Drone AI factory. Takes the chosen `ShipKind` so per-kind tuning
   *  (`kind.ai.thrust`) flows into the behaviour
   *  without the spawner needing to import `HostileDroneBehaviour`. */
  droneBehaviour?: (kind: ShipKind) => IAiBehaviour;
  /** Optional drone-kind chooser. Defaults to "uniform random across the
   *  catalogue" — override in tests or for biased spawn distributions. */
  pickDroneKind?: () => ShipKindId;
  /** Optional: insert into the per-tick interest grid (Phase 5d). */
  interestGrid?: SpatialGrid;
  /** Optional: register the entity with the lag-comp snapshot ring so the
   *  hit resolver can rewind its pose to the shooter's tick. Called for every
   *  swarm entity (asteroids + drones). Player ships register separately in
   *  the room's onJoin path. */
  registerLagComp?: (id: string) => void;
}


/**
 * Owns swarm entity creation. Allocates a slot, primes the SAB, posts a
 * SPAWN_OBSTACLE worker command (bodies behave the same way regardless of
 * whether they're "asteroids" or "drones"; the AI behaviour is what makes
 * the difference), registers the entity with the wire registry, and wires
 * the AI controller for drones.
 *
 * Drone bodies use the same `spawnObstacle` worker path as asteroids — they're
 * just dynamic Rapier balls with damping=0. The Phase 4 weapon system already
 * treats any body in `slotToPlayer` as a valid hitscan target, so drones are
 * shootable without further plumbing.
 */
export class SwarmSpawner {
  constructor(
    private readonly registry: SwarmEntityRegistry,
    private readonly hooks: SpawnerHooks,
  ) {}

  /** Seed an asteroid swarm. Returns the count actually spawned (limited by free slots). */
  seedAsteroids(roster: ReadonlyArray<AsteroidSpec>): number {
    let spawned = 0;
    for (const a of roster) {
      if (this.spawnAsteroid(a)) spawned++;
    }
    return spawned;
  }

  /**
   * Phase 5e bulk seed. Distributes `count` entities across an asteroid/drone
   * mix (`ratio` is the asteroid fraction, default 0.8) over a deterministic
   * spiral within `radius` of origin. Deterministic because tests need to
   * count-and-locate seeded entities; the spawn pattern itself isn't game-
   * critical. Returns the number actually spawned (capped by free slots).
   *
   * Slot exhaustion is logged by the caller — `seed()` returns the truncated
   * count without throwing so a too-large `swarmCount` degrades gracefully.
   */
  seed(count: number, ratio = 0.8, radius = 18_000, atRest = false): number {
    if (count <= 0) return 0;
    let spawned = 0;
    // Sunflower-spiral spread across a disc bounded by `radius`. Gives a
    // visually uniform distribution without clustering near origin.
    //
    // Drone/asteroid kind is INTERLEAVED across the spiral via a stride
    // derived from `ratio`, not segregated to the outer band by index. The
    // older "i >= asteroidCount" approach put every drone at radii 16-18k —
    // far outside any reasonable interest window — so the player at origin
    // never saw a drone. Interleaving keeps the kind ratio while putting
    // drones at every distance band.
    // `ratio: 1` means rocks only (the terrain stress scenes); any other
    // ratio keeps at least one drone per cycle, as before.
    const dronesPerCycle = ratio >= 1 ? 0 : Math.max(1, Math.round((1 - ratio) * 10));
    const droneStride = 10; // 10 entities per cycle; `dronesPerCycle` of them are drones
    const PHI = Math.PI * (3 - Math.sqrt(5)); // golden angle
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const r = Math.sqrt(t) * radius;
      const angle = i * PHI;
      const x = Math.cos(angle) * r;
      const y = Math.sin(angle) * r;
      const isDrone = (i % droneStride) < dronesPerCycle;
      // Vary asteroid radius along the spiral so the bulk-seeded swarm shows
      // visible size variety without per-entry hand-tuning.
      const asteroidRadius = 18 + ((i * 7) % 8) * 4; // 18, 22, 26, 30, 34, 38, 42, 46
      const ok = isDrone
        ? this.spawnDrone({ id: `swarm-drone-${i}`, x, y })
        : this.spawnAsteroid({
          id: `swarm-asteroid-${i}`,
          x, y,
          // Tiny drift so the wire isn't entirely static at low speeds.
          // `atRest` (terrain stress scenes): no drift, so the rocks settle
          // and sleep as a real field does.
          vx: atRest ? 0 : Math.cos(angle * 1.7) * 0.5,
          vy: atRest ? 0 : Math.sin(angle * 1.7) * 0.5,
          radius: asteroidRadius,
          // Stress-test rooms keep the original light asteroid mass (1) for
          // bandwidth-budget continuity. Galaxy rooms and hand-rolled rosters
          // get ASTEROID_DEFAULT_MASS via the spawner default. The bulk-seed
          // mass-feel doesn't matter — there's no gameplay collision testing
          // in `swarm-soak` / `swarm-tidi`; they exist purely as broadcast /
          // load benchmarks. `atRest` rocks take the real asteroid mass
          // (the spawner default) so the terrain scenes measure a real field.
          ...(atRest ? {} : { mass: 1 }),
        });
      if (!ok) break;
      spawned++;
    }
    return spawned;
  }

  /** Spawn one asteroid. Returns true on success, false if no free slot. */
  spawnAsteroid(a: AsteroidSpec): boolean {
    const ok = this.spawnOne(0, a, undefined, undefined, undefined, a.angle ?? 0, a.parts);
    if (ok && a.resource !== undefined && a.resource !== 'rock') {
      const rec = this.registry.get(a.id);
      if (rec) rec.asteroidResource = a.resource;
    }
    return ok;
  }

  /** Spawn one drone. Returns true on success, false if no free slot.
   *  Kind precedence: explicit `d.kind` (Living World Director) > the
   *  configured `pickDroneKind` hook (deterministic test sequences) >
   *  random from the catalogue. The chosen kind drives the drone's
   *  collider radius and AI tuning. */
  spawnDrone(d: DroneSpec): boolean {
    const kindId = d.kind ?? (this.hooks.pickDroneKind ? this.hooks.pickDroneKind() : pickRandomShipKind());
    const kind = SHIP_KINDS_LIST.find((k) => k.id === kindId) ?? SHIP_KINDS_LIST[0]!;
    // Radius and mass are the KIND's, exactly a pilot ship's of that kind
    // (ship stats belong to the ship, never the pilot; owner 2026-11-13).
    // No per-spawn override: the worker pins the body from the kind anyway
    // (`World.spawnObstacle` with the shield kind), and both sides re-derive
    // it from the kind (the swarm wire carries no mass).
    const radius = kind.radius;
    const mass = shipBodyMass(kind);
    const spec: AsteroidSpec = {
      id: d.id, x: d.x, y: d.y, vx: d.vx ?? 0, vy: d.vy ?? 0, radius, mass,
    };
    return this.spawnOne(1, spec, this.hooks.droneBehaviour, kind);
  }

  /** Spawn one static, damageable STRUCTURE (Generic Entity Pipeline P4). Rides
   *  the kind=2 pose-core path: no AI, heavy mass so projectile / ram impulse
   *  barely moves it. The CALLER seeds `swarmHealth` to make it damageable
   *  through the EXISTING DamageRouter 'swarm' strategy — zero new dispatch
   *  code. Its collision hull is the regular-polygon `structureHullPoints` (the
   *  same point-set the renderer draws) → a convexHull collider matching the
   *  silhouette, replacing the old circular collider (unified-hull plan).
   *  Returns false if no free slot. */
  spawnStructure(s: { id: string; x: number; y: number; radius: number; mass?: number; shipKind?: string; angle?: number; mirror?: boolean; blueprint?: boolean }): boolean {
    // The subtype rides the shared `shipKind` byte (set below). Compute the
    // hull polygon from it + the radius here so `spawnOne` can attach the
    // matching convexHull collider + hit-resolver vertices.
    const structureVertices = structureHullPoints(s.shipKind, s.radius);
    // Gates: posts (and airlock walls) as separate parts, so the gap is open;
    // a live option-B kind (the Capital's ring fortress, the S8b freight dock): its parts, the dock's apron open.
    const parts = structureColliderPolygons(s.shipKind, s.mirror) ?? undefined;
    const spec: AsteroidSpec = {
      id: s.id, x: s.x, y: s.y, vx: 0, vy: 0, radius: s.radius, mass: s.mass ?? STRUCTURE_DEFAULT_MASS,
      // Hologram pass-through: an unbuilt blueprint collides with nothing
      // until `solidifyStructure` (its space stays reserved in the registry).
      ...(s.blueprint === true ? { collisionGroups: BLUEPRINT_COLLISION_GROUPS } : {}),
    };
    const ok = this.spawnOne(2, spec, undefined, undefined, structureVertices, s.angle ?? 0, parts);
    // The structure SUBTYPE rides the shared `shipKind` byte (kind=2 path) so
    // the client decoder can pick the right silhouette + tint. Set it on the
    // freshly-registered record (spawnOne only auto-sets shipKind for drones).
    if (ok && s.shipKind) {
      const rec = this.registry.get(s.id);
      if (rec) {
        rec.shipKind = s.shipKind;
        // The nearest-quarter box (range shapes, broadphase).
        const ext = structureHalfExtents(s.shipKind, ((s.angle ?? 0) * 180) / Math.PI);
        rec.halfW = ext.hw;
        rec.halfH = ext.hh;
        // Weapon hits: kind-frame polygons turned by the body's angle. A gate's
        // are posts + towers, then the door leaves (at rest; GateController
        // re-poses them in place).
        rec.hitParts = structureHitParts(s.shipKind, s.mirror);
        rec.hitBound = structureHitBound(s.shipKind);
      }
    } else if (ok) {
      // Kindless (test fixture): its square collider is radius-sized.
      const rec = this.registry.get(s.id);
      if (rec) {
        rec.halfW = s.radius;
        rec.halfH = s.radius;
        rec.hitParts = boxHitParts(s.radius, s.radius);
        rec.hitBound = Math.SQRT2 * s.radius;
      }
    }
    // A kind with a rig (rigCatalogue.ts) gets its solid parts as kinematic
    // bodies tied to this body; DESPAWN removes them with it. A blueprint's
    // solid rig parts wait for `solidifyStructure` (a hologram has none).
    if (ok && s.shipKind && s.blueprint !== true) this.attachRig(s.id, s.shipKind);
    return ok;
  }

  /** Hologram pass-through: a finished blueprint turns solid (default
   *  collider groups) and gets its rig's solid parts. The caller has checked
   *  that no ship overlaps it (`blueprintBody.ts`). */
  solidifyStructure(id: string): void {
    this.hooks.postSetCollisionGroups?.(id, DEFAULT_COLLISION_GROUPS);
    const kind = this.registry.get(id)?.shipKind;
    if (kind) this.attachRig(id, kind);
  }

  private attachRig(id: string, shipKind: string): void {
    const rig = this.hooks.postRigAttach ? rigForStructureKind(shipKind) : undefined;
    if (rig) this.hooks.postRigAttach!(id, rig.id);
  }

  /** Spawn one dynamic, damageable SCRAP body (scrap-on-death Phase 2b-i) —
   *  one component of a destroyed composite ship. Rides the kind=3 pose-core
   *  path: no AI, light mass, a small `SCRAP_LINEAR_DAMPING` so it coasts then
   *  slows, and `SCRAP_COLLISION_GROUPS` so scrap does NOT collide with other
   *  scrap but DOES collide with everything else. Its collision hull is the
   *  passed convex-hull `vertices` (the recentred scrap-group collider). The
   *  parent ship-kind rides the shared `shipKind` byte and `componentIndex`
   *  selects which `shipScrapGroups(parentKind)` group this piece is. Returns
   *  false if no free slot. */
  spawnScrap(spec: {
    id: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    /** Spawn angle (radians, world math-up). The dying ship's angle so the
     *  recentred scrap-group collider is oriented correctly. */
    angle: number;
    radius: number;
    mass?: number;
    parentShipKind: ShipKindId;
    componentIndex: number;
    vertices: ReadonlyArray<Vec2>;
  }): boolean {
    const a: AsteroidSpec = {
      id: spec.id, x: spec.x, y: spec.y, vx: spec.vx, vy: spec.vy, radius: spec.radius, mass: spec.mass,
    };
    // Mirror spawnStructure: spawnOne attaches the convexHull collider from the
    // passed vertices; the parent ship-kind + component index are set on the
    // freshly-registered record below (spawnOne only auto-sets shipKind for
    // drones). The behaviour factory is undefined (scrap has no AI). `angle`
    // is threaded into the SAB pose + the worker spawn so the body is rotated.
    const ok = this.spawnOne(SWARM_KIND_SCRAP, a, undefined, undefined, spec.vertices, spec.angle);
    if (ok) {
      const rec = this.registry.get(spec.id);
      if (rec) {
        rec.shipKind = spec.parentShipKind;
        rec.componentIndex = spec.componentIndex;
      }
    }
    return ok;
  }

  /** Spawn one capital WRECK PIECE (capital destruction S2a): a dynamic body
   *  built from the piece's convex parts (mass spread over their area, so mass
   *  ∝ area), at the dying hull's pose, velocity and spin, with the default
   *  collision groups (it collides with ships, drones, rocks AND other wreck
   *  pieces). Kind 4 rides the binary wire since S2b (with its `wreckId`) and
   *  is in the interest grid (spawn clearance, queries). Not
   *  registered for lag-comp (the ring has a fixed entity budget the drones
   *  need; a slow wreck is hit at its live SAB pose). No health: shots stop
   *  on it and do nothing (EntityResolver treats kind 4 as immune). */
  spawnWreck(spec: {
    id: string; x: number; y: number; vx: number; vy: number; angle: number; angvel: number;
    radius: number; mass: number; parentShipKind: ShipKindId | undefined; pieceIndex: number; wreckId: number;
    parts: ReadonlyArray<ReadonlyArray<Vec2>>; colliderParts: ReadonlyArray<ReadonlyArray<Vec2>>;
    linearDamping: number; angularDamping: number;
    /** `wreckBodyParams(kind).collisionGroups`; absent ⇒ the capital groups. */
    collisionGroups?: number;
    /** `wreckBodyParams(kind).settleSpeed/settleSpin`; absent ⇒ no settle. */
    settleSpeed?: number;
    settleSpin?: number;
    /** Spawn asleep (wreck fields: a field hull, a restored piece; the same
     *  shape as `spawnAsteroid`'s `fixed`): `FLAG_SLEEPING` from step 1. */
    sleeping?: boolean;
  }): boolean {
    const slot = this.hooks.takeSlot();
    if (slot === undefined) return false;
    const base = slotBase(slot);
    const f = this.hooks.sabF32;
    f[base + SLOT_X_OFF] = spec.x;
    f[base + SLOT_Y_OFF] = spec.y;
    f[base + SLOT_VX_OFF] = spec.vx;
    f[base + SLOT_VY_OFF] = spec.vy;
    f[base + SLOT_ANGLE_OFF] = spec.angle;
    f[base + SLOT_ANGVEL_OFF] = spec.angvel;
    this.hooks.sabU32[base + SLOT_FLAGS_OFF] = FLAG_IS_SWARM;
    const rec = this.registry.register(spec.id, slot, SWARM_KIND_WRECK, spec.radius, spec.x, spec.y, spec.angle);
    rec.shipKind = spec.parentShipKind;
    rec.componentIndex = spec.pieceIndex;
    rec.wreckId = spec.wreckId;
    rec.wreckParts = spec.parts;
    this.hooks.postSpawnObstacle(
      slot, spec.id, spec.x, spec.y, spec.vx, spec.vy, spec.radius, spec.mass, undefined,
      spec.linearDamping, false, spec.collisionGroups ?? WRECK_COLLISION_GROUPS, spec.angle, spec.colliderParts, undefined,
      { angvel: spec.angvel, angularDamping: spec.angularDamping, ...(spec.settleSpeed ? { settleSpeed: spec.settleSpeed, settleSpin: spec.settleSpin ?? 0 } : {}) },
      undefined, spec.sleeping === true ? true : undefined,
    );
    this.hooks.interestGrid?.insert(rec.entityId, spec.x, spec.y, spec.radius);
    return true;
  }

  private spawnOne(
    kind: SwarmKind,
    a: AsteroidSpec,
    behaviourFactory: ((shipKind: ShipKind) => IAiBehaviour) | (() => IAiBehaviour) | undefined,
    shipKind?: ShipKind,
    structureVertices?: ReadonlyArray<Vec2>,
    angle = 0,
    structureParts?: ReadonlyArray<ReadonlyArray<Vec2>>,
  ): boolean {
    const slot = this.hooks.takeSlot();
    if (slot === undefined) return false;

    const base = slotBase(slot);
    this.hooks.sabF32[base + SLOT_X_OFF]  = a.x;
    this.hooks.sabF32[base + SLOT_Y_OFF]  = a.y;
    this.hooks.sabF32[base + SLOT_VX_OFF] = a.vx;
    this.hooks.sabF32[base + SLOT_VY_OFF] = a.vy;
    // SCRAP (kind 3) spawns rotated to the dying ship's angle so its recentred
    // collider is oriented correctly; prime the SAB pose angle slot so the
    // first update() tick reads it (mirrors the x/y/vx/vy priming above). The
    // worker SET_HULL/setShipState in the SPAWN_OBSTACLE handler applies the
    // same angle to the Rapier body. Other kinds keep the angle-0 default.
    // STRUCTURES (kind 2) carry their quarter-turn rotation (phase V) the same
    // way, so the body, the SAB pose (and so the client collider + sprite) and
    // the cached hit box all agree.
    if ((kind === SWARM_KIND_SCRAP || kind === 2 || kind === 0) && angle !== 0) {
      this.hooks.sabF32[base + SLOT_ANGLE_OFF] = angle;
    }
    // Set IS_SWARM and KIND_DRONE flag bits on the SAB slot. These bits are
    // owned by the main thread (set on spawn, cleared on despawn); the worker
    // only ever toggles FLAG_SLEEPING.
    let flagsWord = FLAG_IS_SWARM;
    if (kind === 1) flagsWord |= FLAG_KIND_DRONE;
    this.hooks.sabU32[base + SLOT_FLAGS_OFF] = flagsWord;

    const rec = this.registry.register(a.id, slot, kind, a.radius, a.x, a.y, 0);
    if (kind === 1 && shipKind) {
      rec.shipKind = shipKind.id;
      // A kind with no shield (every capital) is shield-down from spawn: no
      // aura, hits and collisions on the hull (the worker mounts the hull
      // collider itself, `PhysicsWorld.spawnObstacle`).
      rec.shieldDown = !kindHasShield(shipKind);
    }

    // Asteroids get a deterministic convex-polygon collider derived from their
    // stable entityId; STRUCTURES get the regular-polygon hull from
    // `structureHullPoints` (matching the rendered silhouette). Both attach a
    // convexHull collider in the worker AND set `rec.vertices` so the
    // polygon-aware hit resolver reads them alongside the rewound pose. Drones
    // stay circular.
    let vertices: ReadonlyArray<Vec2> | undefined;
    let mass = a.mass;
    if (kind === 0) {
      // Shape from the STABLE id (macro terrain 1a): wire ids are reused, so
      // seeding by `entityId` would reshape a rock that leaves and returns.
      rec.shapeSeed = asteroidShapeSeed(a.id);
      vertices = a.vertices ?? generateAsteroidVertices(rec.shapeSeed, a.radius);
      if (a.fieldRock) { rec.fieldRock = true; rec.restX = a.restX ?? a.x; rec.restY = a.restY ?? a.y; }
      if (a.fieldKey !== undefined) rec.fieldKey = a.fieldKey;
      // A cut-field rock's convex parts are its weapon hit shape too (C1b);
      // with none (poly-decomp failed) its collider is the outline's convex
      // hull, so that hull is its one part (#15: one shape for hits and collision).
      if (a.fieldRock) rec.wreckParts = structureParts ?? [convexHullCCW(vertices)];
      rec.vertices = vertices;
      mass ??= ASTEROID_DEFAULT_MASS;
      // WS-4 / R2.27 — seed the finite mineable resource pool from the
      // silhouette area (a bigger rock holds more ore). Mining draws it down;
      // combat never touches it. Per-session (not persisted — first cut).
      const pool = asteroidResources(vertices);
      rec.resources = pool;
      rec.resourcesMax = pool;
    } else if (kind === 2 && structureVertices) {
      vertices = structureVertices;
      rec.vertices = vertices;
      mass ??= STRUCTURE_DEFAULT_MASS;
    } else if (kind === SWARM_KIND_SCRAP && structureVertices) {
      // SCRAP (kind 3, scrap-on-death Phase 2b-i) — the passed convex-hull
      // collider (the recentred scrap-group polygon). NO asteroid generation,
      // NO resource pool. Light default mass; it's just drifting debris.
      vertices = structureVertices;
      rec.vertices = vertices;
      mass ??= SCRAP_DEFAULT_MASS;
    } else {
      mass ??= shipKind ? shipBodyMass(shipKind) : 1;
    }

    // WS-11 (R2.25) — DRONES (kind 1) get their per-kind `linearDamping` so the
    // AI standoff/brake has friction to settle against (matching `spawnShip`);
    // ASTEROIDS (kind 0) + STRUCTURES (kind 2) stay ballistic (damping 0). SCRAP
    // (kind 3) coasts then slows (SCRAP_LINEAR_DAMPING) so a death-burst settles.
    const linearDamping =
      kind === 1 && shipKind ? shipKind.linearDamping
        : kind === SWARM_KIND_SCRAP ? SCRAP_LINEAR_DAMPING
          : 0;
    // P3.10 (P0) — STRUCTURES (kind 2) spawn as LOCKED bodies: immovable under
    // ram impulses (the "I hit a pylon and it MOVED" bug). Drones (1) + asteroids
    // (0) + scrap (3) stay dynamic — drones fly, asteroids are bump-able (R2.33),
    // scrap drifts.
    // Structures lock; cut-field rocks are fixed bodies (never simulated).
    const staticBody = kind === 0 && a.fixed === true ? 'fixed' : kind === 2;
    // SCRAP (kind 3) carries a collision-group mask so scrap doesn't collide with
    // other scrap but does collide with everything else. Every other kind passes
    // undefined ⇒ Rapier's default groups (collide with all).
    const collisionGroups = a.collisionGroups ?? (kind === SWARM_KIND_SCRAP ? SCRAP_COLLISION_GROUPS : undefined);
    // SCRAP (kind 3) carries its spawn angle so the worker rotates the body to
    // match the dying ship. Other kinds pass 0 (legacy axis-aligned spawn).
    // Structures (kind 2) carry their quarter-turn rotation too (phase V).
    // A field rock re-cut where it was left (kind 0) carries its angle too.
    const spawnAngle = kind === SWARM_KIND_SCRAP || kind === 2 || kind === 0 ? angle : 0;
    // Every drone starts shield-up, so it spawns with its shield collider
    // (`shipShieldColliderDesc`: ball(radius + shieldPad), a capital's rounded
    // hull), the same one it gets back on regen (owner's rule 2026-11-10).
    const shieldKindId = kind === 1 && shipKind ? shipKind.id : undefined;
    // Pilot layer: the drone's catalogue index, so the worker can fly it with
    // player controls (AI_INPUTS → applyShipInput) as its own kind.
    const shipKindId = kind === 1 && shipKind ? shipKindToIndex(shipKind.id) : undefined;
    this.hooks.postSpawnObstacle(slot, a.id, a.x, a.y, a.vx, a.vy, a.radius, mass, vertices, linearDamping, staticBody, collisionGroups, spawnAngle, structureParts, shieldKindId, undefined, shipKindId);

    // Phase 5d: insert into the interest grid so this entity participates in
    // per-client filtering. Indexed by the dense u16 entityId since that's
    // what the binary broadcast writes on the wire.
    this.hooks.interestGrid?.insert(rec.entityId, a.x, a.y, a.radius);

    // Register every dynamic swarm entity with the lag-comp ring so the hit
    // resolver can rewind its pose. Mass-independent: any moving obstacle
    // benefits from accurate hit attribution.
    this.hooks.registerLagComp?.(a.id);

    if (kind === 1 && behaviourFactory && this.hooks.registerAi) {
      // Drone factory takes the chosen ShipKind; asteroid factory takes none.
      // The conditional cast keeps both shapes compatible with the same field.
      const behaviour = shipKind
        ? (behaviourFactory as (k: ShipKind) => IAiBehaviour)(shipKind)
        : (behaviourFactory as () => IAiBehaviour)();
      this.hooks.registerAi(a.id, slot, behaviour);
    } else if (kind === 0 && this.hooks.asteroidBehaviour && this.hooks.registerAi) {
      // Asteroid behaviours are no-ops, but registering them keeps the AI
      // controller aware of the entity for future hooks (sleep accounting,
      // wake events). Optional in 5c — Phase 5d/5e may use it.
      this.hooks.registerAi(a.id, slot, this.hooks.asteroidBehaviour());
    }

    return true;
  }
}

/** Default uniform-random kind picker for drones. Skews toward Fighter only
 *  by virtue of the catalogue's order — every gameplay kind has equal
 *  probability. Engineering-only kinds (`crossguard`, `el`) are excluded
 *  via `GAMEPLAY_SHIP_KINDS_LIST` — they're scale-10 test fixtures and
 *  leaked into Sol Prime in capture ilhqk6 with the "square ship bigger
 *  than its shield" smoke report. Player-explicit `JoinOption.shipKind`
 *  still bypasses this filter; only ambient random selection is gated. */
export function pickRandomShipKind(): ShipKindId {
  const idx = Math.floor(Math.random() * GAMEPLAY_SHIP_KINDS_LIST.length);
  return GAMEPLAY_SHIP_KINDS_LIST[idx]!.id;
}
