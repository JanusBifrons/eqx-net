/**
 * One loop that drives many fixed-tick schedules (empty-sectors plan, S1).
 *
 * Extracted from the physics pool worker's loop (one loop, `worlds.forEach`,
 * each world on its own `advanceSchedule`) so the worker and every SectorRoom
 * share ONE implementation instead of each room spinning its own
 * `setImmediate` loop (23 rooms spent ~35% of the main thread asking "is it
 * time yet?").
 *
 * Each pass calls every source's `pump(now)`, which runs any tick that is due
 * and returns when its next tick is due. Then the loop either:
 * - runs again at once (a tick is already due: drain the backlog), or
 * - sleeps with a 1 ms timer, when the measured length of such a sleep still
 *   lands no later than the earliest due time plus `lateToleranceMs`, or
 * - spins (yields a turn and checks again).
 *
 * The sleep length is measured, not assumed: on Windows a 1 ms timer sleeps
 * ~15.5 ms, on Linux ~1 ms. `start()` takes one calibration sleep before the
 * first pass, and every later sleep updates the estimate (rises at once,
 * falls slowly).
 *
 * Pure: time and timers are injected (no real-time API in core). Allocation-
 * free per pass (invariant #14).
 */

/** A fixed-tick schedule the pump drives. */
export interface TickPumpSource {
  /** Run any tick due at `now` (wall ms); return the wall ms its next tick is due. */
  pump(now: number): number;
}

/** Real time and timers, injected by the zone that owns the loop. */
export interface TickPumpHost {
  now(): number;
  /** A real timer (`setTimeout(cb, ms)`). */
  sleep(cb: () => void, ms: number): void;
  /** Yield one event-loop turn (`setImmediate(cb)`). */
  yieldTurn(cb: () => void): void;
}

export interface TickPumpOptions {
  /**
   * How late (ms) a tick may start because the loop slept. `Infinity` = sleep
   * whenever nothing is due (the physics worker's behaviour); a small value
   * keeps ticks on time and spins when a sleep would overshoot.
   */
  lateToleranceMs: number;
}

export interface TickPump {
  add(source: TickPumpSource): void;
  remove(source: TickPumpSource): void;
  start(): void;
  /** Registered sources. */
  size(): number;
  stop(): void;
  /** Measured length (ms) of one 1 ms sleep; NaN before calibration. */
  sleepEstimateMs(): number;
  /** Passes that slept / spun / ran again at once (for telemetry and tests). */
  readonly counts: { sleeps: number; spins: number; immediate: number };
}

/** The timer request; its real length is measured. */
export const TICK_PUMP_SLEEP_REQUEST_MS = 1;
/** How fast the sleep estimate falls toward a shorter sample (rises at once). */
const SLEEP_ESTIMATE_DECAY = 0.05;

/**
 * Pure decision for one pass: `wait` = ms until the earliest due tick.
 * 'now' = run again at once; 'sleep' = 1 ms timer; 'spin' = yield a turn.
 */
export function tickPumpDecision(
  waitMs: number,
  sleepEstimateMs: number,
  lateToleranceMs: number,
): 'now' | 'sleep' | 'spin' {
  if (waitMs <= 0) return 'now';
  return sleepEstimateMs <= waitMs + lateToleranceMs ? 'sleep' : 'spin';
}

/** Next sleep estimate after a measured sleep: rises at once, falls slowly. */
export function nextSleepEstimate(prev: number, sampleMs: number): number {
  if (!(prev === prev) || sampleMs >= prev) return sampleMs; // NaN or longer
  return prev + (sampleMs - prev) * SLEEP_ESTIMATE_DECAY;
}

export function createTickPump(host: TickPumpHost, opts: TickPumpOptions): TickPump {
  const sources: TickPumpSource[] = [];
  const counts = { sleeps: 0, spins: 0, immediate: 0 };
  let running = false;
  let sleepEst = Number.NaN;
  let sleptAt = 0;
  /** A pass or sleep callback is queued (so a stop+start never doubles the loop). */
  let queued = false;

  const pass = (): void => {
    queued = false;
    if (!running) return;
    const now = host.now();
    let earliest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      if (src === undefined) continue;
      const due = src.pump(now);
      if (due < earliest) earliest = due;
    }
    if (!running) return;
    queued = true;
    const d = tickPumpDecision(earliest - host.now(), sleepEst, opts.lateToleranceMs);
    if (d === 'now') { counts.immediate++; host.yieldTurn(pass); }
    else if (d === 'sleep') { counts.sleeps++; sleptAt = host.now(); host.sleep(afterSleep, TICK_PUMP_SLEEP_REQUEST_MS); }
    else { counts.spins++; host.yieldTurn(pass); }
  };
  const afterSleep = (): void => {
    queued = false;
    sleepEst = nextSleepEstimate(sleepEst, host.now() - sleptAt);
    pass();
  };

  return {
    add(source) { if (!sources.includes(source)) sources.push(source); },
    remove(source) {
      const i = sources.indexOf(source);
      if (i >= 0) sources.splice(i, 1);
    },
    start() {
      if (running) return;
      running = true;
      if (queued) return; // the queued callback carries on
      if (sleepEst === sleepEst) { pass(); return; }
      // Calibrate: one measured sleep before the first pass.
      queued = true;
      sleptAt = host.now();
      host.sleep(afterSleep, TICK_PUMP_SLEEP_REQUEST_MS);
    },
    stop() { running = false; },
    size: () => sources.length,
    sleepEstimateMs: () => sleepEst,
    counts,
  };
}
