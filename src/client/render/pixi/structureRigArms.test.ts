/**
 * Freight dock D5: the drawn rig's extra arm slots (`fillRigArmSlots`) take
 * the row's arm clips through the same frame path as the main clip (host
 * frame → world → the drawn host frame at the view's scale), and rest an arm
 * whose slot is empty. Reused in place.
 */
import { describe, expect, it } from 'vitest';
import type { StructureRenderState } from '@core/contracts/IRenderer';
import { buildRig } from '../../../core/articulation/rig.js';
import { FREIGHT_DOCK_BAY, craneRigDef } from '../../../core/articulation/rigCatalogue.js';
import { createRigArmSlots, fillRigArmSlots } from './structureRigArms.js';

const rig = buildRig(craneRigDef(FREIGHT_DOCK_BAY));

const arms: StructureRenderState['rigArms'] = [
  { clipId: 'arm-reach', startTick: 40, targetX: 120, targetY: -60, from: 3, rate: 0.5 },
  undefined,
];

describe('fillRigArmSlots (freight dock D5)', () => {
  it('fills a slot per arm; an empty arm rests; no arms reads none', () => {
    const a = createRigArmSlots();
    fillRigArmSlots(a, rig, arms, 1000, -500, 0.7, 1, false);
    expect(a.count).toBe(2);
    const p = a.slots[0]!.playing!;
    expect(p).toMatchObject({ clipId: 'arm-reach', startTick: 40, from: 3, rate: 0.5 });
    expect(p.target!.x).toBeCloseTo(120, 6);
    expect(p.target!.y).toBeCloseTo(-60, 6);
    expect(a.slots[1]!.playing).toBeNull();
    fillRigArmSlots(a, rig, undefined, 0, 0, 0, 1, false);
    expect(a.count).toBe(0);
  });

  it('a target lands in the drawn frame: divided by the view scale, kept on a mirrored host', () => {
    const a = createRigArmSlots();
    fillRigArmSlots(a, rig, arms, -300, 200, -1.2, 2, false);
    expect(a.slots[0]!.playing!.target!.x).toBeCloseTo(60, 6);
    expect(a.slots[0]!.playing!.target!.y).toBeCloseTo(-30, 6);
    const slot = a.slots[0];
    fillRigArmSlots(a, rig, arms, -300, 200, -1.2, 1, true);
    expect(a.slots[0]).toBe(slot);
    expect(a.slots[0]!.playing!.target!.x).toBeCloseTo(120, 6);
    expect(a.slots[0]!.playing!.target!.y).toBeCloseTo(-60, 6);
  });
});
