/**
 * The off-screen fight resolver's OWN numbers (empty-sectors plan, S6a).
 *
 * Owner 2026-11-29: "the weights and stuff should be easily configurable".
 * Ship and weapon strength are NOT here: they come from the tables the real
 * fight uses (`WeaponCatalogue`, ship kinds, `MOUNT_SIZE_TUNING`) and retreat
 * from the morale dice (`core/ai/tactics/morale.ts`), so a ship change moves
 * real and off-screen fights together. Only the dice, pacing and wreck knobs
 * live here. Calibration (S6b) reads and tunes this same table.
 */

export interface OffscreenFightOptions {
  /** Game ms one round covers (each round deals this much fire). */
  readonly roundMs: number;
  /** Dice spread on each attacker's round damage: × (1 ± spread). */
  readonly diceSpread: number;
  /** Hull radius a size-S mount hits fully; a smaller target is hit
   *  `radius / (this × mount radius factor)` of the time (bigger guns track
   *  small ships worse: `MOUNT_SIZE_TUNING.radius`). */
  readonly trackingRadius: number;
  /** Rounds a ship that rolled FallBack sits out before it re-engages. */
  readonly fallBackRounds: number;
  /** A fight stops after this many rounds whoever is left (a stalemate). */
  readonly maxRounds: number;
  /** An off-screen fight lasts at least this long in game ms (S6c pacing). */
  readonly minFightMs: number;
  /** Paced length = rounds × roundMs × this (≥ 1: longer than real, so
   *  players can notice and join; S6c). */
  readonly durationMul: number;
  /** Share of destroyed capitals that leave a wreck (S6c). */
  readonly wreckShare: number;
  /** Share of destroyed hulls that leave scrap (S6c). */
  readonly scrapShare: number;
  /** Sensors S7c: the sector's sensors switch (`sensorsOnFor`). On: each
   *  round every ship rolls to be seen (live odds) and only seen ships can be
   *  targeted. Off / absent: no roll, today's fight. */
  readonly sensors?: boolean;
}

export const OFFSCREEN_FIGHT_OPTIONS: OffscreenFightOptions = Object.freeze({
  roundMs: 2000,
  diceSpread: 0.35,
  trackingRadius: 30,
  fallBackRounds: 3,
  maxRounds: 600,
  minFightMs: 60_000,
  durationMul: 1.5,
  wreckShare: 1,
  scrapShare: 1,
});
