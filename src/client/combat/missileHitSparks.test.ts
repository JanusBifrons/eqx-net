/**
 * PDC hit sparks from the missile snapshot `hp` (PDC redo: hits must be
 * visible). A drop between two snapshots queues one spark per point lost,
 * held until the drawn missile reaches that snapshot's pose.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../core/contracts/IRenderer';
import type { SnapshotMessage } from '../../shared-types/messages/snapshotMessages';
import { clearHitSparks, heldHitSparkCount, noteMissileHpDrop, releaseHitSparks } from './missileHitSparks';
import { applyMissileSnapshot, clearMissileDetonations, resetMissileDisplayDelay } from './MissileMirror';
import { resetSwarmDisplayDelay, resetSwarmTickClock } from '../net/swarmInterpolation.js';

const mirror = (): RenderMirror => ({ ships: new Map(), localPlayerId: null, pendingMissileExplosions: [] });
type Slice = NonNullable<SnapshotMessage['missiles']>;
const slice = (hp: number | undefined, x = 100): Slice => [{
  id: 5, x, y: 50, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId: 'p', weaponId: 'heat-seeker', lifePct: 1,
  ...(hp !== undefined ? { hp } : {}),
}];

function resetAll(): void {
  clearHitSparks(); resetMissileDisplayDelay(); resetSwarmTickClock(); resetSwarmDisplayDelay();
}
beforeEach(resetAll);
afterEach(resetAll);

describe('missile hp drop -> hit sparks', () => {
  it('a drop of 1 queues one spark at the snapshot pose (no tick clock: at once)', () => {
    const m = mirror();
    applyMissileSnapshot(slice(3), m, 10, 1_000);
    expect(m.pendingMissileExplosions).toHaveLength(0);
    applyMissileSnapshot(slice(2, 140), m, 13, 1_050);
    expect(m.pendingMissileExplosions).toEqual([{ x: 140, y: 50, splashRadius: 0, missileId: 5, hit: true }]);
  });

  it('no drop, a first sighting, or an old server (no hp) queue nothing', () => {
    const m = mirror();
    applyMissileSnapshot(slice(2), m, 10, 1_000);
    applyMissileSnapshot(slice(2), m, 13, 1_050);
    applyMissileSnapshot(slice(undefined), m, 16, 1_100);
    expect(m.pendingMissileExplosions).toHaveLength(0);
  });

  it('two points lost in one gap: two sparks, a little apart', () => {
    const m = mirror();
    applyMissileSnapshot(slice(3), m, 10, 1_000);
    applyMissileSnapshot(slice(1), m, 13, 1_050);
    const q = m.pendingMissileExplosions!;
    expect(q).toHaveLength(2);
    expect(q.every((e) => e.hit === true)).toBe(true);
    expect(q[0]!.x).not.toBe(q[1]!.x);
  });

  it('held sparks wait for the read point (or the deadline), then release once', () => {
    const m = mirror();
    noteMissileHpDrop(m, 5, 1, 10, 20, 2_000, 2_500);
    expect(heldHitSparkCount()).toBe(1);
    releaseHitSparks(m, 1_900, 1_800);
    expect(m.pendingMissileExplosions).toHaveLength(0);
    releaseHitSparks(m, 2_100, 2_000);
    expect(m.pendingMissileExplosions).toEqual([{ x: 10, y: 20, splashRadius: 0, missileId: -1, hit: true }]);
    expect(heldHitSparkCount()).toBe(0);
    noteMissileHpDrop(m, 5, 1, 10, 20, 9_000, 2_500);
    releaseHitSparks(m, 2_600, Number.NaN);
    expect(heldHitSparkCount()).toBe(0);
  });

  it('a big drop is capped at 3 sparks; clearing drops held sparks', () => {
    const m = mirror();
    noteMissileHpDrop(m, 5, 9, 10, 20, 2_000, 2_500);
    expect(heldHitSparkCount()).toBe(3);
    clearMissileDetonations(m);
    expect(heldHitSparkCount()).toBe(0);
  });
});
