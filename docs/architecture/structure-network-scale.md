# Structure network at base scale: measurements and budget ledger

Plan: `soft-leaping-truffle` v2. NPC bases are built from real structures (Capital, Connectors, Solars, Batteries, Shield Pylon fences, Cargo Bays, Turrets), so they are bound by the same building rules a player follows. Most bases are modest outposts of about 10–30 structures. A citadel in the core sector of a major power is about 400.

This page records what the structure system costs at that scale, and the budget each phase must meet. Every budget number lives in [`src/shared-types/structureBudgets.ts`](../../src/shared-types/structureBudgets.ts).

## How it is measured (A0)

**The lattice.** [`buildStructureLattice({n, seed, fence})`](../../src/core/structures/structureLattice.ts) builds a valid base of N bought buildings on the hex deck, as every base is: the buildings (a Solar / Battery / Cargo Bay / Turret mix, with Solars added until the base is powered) go to the base generator's own deck layout (`layDeckBase`, the dense per-plate cap). The Capital anchors the origin plate, Connectors anchor the rest, and `fence` rings the deck like a real fenced base (seam pylons, road gates, turrets on bastions outside). Plate anchors, fence and roads are extra (270 buildings make about 442 structures, 600 about 851); past `LATTICE_MAX_N` (800, one deck's worth) it throws.

`structureLattice.test.ts` checks the base is whole, connected to the Capital, powered and fenced; every placement and link passes the player's deck `placementRejection` and `canConnect` inside `Builder`.

**The room.** The testMode room option `scaleGrid {n, seed, fence}` seeds that lattice server-side, so it isn't limited by the 64-entry seed cap. It places structures with `skipAutoConnect` and applies the lattice's links through `connectExplicit`, which re-checks the real rule.

**The measurement test.** [`tests/integration/sectorRoom/structureScale.measure.test.ts`](../../tests/integration/sectorRoom/structureScale.measure.test.ts) boots real rooms at N = 30 / 100 / 400 / 600 with 300 drones, then measures:
- the grid pulse, turret tick and snapshot-slice rebuild, through `_internals`;
- the structures slice packed with the real `@colyseus/msgpackr` encoder.

It writes `diag/structure-scale/a0-measure.json`.

**The bench.** [`benchmarks/structures-scale.bench.ts`](../../benchmarks/structures-scale.bench.ts) covers the parts of the pure Grid that grow with N.

## A0 results (dev box, 2026-11-01)

| N (lattice) | Structures (+fence) | Turrets | Slice per snapshot | Slice per client | Binary full refresh | Turret tick (median / max) | Grid pulse (median / max) | Slice rebuild |
|---|---|---|---|---|---|---|---|---|
| 30 | 46 | 3 | 3,524 B | 69 KB/s | 1.6 KB/s | 0.41 / 1.5 ms | 0.33 / 0.55 ms | 0.11 ms |
| 100 | 132 | 11 | 10,119 B | 198 KB/s | 4.5 KB/s | 1.2 / 6.9 ms | 0.81 / 1.2 ms | 0.11 ms |
| 400 | 448 | 44 | 35,278 B | 689 KB/s | 15 KB/s | 5.1 / 12.6 ms | 1.2 / 2.5 ms | 0.24 ms |
| 800 | 864 | 89 | 68,482 B | 1,338 KB/s | 29 KB/s | 7.8 / 35.8 ms | 2.3 / 9.6 ms | 0.40 ms |

Core Grid bench results:

| Operation | 448 structures | 864 structures |
|---|---|---|
| Uncached route (Capital → farthest) | 0.94 ms | 2.7 ms |
| `Grid.rebuild` | 0.10 ms | 0.16 ms |
| Placement legality sweep (`canConnect` against all N) | 0.06 ms | 0.11 ms |

### What this says

1. **The structures slice is the biggest problem.**
   - It costs about 79 B per structure, and every row goes to every client in every 20 Hz snapshot.
   - A 46-structure outpost already adds 69 KB/s per client, more than the whole per-client baseline (about 58 KB/s for 4 players and 100 drones).
   - A citadel adds 689 KB/s per client, 4× the WebRTC degrade threshold per snapshot.
   - The fix is A2: move structure state into Colyseus room state (sent once on join, then delta patches), and keep only fast cosmetics in the snapshot.
2. **Turret targeting is the CPU problem.**
   - It is O(turrets × all swarm entities) every 100 ms.
   - The citadel takes 5 ms per tick, with 12.6 ms spikes. That runs on the main thread between 60 Hz physics ticks, so it delays them.
   - The fix is A1: a per-tick combatant grid, with each turret querying only nearby cells.
3. **Routing spikes after damage.**
   - Every topology change (any structure destroyed) wipes the route cache.
   - Each damaged structure then re-runs A* (0.94 ms per route at the citadel). A fight that breaks a few structures could spike the pulse by tens of ms.
   - The fix is A1: one shortest-path tree from each Capital per topology change, O(V+E).
4. **These are fine today:**
   - Grid rebuild and the placement sweep: no line-of-sight broadphase is needed.
   - The steady 1 Hz pulse.
5. **The binary pose channel** resends every structure once a second (15 KB/s at the citadel). The fix is A2: decimate the full refresh for sleeping, out-of-interest structures.

## Budget ledger

Each phase appends a row with its measured numbers against the budgets in `structureBudgets.ts`.

| Stage | Slice B/snapshot (citadel) | Patch B/s idle / combat | Join B | Binary B/s | Turret tick ms | Pulse ms | Notes |
|---|---|---|---|---|---|---|---|
| Budget | ≤ 512 | ≤ 1024 / ≤ 4096 | ≤ 25,600 | ≤ 2048 | ≤ 1.0 | ≤ 2.0 (routes ≤ 0.5) | `structureBudgets.ts` |
| A0 (today) | 35,278 | n/a (no patches) | ~0 | 15,232 | 5.1 / 12.6 max | 1.2 / 2.5 max | Baseline; no behaviour change |
| A1 (server cost) | 35,278 (A2) | n/a (A2) | ~0 | 15,232 (A2) | ~1.7 (parts: slice rebuild 1.07, firing + targeting 0.35, walls 0.25) | routes: one BFS per source, ~0.17 ms incl. rebuild | Targeting 4× faster in a same-run A/B; slice rebuild is now the dominant turret-tick cost and the GC-spike source; A2 removes it |

| A2 (wire split) | ~0 (targets only) | 733 / 1,825 | 16,711 | ~3,000 worst case (out of interest, every 5th refresh) | 0.82 | (A1) | Measured at 448 structures (loaded host) |

| V (large footprints) | ~0 | 1,553 / 4,116 (during battery charge-up, 456 structures) | 17,015 | — | 0.82 | 1.97 | Footprints 3–6× larger; sector ceiling re-measured to 664 structures (budget 800 → 650) |

## A3: client cost

Measured at the citadel (456 structures incl. a fenced lattice) on the dev box.

| Surface | Before | After | Lock |
|---|---|---|---|
| Connector web, per frame (building draw commands) | 0.70 ms median, every edge redrawn and re-tessellated each frame | 0.20 ms median; idle web cached | `ConnectorRenderer.staticLayer.test.ts` (static layer rebuilds once across 120 frames) |
| Prediction replay, 20 ticks (each server correction) | 2.36–2.54 ms median, 5–7 ms p95, whole base in the prediction world | 0.31–0.42 ms median, 1.1 ms p95, 52 of 456 bodies near the ship | `World.structureStreaming.test.ts`, `predStructureStreaming.test.ts` |
| Off-screen structure sprites | all drawn | not drawn (camera rect + bounding radius) | `spriteUpdateDecisions.test.ts` (`isSpriteInView`) |

**What changed.**
- **Static layer.** `ConnectorRenderer` draws idle edges, built-turret range rings, up-wall rails and open-gate guides on a retained `staticGfx`, rebuilt only when an integer signature of the structure set, poses, connections and built / walls-up / gate-open state changes, or the zoom crosses a half-octave key. It is split into spatial chunks, so a zoom redraws only on-screen chunks, and only for keys they have not drawn before (structures-and-power-grid, "The connector web has two layers"). Flow pulses, wall glow and shimmer, beams, build bars and the placement preview stay per frame.
- **Prediction streaming.** The client prediction world holds a structure or shield-wall body only while its edge is within `PREDWORLD_STRUCTURE_RADIUS` (1500 u) of the local ship, released past +300 u. Making structure bodies FIXED instead of locked-dynamic did NOT help (same cost), so the cost is per collider in Rapier's broad/narrow phase, not the solver: fewer colliders is the only lever.
- **Sprite culling.** Structure sprites outside the camera rect are hidden (`visible = false`).

**Not measured here.** The GPU-side saving of not re-tessellating the web each frame happens at render time and needs a browser perf arm (`STRUCTURE_CLIENT_FRAME_P99_REL_MAX`). That arm, and a renderer heap-delta lock, are follow-ups.

## Phase V: structures redesigned far larger

**What changed.** The user found the citadel lattice "awful" and asked for structures that are "far larger and more like the other ones you made". Every kind now has a rectangular `footprint` in the catalogue (v9):

| Kind | Footprint (u) |
|---|---|
| Capital | 560 × 560 |
| Solar | 360 × 150 |
| Cargo Bay | 320 × 200 |
| Miner | 240 × 240 |
| Battery | 190 × 190 |
| Missile Turret | 190 × 190 |
| Bolt Turret | 150 × 150 |
| Turret | 140 × 140 |
| Shield Pylon | 72 × 72 |
| Connector | 64 × 64 |

`radius` is now the footprint's bounding circle, used for broad checks only: a long Solar's bounding circle covers empty space beside it. A kindless fixture structure (no subtype, from `structurePoses`) is a radius-sized square.

**One box drives every rule, on both sides.**
- **Collider:** `structureHullPoints`, the footprint rectangle.
- **Placement overlap:** box vs box, and box vs an asteroid circle.
- **Grid:** edge distance and line of sight (`GridNode.halfW/halfH`).
- **Weapon hits:** the structure's kind-frame parts (`structureHitParts`: a plain kind's `structureParts`, its true outline inside the box, split convex; or gate posts plus door leaves) on the turned-polygon path (`wreckRayHit` / `wreckSweepHit` with padded parts) in the player and AI hitscan, projectiles and missiles.
- **Selection picking.**
- **Renderer:** draws the architectural plan at the same box.
- **Rotation:** a structure rotates in quarter turns (`place_structure.rot`, the R key on the ghost), and a quarter turn swaps width and height (`structureHalfExtents`).

**Measured consequence: sector capacity.**
- At these sizes a fenced lattice stays inside the ±5000 u sector only up to 664 structures. The 800-structure lattice ran past the sector edge, and its clamped placements overlapped.
- `MAX_STRUCTURES_PER_SECTOR` was lowered 800 → 650. That is a budget re-derived from a new measurement, made tighter, not looser.
- The A0 measurement now runs at N = 30 / 100 / 400 / 600.

**Open item: idle patch traffic.**
- At 456 structures the idle window measured 1.5 KB/s, over the 1 KB/s idle budget.
- The window is the three seconds after seeding, while every battery is still charging. A charging battery's `storedPower` changes every pulse, so each charging battery sends a patch.
- In steady state (batteries full) it drops toward zero.
- A follow-up should quantise the charge, or move the measurement window past charge-up, before the budget is enforced by a test.

## A2: structure state moved to room state

**Before.** Every structure's full row rode every 20 Hz snapshot to every client: ~79 B × N × 20 Hz.

**Now.** Structure grid state lives in Colyseus room state, `SectorState.structures` keyed by entityId.
- **Delivery:** it arrives once in the join payload, then as delta patches.
- **Schema:** `StructureState` is quantised. hp is a 0–100 percent; flags pack built / powered / deconstructing / wall-active.
- **Unset defaults:** fields have no initialisers. A field still at its default is never assigned, so it is never encoded, and the decoder supplies `STRUCTURE_DEFAULTS`.
- **Owners:** interned once per sector (`structureOwners` / `structureOwnerNames` plus a per-row `ownerIdx`).
- **Snapshot:** keeps only the fast cosmetics as flat `structureTargets` triples (turret / mining targets), sent only while some structure has a target.

**Binary pose channel.** A sleeping, out-of-interest structure now rides only every 5th full refresh, once per 5 s instead of every second. Room state now owns a structure's lifetime on the client: the decoder's full-refresh sweep no longer deletes structures, and `syncStructures` drops the pose entry when the row goes.

**Client.** It decodes rows in place into the unchanged `mirror.structures` shape (`structureStateDecode.ts`), so the renderer, inspector and E2E hooks are untouched.

**Locks:**
- `tests/integration/wire/structureStateWire.test.ts`: real schema encode/decode round trip, server row → client mirror row (#15).
- `tests/integration/sectorRoom/structureRoomState.test.ts`: the join payload carries every row, a hit patches live clients, a late joiner reads the changed value, and removal reaches everyone (#16).
- `BinarySwarmBroadcast.test.ts` and `BinarySwarmDecoder.test.ts`: structure decimation, and structures survive a full refresh.

**Measured at 448 structures:**

| Measure | Before | After | Budget |
|---|---|---|---|
| Snapshot structure bytes | 35,278 B | ~0 | — |
| Join payload | 0 | 16.7 KB | 25 KB |
| Idle patches | 0 | 733 B/s | — |
| Patches under ~30 hits/s | 0 | 1.8 KB/s | — |

`_internals.getStructuresSlice` now returns the old per-structure row shape rebuilt from room state, so the existing structure integration tests read the same fields.

## A1: what changed and what the measurement corrected

**Turret targeting.** The server now builds one [`NearestPointGrid`](../../src/core/spatial/NearestPointGrid.ts) (512 u cells) of turret-targetable drones per turret tick. It is rebuilt after any eviction, so a kill mid-tick can't leave a dead drone selectable. Each turret then queries only the cells its range covers.
- **Same result as before.** It picks the same winner as the old linear scan, including exact ties and the inclusive range edge (20,000-query parity test).
- **No allocation.** A heap-delta test confirms it.
- **Op-count lock.** A 900 u query examines ≤ 5 % of the points.

**Routes.** `Grid.route` now reads a cached shortest-hop tree, one BFS per source per topology change. Previously every route ran its own A* with a linear open-set scan. The rules are unchanged: paths only step through built nodes, and an unbuilt node can be a destination. `Grid.routeCost.test.ts` locks one search per source by counting adjacency reads: ≤ 1.1 × V, against 37,921 on the old code at 448 structures.

**Correction to A0.** A0 attributed the 5 ms turret tick to the O(turrets × entities) target scan. Profiling the tick's parts showed otherwise.

| Part of the turret tick (citadel, loaded host) | Median |
|---|---|
| Slice rebuild | 1.07 ms |
| Firing + targeting | 0.35 ms |
| Shield-wall upkeep | 0.25 ms |
| Miners | ~0 |

- The slice rebuild allocates a row object and a `connTo` array per structure every 100 ms. It is also the source of the 20–30 ms GC spikes.
- In a same-run A/B (`benchmarks/structures-scale.bench.ts`), the old scan costs only ~0.09 ms for 44 turrets × 750 entities, and the grid is 4× faster.
- So the A2 wire split, which removes the 10 Hz slice rebuild, matters more than targeting did.
- A shield-wall index was planned for A1 but is not needed at these numbers.

**Measurement note.** These A1 numbers were taken while another session ran a game server and a Playwright recording on the same machine (CPU ~64 %). The medians are noisy, so the locks are deterministic op counts and same-run A/B benches, not absolute times.

## History

- Deck only 12b: the lattice is one deck base laid by `layDeckBase`; the row-and-spine grid layout is gone. N now counts bought buildings, not structures.

> Moved from `src/server/CLAUDE.md`.

- **Measured cost today (A0, citadel ≈ 448 structures):** the `structures[]` snapshot slice is ~79 B/row sent to EVERY client in EVERY 20 Hz snapshot → 35 KB/snapshot, ~689 KB/s per client (a 46-structure outpost already adds 69 KB/s, more than the whole per-client baseline). The turret tick is O(turrets × all swarm entities): 5 ms median / 12.6 ms max per 10 Hz call. A route recompute after any topology change costs ~0.94 ms PER ROUTE. Budgets: `src/shared-types/structureBudgets.ts`; ledger + fixes (A1/A2): [docs/architecture/structure-network-scale.md](../architecture/structure-network-scale.md). **Don't add structure-heavy content (NPC bases) before A1/A2 land.**
- **A1 (turret targeting + routes):** turret targets come from `findNearestTurretTarget`, a per-turret-tick `NearestPointGrid` of turret-targetable drones (rebuilt lazily on first query; any `evictSwarmEntity` marks it stale; same winner as the old scan, including ties). `Grid.route` reads a per-source BFS tree, cached until the next topology change. After A1 the dominant turret-tick cost is the 10 Hz `rebuildStructuresSlice` (allocation-heavy; GC spikes), which A2 removes.
