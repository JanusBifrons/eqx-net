/**
 * Freight dock D5: a rig's solid parts follow every movement slot at once
 * (`PhysicsWorld.setRigClip(..., slot)`): slot 0 is the main clip, slot 1+
 * an extra arm's own clip.
 */
import { describe, it, expect } from 'vitest';
import { PhysicsWorld } from './World.js';
import { buildRig, type Rig } from '../articulation/rig.js';

/** Two slabs, each its own "arm": `a` at y 200 slides +x when `open-a`
 *  plays, `b` at y -200 slides +x when `open-b` plays (done at tick 20). */
function twoSlabRig(): Rig {
  const slab = (id: string, y: number) => ({
    id, parent: null, anchorX: 0, anchorY: y,
    joint: { type: 'slide' as const, axisX: 1, axisY: 0, min: 0, max: 1000 },
    rest: 0, layer: 'plane' as const, kind: 'physical' as const,
    outline: [-300, -10, 300, -10, 300, 10, -300, 10],
  });
  return buildRig({
    id: 'test-two-slabs',
    parts: [slab('a', 200), slab('b', -200)],
    clips: [
      { id: 'open-a', tracks: [{ part: 'a', keys: [{ tick: 20, value: 1000 }] }] },
      { id: 'open-b', tracks: [{ part: 'b', keys: [{ tick: 20, value: 1000 }] }] },
    ],
  });
}

async function world(): Promise<PhysicsWorld> {
  const w = await PhysicsWorld.create();
  w.spawnObstacle('host', 0, 0, 5, 1000);
  w.lockBody('host');
  w.attachRig('host', twoSlabRig());
  return w;
}

function run(w: PhysicsWorld, from: number, to: number): void {
  for (let t = from; t < to; t++) {
    w.stepRigs(t + 1);
    w.tick(1 / 60);
  }
}

describe('PhysicsWorld rig movement slots (freight dock D5)', () => {
  it('two slots move their own parts at once', async () => {
    const w = await world();
    w.setRigClip('host', 'open-a', 0);
    w.setRigClip('host', 'open-b', 0, undefined, undefined, undefined, undefined, 1);
    run(w, 0, 10);
    expect(w.rigPartPose('host', 'a')!.x).toBeCloseTo(500, 3);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(500, 3);
    run(w, 10, 25);
    expect(w.rigPartPose('host', 'a')!.x).toBeCloseTo(1000, 3);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(1000, 3);
  });

  it('a slot-1 clip leaves the main slot\'s parts at rest; clearing it rests its parts', async () => {
    const w = await world();
    w.setRigClip('host', 'open-b', 0, undefined, undefined, undefined, undefined, 1);
    run(w, 0, 25);
    expect(w.rigPartPose('host', 'a')!.x).toBeCloseTo(0, 3);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(1000, 3);
    w.setRigClip('host', null, 25, undefined, undefined, undefined, undefined, 1);
    run(w, 25, 27);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(0, 3);
  });

  it('the rig stays awake until every slot\'s clip is done; re-applying a slot record is a no-op', async () => {
    const w = await world();
    w.setRigClip('host', 'open-a', 0);
    w.setRigClip('host', 'open-b', 15, undefined, undefined, undefined, undefined, 1);
    run(w, 0, 25); // a done at 20; b still moving (half way at 25)
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(500, 3);
    run(w, 25, 40);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(1000, 3);
    // Idle now: the same record again must not re-pose at an older tick.
    w.setRigClip('host', 'open-b', 15, undefined, undefined, undefined, undefined, 1);
    w.stepRigs(20);
    w.tick(1 / 60);
    expect(w.rigPartPose('host', 'b')!.x).toBeCloseTo(1000, 3);
    // Clearing a slot never used is a no-op.
    w.setRigClip('host', null, 40, undefined, undefined, undefined, undefined, 3);
    run(w, 40, 41);
    expect(w.rigPartPose('host', 'a')!.x).toBeCloseTo(1000, 3);
  });
});
