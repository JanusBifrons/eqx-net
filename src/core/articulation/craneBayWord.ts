/**
 * Freight dock D3 — the word painted on a crane bay: UNLOADING, LOADING,
 * DOCKED or FREE.
 *
 * Pure, shared presentation rule. Every input already reaches the client in
 * the room state: the dock row's playing clip (`rigClip`, with the hold
 * length and cargo direction in `rigHold`, sent from the arm's first
 * reach) and the ships' snapshot poses. So a late joiner reads the same
 * word straight away (invariant #16).
 *
 *  - reach / hold: the way the goods go (`CRANE_CARGO_*`): a mixed dock
 *    unloads for the first half of the hold, then loads (`craneCargoFlow`);
 *  - otherwise (no clip, retracting): DOCKED while a ship sits still on the
 *    bay (waiting for the arm, or served and not yet gone), else FREE.
 *
 * Allocates nothing (invariant #14).
 */
import { CRANE_CARGO_IN, CRANE_CARGO_OUT, craneCargoFlow } from './craneCargo.js';
import { craneArmOfClip, type CraneBay } from './craneRig.js';

export const BAY_FREE = 0;
export const BAY_DOCKED = 1;
export const BAY_UNLOADING = 2;
export const BAY_LOADING = 3;
export type BayWord = typeof BAY_FREE | typeof BAY_DOCKED | typeof BAY_UNLOADING | typeof BAY_LOADING;

/** The text of each word, indexed by `BayWord`. */
export const BAY_WORD_TEXT: readonly string[] = ['FREE', 'DOCKED', 'UNLOADING', 'LOADING'];

/**
 * The word for `bay` playing clip `clipId` (null: none) `elapsed` ticks
 * after it started, with hold length `holdTicks` and cargo direction
 * `cargo` from the row (0 / undefined: not sent). `shipOnBay`: a ship sits
 * still on the bay (only read when the arm is not out).
 */
export function craneBayWord(
  bay: CraneBay, clipId: string | null, elapsed: number, holdTicks: number | undefined, cargo: number | undefined,
  shipOnBay: boolean,
): BayWord {
  const arm = clipId === null ? null : craneArmOfClip(bay, clipId);
  const flow = cargo ?? 0;
  if (arm !== null && clipId !== arm.retractClip && (flow & (CRANE_CARGO_IN | CRANE_CARGO_OUT)) !== 0) {
    // Reach: the first move (unload first). Hold: the move under way; past
    // its end (the retract not here yet) the last one.
    let dir = 0;
    if (clipId === arm.holdClip && holdTicks !== undefined && holdTicks > 0) {
      dir = craneCargoFlow(Math.min(Math.max(elapsed, 0), holdTicks - 1), holdTicks, flow);
    }
    if (dir === 0) dir = (flow & CRANE_CARGO_IN) !== 0 ? CRANE_CARGO_IN : CRANE_CARGO_OUT;
    return dir === CRANE_CARGO_IN ? BAY_UNLOADING : BAY_LOADING;
  }
  return shipOnBay ? BAY_DOCKED : BAY_FREE;
}
