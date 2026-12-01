/**
 * The drawn rig's clip inputs (moved out of structureRigs.ts for its size
 * cap; re-exported from there): the main clip input (`StructureRigInput`)
 * and, freight dock D5, the extra crane arms' clips (movement slots 1+,
 * `core/articulation/rigSlots.ts`), each posed with its own clip so arms move
 * at once. Allocation-free once a view's slots exist.
 */
import type { StructureRenderState } from '@core/contracts/IRenderer';
import type { PlayingClip } from '../../../core/articulation/evaluate.js';
import type { Rig } from '../../../core/articulation/rig.js';
import { createRigSlot, type RigSlot } from '../../../core/articulation/rigSlots.js';
import { structureLocalToWorld } from '../../../shared-types/structureKinds/geometry.js';
import { worldToHost } from './structureRigXform.js';

/**
 * A clip input to `StructureRigView.update` (null = no clip:
 * the rig's idle pose, e.g. a pop-up turret deployed). The game fills it from the structure row's `rigClip`
 * (`StructureRigs.update`); the art lab sets its own. `targetX/Y` are WORLD game coordinates (Y-up) of a
 * targeted clip's goal (e.g. the parked ship's hold).
 */
export interface StructureRigInput {
  clipId: string;
  startTick: number;
  targetX?: number;
  targetY?: number;
  /** 3e: a holding clip's length (ticks) and cargo direction
   *  (`CRANE_CARGO_*`); absent = no cargo shown. */
  holdTicks?: number;
  cargo?: number;
  /** Scrubbed clip (doors): clip time at `startTick` and clip ticks per
   *  game tick (`PlayingClip.from` / `rate`); absent = a plain clip. */
  from?: number;
  rate?: number;
}

/** A mutable `PlayingClip` (the evaluator reads it; nothing is allocated). */
export interface MutablePlaying { clipId: string; startTick: number; target: { x: number; y: number } | undefined; from?: number; rate?: number }

/** One view's extra movement slots: `slots[k]` is slot k + 1; `count` how
 *  many the evaluator reads this frame. Grown once per slot, then reused. */
export interface RigArmSlots {
  readonly slots: RigSlot[];
  count: number;
  readonly recs: MutablePlaying[];
  readonly targets: { x: number; y: number }[];
}

export function createRigArmSlots(): RigArmSlots {
  return { slots: [], count: 0, recs: [], targets: [] };
}

/** Scratch for a host-frame target → world (alloc-free). */
const WORLD = { x: 0, y: 0 };

/**
 * Freight dock D5: fill `a` from a structure row's extra arm clips (`rigArms`,
 * targets in the server's host frame) for a view drawn at host game pose
 * (hx, hy, ha) and `scale`, the same frame path as the main clip (host →
 * world → the drawn, possibly mirrored, host frame). No arms = count 0, which
 * poses exactly like the main clip alone.
 */
export function fillRigArmSlots(
  a: RigArmSlots, rig: Rig, arms: StructureRenderState['rigArms'],
  hx: number, hy: number, ha: number, scale: number, mirror: boolean | undefined,
): void {
  const n = arms?.length ?? 0;
  while (a.slots.length < n) {
    a.slots.push(createRigSlot(rig));
    a.recs.push({ clipId: '', startTick: 0, target: undefined });
    a.targets.push({ x: 0, y: 0 });
  }
  for (let k = 0; k < n; k++) {
    const c = arms![k];
    const s = a.slots[k]!;
    if (c === undefined) {
      s.playing = null;
      continue;
    }
    const r = a.recs[k]!;
    r.clipId = c.clipId;
    r.startTick = c.startTick;
    r.from = c.from;
    r.rate = c.rate;
    if (c.targetX !== undefined && c.targetY !== undefined) {
      const w = structureLocalToWorld(c.targetX, c.targetY, hx, hy, Math.cos(ha), Math.sin(ha), mirror, WORLD);
      const t = a.targets[k]!;
      worldToHost(w.x, w.y, hx, hy, ha, scale, t);
      if (mirror === true) t.x = -t.x;
      r.target = t;
    } else {
      r.target = undefined;
    }
    s.playing = r as PlayingClip;
  }
  a.count = n;
}
