/**
 * Point-defence flak (owner take 15: "explode like a CIWS"): every PDC round
 * ends in a fuse burst, so when one leaves the snapshot the client queues a
 * flak puff where it was drawn. Other weapons, ghosts and live rounds don't.
 */
import { describe, expect, it } from 'vitest';
import { syncProjectiles } from './SnapshotSyncHelpers.js';
import type { RenderMirror, ProjectileRenderState } from '../../core/contracts/IRenderer.js';
import type { SnapshotMessage } from '../../shared-types/messages.js';

type Proj = NonNullable<SnapshotMessage['projectiles']>[number];
const proj = (id: string, weaponId: string, x: number): Proj =>
  ({ id, x, y: 5, vx: 1700, vy: 0, ownerId: 'p1', weaponId }) as Proj;

describe('syncProjectiles: PDC flak puffs', () => {
  it('queues a puff at the drawn pose of a PDC round that left the snapshot, and only then', () => {
    const mirror = { projectiles: new Map<string, ProjectileRenderState>() } as unknown as RenderMirror;
    const seen = new Set<string>();
    syncProjectiles(mirror, [proj('a', 'pdc', 0), proj('b', 'laser', 10)], seen);
    expect(mirror.pendingPdcFlak ?? []).toHaveLength(0);
    mirror.projectiles!.get('a')!.x = 85; // client-integrated
    syncProjectiles(mirror, [], seen);
    expect(mirror.pendingPdcFlak).toEqual([85, 5]);
    expect(mirror.projectiles!.size).toBe(0);
  });

  it('a ghost PDC round is left to its owner, with no puff', () => {
    const mirror = { projectiles: new Map<string, ProjectileRenderState>() } as unknown as RenderMirror;
    mirror.projectiles!.set('g', { x: 1, y: 2, vx: 0, vy: 0, ownerId: 'p1', isGhost: true, weaponId: 'pdc' });
    syncProjectiles(mirror, [], new Set());
    expect(mirror.pendingPdcFlak ?? []).toHaveLength(0);
    expect(mirror.projectiles!.has('g')).toBe(true);
  });
});
