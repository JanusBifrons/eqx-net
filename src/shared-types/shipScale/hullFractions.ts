/**
 * Per-hull-radius fractions behind `shipTuning`'s size-scaled numbers (Move
 * arrival band, wreck break-up speeds). Pure values, split out of `tuning.ts`
 * for its size cap; `tuning.ts` re-exports the public ones.
 */
/** A capital's Move arrival band, per unit of hull radius (`moveArrive`).
 *  A quarter radius: a capital that comes in a couple of hundred units beside
 *  its spot cannot turn onto it (0.02 rad/s) and circled it at 0.15 R
 *  (group Move, ownedShipsGroupMove). */
export const MOVE_ARRIVE_HULL_FRAC = 0.25;

/** Wreck push at the kill point / far from it, per unit of hull radius per
 *  second (`wreckPushMax` / `wreckPushMin`). */
export const WRECK_PUSH_MAX_PER_RADIUS = 0.01;
export const WRECK_PUSH_MIN_PER_RADIUS = 0.004;
/** Least parting speed of two neighbouring wreck pieces, per unit of hull
 *  radius per second (`wreckSeparate`). */
export const WRECK_SEPARATE_PER_RADIUS = 0.014;
/** Wreck crack impulse speed, per unit of hull radius per second (`wreckCrack`). */
export const WRECK_CRACK_PER_RADIUS = 0.0016;
/** Wreck collider inset, per unit of hull radius (`wreckColliderInset`). */
export const WRECK_COLLIDER_INSET_PER_RADIUS = 0.0005;
/** Wreck overkill knock speed / per-hit speed ceiling, per unit of hull
 *  radius per second (`wreckKnockSpeed` / `wreckKnockMax`). */
export const WRECK_KNOCK_PER_RADIUS = 0.012;
export const WRECK_KNOCK_MAX_PER_RADIUS = 0.025;
