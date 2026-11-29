/**
 * Hunt focus fire (owner 2026-11-29: hunting wingmen "gang up, one at a
 * time"). Owned ships on Hunt join the target their allies already hold, kill
 * it, then move on together; every other pilot keeps spreading targets
 * (`HostileDroneBehaviour.spreadTargets.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { HostileDroneBehaviour } from './HostileDroneBehaviour.js';
import { TargetClaimBoard } from './tactics/targetClaims.js';
import { pickTarget } from './WeaponMountController.js';
import type { AiEntity, AiSwarmView, AiWorldView } from '../contracts/IAiBehaviour.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { PLAYERS_SIDE } from '../../shared-types/allegiances.js';

const FIGHTER = getShipKind('fighter');
const foe = (id: string, x: number, y: number): AiSwarmView => ({ id, x, y, vx: 0, vy: 0, allegiance: 'drones' });
const self = (id: string, x: number): AiEntity => ({ id, x, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 });

function wing(n: number, foes: string[], hunt: boolean): HostileDroneBehaviour[] {
  const out: HostileDroneBehaviour[] = [];
  for (let i = 0; i < n; i++) {
    const b = new HostileDroneBehaviour(FIGHTER, { side: PLAYERS_SIDE, ownerId: 'p1' });
    for (const f of foes) b.markHostile(f, 0);
    if (hunt) b.setHunt(true);
    out.push(b);
  }
  return out;
}

/** Tick every brain once, in order (as `AiController.tick` does). Each
 *  wingman starts nearest a different foe, so a spread pick fans out. */
function tickAll(brains: HostileDroneBehaviour[], swarms: AiSwarmView[], tick: number, claims: TargetClaimBoard): (string | null)[] {
  const v: AiWorldView = { players: [], swarms, tick, dtSec: 1 / 60, claims };
  return brains.map((b, i) => {
    b.tick(self(`w${i}`, (i - 1) * 200), v);
    return b.getTargetId();
  });
}

describe('HostileDroneBehaviour — hunt focus fire', () => {
  const three = [foe('a', -200, 400), foe('b', 0, 400), foe('c', 200, 400)];

  it('three hunting wingmen vs three cubes ⇒ all on one target', () => {
    const ids = tickAll(wing(3, ['a', 'b', 'c'], true), three, 10, new TargetClaimBoard());
    expect(ids[0]).not.toBeNull();
    expect(new Set(ids).size).toBe(1);
  });

  it('control: the same owned wingmen NOT on Hunt spread out (one each)', () => {
    const ids = tickAll(wing(3, ['a', 'b', 'c'], false), three, 10, new TargetClaimBoard());
    expect(new Set(ids).size).toBe(3);
  });

  it('when the target dies they move on to the next one together', () => {
    const brains = wing(3, ['a', 'b', 'c'], true);
    const claims = new TargetClaimBoard();
    const first = tickAll(brains, three, 10, claims)[0]!;
    claims.forgetTarget(first);
    const after = tickAll(brains, three.filter((f) => f.id !== first), 11, claims);
    expect(after[0]).not.toBeNull();
    expect(after[0]).not.toBe(first);
    expect(new Set(after).size).toBe(1);
  });

  it('Hunt off again ⇒ back to spreading', () => {
    const brains = wing(3, ['a', 'b', 'c'], true);
    const claims = new TargetClaimBoard();
    tickAll(brains, three, 10, claims);
    for (const b of brains) b.setHunt(false);
    // Past the dwell, so the held picks may change.
    let ids: (string | null)[] = [];
    for (let t = 11; t < 120; t++) ids = tickAll(brains, three, t, claims);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('pickTarget — focusWeight', () => {
  const t = (id: string, y: number, claims: number) => ({ id, x: 0, y, vx: 0, vy: 0, hostile: true, claims });
  it('a held target beats a free one up to √(1+w) nearer; absent ⇒ unchanged', () => {
    const c = [t('free', 100, 0), t('held', 250, 1)];
    expect(pickTarget(0, 0, c, null, () => true, { focusWeight: 8 })?.id).toBe('held');
    expect(pickTarget(0, 0, c, null, () => true)?.id).toBe('free');
    expect(pickTarget(0, 0, [t('free', 100, 0), t('held', 350, 1)], null, () => true, { focusWeight: 8 })?.id).toBe('free');
  });
});
