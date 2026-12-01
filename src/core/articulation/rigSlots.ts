/**
 * Freight dock D5: one movement slot per crane arm.
 *
 * A rig plays ONE clip on its main slot (`evaluateRig`; doors, turrets and
 * the first crane arm). A host with several arms (the Freight Terminal's six
 * bays) also plays one clip per extra arm. Each extra clip moves only its own
 * arm's parts (`CompiledClip.movesPart`: tracked parts and their children),
 * and the arms share no moving parent, so each slot is evaluated on its own
 * pose and its parts are copied over the main pose. No extra slot playing:
 * exactly `evaluateRig`.
 *
 * Pure and allocation-free: every slot owns its pose (`createRigSlot`), so a
 * slot's tip-path cache (`RigPose.pathKey*`) survives from tick to tick.
 */
import { createRigPose, evaluateRig, type IkSolve, type PlayingClip, type RigPose } from './evaluate.js';
import { rigClipIndex, type Rig } from './rig.js';

/** One extra movement slot: its clip (null = the arm rests) and its pose. */
export interface RigSlot {
  playing: PlayingClip | null;
  readonly pose: RigPose;
}

/** A resting extra slot for `rig` (allocates; once per slot). */
export function createRigSlot(rig: Rig): RigSlot {
  return { playing: null, pose: createRigPose(rig) };
}

/**
 * Pose `rig` at `nowTick` with `playing` on the main slot and the first
 * `extraCount` of `extra` on top (`evaluateRig` arguments otherwise). An
 * extra slot that rests, or names no clip of the rig, changes nothing.
 * Writes and returns `out`.
 */
export function evaluateRigSlots(
  rig: Rig, playing: PlayingClip | null, extra: readonly RigSlot[] | undefined, extraCount: number,
  nowTick: number, out: RigPose, ik?: IkSolve, aim?: number, spin?: number,
): RigPose {
  evaluateRig(rig, playing, nowTick, out, ik, aim, spin);
  if (extra === undefined) return out;
  const n = rig.partCount;
  for (let k = 0; k < extraCount && k < extra.length; k++) {
    const s = extra[k]!;
    if (s.playing === null) continue;
    const ci = rigClipIndex(rig, s.playing.clipId);
    if (ci < 0) continue;
    const moves = rig.clips[ci]!.movesPart;
    const p = evaluateRig(rig, s.playing, nowTick, s.pose, ik, aim, spin);
    for (let i = 0; i < n; i++) {
      if (moves[i] !== 1) continue;
      out.value[i] = p.value[i]!;
      out.x[i] = p.x[i]!;
      out.y[i] = p.y[i]!;
      out.angle[i] = p.angle[i]!;
      out.cos[i] = p.cos[i]!;
      out.sin[i] = p.sin[i]!;
    }
    if (!p.ikReached) out.ikReached = false;
  }
  return out;
}
