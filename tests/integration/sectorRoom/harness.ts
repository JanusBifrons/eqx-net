/**
 * SectorRoom integration test harness (Phase A1, simplified after the
 * 2026-05-13 @colyseus/testing blocker — see docs/LESSONS.md).
 *
 * Strategy: bypass `@colyseus/testing` entirely. The previous attempt
 * to use its `boot()` + `ColyseusTestServer` wrapper crashed in
 * vitest's tinypool IPC layer because Colyseus's Schema instances
 * aren't structuredClone-able through worker-process boundaries.
 * Instead, we drive the production stack directly:
 *
 *  - `new Server({ transport: new WebSocketTransport(...) })` —
 *    same as production `src/server/index.ts`.
 *  - `gameServer.define('test-sector', SectorRoom, opts)`.
 *  - `gameServer.listen(randomPort)` — listen on a per-harness port.
 *  - Client side: `new Client('ws://localhost:port')` from
 *    `colyseus.js`. `joinOrCreate` connects to the room as a real
 *    client.
 *
 * Why this works where `boot()` didn't: nothing crosses vitest's
 * tinypool IPC boundary. Server + client both live in the same
 * Node process as the test. The only serialization is Colyseus's
 * own WebSocket protocol, which IS structuredClone-friendly.
 *
 * Stubbed singletons (in-memory, no I/O):
 *  - `setPersistence(CaptureSink)` — every enqueueCritical/Volatile
 *    is captured into an array (assertable as a side effect) and
 *    discarded; no SQLite, no DB worker.
 *  - `setPlayerShipStore(new PlayerShipStore({ generateShipId }))`
 *    — deterministic ids for stable test assertions.
 *
 * Real moving parts (not stubbed):
 *  - The SectorRoom itself + its physics worker (`bundleWorker`).
 *  - The Colyseus broadcast pipeline — schema diffs and snapshot
 *    messages flow over a real (localhost) WebSocket transport.
 *  - The Bus (eventemitter3) so SHIP_DESTROYED chains fire.
 *
 * Port collision: each harness instance picks a random port in a
 * 2580–3580 range. Risk of EADDRINUSE between parallel test files
 * is statistically tiny (<1% for 2 files); vitest config still pins
 * integration tests to `singleThread` for safety.
 */
import { Server, matchMaker } from 'colyseus';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client, type Room as ClientRoom } from 'colyseus.js';
import { createServer, type Server as HttpServer } from 'node:http';
import type { Room as ServerRoom } from 'colyseus';
import { createServerEventsApi, type ServerEventsApi } from './serverEvents.js';

import { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import {
  LivingWorldDirector,
  type LivingWorldHooks,
  type LivingWorldOptions,
} from '../../../src/server/livingworld/LivingWorldDirector.js';
import type { DirectorPersistence } from '../../../src/server/livingworld/DirectorPersistence.js';
import { makeSeededRng } from '../../../src/server/livingworld/population.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import {
  setPersistence,
  setPlayerShipStore,
  setHoldStore,
  setWallet,
  setLabBoard,
} from '../../../src/server/db/PersistenceWorker.js';
import { PlayerShipStore } from '../../../src/server/playerShips/PlayerShipStore.js';
import { HoldStore } from '../../../src/server/cargo/HoldStore.js';
import { Wallet } from '../../../src/server/economy/Wallet.js';
import { LabBoard } from '../../../src/server/economy/LabBoard.js';
import type {
  IPersistenceSink,
  PersistOp,
} from '../../../src/core/contracts/IPersistenceSink.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages.js';
import type { Hold } from '../../../src/shared-types/goods.js';
import type { PrebuiltEntry } from '../../../src/server/rooms/prebuiltPoses.js';

/** A Capital is placed only from its packed crate (in the hold or storage).
 *  Join `initialCargo` that carries `n` crates (one per Capital the pilot
 *  places) on top of `cargo`, the testMode hold seed a real pilot's starter
 *  grant stands in for. */
export function withCapitalCrates(n = 1, cargo: Hold = { goods: {}, blueprints: [] }): Hold {
  const crates = Array.from({ length: n }, () => ({ product: 'structure:capital', quality: 50 }));
  return { ...cargo, packed: [...(cargo.packed ?? []), ...crates] };
}

/** No-op persistence sink. Captures every op into an array. */
export class CaptureSink implements IPersistenceSink {
  public readonly ops: PersistOp[] = [];
  enqueueCritical(op: PersistOp): void { this.ops.push(op); }
  enqueueVolatile(op: PersistOp): void { this.ops.push(op); }
  enqueueCriticalAwaitable(op: PersistOp): Promise<{ rowId?: number }> {
    this.ops.push(op);
    return Promise.resolve({});
  }
  shutdown(_opts: { timeoutMs: number }): Promise<{ drained: number }> {
    return Promise.resolve({ drained: this.ops.length });
  }
  reset(): void { this.ops.length = 0; }
}

export interface SectorTestHarness {
  /** The localhost port the test server is listening on. */
  port: number;
  /** Colyseus Client wired to `ws://localhost:port`. Use this to
   *  `joinOrCreate` rooms; one client per simulated player. */
  client: Client;
  /** Captured persistence ops. */
  sink: CaptureSink;
  /** Direct access to the SectorRoom instance on the server side.
   *  Returns the first defined room after a client has joined. */
  getServerRoom(): ServerRoom<SectorState> | null;
  /** Connect a fresh client connection as a named player. */
  connectAs(playerId: string, joinOpts?: Record<string, unknown>): Promise<ClientRoom<SectorState>>;
  /** Connect AND complete the join handshake so the ship activates
   *  (`isActive=true`). The production browser sends `client_ready` once
   *  it has finished bootstrapping; the bare colyseus.js client here must
   *  do the same or the ship sits `isActive=false` until the 30 s
   *  `client_ready` watchdog. Sends `client_ready`, then polls the server
   *  ship until it is active (`arrivalTick = serverTick + 36 ≈ 600 ms`).
   *  Use this whenever a test needs a live, active hull. */
  connectActive(playerId: string, joinOpts?: Record<string, unknown>): Promise<ClientRoom<SectorState>>;
  /** Send a `leave()` from the client side. */
  disconnectClient(room: ClientRoom<SectorState>): Promise<void>;
  /**
   * Lock-to-fire is universal: a pilot fires only at a target its weapon
   * group has a COMPLETED lock on. For a test that isn't about locking, this
   * completes a lock instantly through `_internals.forceLock`. `target` is a
   * lock key (`s:<entityId>` | `p:<playerId>`), a swarm record id (e.g. a
   * drone id) or a playerId. `groupId` absent ⇒ every group of the pilot.
   * Throws when nothing took the lock (unknown target / pilot not spawned).
   * Alternatively join with `instantLock: true` (every lock completes at once)
   * plus `anyTarget: true` (AUTO groups also pick any NPC or non-own structure
   * in reach + arc).
   */
  lockTarget(playerId: string, target: string, groupId?: string): number;
  /** Wait for the next snapshot. Note: snapshot broadcasts are suppressed
   *  while the sector is idle (no motion / projectiles). Use {@link sendThrust}
   *  before this call to wake the broadcast loop. */
  waitForSnapshot(room: ClientRoom<SectorState>, timeoutMs?: number): Promise<SnapshotMessage>;
  /** Send a thrust input to unidle the sector and trigger snapshot broadcasts.
   *  Production sectors are "idle from birth" with a stationary spawned ship —
   *  `noteSectorEvent` fires only when shipPoseCache shows motion, which only
   *  happens after the physics worker applies an INPUT impulse. */
  sendThrust(room: ClientRoom<SectorState>): void;
  /** Put `playerId`'s live ship at world (x, y), heading `angle`, at rest
   *  (the worker's `SET_POSITION`); resolves once the server pose shows it
   *  there. For a spot the join would nudge it off: the join keeps a fresh
   *  hull its `spawnClearance` off every structure box, and a freight dock's
   *  open apron lies inside that margin of the dock's box. */
  placeShip(playerId: string, x: number, y: number, angle?: number): Promise<void>;
  /** Sleep real wall-clock (physics worker uses setImmediate scheduling
   *  in the worker thread; fake timers wouldn't reach it). PREFER
   *  `events.waitFor(...)` over blind `advance(N)` when waiting for a
   *  specific server-side event — it's faster (polls at 25 ms vs the
   *  blind 100+ ms sleep) and self-documents what the test is waiting
   *  on. */
  advance(ms: number): Promise<void>;
  /** Server-events assertion API. Reads from `ServerEventLog`'s
   *  module-level ring buffer; the buffer is auto-cleared on harness
   *  boot so each test starts with a clean slate. */
  events: ServerEventsApi;
  /** Tear down: clients, server, restore singletons. */
  cleanup(): Promise<void>;
}

function pickRandomPort(): number {
  // 2580–3580. Server listens on the same port as production (2567)
  // is left untouched by tests.
  return 2580 + Math.floor(Math.random() * 1000);
}

export async function bootSectorTestServer(opts: {
  sectorKey?: string;
  droneCount?: number;
  testMode?: boolean;
  /** GEP P4 — deterministic structure placement (kind=2 swarm entities, seeded
   *  into swarmHealth so they're damageable). testMode-only; forwarded to the
   *  `structurePoses` room option. */
  structurePoses?: ReadonlyArray<{ id?: string; x: number; y: number; radius?: number; mass?: number }>;
  /** Deterministic drone placement at hand-authored world poses (the root
   *  CLAUDE.md bespoke trigger). testMode-only; forwarded to the room's
   *  `dronePoses` option. */
  dronePoses?: ReadonlyArray<{ kind: string; x: number; y: number; angle?: number; vx?: number; vy?: number; hullExposed?: boolean }>;
  /** Structures plan (Phase 3-5) — pre-built, auto-connected scenario grid:
   *  hand poses, or kinds laid on the deck (`prebuiltPoses`). */
  prebuiltStructures?: ReadonlyArray<PrebuiltEntry>;
  /** Owner the prebuilt scenario structures belong to (default `scenario`). Set
   *  to the joining playerId so an owner-gated action (Upgrade, WS-B4) applies. */
  prebuiltStructuresOwner?: string;
  scenarioDrones?: ReadonlyArray<{ x: number; y: number }>;
  scenarioAsteroids?: ReadonlyArray<{ x: number; y: number; radius?: number }>;
  /** Override the default ambient asteroid field. Pass `[]` for a clean scene
   *  (no rocks) so a test can seed its own asteroids deterministically. When
   *  omitted, the room spawns the production `ASTEROIDS` roster. */
  asteroidConfig?: ReadonlyArray<{ x: number; y: number; vx: number; vy: number; radius: number; mass: number }>;
  /** Bulk seed (room options `swarmCount` / `swarmRatio` / `swarmRadius` /
   *  `swarmAtRest`): the terrain stress scenes' rock fields. */
  swarmCount?: number;
  swarmRatio?: number;
  swarmRadius?: number;
  swarmAtRest?: boolean;
  /** Macro terrain v2: stream a cut field (room option `cutField`). */
  cutField?: { seed: string };
  /** Wreck fields 3b: stream an old battlefield's hulls (room option `wreckField`). */
  wreckField?: { seed: string; x: number; y: number; sides: readonly [string, string] };
  /** D2 — NPC bases grown by the generator. */
  npcBases?: ReadonlyArray<Record<string, unknown>>;
  /** T1 — seed the sector's own NPC base (as galaxy rooms do). */
  galaxyBases?: boolean;
  /** v4 A — seed the alien gates (`TeleporterSubsystem.seedAlienGates`). */
  alienGates?: boolean;
  /** Phase 4 — solar-system sector rules for this room (warp-to). */
  solarSectors?: boolean;
  pocketPads?: boolean;
  /** C2 — every break-in takes this long (bespoke trigger). */
  breakInMs?: number;
  /** Bespoke test trigger: no NON-player lock takes longer than this (s); 0 = the first step. */
  lockTimeCapS?: number;
  /** Bespoke test trigger: no capital-turret charge takes longer than this (ticks). */
  chargeTicksCap?: number;
  /** Bespoke test trigger: no capital turret takes longer than this to train a full turn (ticks); 0 = snap. */
  traverseTicksCap?: number;
  /** Time scale trigger: this sector's game speed (0.25–4). */
  timeScale?: number;
  /** The `test-sector-fast` physics speed-up (room option `testTimeScale`). */
  testTimeScale?: number;
  /** testMode: run the automatic slowdown (off in test rooms by default). */
  autoTimeScale?: boolean;
  /** P2d — stock the prebuilt Capital's hold. */
  prebuiltStorageGoods?: Record<string, number>;
  /** Base loop — minerals banked in the prebuilt Capital. */
  prebuiltCapitalMinerals?: number;
  /** Base loop — the starter junk blueprint copies in the prebuilt Capital. */
  prebuiltStarterBlueprints?: boolean;
  /** testMode — false: never save or restore this sector's snapshot. */
  persistSector?: boolean;
  /** Grid pulse interval (ms), testMode. */
  structureGridPulseMs?: number;
  /** v4 T1 — teleporter cycle speed, and pair the seeded teleporters. */
  teleportCycleScale?: number;
  pairTeleporters?: boolean;
  teleportShipBoards?: boolean;
  teleportFullCharge?: boolean;
  /** v4 A — one Ancients' gate at this site (the room option; testMode). */
  testAlienGate?: { x: number; y: number; neighbour: string };
  /** Drones never attack (the room option). */
  peacefulDrones?: boolean;
  /** Deaths keep every stack (no coin flip): the room option. Default ON in
   *  the harness (the flip is salted at random per room); pass `false` to
   *  test the loss itself. */
  keepAllOnDeath?: boolean;
  /** Capital destruction S2a: a dying capital breaks into wreck bodies. */
  capitalWrecks?: boolean;
  subcapWrecks?: boolean;
  /** Structure break-up: a destroyed structure breaks into wreck pieces (off by default). */
  structureWrecks?: boolean;
  /** Wreck fields 0b: stream this persisted test room's battle wrecks (live rooms always do). */
  battleWreckStreaming?: boolean;
  /** P2c — sector features for the room (asteroid mix, nebula). */
  sectorFeatures?: string[];
  /** Room-level default spawn point (forwarded to `defaultSpawnX/Y`). */
  defaultSpawnX?: number;
  defaultSpawnY?: number;
  /** Living World P2 — join the TradeDirector / stock placed storage / raiders. */
  tradeEnabled?: boolean;
  /** Economy v2 W5b — switch the ship-picker hull gate on in a test room. */
  enforceHullGate?: boolean;
  /** Join flow — launch prices on in a test room. */
  launchCosts?: boolean;
  seedStorageHold?: { goods: Partial<Record<'minerals' | 'salvage' | 'alloy' | 'core', number>>; credits?: number };
  haulerRaiders?: number;
  /** A0 scale lattice (plan soft-leaping-truffle v2). */
  scaleGrid?: { n: number; seed: number; fence?: boolean };
  /** Perf scenes — the timed scene script (`SceneScriptRunner`). */
  sceneScript?: unknown;
  /** Perf scenes — no TiDi / load shedding. */
  perfFixedLoad?: boolean;
  /** Synthetic per-tick server load (ms). */
  tickBurnMs?: number;
} = {}): Promise<SectorTestHarness> {
  // 1. Stub the persistence singletons FIRST. SectorRoom.onCreate
  //    reads these via module-level singletons, so the injection has
  //    to land before the room is constructed.
  const sink = new CaptureSink();
  setPersistence(sink);
  // Living World P1a — fresh hold store per boot (process singleton; a stale
  // one would restore a previous test's loot pods into this room).
  setHoldStore(new HoldStore({ persistence: () => sink }));
  // Economy v2 W1 — fresh wallet per boot (process singleton).
  setWallet(new Wallet({ persistence: () => sink }));
  setLabBoard(new LabBoard({ persistence: () => sink }));
  setPlayerShipStore(new PlayerShipStore({
    generateShipId: ((): () => string => {
      let n = 0;
      return () => `test-ship-${++n}`;
    })(),
  }));

  // 2026-05-13 — clear the ServerEventLog ring buffer so each test
  // starts with no leaked events from the prior run. The buffer is
  // module-level and we run integration tests with pool: threads +
  // singleThread + isolate:false, so the module state persists
  // across tests in the same file. Without this, `events.count(...)`
  // could see counts from earlier tests and break assertions.
  const events = createServerEventsApi();
  events.clear();

  // 2. Construct a Colyseus Server + transport + listen on a random
  //    port. This is the exact production wiring; no test wrapper.
  const port = pickRandomPort();
  const httpServer: HttpServer = createServer();
  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
  });
  gameServer.define('test-sector', SectorRoom, {
    sectorKey: opts.sectorKey,
    droneCount: opts.droneCount ?? 0,
    testMode: opts.testMode ?? true,
    structurePoses: opts.structurePoses,
    dronePoses: opts.dronePoses,
    prebuiltStructures: opts.prebuiltStructures,
    prebuiltStructuresOwner: opts.prebuiltStructuresOwner,
    scenarioDrones: opts.scenarioDrones,
    scenarioAsteroids: opts.scenarioAsteroids,
    asteroidConfig: opts.asteroidConfig,
    swarmCount: opts.swarmCount,
    swarmRatio: opts.swarmRatio,
    swarmRadius: opts.swarmRadius,
    swarmAtRest: opts.swarmAtRest,
    cutField: opts.cutField,
    wreckField: opts.wreckField,
    sectorFeatures: opts.sectorFeatures,
    npcBases: opts.npcBases,
    galaxyBases: opts.galaxyBases,
    alienGates: opts.alienGates,
    solarSectors: opts.solarSectors,
    pocketPads: opts.pocketPads,
    breakInMs: opts.breakInMs,
    lockTimeCapS: opts.lockTimeCapS,
    chargeTicksCap: opts.chargeTicksCap,
    traverseTicksCap: opts.traverseTicksCap,
    timeScale: opts.timeScale,
    testTimeScale: opts.testTimeScale,
    autoTimeScale: opts.autoTimeScale,
    prebuiltStorageGoods: opts.prebuiltStorageGoods,
    prebuiltCapitalMinerals: opts.prebuiltCapitalMinerals,
    prebuiltStarterBlueprints: opts.prebuiltStarterBlueprints,
    persistSector: opts.persistSector,
    structureGridPulseMs: opts.structureGridPulseMs,
    teleportCycleScale: opts.teleportCycleScale,
    pairTeleporters: opts.pairTeleporters,
    teleportShipBoards: opts.teleportShipBoards,
    teleportFullCharge: opts.teleportFullCharge,
    testAlienGate: opts.testAlienGate,
    peacefulDrones: opts.peacefulDrones,
    keepAllOnDeath: opts.keepAllOnDeath ?? true,
    capitalWrecks: opts.capitalWrecks,
    subcapWrecks: opts.subcapWrecks,
    structureWrecks: opts.structureWrecks,
    battleWreckStreaming: opts.battleWreckStreaming,
    tradeEnabled: opts.tradeEnabled,
    enforceHullGate: opts.enforceHullGate,
    launchCosts: opts.launchCosts,
    seedStorageHold: opts.seedStorageHold,
    haulerRaiders: opts.haulerRaiders,
    defaultSpawnX: opts.defaultSpawnX,
    defaultSpawnY: opts.defaultSpawnY,
    scaleGrid: opts.scaleGrid,
    sceneScript: opts.sceneScript,
    perfFixedLoad: opts.perfFixedLoad,
    tickBurnMs: opts.tickBurnMs,
  });
  await gameServer.listen(port);

  // 3. Construct a colyseus.js Client pointed at our localhost
  //    server. Same client the production browser code uses.
  const client = new Client(`ws://localhost:${port}`);

  const connectedRooms: ClientRoom<SectorState>[] = [];
  let firstServerRoomCache: ServerRoom<SectorState> | null = null;
  let firstRoomId: string | null = null;

  const harness: SectorTestHarness = {
    port,
    client,
    sink,
    getServerRoom() {
      if (firstServerRoomCache) return firstServerRoomCache;
      // We need a synchronous lookup. matchMaker.query is async and
      // returns RoomCache metadata; matchMaker.getLocalRoomById gives
      // the actual Room instance. We stash a roomId on first join via
      // the harness's connectAs (see below) so this lookup is O(1).
      if (!firstRoomId) return null;
      firstServerRoomCache = matchMaker.getLocalRoomById(firstRoomId) as unknown as ServerRoom<SectorState>;
      return firstServerRoomCache;
    },
    async connectAs(playerId, joinOpts = {}) {
      // The matchmake HTTP request occasionally drops its connection under CI
      // load ('socket hang up' / ECONNRESET) — a transient, NOT a logic failure
      // (the same flake class the netgate rides out with its runner-load
      // auto-retry). Retry a bounded number of times on connection-level errors
      // only; a real rejection (bad room / schema) is rethrown immediately so we
      // never mask a genuine failure.
      const MAX_ATTEMPTS = 3;
      let room: ClientRoom<SectorState> | null = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
          room = await client.joinOrCreate<SectorState>('test-sector', {
            playerId,
            ...joinOpts,
          });
          break;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const transient = /socket hang up|ECONNRESET|ECONNREFUSED|EPIPE|network|timed out/i.test(msg);
          if (!transient || attempt === MAX_ATTEMPTS) throw err;
          await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
        }
      }
      connectedRooms.push(room!);
      // Cache the room id from the first successful join so the
      // sync `getServerRoom()` lookup can resolve to the server-side
      // Room instance without an async matchMaker.query.
      if (!firstRoomId) firstRoomId = room!.roomId;
      return room!;
    },
    async connectActive(playerId, joinOpts = {}) {
      const room = await this.connectAs(playerId, joinOpts);
      room.send('client_ready', { type: 'client_ready' });
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const server = this.getServerRoom();
        if (server) {
          const state = server.state as SectorState;
          for (const [, ship] of state.ships) {
            if (ship.playerId === playerId && ship.isActive) return room;
          }
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`connectActive: ship for ${playerId} never activated`);
    },
    lockTarget(playerId, target, groupId) {
      const server = this.getServerRoom() as unknown as SectorRoom | null;
      if (!server) throw new Error('lockTarget: no server room yet');
      const internals = server._internals;
      let key = target;
      if (!key.startsWith('s:') && !key.startsWith('p:')) {
        const rec = internals.swarmRegistry.get(key);
        key = rec ? `s:${rec.entityId}` : `p:${key}`;
      }
      const n = internals.forceLock(playerId, key, groupId);
      if (n === 0) throw new Error(`lockTarget: ${playerId} could not lock ${key}${groupId ? ` (group ${groupId})` : ''}`);
      return n;
    },
    async disconnectClient(room) {
      try { await room.leave(); } catch { /* ignore */ }
      const idx = connectedRooms.indexOf(room);
      if (idx !== -1) connectedRooms.splice(idx, 1);
    },
    async waitForSnapshot(room, timeoutMs = 1000) {
      return new Promise<SnapshotMessage>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('waitForSnapshot timed out')), timeoutMs);
        room.onMessage('snapshot', (snap: unknown) => {
          clearTimeout(timer);
          resolve(snap as SnapshotMessage);
        });
      });
    },
    sendThrust(room) {
      // tick:0 is well below any temporal-plausibility gate (which only
      // applies to fire claims, not inputs) so the worker will apply the
      // impulse on its next tick regardless of clock skew.
      room.send('input', {
        type: 'input',
        tick: 0,
        thrust: true,
        turnLeft: false,
        turnRight: false,
      });
    },
    async placeShip(playerId, x, y, angle = 0) {
      const internals = (harness.getServerRoom() as unknown as SectorRoom)._internals;
      internals.postToWorker({ type: 'SET_POSITION', entityId: playerId, x, y, angle, vx: 0, vy: 0, angvel: 0 });
      const end = Date.now() + 3_000;
      for (;;) {
        const p = internals.playerPose(playerId);
        if (p && Math.hypot(p.x - x, p.y - y) < 1) return;
        if (Date.now() > end) throw new Error(`placeShip: ${playerId} never reached (${x}, ${y})`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    async advance(ms) {
      await new Promise((r) => setTimeout(r, ms));
    },
    events,
    async cleanup() {
      for (const r of [...connectedRooms]) {
        // Bounded: `leave()` on a connection the SERVER already closed (e.g. a
        // PR 3a `session_replaced` takeover) never resolves.
        try {
          await Promise.race([r.leave(), new Promise((resolve) => setTimeout(resolve, 500))]);
        } catch { /* ignore */ }
      }
      connectedRooms.length = 0;
      try { await gameServer.gracefullyShutdown(false); } catch { /* ignore */ }
      try { httpServer.close(); } catch { /* ignore */ }
      // Reset the singletons.
      setPlayerShipStore(new PlayerShipStore({}));
    },
  };

  return harness;
}

// ── Living World multi-sector harness ─────────────────────────────────────

export interface LivingWorldTestHarness {
  port: number;
  client: Client;
  director: LivingWorldDirector;
  /** Server-side SectorRoom for a galaxy sector key. */
  getRoom(sectorKey: string): SectorRoom;
  /** Join a specific galaxy room as a player. */
  connectAs(
    playerId: string,
    sectorKey: string,
    joinOpts?: Record<string, unknown>,
  ): Promise<ClientRoom<SectorState>>;
  /** Join AND complete the `client_ready` handshake so the ship activates
   *  (`isActive=true`). Mirrors the single-sector harness's `connectActive`:
   *  the bare colyseus.js client doesn't run the browser bootstrap, so
   *  without an explicit `client_ready` the ship sits `isActive=false`
   *  until the 30-s watchdog and `playerCount()` keeps reading 0. Use this
   *  whenever the director must see a live occupant in the sector. */
  connectActive(
    playerId: string,
    sectorKey: string,
    joinOpts?: Record<string, unknown>,
  ): Promise<ClientRoom<SectorState>>;
  disconnectClient(room: ClientRoom<SectorState>): Promise<void>;
  /** Poll until `predicate()` is true (or reject after `timeoutMs`).
   *  Outcome-gated waiting per DETERMINISM.md — never assert tick counts. */
  waitUntil(predicate: () => boolean, timeoutMs?: number, label?: string): Promise<void>;
  advance(ms: number): Promise<void>;
  events: ServerEventsApi;
  cleanup(): Promise<void>;
}

/**
 * Boots a real multi-room galaxy (one SectorRoom + physics worker per
 * `sectors[]` key) wired to a live `LivingWorldDirector` with a SEEDED
 * rng + tiny timings, so the cross-room population behaviour is
 * deterministic and fast. Closes the documented multi-sector harness gap
 * (warpBroadcasts.test.ts:81-103). Keep `sectors` small (≤3) — each is a
 * worker thread.
 */
export async function bootLivingWorldTestServer(opts: {
  sectors: string[];
  botCount: number;
  seed?: number;
  director?: Partial<LivingWorldOptions>;
  /** Phase 5 — inject to exercise director-state persist/restore across a
   *  (two-boot) "restart". Omit ⇒ stateless director (today's fresh seed). */
  directorPersistence?: DirectorPersistence;
  /** Cross-director hooks given at construction (so a restore hook runs
   *  inside `start()`), built from the live rooms (e.g. a `RobotTerritory`). */
  directorHooks?: (rooms: ReadonlyMap<string, SectorRoom>) => LivingWorldHooks;
  /** Seed a PRE-BUILT, powered base in one or more sectors (the
   *  `prebuiltStructures` scenario path). A ready base (Capital + Miner + Solar
   *  + Turret) makes the WaveDirector dispatch a wave at it — `owner` is the
   *  faction the wave targets. Lets a test drive the full wave lifecycle
   *  (dispatch → traverse → attack) against a real base, with or without the
   *  owner present. */
  /** v4 T3 — teleporter cycle speed in every sector (1 = real time). */
  teleportCycleScale?: number;
  /** testMode player warp spool in every sector (ms; production 5 min). */
  transitSpoolMsOverride?: number;
  /** Deaths keep every stack in every sector (no death coin flip). Default ON
   *  (the flip is salted at random per room); pass `false` to test the loss. */
  keepAllOnDeath?: boolean;
  /** v4 A — seed the alien gates in every sector (off by default). */
  alienGates?: boolean;
  /** v4 H — grow each sector's real NPC bases (galaxyBasePlan; off by default). */
  galaxyBases?: boolean;
  bases?: ReadonlyArray<{
    sector: string;
    /** Hand poses, or kinds laid on the deck (`prebuiltPoses`). */
    structures: ReadonlyArray<PrebuiltEntry>;
    owner: string;
  }>;
  /** Extra room options per sector key, laid over the defaults (e.g. a test
   *  room's exported option object). */
  roomOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}): Promise<LivingWorldTestHarness> {
  const sink = new CaptureSink();
  setPersistence(sink);
  // Living World P1a — fresh hold store per boot (process singleton; a stale
  // one would restore a previous test's loot pods into this room).
  setHoldStore(new HoldStore({ persistence: () => sink }));
  // Economy v2 W1 — fresh wallet per boot (process singleton).
  setWallet(new Wallet({ persistence: () => sink }));
  setLabBoard(new LabBoard({ persistence: () => sink }));
  setPlayerShipStore(new PlayerShipStore({
    generateShipId: ((): () => string => {
      let n = 0;
      return () => `test-ship-${++n}`;
    })(),
  }));
  const events = createServerEventsApi();
  events.clear();

  const port = pickRandomPort();
  const httpServer: HttpServer = createServer();
  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
  });
  const baseBySector = new Map((opts.bases ?? []).map((b) => [b.sector, b]));
  for (const key of opts.sectors) {
    const base = baseBySector.get(key);
    gameServer.define(`galaxy-${key}`, SectorRoom, {
      sectorKey: key,
      droneCount: 0,
      testMode: true,
      ...(opts.teleportCycleScale !== undefined ? { teleportCycleScale: opts.teleportCycleScale } : {}),
      ...(opts.transitSpoolMsOverride !== undefined ? { transitSpoolMsOverride: opts.transitSpoolMsOverride } : {}),
      ...(opts.alienGates === true ? { alienGates: true } : {}),
      ...(opts.galaxyBases === true ? { galaxyBases: true } : {}),
      ...(opts.keepAllOnDeath !== false ? { keepAllOnDeath: true } : {}),
      // Seed a base ⇒ also clear the ambient asteroid field: placement is
      // obstacle-aware, so a stray rock would block a structure (e.g. the solar)
      // and leave the base un-ready. Mirrors structureScenario.test's
      // `asteroidConfig: []` for the same reason.
      ...(base
        ? { prebuiltStructures: base.structures, prebuiltStructuresOwner: base.owner, asteroidConfig: [] }
        : {}),
      ...(opts.roomOptions?.[key] ?? {}),
    });
  }
  await gameServer.listen(port);

  // Eagerly create each galaxy room (mirrors index.ts) so its physics
  // worker is READY before the director starts spawning bots.
  const roomsByKey = new Map<string, SectorRoom>();
  for (const key of opts.sectors) {
    const listing = await matchMaker.createRoom(`galaxy-${key}`, {});
    const room = matchMaker.getLocalRoomById(listing.roomId) as unknown as SectorRoom;
    roomsByKey.set(key, room);
  }

  const director = new LivingWorldDirector(roomsByKey, {
    botCount: opts.botCount,
    rng: makeSeededRng(opts.seed ?? 1),
    // Tight defaults for fast deterministic tests; per-test override via
    // `opts.director`.
    controlIntervalMs: 60,
    spoolMs: 40,
    // Fast wave final-approach in tests (production telegraphs ~30 s) so a wave
    // reaches its target within the test window instead of waiting out the spool.
    waveApproachSpoolMs: 40,
    respawnDelayMs: 150,
    arrivalCooldownMs: 80,
    // Long vs the test's deliberate connection-blip (≤ a few hundred ms)
    // so the occupancy-hysteresis path is exercised without slowing the
    // suite. Existing tests don't disconnect mid-funnel, so this is inert
    // for them.
    playerStickyMs: 2000,
    shedRecoveryMs: 200,
    initialStaggerMs: 5,
    maxMigrationsPerTick: 4,
    // Fast inter-sector flight so a multi-hop traversal completes in-test.
    hopTravelMs: 40,
    // Roaming OFF by default (interval ≫ a typical short test window) so the
    // ingress/no-hunt locks stay deterministic; the roam test opts in with a
    // small `roamIntervalMs` via `opts.director`.
    roamIntervalMs: 60_000,
    // Short dispatch cadence so wave-cadence integration tests re-trigger fast.
    dispatchIntervalMs: 500,
    ...opts.director,
    ...(opts.directorPersistence ? { directorPersistence: opts.directorPersistence } : {}),
    ...(opts.directorHooks ? { hooks: opts.directorHooks(roomsByKey) } : {}),
  });
  director.start();

  const client = new Client(`ws://localhost:${port}`);
  const connectedRooms: ClientRoom<SectorState>[] = [];

  return {
    port,
    client,
    director,
    getRoom(sectorKey) {
      const r = roomsByKey.get(sectorKey);
      if (!r) throw new Error(`no room for sector ${sectorKey}`);
      return r;
    },
    async connectAs(playerId, sectorKey, joinOpts = {}) {
      const room = await client.joinOrCreate<SectorState>(`galaxy-${sectorKey}`, {
        playerId,
        ...joinOpts,
      });
      connectedRooms.push(room);
      return room;
    },
    async connectActive(playerId, sectorKey, joinOpts = {}) {
      const room = await this.connectAs(playerId, sectorKey, joinOpts);
      room.send('client_ready', { type: 'client_ready' });
      const server = roomsByKey.get(sectorKey);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (server) {
          for (const [, ship] of server.state.ships) {
            if (ship.playerId === playerId && ship.isActive) return room;
          }
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`connectActive: ship for ${playerId} never activated`);
    },
    async disconnectClient(room) {
      try { await room.leave(); } catch { /* ignore */ }
      const idx = connectedRooms.indexOf(room);
      if (idx !== -1) connectedRooms.splice(idx, 1);
    },
    async waitUntil(predicate, timeoutMs = 6000, label = 'condition') {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      if (!predicate()) throw new Error(`waitUntil timed out: ${label}`);
    },
    async advance(ms) {
      await new Promise((r) => setTimeout(r, ms));
    },
    events,
    async cleanup() {
      director.stop();
      for (const r of [...connectedRooms]) {
        try { await r.leave(); } catch { /* ignore */ }
      }
      connectedRooms.length = 0;
      try { await gameServer.gracefullyShutdown(false); } catch { /* ignore */ }
      try { httpServer.close(); } catch { /* ignore */ }
      setPlayerShipStore(new PlayerShipStore({}));
    },
  };
}
