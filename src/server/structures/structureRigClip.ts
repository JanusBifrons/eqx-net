/**
 * Start a rig clip on a structure (structure-restyle 2d, plan §5).
 *
 * The server owns rig playback: it records the deterministic clip record
 * `{clipId, startTick, target?}` on the structure (`StructureRecord.rigClip`)
 * and tells the physics worker (`RIG_CLIP` → `World.setRigClip`), which moves
 * the rig's solid parts from that record every tick (`World.stepRigs`).
 * Clients reproduce the same pose from the same record, which rides the
 * structure's room-state row (`writeRigClipRow`, `structureStateWire.ts`;
 * late-join safe, #16). The target is float32-rounded at the source, so the
 * server worker and every client's predWorld pose from the same bits.
 *
 * Entry point: `SectorRoom.startStructureRigClip` (tests, a sceneScript).
 */
import { createRigPose, evaluateRig, type PlayingClip } from '../../core/articulation/evaluate.js';
import { twoBoneIkSolve } from '../../core/articulation/ikAdapter.js';
import { rigClipIndex } from '../../core/articulation/rig.js';
import { craneGripPoint } from '../../core/articulation/craneGrip.js';
import { craneArmServing, craneArmSlotOfClip, hasCraneBay, rigForStructureKind, type CraneArm } from '../../core/articulation/rigCatalogue.js';
import { structureWorldToLocal } from '../../shared-types/structureKinds/geometry.js';
import { ArraySchema } from '@colyseus/schema';
import {
  encodeRigClip, encodeRigHold, RIG_ARM_STRIDE, STRUCTURE_DEFAULTS as SD,
} from '../../shared-types/structureStateWire.js';
import type { StructureState } from '../rooms/schema/SectorState.js';
import type { StructureRecord } from './StructureRegistry.js';

/** The worker command this posts (a `WorkerCmd` variant). */
export interface RigClipCmd {
  type: 'RIG_CLIP';
  id: string;
  clipId: string | null;
  startTick: number;
  targetX?: number;
  targetY?: number;
  /** Scrub (`PlayingClip.from` / `.rate`); absent = a plain clip. */
  from?: number;
  rate?: number;
  /** Freight dock D5: the movement slot (absent = 0, the main clip). */
  slot?: number;
}

/** Freight dock D5: the clip playing on `rec`'s movement slot `slot` (0 =
 *  `rigClip`, k = `rigArms[k - 1]`), or null. Alloc-free. */
export function rigSlotClip(rec: StructureRecord, slot: number): PlayingClip | null {
  return slot <= 0 ? rec.rigClip ?? null : rec.rigArms?.[slot - 1] ?? null;
}

/** Set `rec`'s slot `slot` clip (grows `rigArms` for a new slot). */
function setRigSlotClip(rec: StructureRecord, slot: number, clip: PlayingClip | null): void {
  if (slot <= 0) {
    rec.rigClip = clip;
    return;
  }
  if (clip === null && (rec.rigArms === undefined || rec.rigArms.length < slot)) return;
  const arms = (rec.rigArms ??= []);
  while (arms.length < slot) arms.push(null);
  arms[slot - 1] = clip;
}

/**
 * Start clip `clipId` on `rec` at game tick `startTick` (null clears it: the
 * rig rests), with an optional target in the structure's frame and (3e) an
 * optional hold (`holdTicks` + `cargo` direction: presentation only, the
 * worker never needs it), and an optional scrub (`from` clip time at
 * `startTick`, `rate` clip ticks per game tick: `PlayingClip`), recorded
 * and posted only when given, so a plain start is unchanged. Returns false
 * (and changes nothing) when the kind has no rig or the rig has no such clip.
 * Freight dock D5: a crane arm's clip plays on that arm's movement slot
 * (`craneArmSlotOfClip`), so arms move at once; `clearSlot` names the slot
 * a null `clipId` clears (default 0, the main clip).
 */
export function startStructureRigClip(
  rec: StructureRecord,
  clipId: string | null,
  startTick: number,
  post: (cmd: RigClipCmd) => void,
  target?: { readonly x: number; readonly y: number },
  hold?: { readonly holdTicks: number; readonly cargo: number },
  scrub?: { readonly from?: number; readonly rate?: number },
  clearSlot = 0,
): boolean {
  const rig = rigForStructureKind(rec.kind);
  if (!rig) return false;
  if (clipId !== null && rigClipIndex(rig, clipId) < 0) return false;
  if (clipId === null) {
    setRigSlotClip(rec, clearSlot, null);
    post(clearSlot > 0
      ? { type: 'RIG_CLIP', id: rec.id, clipId: null, startTick, slot: clearSlot }
      : { type: 'RIG_CLIP', id: rec.id, clipId: null, startTick });
    return true;
  }
  const slot = craneArmSlotOfClip(rec.kind, clipId);
  // float32 like the wire (`rigTx` / `rigTy`), so every side poses the same.
  const tx = target ? Math.fround(target.x) : 0;
  const ty = target ? Math.fround(target.y) : 0;
  const clip: { -readonly [K in keyof PlayingClip]: PlayingClip[K] } = target
    ? { clipId, startTick, target: { x: tx, y: ty }, ...hold }
    : { clipId, startTick, ...hold };
  const cmd: RigClipCmd = target
    ? { type: 'RIG_CLIP', id: rec.id, clipId, startTick, targetX: tx, targetY: ty }
    : { type: 'RIG_CLIP', id: rec.id, clipId, startTick };
  if (scrub?.from !== undefined) clip.from = cmd.from = scrub.from;
  if (scrub?.rate !== undefined) clip.rate = cmd.rate = scrub.rate;
  if (slot > 0) cmd.slot = slot;
  setRigSlotClip(rec, slot, clip);
  post(cmd);
  return true;
}

/**
 * Mirror `rec.rigClip` into its room-state row (assigned only on change, A2).
 * A cleared clip writes `rigClip = 0` only; the start / target fields keep
 * their last value (the client ignores them with no clip).
 */
export function writeRigClipRow(rec: StructureRecord, st: StructureState): void {
  if (rec.rigArms !== undefined) writeRigArmsRow(rec.rigArms, rec.kind, st);
  const p = rec.rigClip ?? null;
  const rig = p !== null ? rigForStructureKind(rec.kind) : null;
  const code = p !== null && rig !== null ? encodeRigClip(rigClipIndex(rig, p.clipId), p.target !== undefined) : 0;
  if ((st.rigClip ?? SD.rigClip) !== code) st.rigClip = code;
  if (code === 0 || p === null) return;
  if ((st.rigStart ?? SD.rigStart) !== p.startTick) st.rigStart = p.startTick;
  const hold = encodeRigHold(p.holdTicks ?? 0, p.cargo ?? 0);
  if ((st.rigHold ?? SD.rigHold) !== hold) st.rigHold = hold;
  if (p.target !== undefined) {
    if ((st.rigTx ?? SD.rigTx) !== p.target.x) st.rigTx = p.target.x;
    if ((st.rigTy ?? SD.rigTy) !== p.target.y) st.rigTy = p.target.y;
  }
}

/** Freight dock D5: wire number `j` (0..`RIG_ARM_STRIDE` - 1) of a slot
 *  playing `p` (the encodings of the `rig*` fields; 0 when it rests). */
function rigArmValue(p: PlayingClip | null, kind: string, j: number): number {
  const rig = p !== null ? rigForStructureKind(kind) : null;
  if (p === null || rig === null) return 0;
  switch (j) {
    case 0: return encodeRigClip(rigClipIndex(rig, p.clipId), p.target !== undefined);
    case 1: return p.startTick;
    case 2: return p.target?.x ?? 0;
    case 3: return p.target?.y ?? 0;
    default: return encodeRigHold(p.holdTicks ?? 0, p.cargo ?? 0);
  }
}

/** Freight dock D5: mirror the extra arms' clips (`rec.rigArms`, slot k + 1)
 *  into the row's `rigArms` list; rewritten only when a value changed
 *  (a clip start or end), so an idle dock sends nothing. */
export function writeRigArmsRow(arms: readonly (PlayingClip | null)[], kind: string, st: StructureState): void {
  const n = arms.length * RIG_ARM_STRIDE;
  const list = st.rigArms;
  let same = list !== undefined && list.length === n;
  for (let i = 0; same && i < n; i++) {
    if (list!.at(i) !== rigArmValue(arms[(i / RIG_ARM_STRIDE) | 0] ?? null, kind, i % RIG_ARM_STRIDE)) same = false;
  }
  if (same) return;
  const out = list ?? (st.rigArms = new ArraySchema<number>());
  out.clear();
  for (let i = 0; i < n; i++) out.push(rigArmValue(arms[(i / RIG_ARM_STRIDE) | 0] ?? null, kind, i % RIG_ARM_STRIDE));
}

/** World point (wx, wy) in `rec`'s host frame (its centre, turned by `rot`
 *  degrees CCW, build mirror undone): what a targeted clip takes. Scene / test entry points only. */
export function worldToRigHost(rec: StructureRecord, wx: number, wy: number): { x: number; y: number } {
  const a = ((rec.rot ?? 0) * Math.PI) / 180;
  // The shared inverse transform: a mirrored host's rig solves in its
  // unflipped frame (the drawing flips it back; `structureLocalToWorld`).
  return structureWorldToLocal(wx, wy, rec.x, rec.y, Math.cos(a), Math.sin(a), rec.mirror, { x: 0, y: 0 });
}

/** The arm of `rec`'s crane bays that serves a ship parked at world (wx, wy)
 *  (`craneArmServing`: the nearest arm of the bay it is on). Null for a kind
 *  with no crane bay. Once per crane start (allocates). */
export function craneArmAt(rec: StructureRecord, wx: number, wy: number): CraneArm | null {
  if (!hasCraneBay(rec.kind)) return null;
  const local = worldToRigHost(rec, wx, wy);
  return craneArmServing(rec.kind, local.x, local.y);
}

/** The crane's target for a ship of `kindId` parked at world (wx, wy) heading
 *  `wAngle` on `rec`'s crane bay: its grip point on the hull edge facing the
 *  serving arm (`arm`, default the nearest; `craneGripPoint`), in `rec`'s host frame. Never the ship's centre:
 *  the clamp head is lifted over every hull and would hide a small one for the
 *  whole hold. A kind with no crane bay gets the centre (`worldToRigHost`). */
export function craneGripTarget(
  rec: StructureRecord, wx: number, wy: number, wAngle: number, kindId: string | null | undefined, arm?: CraneArm,
): { x: number; y: number } {
  const local = worldToRigHost(rec, wx, wy);
  const serving = arm ?? craneArmServing(rec.kind, local.x, local.y);
  if (serving === null) return local;
  // A heading in the host frame; a mirror flip turns heading φ into −φ
  // (nose (−sin φ, cos φ) with x negated).
  const la = wAngle - ((rec.rot ?? 0) * Math.PI) / 180;
  return craneGripPoint(serving, local.x, local.y, rec.mirror === true ? -la : la, kindId, local);
}

/**
 * Where the playing targeted clip's chain tip is at `nowTick` (host frame),
 * or null with no targeted clip (on movement slot `slot`, default 0). An early retract (`arm-retract` keyed from
 * its target at tick 0) started at this point begins from the pose the rig
 * is in, so an aborted reach reverses without a jump: the 2-bone solve of a
 * point the chain already reaches returns the same joint angles. Scene /
 * test entry points only (allocates).
 */
export function rigClipTip(rec: StructureRecord, nowTick: number, slot = 0): { x: number; y: number } | null {
  const rig = rigForStructureKind(rec.kind);
  const p = rigSlotClip(rec, slot);
  if (rig === null || p === null || p.target === undefined) return null;
  const ci = rigClipIndex(rig, p.clipId);
  const clip = ci >= 0 ? rig.clips[ci]! : null;
  if (clip === null || clip.chain.length === 0) return null;
  const pose = evaluateRig(rig, p, nowTick, createRigPose(rig), twoBoneIkSolve);
  const tip = clip.chain[clip.chain.length - 1]!;
  return {
    x: pose.x[tip]! + clip.tipX * pose.cos[tip]! - clip.tipY * pose.sin[tip]!,
    y: pose.y[tip]! + clip.tipX * pose.sin[tip]! + clip.tipY * pose.cos[tip]!,
  };
}
