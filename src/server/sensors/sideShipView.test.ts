/**
 * Sensors B1: which SHIPS each side is sent live (the B2.4 side view, now
 * with ships): own, side's and allied always; another side's only while
 * SEEN or FADING; a capital always (owner pick until S9, `isSensorHiddenKind`);
 * a drone that turns visible is flagged revealed for one beat; a completed
 * lock holds its target SEEN, so it keeps flowing. Counting-based.
 * Guide: docs/architecture/sensors.md "B1 ships per side".
 */
import { describe, expect, it } from 'vitest';
import { FADE_SECONDS } from '../../shared-types/sensors/spotting.js';
import { SHIP_EYE, shipWorld, type ShipWorld } from './__fixtures__/shipWorld.js';
import { hullPictureId } from './sideStructureView.js';

const HULLS = ['me', 'foe', 'third', 'hull-me', 'hull-foe'];
const DRONES = ['d-foe', 'd-cap', 'd-mine'];

/** Every ship `pid`'s side is sent, sorted. */
function sent(w: ShipWorld, pid: string): string[] {
  const v = w.s.structureViewFor(pid)!;
  const out: string[] = [];
  for (const id of HULLS) {
    const h = w.hullOf(id)!;
    if (!v.hidesHull(hullPictureId(id, h), h.playerId, h.kind)) out.push(id);
  }
  for (const id of DRONES) { const d = w.drones.get(id)!; if (!v.hides(d.entityId, id)) out.push(id); }
  return out.sort();
}

const near = (w: ShipWorld): void => { w.place('foe', SHIP_EYE / 2); w.place('d-foe', SHIP_EYE / 2, 100); };

describe('sensors B1: ships per side (server view)', () => {
  it('own, side\'s and the capital always; enemies never seen left out, before and after the first beat', () => {
    const w = shipWorld();
    const mine = ['d-cap', 'd-mine', 'hull-me', 'me'];
    expect(sent(w, 'me')).toEqual(mine);
    w.beat();
    expect(sent(w, 'me')).toEqual(mine);
    expect(sent(w, 'foe')).toEqual(['d-cap', 'd-foe', 'foe', 'hull-foe']);
    expect(sent(w, 'third')).toEqual(['d-cap', 'third']);
  });

  it('SEEN sent, FADING sent, GONE left out; a drone seen again is revealed for one beat', () => {
    const w = shipWorld();
    w.beat();
    near(w);
    w.beat();
    expect(sent(w, 'me')).toContain('foe');
    expect(sent(w, 'me')).toContain('d-foe');
    expect(w.s.structureViewFor('me')!.revealed(w.drones.get('d-foe')!.entityId)).toBe(true);
    w.beat();
    expect(w.s.structureViewFor('me')!.revealed(w.drones.get('d-foe')!.entityId)).toBe(false);
    w.place('foe', 1e9); w.place('d-foe', 1e9, 100);
    for (let k = 0; k < FADE_SECONDS - 1; k++) {
      w.beat();
      expect(sent(w, 'me'), `FADING beat ${k}`).toEqual(['d-cap', 'd-foe', 'd-mine', 'foe', 'hull-me', 'me']);
    }
    for (let k = 0; k < 3; k++) w.beat();
    expect(sent(w, 'me')).toEqual(['d-cap', 'd-mine', 'hull-me', 'me']);
    near(w);
    w.beat();
    expect(sent(w, 'me')).toContain('d-foe');
    expect(w.s.structureViewFor('me')!.revealed(w.drones.get('d-foe')!.entityId)).toBe(true);
    // The third side still has never seen them.
    expect(sent(w, 'third')).toEqual(['d-cap', 'third']);
  });

  it('allies share: an allied side\'s ships are always sent', () => {
    const allied = { areAllied: (a: string, b: string) => (a === 'me' && b === 'third') || (a === 'third' && b === 'me') };
    const w = shipWorld(true, allied);
    w.beat();
    expect(sent(w, 'me')).toEqual(['d-cap', 'd-mine', 'hull-me', 'me', 'third']);
  });

  it('a completed lock holds its target SEEN: it keeps flowing far out of sight', () => {
    const w = shipWorld();
    near(w);
    w.beat();
    w.locks.push(['me', 'p:foe']);
    w.place('foe', 1e9);
    for (let k = 0; k < FADE_SECONDS + 5; k++) w.beat();
    expect(sent(w, 'me')).toContain('foe');
    w.locks.length = 0;
    for (let k = 0; k < FADE_SECONDS + 2; k++) w.beat();
    expect(sent(w, 'me')).not.toContain('foe');
  });

  it('decides once per side per beat; a hull not listed on the beat is decided on the spot', () => {
    const w = shipWorld();
    w.beat();
    const v = w.s.structureViewFor('me')!;
    for (let k = 0; k < 50; k++) sent(w, 'me');
    expect(v.stats.rebuilds).toBe(1);
    expect(v.stats.ships).toBe(8);
    expect(v.stats.fallbacks).toBe(0);
    // A pilot who joined since the beat: an enemy is hidden, mine shown.
    expect(v.hidesHull('newcomer', 'foe', 'scout')).toBe(true);
    expect(v.hidesHull('newcomer2', 'me', 'scout')).toBe(false);
    expect(v.hidesHull('newcap', 'foe', 'battleship')).toBe(false);
    expect(v.stats.fallbacks).toBe(3);
  });

  it('shooters by any id: a drone record id, its swarm wire id, a pilot, a hull key', () => {
    const w = shipWorld();
    w.beat();
    const v = w.s.structureViewFor('me')!;
    expect(v.hidesShooter('d-foe')).toBe(true);
    expect(v.hidesShooter(`swarm-${w.drones.get('d-foe')!.entityId}`)).toBe(true);
    expect(v.hidesShooter('foe')).toBe(true);
    expect(v.hidesShooter('hull-foe')).toBe(true);
    expect(v.hidesShooter('me')).toBe(false);
    expect(v.hidesShooter('d-cap')).toBe(false);
    expect(v.hidesShooter('rock-1')).toBe(false); // not a ship: never hidden
    // Ship id lists cut once per side per round, reused.
    const src = ['me', 'foe', 'hull-me', 'hull-foe'];
    const a = v.shipIds(src, 7, 0);
    expect(a).toEqual(['me', 'hull-me']);
    expect(v.shipIds(src, 7, 0)).toBe(a);
  });

  it('switch off: no view, everything sent', () => {
    const w = shipWorld(false);
    w.beat();
    expect(w.s.structureViewFor('me')).toBeUndefined();
  });
});
