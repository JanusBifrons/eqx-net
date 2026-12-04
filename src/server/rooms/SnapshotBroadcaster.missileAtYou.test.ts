/**
 * Inbound-missile warning (missiles plan, slice 4d) — server side of the
 * `atYou` contract. The flag is per recipient and absent (never `undefined`,
 * which msgpackr would still encode) when the missile is aimed elsewhere.
 * Client side: `src/client/combat/MissileMirror.atYou.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { SnapshotBroadcaster } from './SnapshotBroadcaster.js';

type Slot = Record<string, unknown>;
const write = (SnapshotBroadcaster as unknown as {
  writeMissileSlot(arr: Slot[], i: number, id: number, x: number, y: number, vx: number, vy: number,
    angle: number, angvel: number, ownerId: string, weaponId: string, lifePct: number, hp: number, atYou: boolean): void;
}).writeMissileSlot;

describe('SnapshotBroadcaster missile slot — atYou', () => {
  it('sets atYou only for the locked recipient and drops the key on slot reuse', () => {
    const arr: Slot[] = [];
    write(arr, 0, 1, 0, 0, 0, 0, 0, 0, 'npc', 'torpedo', 1, 100, true);
    expect(arr[0]!.atYou).toBe(true);
    write(arr, 0, 2, 0, 0, 0, 0, 0, 0, 'npc', 'torpedo', 1, 100, false);
    expect('atYou' in arr[0]!).toBe(false);
    expect(arr[0]!.id).toBe(2);
  });

  it('a fresh slot aimed elsewhere carries no atYou key', () => {
    const arr: Slot[] = [];
    write(arr, 0, 3, 0, 0, 0, 0, 0, 0, 'npc', 'torpedo', 1, 100, false);
    expect('atYou' in arr[0]!).toBe(false);
  });
});
