/**
 * Grid pulses a sleeping sector owes (empty-sectors plan, S4).
 *
 * A sleeping sector's 1 Hz grid timer is cancelled (S3), so production,
 * mining, research and teleporter unloads stop. Every one of those counts
 * per pulse (fuel timers, cycle progress, per-pulse amounts), so catching up
 * is simply running the pulses it missed: no formula of its own. On wake the
 * room owes `sleptGameMs / pulseMs` pulses; the grid timer then runs a chunk
 * of them before each normal pulse until the debt is paid.
 */

/** At most this many pulses are owed (1 h of game time at the 1 Hz pulse);
 *  a longer sleep loses the rest. */
export const SLEEP_CATCHUP_MAX_PULSES = 3600;
/** Owed pulses run per normal grid pulse, so a long debt spreads over a few
 *  game minutes instead of one long hitch. */
export const SLEEP_CATCHUP_PULSES_PER_TICK = 30;

export class PulseCatchUp {
  private owed = 0;
  /** Game ms short of a whole pulse, kept for the next sleep. */
  private carryMs = 0;

  constructor(
    private readonly maxPulses = SLEEP_CATCHUP_MAX_PULSES,
    private readonly perTick = SLEEP_CATCHUP_PULSES_PER_TICK,
  ) {}

  /** The sector slept `sleptGameMs` of game time with a `pulseMs` pulse. */
  owe(sleptGameMs: number, pulseMs: number): void {
    if (!(sleptGameMs > 0) || !(pulseMs > 0)) return;
    const total = sleptGameMs + this.carryMs;
    const n = Math.floor(total / pulseMs);
    this.carryMs = total - n * pulseMs;
    this.owed = Math.min(this.maxPulses, this.owed + n);
  }

  /** How many owed pulses to run now (removed from the debt). */
  take(): number {
    const n = Math.min(this.owed, this.perTick);
    this.owed -= n;
    return n;
  }

  get pending(): number { return this.owed; }

  /** Nothing to catch up (the sector has no structures). */
  clear(): void {
    this.owed = 0;
    this.carryMs = 0;
  }
}
