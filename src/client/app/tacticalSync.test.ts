/**
 * Tactical overlay slice 4: the renderer is told which view's Tactical switch
 * is on (Fly, Command, or none), seeded at once and re-sent only on a change.
 */
import { describe, it, expect } from 'vitest';
import { useUIStore } from '../state/store.js';
import { installTacticalSync, tacticalViewOf } from './tacticalSync.js';

const base = { pilotMode: 'pilot' as const, buildMode: false, tacticalFly: false, tacticalCommand: false };

describe('tacticalViewOf', () => {
  it('follows the current mode and that mode\'s own switch', () => {
    expect(tacticalViewOf(base)).toBeNull();
    expect(tacticalViewOf({ ...base, tacticalFly: true })).toBe('fly');
    expect(tacticalViewOf({ ...base, tacticalCommand: true })).toBeNull();
    expect(tacticalViewOf({ ...base, pilotMode: 'spectator', tacticalCommand: true })).toBe('command');
    expect(tacticalViewOf({ ...base, pilotMode: 'spectator', tacticalFly: true })).toBeNull();
    expect(tacticalViewOf({ ...base, buildMode: true, tacticalFly: true, tacticalCommand: true })).toBeNull();
  });
});

describe('installTacticalSync', () => {
  it('seeds the renderer, then re-sends only on a change', () => {
    useUIStore.setState({ pilotMode: 'pilot', buildMode: false, tacticalFly: true, tacticalCommand: false });
    const sent: Array<string | null> = [];
    const off = installTacticalSync({ setTactical: (v) => { sent.push(v); } });
    expect(sent).toEqual(['fly']);
    useUIStore.setState({ hullPct: 50 });
    expect(sent).toEqual(['fly']);
    useUIStore.setState({ pilotMode: 'spectator' });
    useUIStore.setState({ tacticalCommand: true });
    expect(sent).toEqual(['fly', null, 'command']);
    off();
    useUIStore.setState({ tacticalCommand: false });
    expect(sent).toEqual(['fly', null, 'command']);
  });
});
