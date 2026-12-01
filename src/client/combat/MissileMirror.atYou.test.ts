/**
 * Inbound-missile warning (missiles plan, slice 4d) — client side of the
 * snapshot `atYou` contract: the mirror follows the flag every snapshot,
 * including a lock that moves off the local ship (key absent ⇒ false).
 * Server side: `src/server/rooms/SnapshotBroadcaster.missileAtYou.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { applyMissileSnapshot } from './MissileMirror.js';
import type { RenderMirror } from '../../core/contracts/render/RenderMirror.js';
import type { SnapshotMessage } from '../../shared-types/messages/snapshotMessages.js';

type Entry = NonNullable<SnapshotMessage['missiles']>[number];
const entry = (atYou: boolean): Entry => ({
  id: 9, x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId: 'npc', weaponId: 'heat-seeker', lifePct: 1,
  ...(atYou ? { atYou: true as const } : {}),
});

describe('MissileMirror — atYou', () => {
  it('seeds, keeps and clears the flag from each snapshot', () => {
    const mirror = { ships: new Map(), localPlayerId: null } as RenderMirror;
    applyMissileSnapshot([entry(true)], mirror, 1, 1000);
    expect(mirror.missiles!.get(9)!.atYou).toBe(true);
    applyMissileSnapshot([entry(false)], mirror, 2, 1050);
    expect(mirror.missiles!.get(9)!.atYou).toBe(false);
    applyMissileSnapshot([entry(true)], mirror, 3, 1100);
    expect(mirror.missiles!.get(9)!.atYou).toBe(true);
  });
});
