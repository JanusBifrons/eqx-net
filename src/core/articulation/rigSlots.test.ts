/**
 * Freight dock D5: one movement slot per crane arm. A two-arm test crane
 * (the dock's bay plus a second arm `-b`) plays one clip per arm at once;
 * each arm poses exactly as if it played alone, and no extra slot playing is
 * exactly `evaluateRig`.
 */
import { describe, expect, it } from 'vitest';
import { createRigPose, evaluateRig, type PlayingClip } from './evaluate.js';
import { twoBoneIkSolve } from './ikAdapter.js';
import { buildRig, rigClipIndex, type Rig } from './rig.js';
import { FREIGHT_DOCK_BAY, craneArmSlotOfClip, craneRigDef, type CraneBay } from './rigCatalogue.js';
import { createRigSlot, evaluateRigSlots } from './rigSlots.js';

function twoArmRig(): Rig {
  const a0 = FREIGHT_DOCK_BAY.arms[0]!;
  const bay: CraneBay = {
    ...FREIGHT_DOCK_BAY, rigId: 'test-two-arm-crane',
    arms: [a0, { ...a0, suffix: '-b', pivotX: 700, reachClip: 'arm-b-reach', holdClip: 'arm-b-hold', retractClip: 'arm-b-retract' }],
  };
  return buildRig(craneRigDef(bay));
}

const reachA: PlayingClip = { clipId: 'arm-reach', startTick: 0, target: { x: -200, y: 420 } };
const reachB: PlayingClip = { clipId: 'arm-b-reach', startTick: 10, target: { x: 900, y: 380 } };

function armParts(rig: Rig, suffix: string): number[] {
  const out: number[] = [];
  rig.partIds.forEach((id, i) => { if (/^[a-z]+(-[a-z])?$/.test(id) && (id.match(/-[a-z]$/)?.[0] ?? '') === suffix) out.push(i); });
  return out;
}

describe('movement slots (freight dock D5)', () => {
  it('a clip moves only its own arm\'s parts', () => {
    const rig = twoArmRig();
    const movesB = rig.clips[rigClipIndex(rig, 'arm-b-reach')]!.movesPart;
    const movesA = rig.clips[rigClipIndex(rig, 'arm-reach')]!.movesPart;
    for (let i = 0; i < rig.partCount; i++) expect(movesA[i]! & movesB[i]!).toBe(0);
    expect(movesB.some((m) => m === 1)).toBe(true);
    for (const i of armParts(rig, '-b')) expect(movesA[i]).toBe(0);
  });

  it('no extra slot playing poses exactly like evaluateRig', () => {
    const rig = twoArmRig();
    const slots = [createRigSlot(rig)];
    for (const t of [0, 15, 40, 400]) {
      const a = evaluateRig(rig, reachA, t, createRigPose(rig), twoBoneIkSolve);
      const b = evaluateRigSlots(rig, reachA, slots, 1, t, createRigPose(rig), twoBoneIkSolve);
      expect(Array.from(b.x)).toEqual(Array.from(a.x));
      expect(Array.from(b.angle)).toEqual(Array.from(a.angle));
    }
  });

  it('two arms move at once, each as if it played alone', () => {
    const rig = twoArmRig();
    const slots = [createRigSlot(rig)];
    slots[0]!.playing = reachB;
    for (const t of [5, 20, 45, 400]) {
      const both = evaluateRigSlots(rig, reachA, slots, 1, t, createRigPose(rig), twoBoneIkSolve);
      const aOnly = evaluateRig(rig, reachA, t, createRigPose(rig), twoBoneIkSolve);
      const bOnly = evaluateRig(rig, reachB, t, createRigPose(rig), twoBoneIkSolve);
      for (let i = 0; i < rig.partCount; i++) {
        const src = rig.clips[rigClipIndex(rig, 'arm-b-reach')]!.movesPart[i] === 1 ? bOnly : aOnly;
        expect(both.x[i]).toBe(src.x[i]);
        expect(both.y[i]).toBe(src.y[i]);
        expect(both.angle[i]).toBe(src.angle[i]);
      }
    }
    // Late in the clips both arms are out, and not at their rest pose.
    const rest = evaluateRig(rig, null, 400, createRigPose(rig));
    const both = evaluateRigSlots(rig, reachA, slots, 1, 400, createRigPose(rig), twoBoneIkSolve);
    const jib = rig.partIds.indexOf('jib'), jibB = rig.partIds.indexOf('jib-b');
    expect(both.angle[jib]).not.toBeCloseTo(rest.angle[jib]!, 3);
    expect(both.angle[jibB]).not.toBeCloseTo(rest.angle[jibB]!, 3);
  });

  it('extraCount limits the slots read; an unknown clip changes nothing', () => {
    const rig = twoArmRig();
    const slots = [createRigSlot(rig)];
    slots[0]!.playing = reachB;
    const a = evaluateRig(rig, reachA, 300, createRigPose(rig), twoBoneIkSolve);
    expect(Array.from(evaluateRigSlots(rig, reachA, slots, 0, 300, createRigPose(rig), twoBoneIkSolve).x)).toEqual(Array.from(a.x));
    slots[0]!.playing = { clipId: 'nope', startTick: 0 };
    expect(Array.from(evaluateRigSlots(rig, reachA, slots, 1, 300, createRigPose(rig), twoBoneIkSolve).x)).toEqual(Array.from(a.x));
  });

  it('the freight dock\'s one arm plays on slot 0, like every other clip', () => {
    const a0 = FREIGHT_DOCK_BAY.arms[0]!;
    for (const c of [a0.reachClip, a0.holdClip, a0.retractClip]) expect(craneArmSlotOfClip('freight_dock', c)).toBe(0);
    expect(craneArmSlotOfClip('freight_dock', 'door-open')).toBe(0);
    expect(craneArmSlotOfClip('capital', 'arm-reach')).toBe(0);
  });
});
