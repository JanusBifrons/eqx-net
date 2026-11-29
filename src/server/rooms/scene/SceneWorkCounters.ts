/**
 * Server WORK counters for a perf scene (plan machine-independent-perf WS3).
 *
 * Counts, not timings: how much work a tick did (bodies the physics stepped,
 * contacts it reported, AI agents it thought for, swarm records and bytes it
 * encoded, snapshot entities it sent). A slow host runs the same scene tick
 * for tick (the scene script is tick-driven), so these per-tick averages
 * don't depend on how fast the machine is. They gate every PR
 * (`tests/integration/sectorRoom/perfSceneCounts.test.ts`).
 *
 * Plain numeric fields only: every increment is on the per-tick path
 * (invariant #14). Counting runs only while `active` (scene started, not
 * ended), so a room without a scene pays one boolean check per site.
 *
 * CPU time rides along (print-only, never gated):
 *  - `cpuMsPerTick`: `process.cpuUsage()` deltas over batches of
 *    `CPU_BATCH_TICKS` ticks (one small object a second, never per tick). It
 *    is PROCESS CPU: the main thread, the physics workers and anything else in
 *    the process. The shared room tick pump (roomTickPump.ts) spins when a
 *    timer sleep would land late, so the main thread can read ~100 % busy
 *    whatever the work; this number tracks the workers + spin, not the tick.
 *  - `updateCpuMsPerTick`: the main thread's CPU inside `update()`, from
 *    `process.threadCpuUsage()` around 1 tick in `UPDATE_SAMPLE_EVERY`
 *    (two small objects per sampled tick). Null where the runtime lacks it
 *    (Node < 23.9, e.g. CI's Node 22).
 *  - `workerElu`: the physics worker's event-loop utilisation over the scene.
 */
export const CPU_BATCH_TICKS = 60;
export const UPDATE_SAMPLE_EVERY = 10;

export interface SceneWorkView {
  /** Scene ticks counted. */
  ticks: number;
  /** Per tick: bodies in the physics world after the step (SAB count). */
  bodiesPerTick: number;
  /** Per tick: contact-force events the worker reported (above its force floor). */
  contactsPerTick: number;
  /** Per tick: AI agents ticked. */
  aiAgentsPerTick: number;
  /** Per tick: binary swarm records encoded, summed over recipients. */
  swarmRecordsPerTick: number;
  /** Per tick: binary swarm bytes encoded, summed over recipients. */
  swarmBytesPerTick: number;
  /** JSON snapshots sent per tick (all recipients). */
  snapshotsPerTick: number;
  /** Entities (drones + projectiles + missiles + asteroids) per JSON snapshot sent. */
  entitiesPerSnapshot: number;
  /** Running totals (print-only): wreck descriptors attached to sent
   *  snapshots and snapshots sent, so a sampler can diff two reads. */
  wreckDescriptorsSent: number;
  snapshotsSent: number;
  /** Print-only: process CPU ms per tick (null until one batch completed). */
  cpuMsPerTick: number | null;
  /** Print-only: main-thread CPU ms inside update(), sampled (null when the runtime can't tell). */
  updateCpuMsPerTick: number | null;
  /** Print-only: wall ms per tick over the same batches. */
  wallMsPerTick: number | null;
  /** Print-only: physics worker busy fraction over the scene (event-loop utilisation). */
  workerElu: number | null;
  /** Print-only (not yet calibrated on CI): NPC line-of-fire checks per tick
   *  (one per NPC fire candidate) and the narrow ray tests they ran. The
   *  synthetic gate is `LINE_OF_FIRE_BUDGET` (LineOfFireGate.test.ts). */
  lineOfFireChecksPerTick: number;
  lineOfFireNarrowPerTick: number;
  /** Print-only (AI steering 2a, not yet calibrated): `AiNeighbourGrid`
   *  queries per tick. 0 until a behaviour queries the grid. */
  aiNeighbourQueriesPerTick: number;
  /** Print-only (RTS fleet perf): AI-flown hulls with a brain, brain re-plans,
   *  owner-hostile lookups and the swarm scans they ran (one per owner per
   *  tick, cached), per tick. */
  wingmenPerTick: number;
  wingmanReplansPerTick: number;
  wingmanHostileQueriesPerTick: number;
  wingmanHostileScansPerTick: number;
  /** Print-only (AI decision layer, slice 4, not yet calibrated): utility
   *  re-scores per tick (5 Hz per fighting NPC, 2 Hz with no pilot near). */
  aiDecisionsPerTick: number;
  /** Print-only: live wreck pieces per tick (capital + sub-cap break-up),
   *  so a count gate can tell how much of `bodiesPerTick` is debris. */
  wreckPiecesPerTick: number;
  /** Print-only (navigation slice 16): over the window, routes asked, cells
   *  their searches expanded, commands posted to the nav worker (routes,
   *  chunk / rock / obstacle events), and the most routes unanswered at once. */
  navRoutes: number;
  navExpanded: number;
  navMessages: number;
  navInFlightMax: number;
}

type ThreadCpu = () => { user: number; system: number };
const threadCpu: ThreadCpu | null = (process as unknown as { threadCpuUsage?: ThreadCpu }).threadCpuUsage?.bind(process) ?? null;

export class SceneWorkCounters {
  active = false;
  ticks = 0;
  bodies = 0;
  contacts = 0;
  aiAgents = 0;
  swarmRecords = 0;
  swarmBytes = 0;
  snapshots = 0;
  snapshotEntities = 0;
  /** Wreck descriptors attached to sent snapshots (all recipients;
   *  sub-cap break-up slice 5: the descriptor wire cost as debris piles up). */
  wreckDescriptors = 0;
  /** Live wreck pieces, summed over counted ticks (`wreckPiecesTick`). */
  wreckPieces = 0;
  /** Line-of-fire running totals at the first counted tick, and the latest. */
  private lofBase = -1;
  private lofNarrowBase = 0;
  private lofChecks = 0;
  private lofNarrow = 0;

  /** Called each counted tick with the gate's running totals (#14: numbers only). */
  lineOfFire(checksTotal: number, narrowTotal: number): void {
    if (!this.active) return;
    if (this.lofBase < 0) { this.lofBase = checksTotal; this.lofNarrowBase = narrowTotal; }
    this.lofChecks = checksTotal - this.lofBase;
    this.lofNarrow = narrowTotal - this.lofNarrowBase;
  }

  /** Called each counted tick with the live wreck-piece count (#14). */
  wreckPiecesTick(live: number): void {
    if (this.active) this.wreckPieces += live;
  }

  /** AI neighbour-grid running total at the first counted tick, and the latest. */
  private nbBase = -1;
  private nbQueries = 0;

  /** Called each counted tick with the grid's running query total (#14). */
  aiNeighbours(queriesTotal: number): void {
    if (!this.active) return;
    if (this.nbBase < 0) this.nbBase = queriesTotal;
    this.nbQueries = queriesTotal - this.nbBase;
  }

  /** RTS wingmen: attached brains summed per tick, plus running totals at the
   *  first counted tick and the latest (re-plans, hostile lookups, scans). */
  private wingmenSum = 0;
  private wmReplansBase = -1;
  private wmQueriesBase = 0;
  private wmScansBase = 0;
  private wmReplans = 0;
  private wmQueries = 0;
  private wmScans = 0;

  /** Called each counted tick (after `endTick`) with the fleet's size and running totals (#14). */
  wingmen(attached: number, replansTotal: number, queriesTotal: number, scansTotal: number): void {
    if (!this.active) return;
    this.wingmenSum += attached;
    if (this.wmReplansBase < 0) { this.wmReplansBase = replansTotal; this.wmQueriesBase = queriesTotal; this.wmScansBase = scansTotal; }
    this.wmReplans = replansTotal - this.wmReplansBase;
    this.wmQueries = queriesTotal - this.wmQueriesBase;
    this.wmScans = scansTotal - this.wmScansBase;
  }

  /** AI decision running total at the first counted tick, and the latest. */
  private decBase = -1;
  private decisions = 0;

  /** Called each counted tick with the controller's decision total (#14). */
  aiDecisions(total: number): void {
    if (!this.active) return;
    if (this.decBase < 0) this.decBase = total;
    this.decisions = total - this.decBase;
  }

  /** Nav totals at the first counted tick, the latest deltas, the peak in flight. */
  private navBase: { routes: number; expanded: number; posts: number } | null = null;
  private navRoutes = 0;
  private navExpanded = 0;
  private navPosts = 0;
  private navInFlightMax = 0;

  /** Called each counted tick with the room's nav field totals (#14: no allocation after the first). */
  nav(routes: number, expanded: number, posts: number, inFlight: number): void {
    if (!this.active) return;
    if (this.navBase === null) this.navBase = { routes, expanded, posts };
    this.navRoutes = routes - this.navBase.routes;
    this.navExpanded = expanded - this.navBase.expanded;
    this.navPosts = posts - this.navBase.posts;
    if (inFlight > this.navInFlightMax) this.navInFlightMax = inFlight;
  }

  // CPU batches (print-only).
  private batchTicks = 0;
  private batchCpu: NodeJS.CpuUsage | null = null;
  private sampleStart: { user: number; system: number } | null = null;
  private updateUs = 0;
  private updateSamples = 0;
  private batchWall = 0;
  private cpuUs = 0;
  private wallMs = 0;
  private cpuTicks = 0;

  /** Top of `update()`: start a CPU sample on 1 tick in UPDATE_SAMPLE_EVERY. */
  beginUpdate(): void {
    if (this.active && threadCpu !== null && this.ticks % UPDATE_SAMPLE_EVERY === 0) this.sampleStart = threadCpu();
  }

  /** Close a scene tick: called once per server tick while the scene runs. */
  endTick(bodies: number, aiAgents: number): void {
    if (this.sampleStart !== null && threadCpu !== null) {
      this.updateUs += cpuUs(threadCpu()) - cpuUs(this.sampleStart);
      this.updateSamples++;
      this.sampleStart = null;
    }
    this.ticks++;
    this.bodies += bodies;
    this.aiAgents += aiAgents;
    if (this.batchTicks === 0) {
      this.batchCpu = process.cpuUsage();
      this.batchWall = performance.now();
    }
    if (++this.batchTicks < CPU_BATCH_TICKS) return;
    const d = process.cpuUsage(this.batchCpu ?? undefined);
    this.cpuUs += d.user + d.system;
    this.wallMs += performance.now() - this.batchWall;
    this.cpuTicks += this.batchTicks;
    this.batchTicks = 0;
  }

  view(workerElu: number | null): SceneWorkView {
    const t = Math.max(1, this.ticks);
    const r = (v: number, dp = 2): number => Math.round(v * 10 ** dp) / 10 ** dp;
    const c = this.cpuTicks;
    return {
      ticks: this.ticks,
      bodiesPerTick: r(this.bodies / t),
      contactsPerTick: r(this.contacts / t),
      aiAgentsPerTick: r(this.aiAgents / t),
      swarmRecordsPerTick: r(this.swarmRecords / t),
      swarmBytesPerTick: r(this.swarmBytes / t, 0),
      snapshotsPerTick: r(this.snapshots / t, 3),
      entitiesPerSnapshot: r(this.snapshotEntities / Math.max(1, this.snapshots)),
      wreckDescriptorsSent: this.wreckDescriptors,
      snapshotsSent: this.snapshots,
      cpuMsPerTick: c > 0 ? r(this.cpuUs / 1000 / c, 3) : null,
      updateCpuMsPerTick: this.updateSamples > 0 ? r(this.updateUs / 1000 / this.updateSamples, 3) : null,
      wallMsPerTick: c > 0 ? r(this.wallMs / c, 3) : null,
      workerElu: workerElu === null ? null : r(workerElu, 3),
      lineOfFireChecksPerTick: r(this.lofChecks / t),
      lineOfFireNarrowPerTick: r(this.lofNarrow / t),
      aiNeighbourQueriesPerTick: r(this.nbQueries / t),
      wingmenPerTick: r(this.wingmenSum / t),
      wingmanReplansPerTick: r(this.wmReplans / t),
      wingmanHostileQueriesPerTick: r(this.wmQueries / t),
      wingmanHostileScansPerTick: r(this.wmScans / t),
      aiDecisionsPerTick: r(this.decisions / t),
      wreckPiecesPerTick: r(this.wreckPieces / t),
      navRoutes: this.navRoutes,
      navExpanded: this.navExpanded,
      navMessages: this.navPosts,
      navInFlightMax: this.navInFlightMax,
    };
  }
}

function cpuUs(u: { user: number; system: number }): number { return u.user + u.system; }
