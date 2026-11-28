/**
 * Tactical overlay slice 4: which ship the overlay (range rings + facing
 * lines) is drawn round. Fly + Tactical on: your own ship. Command + Tactical
 * on: the command focus, whoever's ship it is (own, fleet, another player's,
 * an enemy NPC hull). Off, or a focus that is not a ship: nothing.
 */
import { describe, it, expect } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { TacticalSubject } from './tacticalSubject.js';

function mirror(): RenderMirror {
  return {
    localPlayerId: 'me',
    ships: new Map([
      ['me', { x: 0, y: 0, angle: 0, kind: 'gunship' }],
      ['hull-5', { x: 10, y: 0, angle: 0, kind: 'gunship' }],
      ['them', { x: 20, y: 0, angle: 0, kind: 'interceptor' }],
    ]),
    swarm: new Map([
      [9, { x: 30, y: 0, angle: 0, kind: 1, shipKind: 'gunship' }],
      [7, { x: 40, y: 0, angle: 0, kind: 2, shipKind: 'turret' }],
      [3, { x: 50, y: 0, angle: 0, kind: 0 }],
    ]),
  } as unknown as RenderMirror;
}

describe('TacticalSubject.resolve', () => {
  it('Fly with Tactical on: the own ship', () => {
    const s = new TacticalSubject();
    s.view = 'fly';
    expect(s.resolve(mirror(), 'hull-5')).toBe('me');
    expect(s.swarmId).toBe(-1);
  });

  it('Command with Tactical on: the focus, own fleet hull or another player', () => {
    const s = new TacticalSubject();
    s.view = 'command';
    expect(s.resolve(mirror(), 'hull-5')).toBe('hull-5');
    expect(s.resolve(mirror(), 'them')).toBe('them');
    expect(s.resolve(mirror(), 'me')).toBe('me');
  });

  it('Command with Tactical on: an enemy NPC hull (swarm ship) by its sprite key', () => {
    const s = new TacticalSubject();
    s.view = 'command';
    expect(s.resolve(mirror(), 'swarm-9')).toBe('swarm-9');
    expect(s.swarmId).toBe(9);
  });

  it('a focus that is not a ship (structure, rock, gone) or no focus: none', () => {
    const s = new TacticalSubject();
    s.view = 'command';
    expect(s.resolve(mirror(), 'swarm-7')).toBeNull();
    expect(s.resolve(mirror(), 'swarm-3')).toBeNull();
    expect(s.resolve(mirror(), 'swarm-99')).toBeNull();
    expect(s.resolve(mirror(), 'nobody')).toBeNull();
    expect(s.resolve(mirror(), null)).toBeNull();
    expect(s.swarmId).toBe(-1);
  });

  it('Tactical off: none, whatever the focus', () => {
    const s = new TacticalSubject();
    expect(s.resolve(mirror(), 'hull-5')).toBeNull();
    s.view = 'command';
    s.resolve(mirror(), 'swarm-9');
    s.view = null;
    expect(s.resolve(mirror(), 'swarm-9')).toBeNull();
    expect(s.key).toBeNull();
  });
});
