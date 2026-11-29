/**
 * Timers a sleeping sector stops (SectorSleep `armTimers`), beyond the game
 * clock's own: a real-time UI refresh and the Colyseus state-patch interval.
 *
 * A sleeping room has no clients, so neither does anything useful, but each
 * fired per room while asleep (patches 20 Hz, selection stats 5 Hz), which
 * kept the idle cost growing with the sector count (perf stream, 2026-11-29).
 */
import type { GameTimer } from '../../core/clock/GameClock.js';

/** A real-time repeating timer (UI refresh rates, not game time) as a `GameTimer`. */
export function realTimeEvery(ms: number, fn: () => void): GameTimer {
  // eslint-disable-next-line no-restricted-globals -- real time: a UI refresh rate, not game time
  const id = setInterval(fn, ms);
  id.unref?.();
  return { cancel: () => clearInterval(id) };
}

/** The part of a Colyseus room this needs (`0` = no patch interval). */
export interface PatchRateHost { patchRate: number }

/**
 * Returns an arm function: each call restores the room's patch rate (the one
 * it had when first armed) and returns a timer whose cancel stops patching.
 * Changes made while asleep go out on the first patch after the wake.
 */
export function pausablePatches(room: PatchRateHost): () => GameTimer {
  let rate = 0;
  return () => {
    if (room.patchRate > 0) rate = room.patchRate;
    if (rate > 0) room.patchRate = rate;
    return { cancel: () => { room.patchRate = 0; } };
  };
}
