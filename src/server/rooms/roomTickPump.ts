/**
 * The ONE tick loop for every SectorRoom in this process (empty-sectors plan,
 * S1). Replaces a `setImmediate` busy-spin per room: 23 rooms spent ~35% of
 * the main thread asking "is it time yet?". The loop itself is the shared
 * `createTickPump` (src/core/physics/tickPump.ts) the physics worker uses.
 *
 * Why not `setInterval` / Colyseus `setSimulationInterval` / `gameClock.every`:
 * on Windows those quantise to the ~15.6 ms timer and fire ~32-46 times a
 * second instead of 60. The pump sleeps on a timer only when the measured
 * sleep still lands by the due tick (+ `ROOM_TICK_LATE_TOLERANCE_MS`), and
 * spins for the rest, so room ticks stay on time.
 *
 * Each room keeps its own schedule and game speed (`advanceSchedule` with the
 * 5-tick catch-up cap); one due tick per room per pass, as before.
 */
import { createTickPump, type TickPump, type TickPumpSource } from '../../core/physics/tickPump.js';
import { advanceSchedule, type CatchUpResult } from '../../core/physics/catchUp.js';

/** How late (ms) a room tick may start because the loop slept. */
export const ROOM_TICK_LATE_TOLERANCE_MS = 1;

let pump: TickPump | null = null;

/** The process's room pump (created on first use). */
export function roomTickPump(): TickPump {
  pump ??= createTickPump({
    now: () => performance.now(),
    sleep: (cb, ms) => { setTimeout(cb, ms); },
    yieldTurn: (cb) => { setImmediate(cb); },
  }, { lateToleranceMs: ROOM_TICK_LATE_TOLERANCE_MS });
  return pump;
}

/** A room's tick schedule: runs `update` when due, on the room's own period. */
export function createRoomTickSource(update: () => void, periodMs: () => number): TickPumpSource {
  let nextTickAt = performance.now();
  const schedule: CatchUpResult = { nextTickAt, dropped: 0 };
  return {
    pump(now: number): number {
      if (now >= nextTickAt) {
        update();
        // Catch-up cap: more than 5 ticks behind (a GC pause) jumps forward
        // instead of spiralling.
        advanceSchedule(now, nextTickAt, periodMs(), schedule);
        nextTickAt = schedule.nextTickAt;
      }
      return nextTickAt;
    },
  };
}

/** Start driving a room's ticks. */
export function addRoomTicks(source: TickPumpSource): void {
  const p = roomTickPump();
  p.add(source);
  p.start();
}

/** Stop driving a room's ticks; the loop stops when no room is left. */
export function removeRoomTicks(source: TickPumpSource): void {
  const p = roomTickPump();
  p.remove(source);
  if (p.size() === 0) p.stop();
}
