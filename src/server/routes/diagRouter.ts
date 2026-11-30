/**
 * Dev-only diagnostic capture endpoint.
 *
 * Writes one capture as a DIRECTORY of sibling NDJSON files grouped by
 * purpose, plus a small `summary.json` with tag histograms and extracted
 * highlights. Read `summary.json` first; it tells you which sibling has
 * the spike. See `docs/architecture/diagnostic-captures.md`.
 *
 * Disabled when `NODE_ENV === 'production'` — the index.ts mount is gated.
 */
import { Router, type Request, type Response, type Router as ExpressRouter } from 'express';
import { mkdir, writeFile, appendFile, readFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCaptureDir } from './diagCaptureDir.js';
import { captureSchema, streamingBatchSchema } from './captureSchema.js';
import { getRecentEvents } from '../debug/ServerEventLog.js';

const CAPTURE_DIR = resolveCaptureDir();
// 64 MB ceiling. Dev-only diagnostic capture: the client log ring is up
// to 30000 entries when `?diag=1` (ClientLogger `DIAG_MAX_ENTRIES`,
// raised so the sparse `transit_mark` rows survive a warp-out + Capture
// delay) plus the server-events bundle, which exceeds the old 2 MB.
const MAX_BYTES = 64 * 1024 * 1024;

/**
 * Tag → bucket. Anything unmapped lands in `other`. Adding a new tag means
 * one line here; keep this list as the single source of truth.
 *
 * Bucket meanings:
 *   - perf:        server-side performance signals (hitches, GC, budget)
 *   - corrections: client reconcile drift events
 *   - combat:      fire path + swarm proximity (laser/overlap diagnostics)
 *   - lifecycle:   join/leave/welcome/error/disconnect (rare, structural)
 *   - snapshots:   client snapshot + server snapshot_broadcast (high vol)
 *   - raf:         per-frame inputs and per-RAF ticks (highest vol — read last)
 */
const BUCKETS: Record<string, string> = {
  // server perf
  tick_hitch: 'perf',
  tick_budget: 'perf',
  gc_pause: 'perf',
  // client perf — main-thread block diagnostics for the mobile-stall
  // pathology captured in `2026-05-09T07-23-39-893Z-651792`.
  longtask: 'perf',
  raf_gap: 'perf',
  // Probe 4 (mobile-perf-investigation, 2026-05-24) — medium-stutter
  // event for 30-100 ms inter-RAF gaps, below the raf_gap threshold but
  // perceptible at 90 Hz native. Same channel as raf_gap for correlation.
  raf_stutter: 'perf',
  // Long animation frames: next to the stalls they explain (`pnpm phone:names`).
  loaf: 'perf',
  // Probe 4 — damage-number scheduling vs spawn vs cancel split.
  // Previously the smooth-beam path logged 5 `damage_number_predicted`
  // events at the same ts per shot, obscuring whether spawns actually
  // emitted (and confusing the "damage applying inconsistently" investigation).
  // Now: one schedule event per shot (with count + intervalMs), one spawn
  // event per actual emit (with lateMs), one cancel event per misprediction.
  // Route to combat for proximity to fire/damage events.
  damage_number_scheduled: 'combat',
  damage_number_spawned: 'combat',
  damage_number_cancelled: 'combat',
  // Probe 5 (mobile-perf-investigation, 2026-05-24) — large receive-
  // gap events (>200 ms between successive snapshot WebSocket
  // arrivals) with heap-at-time context, for correlating client-side
  // main-thread blocks with GC pauses. Rare (~0.5 % of snapshots) —
  // routes to perf alongside heap_sample / raf_gap.
  recv_gap_long: 'perf',
  // Probe 6 (mobile-perf-investigation, 2026-05-24) — snapshot
  // coalescing on receive. Fires once per RAF window when 1+ snapshots
  // were discarded in favour of a newer one (full-state supersession).
  // Tracks how often the GC-burst-collapse mechanism fires.
  snapshot_coalesced: 'snapshots',
  // Render-jitter-fix Phase 1c (2026-05-21) — periodic heap sample
  // between stalls. Pairs with `raf_gap`'s new heap fields so the
  // capture shows both growth trajectory AND per-stall heap value.
  heap_sample: 'perf',
  // Probe 1 (mobile-perf-investigation, 2026-05-24) — per-RAF work
  // breakdown (physicsMs/mirrorMs/renderMs). Lands next to raf_gap +
  // heap_sample so a single perf.ndjson read shows where each frame's
  // 22 ms budget went and whether the 45 Hz cap is JS-cost-driven or
  // OS/thermal-driven. ~45 events/sec — same order as rafTick.
  rafWork: 'perf',
  // Probe 2 (mobile-perf-investigation, 2026-05-24) — device fingerprint
  // + native rAF cadence calibration. One-shot events at session start;
  // captured in `perf.ndjson` alongside other perf fields so a single
  // file read tells us device + measured refresh rate + battery state.
  device_info: 'perf',
  device_info_calibration: 'perf',
  device_battery: 'perf',
  // Probe 3 (2026-05-24) — `?fpscap=N` URL override of the internal
  // frame-rate cap. Fires once at session start when an override is
  // active so the capture identifies which arm it was run under.
  fps_cap_override: 'perf',
  // client perf — F1 per-frame sub-cost markers for the warp-spool
  // investigation (`docs/HANDOFF-warp-spool-perf-followup.md`). Emitted
  // only on `?diag=1` / WebDriver sessions; `scripts/analyze-frame-
  // markers.mjs` reads these from `perf.ndjson`.
  renderer_update: 'perf',
  warp_tick: 'perf',
  grid_update: 'perf',
  mirror_rebuild: 'perf',
  mirror_clone: 'perf',
  // client perf — F-transit-instrument: gated, discrete client-ts
  // timeline across the inter-sector transit (warp-out → arrival →
  // settle) path + the bounded 40-frame post-reveal burst. Emitted
  // only on `?diag=1` / WebDriver. Routed to `perf` so they land in
  // `perf.ndjson` alongside `raf_gap` / `rafTick` for correlation
  // (the ts≈17546 residual-stall localisation —
  // `docs/HANDOFF-warp-spool-perf-followup.md`).
  transit_mark: 'perf',
  transit_frame: 'perf',
  // client corrections
  correction: 'corrections',
  // combat (client + server)
  fire: 'combat',
  fireRejected: 'combat',
  fire_received: 'combat',
  // Ship intent S0: why an AI-flown ship's weapon group holds fire, on change.
  fire_hold: 'combat',
  // Missile lifecycle diagnostics (2026-05-27 — missile-frigate smoke).
  // `missile_spawned` carries the lock-at-launch result (lockedTargetId
  // null vs hostileCandidateCount distinguishes "no candidates in range"
  // from "candidates rejected by hostility filter" — the latter being
  // the "didn't lock on" smoke-test signature). `missile_detonated`
  // carries a `cause` ('sweep'|'fuse'|'lifetime') so a capture can
  // distinguish "homed onto target and hit" from "dumb-flight expired".
  // `missile_lock_lost` fires when the locked target despawns mid-flight.
  missile_spawned: 'combat',
  missile_detonated: 'combat',
  missile_lock_lost: 'combat',
  // Damage-routing telemetry (2026-05-27 — added alongside the missile
  // asteroid-lock fix). Currently emitted ONLY for swarm hits (the
  // class where the user's "zero damage" smoke kept firing — missiles
  // were locking onto galaxy asteroids whose IDs don't have the
  // `swarm-` prefix, so they cleared the hostility predicate but had
  // no `swarmHealth` entry → silent no-op). E2E specs poll for this
  // tag with `kind === 'swarm'` to confirm non-zero damage landed.
  damage_applied: 'combat',
  swarm_near_enter: 'combat',
  swarm_near_exit: 'combat',
  // 2026-05-28 — Per-frame visual-vs-physics divergence probe. Logged
  // every frame the local player is within 400 u of a drone. Lives in
  // the combat bucket alongside the other near-drone diagnostics.
  ramming_probe: 'combat',
  // 2026-05-09 — physics-side collisions surfaced into the diag stream
  // so we can correlate combat-phase correction bursts with actual
  // drone-vs-player contacts. See SectorRoom.ts CONTACT_BATCH handler.
  collision_resolved: 'combat',
  // Phase 6b — diagnostic for the same-playerId active+lingering hull
  // self-collisions that we drop at the broadcast site.
  collision_self_filtered: 'combat',
  // lifecycle
  welcome: 'lifecycle',
  disconnected: 'lifecycle',
  room_error: 'lifecycle',
  player_join: 'lifecycle',
  player_leave: 'lifecycle',
  player_rebind: 'lifecycle',
  player_lingered: 'lifecycle',
  ownerless_evicted: 'lifecycle',
  // Phase 6b smoke-test fallout (2026-05-13) — UI diagnostics for
  // "mounted twice / never appeared / Join button did nothing" failure
  // modes. Bucket to lifecycle: low-frequency, structural events.
  component_mount: 'lifecycle',
  component_unmount: 'lifecycle',
  phase_change: 'lifecycle',
  server_health_change: 'lifecycle',
  button_click: 'lifecycle',
  // Living World population (director lifecycle + per-tick report)
  bot_spawn: 'population',
  bot_despawn: 'population',
  bot_transit_start: 'population',
  bot_transit_commit: 'population',
  bot_transit_cancel: 'population',
  bot_respawn: 'population',
  population_report: 'population',
  // snapshots
  snapshot: 'snapshots',
  snapshot_broadcast: 'snapshots',
  // Render-jitter-fix Phase 1b (2026-05-21): WS-receive timing +
  // handler duration. `snapshot_received` fires at the moment the
  // colyseus onMessage handler is entered (with `recvGapMs` =
  // wall-clock since the previous one). `snapshot_applied` fires
  // after `handleSnapshot` returns (with `applyMs` = duration of the
  // handler call). Together they distinguish "server didn't send"
  // from "WS delivered late" from "we couldn't process in time"
  // during a spiral.
  snapshot_received: 'snapshots',
  snapshot_applied: 'snapshots',
  // Drone-triggered warp visuals (Living World hunter migrations
  // across sectors). The handler was silent before render-jitter-fix
  // Phase 1b — fix surfaces every drone warp event so we can correlate
  // its renderer cost with RAF stalls in the same capture window.
  warp_event: 'other',
  // Phone-lane frame-time summary, one line per 10 s (laneFrameSummary.ts):
  // its own small file so a stutter report starts with one short read.
  perf_summary: 'frames',
  // high-volume per-frame noise
  rafTick: 'raf',
  inputSent: 'raf',
  input_received: 'raf',
  // Replay-grade ground-truth tags (plan: capture-driven replay infra,
  // i-d-like-you-to-zany-narwhal.md, Phase A, 2026-05-21). All three are
  // ALWAYS-ON (not diag-gated) and feed the deterministic replay harness:
  //   - input_intent          (per inner tick): raw keyboard/joystick read
  //   - local_pose_predicted  (per inner tick): predWorld state after tick
  //   - local_pose_rendered   (per RAF):        mirror state the renderer drew
  // Routed to `raf` for proximity to `rafTick` (correlation window).
  input_intent: 'raf',
  local_pose_predicted: 'raf',
  local_pose_rendered: 'raf',
  // Build placement (owner playtest 2026-11-27, "Off your deck" everywhere):
  // every ghost move/verdict, each place try, and the server refusals.
  build_ghost: 'build',
  structure_place_confirm: 'build',
  structure_place_blocked: 'build',
  place_structure_rejected: 'build',
  place_structures_rejected: 'build',
};

const ALL_BUCKETS = ['frames', 'perf', 'corrections', 'combat', 'lifecycle', 'population', 'snapshots', 'raf', 'build', 'other'] as const;
type BucketName = typeof ALL_BUCKETS[number];

// `captureSchema` + `DIAG_CAPTURE_MAX_LOG_ENTRIES` live in
// `./captureSchema` (pure, zod-only, unit-testable — extracted
// 2026-05-16 to fix the stale 2000-entry cap that 400'd every
// >2000-entry warp-out capture, and to give the diag upload real
// unit coverage without the server's node:sqlite transitive load).

interface RoutedEntry {
  source: 'client' | 'server';
  ts: number;
  tag: string;
  data: Record<string, unknown>;
}

function routeBucket(tag: string): BucketName {
  const b = BUCKETS[tag];
  return (b ?? 'other') as BucketName;
}

function asEntry(source: 'client' | 'server', raw: Record<string, unknown>): RoutedEntry | null {
  const ts = typeof raw['ts'] === 'number' ? raw['ts'] : NaN;
  const tag = typeof raw['tag'] === 'string' ? raw['tag'] : '';
  const data = (raw['data'] && typeof raw['data'] === 'object') ? raw['data'] as Record<string, unknown> : {};
  if (!Number.isFinite(ts) || tag.length === 0) return null;
  return { source, ts, tag, data };
}

/**
 * Pull out the small set of payloads that anyone reading the capture should
 * see immediately, without skimming the bulk NDJSON files. These are the
 * "first place to look" datapoints for the recurring questions:
 *   - Did the server hitch?     → topTickHitches, topTickBudgets
 *   - Did GC pause?              → gcPauses (rare; include all)
 *   - Did the client correct hard? → topCorrections
 *   - Did anything go wrong?     → firstError
 */
function extractHighlights(entries: RoutedEntry[]): Record<string, unknown> {
  const tickHitches = entries.filter((e) => e.tag === 'tick_hitch');
  const tickBudgets = entries.filter((e) => e.tag === 'tick_budget');
  const gcPauses = entries.filter((e) => e.tag === 'gc_pause');
  const corrections = entries.filter((e) => e.tag === 'correction');
  const firstError = entries.find((e) => e.tag === 'room_error' || e.tag === 'disconnected');

  const topBy = <T extends RoutedEntry>(arr: T[], key: string, n: number): T[] =>
    [...arr]
      .sort((a, b) => Number((b.data?.[key] ?? 0)) - Number((a.data?.[key] ?? 0)))
      .slice(0, n);

  return {
    topTickHitches: topBy(tickHitches, 'totalMs', 5),
    topTickBudgets: topBy(tickBudgets, 'totalMs', 3),
    gcPauses,
    topCorrections: topBy(corrections, 'driftUnits', 5),
    firstError: firstError ?? null,
  };
}

function tagHistogram(entries: RoutedEntry[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) {
    const k = `${e.source}/${e.tag}`;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

function timeBounds(entries: RoutedEntry[], source: 'client' | 'server'): { firstTs: number | null; lastTs: number | null; durationMs: number | null } {
  const xs = entries.filter((e) => e.source === source).map((e) => e.ts);
  if (xs.length === 0) return { firstTs: null, lastTs: null, durationMs: null };
  const firstTs = Math.min(...xs);
  const lastTs = Math.max(...xs);
  return { firstTs, lastTs, durationMs: lastTs - firstTs };
}

export const diagRouter: ExpressRouter = Router();

/**
 * Streaming capture endpoint — real persistence (plan: streaming
 * auto-capture, Phase 2, 2026-05-21).
 *
 * Each batch is appended to `diag/captures/<sessionId>/<bucket>.ndjson`
 * using the same BUCKETS routing as manual captures, so the directory
 * shape is identical and the replay harness consumes streaming sessions
 * unchanged. The first batch (batchSeq=0) also writes `session.json`
 * with the client metadata.
 *
 * Idempotency: `lastAppliedSeq` is tracked in `session.json` (durable
 * across `tsx watch` restarts) AND in memory (fast path). Duplicate /
 * out-of-order batches return 409.
 *
 * Per-session write serialisation: a per-sessionId Promise chain
 * ensures concurrent batches for the same session serialise their
 * disk writes (Windows `appendFile` is not concurrent-safe).
 *
 * NODE_ENV-gated by the existing `/diag/*` mount in `src/server/index.ts`.
 *
 * Out of scope for this commit (deferred):
 *   - Idle-timeout sweep + automatic summary.json finalize
 *   - Per-bucket running counters (for summary.json without disk re-sweep)
 *   - LRU eviction of the in-memory session map
 *   Those land in a follow-up commit if/when needed. Replay harness
 *   doesn't depend on summary.json; the streaming directory is usable
 *   as-is for `replayCapture()`.
 */

interface StreamingSessionState {
  /** Highest applied batchSeq. Loaded from session.json on first batch. */
  lastAppliedSeq: number;
  /** Promise chain head for write serialisation. Resolves when the last
   *  write completed. New writes await this then push themselves on. */
  writeChain: Promise<void>;
  /** Sticky metadata from the first batch. */
  startedAtMs: number;
}

const _streamingSessions = new Map<string, StreamingSessionState>();

async function loadStateFromDisk(
  sessionId: string,
): Promise<StreamingSessionState | null> {
  const sessionDir = join(CAPTURE_DIR, sessionId);
  const sessionPath = join(sessionDir, 'session.json');
  if (!existsSync(sessionPath)) return null;
  try {
    const raw = await readFile(sessionPath, 'utf8');
    const parsed = JSON.parse(raw) as { lastAppliedSeq?: number; startedAtMs?: number };
    if (typeof parsed.lastAppliedSeq !== 'number') return null;
    return {
      lastAppliedSeq: parsed.lastAppliedSeq,
      writeChain: Promise.resolve(),
      startedAtMs: parsed.startedAtMs ?? Date.now(),
    };
  } catch {
    return null;
  }
}

/** Atomic write: write to `<path>.tmp`, then rename. POSIX + Windows
 *  both guarantee rename atomicity on the same filesystem. */
async function atomicWriteJson(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await rename(tmp, path);
}

diagRouter.post('/capture/stream', async (req: Request, res: Response) => {
  const parsed = streamingBatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid streaming batch', detail: parsed.error.format() });
    return;
  }
  const body = parsed.data;
  const sessionId = body.sessionId;
  const sessionDir = join(CAPTURE_DIR, sessionId);
  const sessionPath = join(sessionDir, 'session.json');

  // Hydrate session state (lazy — on first request for this sessionId).
  // Reads session.json from disk if present (survives `tsx watch`
  // restarts; the in-memory map dies but the durable seq counter lives
  // on disk).
  let state = _streamingSessions.get(sessionId);
  if (!state) {
    const fromDisk = await loadStateFromDisk(sessionId);
    if (fromDisk) {
      state = fromDisk;
    } else {
      // Brand-new session — directory may or may not exist yet.
      state = {
        lastAppliedSeq: -1, // first batch has seq 0; rule is batchSeq > lastAppliedSeq
        writeChain: Promise.resolve(),
        startedAtMs: Date.now(),
      };
    }
    _streamingSessions.set(sessionId, state);
  }

  // Idempotency: batchSeq must be strictly greater than lastAppliedSeq.
  if (body.batchSeq <= state.lastAppliedSeq) {
    res.status(409).json({
      error: 'duplicate or out-of-order batch',
      lastAppliedSeq: state.lastAppliedSeq,
      receivedSeq: body.batchSeq,
    });
    return;
  }

  // Chain this batch's writes onto the per-session promise so concurrent
  // batches for the same session serialise (Windows appendFile is not
  // concurrent-safe).
  const writeOp = async (): Promise<void> => {
    // mkdir is idempotent with `recursive: true`. Always cheap.
    await mkdir(sessionDir, { recursive: true });

    // Group entries by bucket using the existing BUCKETS map.
    const buckets = new Map<BucketName, string[]>();
    for (const entry of body.entries) {
      const tag = typeof entry['tag'] === 'string' ? entry['tag'] : '';
      const bucket = (BUCKETS[tag] as BucketName | undefined) ?? 'other';
      // Stamp each entry with the source ('client') so downstream tooling
      // (replay harness, ingest script) can distinguish.
      const line = JSON.stringify({ source: 'client', ...entry });
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket)!.push(line);
    }

    // Append each bucket's lines.
    for (const [bucket, lines] of buckets) {
      const file = join(sessionDir, `${bucket}.ndjson`);
      await appendFile(file, lines.join('\n') + '\n', 'utf8');
    }

    // Update session.json (atomic write) AFTER the ndjson appends so a
    // partial-write crash leaves the seq counter behind, not ahead.
    state!.lastAppliedSeq = body.batchSeq;
    await atomicWriteJson(sessionPath, {
      sessionId,
      streaming: true,
      hasFinalized: body.final === true,
      lastAppliedSeq: state!.lastAppliedSeq,
      lastBatchAtMs: Date.now(),
      startedAtMs: state!.startedAtMs,
      // First-batch metadata, sticky.
      ...(body.userAgent ? { userAgent: body.userAgent } : {}),
      ...(body.viewport ? { viewport: body.viewport } : {}),
      ...(body.clientEpochMs ? { clientEpochMs: body.clientEpochMs } : {}),
    });
  };

  // Push onto the per-session write chain; the chain handles
  // serialisation, and rejections are caught so a write failure on one
  // batch doesn't poison subsequent ones.
  state.writeChain = state.writeChain.then(writeOp, writeOp);
  try {
    await state.writeChain;
  } catch (err) {
    res.status(500).json({ error: 'write failed', detail: String((err as Error).message) });
    return;
  }

  res.json({ ok: true, lastAppliedSeq: state.lastAppliedSeq });
});

diagRouter.post('/capture', async (req: Request, res: Response) => {
  const rawLength = JSON.stringify(req.body ?? {}).length;
  if (rawLength > MAX_BYTES) {
    res.status(413).json({ error: 'capture too large', bytes: rawLength });
    return;
  }

  const parsed = captureSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid capture', detail: parsed.error.format() });
    return;
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const id = Math.random().toString(36).slice(2, 8);
  const dirName = `${ts}-${id}`;
  const dirPath = join(CAPTURE_DIR, dirName);
  await mkdir(dirPath, { recursive: true });

  const serverEvents = getRecentEvents(500);

  const entries: RoutedEntry[] = [];
  for (const raw of parsed.data.logs) {
    const e = asEntry('client', raw);
    if (e) entries.push(e);
  }
  for (const raw of serverEvents) {
    const e = asEntry('server', raw as unknown as Record<string, unknown>);
    if (e) entries.push(e);
  }

  // Bucket and write NDJSON siblings.
  const buckets: Record<BucketName, RoutedEntry[]> = {
    frames: [], perf: [], corrections: [], combat: [], lifecycle: [], population: [], snapshots: [], raf: [], build: [], other: [],
  };
  for (const e of entries) buckets[routeBucket(e.tag)].push(e);

  const bucketSizes: Record<string, number> = {};
  await Promise.all(ALL_BUCKETS.map(async (b) => {
    const rows = buckets[b];
    bucketSizes[b] = rows.length;
    if (rows.length === 0) return; // skip empty siblings to keep the dir scannable
    const ndjson = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    await writeFile(join(dirPath, `${b}.ndjson`), ndjson, 'utf8');
  }));

  const summary = {
    capturedAt: ts,
    dirName,
    note: parsed.data.note ?? null,
    userAgent: parsed.data.userAgent ?? null,
    viewport: parsed.data.viewport ?? null,
    clientEpochMs: parsed.data.clientEpochMs ?? null,
    serverReceivedAtMs: Date.now(),
    timing: {
      note: 'client ts is performance.now() (relative to client boot); server ts is Date.now() wall-clock ms.',
      client: timeBounds(entries, 'client'),
      server: timeBounds(entries, 'server'),
    },
    counts: {
      total: entries.length,
      buckets: bucketSizes,
      tags: tagHistogram(entries),
    },
    highlights: extractHighlights(entries),
    stats: parsed.data.stats ?? null,
    files: ALL_BUCKETS.filter((b) => bucketSizes[b]! > 0).map((b) => `${b}.ndjson`),
  };

  await writeFile(join(dirPath, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');

  res.json({ ok: true, dir: dirName, filename: dirName, bytes: rawLength });
});

/** Mirror of CAPTURE_DIR for tests / introspection. */
export const captureDir = CAPTURE_DIR;

// Dev endpoints — extracted to `./diag/devHandlers.ts` per the god-file
// refactor plan (commit 9). Re-exported here so existing import sites
// (index.ts, tests) continue to resolve via `./diagRouter.js`.
export {
  devStatsHandler,
  devResetSectorHandler,
  devLimboHandler,
  devPlayerShipsAbandonHandler,
  devResetRosterHandler,
  devPlayerShipsHandler,
  devWebrtcCountersHandler,
} from './diag/devHandlers.js';
