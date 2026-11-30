/**
 * Lock eligibility by swarm kind — the one predicate the server
 * (`FireControlLocks.resolveLockTarget`), the client lock line
 * (`ColyseusClient.updateLockGuide`) and missile seekers share (#15).
 */
import { describe, it, expect } from 'vitest';
import { LOCK_TRACK, isContactLockKind, isTerrainLockKind, newLock, stepLock, swarmLockEligible } from './lockState.js';
import {
  SWARM_KIND_ASTEROID, SWARM_KIND_DRONE, SWARM_KIND_SCRAP, SWARM_KIND_STRUCTURE, SWARM_KIND_WRECK,
} from '../../shared-types/swarmWireFormat.js';

describe('swarm lock eligibility', () => {
  it('NPC ships and structures are contacts; asteroids, scrap / loot pods and wreck pieces are neutral terrain', () => {
    expect([SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE].every(isContactLockKind)).toBe(true);
    expect([SWARM_KIND_ASTEROID, SWARM_KIND_SCRAP, SWARM_KIND_WRECK].every(isTerrainLockKind)).toBe(true);
    for (let k = 0; k < 8; k++) expect(isContactLockKind(k) && isTerrainLockKind(k), `kind ${k} in both tiers`).toBe(false);
    expect(isContactLockKind(5) || isTerrainLockKind(5)).toBe(false); // an unknown kind is not lockable
  });

  it('swarmLockEligible marks terrain neutral and leaves a contact\'s hostility to the caller', () => {
    const out = { terrain: true, hostile: true };
    expect(swarmLockEligible(SWARM_KIND_ASTEROID, out)).toBe(true);
    expect(out).toEqual({ terrain: true, hostile: false });
    out.hostile = true;
    expect(swarmLockEligible(SWARM_KIND_DRONE, out)).toBe(true);
    expect(out).toEqual({ terrain: false, hostile: true });
    expect(swarmLockEligible(5, out)).toBe(false);
  });

  it('a lock started as non-failsafe (hostile or terrain) skips the failsafe ring', () => {
    expect(newLock('s:1', true).stage).toBe('acquiring');
    expect(newLock('s:1', false).stage).toBe('failsafe');
  });

  it('secsLeft (ship intent S2b): time to LOCKED through failsafe and acquiring, 0 locked, Infinity unlockable or draining', () => {
    const e = newLock('s:1', false);
    expect(e.secsLeft).toBe(Infinity);
    stepLock(e, 0.5, 2, 1, 3); // half through a 1 s failsafe, then 2 s to lock
    expect(e.secsLeft).toBeCloseTo(2.5);
    stepLock(e, 0.5, 2, 1, 3); // commit
    expect(e.stage).toBe('acquiring');
    expect(e.secsLeft).toBeCloseTo(2);
    stepLock(e, 1, 2, 1, 3);
    expect(e.secsLeft).toBeCloseTo(1);
    stepLock(e, 0.1, Infinity, 1, 3); // can't lock right now
    expect(e.secsLeft).toBe(Infinity);
    stepLock(e, 1, 2, 1, 3);
    expect(e.stage).toBe('locked');
    expect(e.secsLeft).toBe(0);
    stepLock(e, 1, 2, 1, 3);
    expect(e.secsLeft).toBe(0);
    const r = newLock('s:2', true, LOCK_TRACK.held);
    stepLock(r, 1, 2, 1, 3);
    r.track = LOCK_TRACK.released;
    stepLock(r, 0.1, 2, 1, 3);
    expect(r.secsLeft).toBe(Infinity);
  });
});
