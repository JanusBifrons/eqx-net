import { describe, expect, it } from 'vitest';
import type { FleetStatusRow } from './fleetStatus.js';
import { courseLine, formatDist, groupIntentModel, groupPips, gunsLine, type IntentShipInput } from './intentReadout.js';

function ship(row: Partial<FleetStatusRow>, extra: Partial<IntentShipInput> = {}): IntentShipInput {
  return {
    row: { mode: 'defend', stance: 'defensive', activity: 'attacking', targetId: 'swarm-1', ...row },
    targetName: 'Fighter',
    elapsedSecs: 0,
    groupName: (id) => ({ rail: 'Railgun', sec: 'Secondary', aa: 'AA' }[id] ?? id),
    ...extra,
  };
}

describe('intent readout: the Guns row', () => {
  it('says firing, with the target, when any group fires', () => {
    expect(gunsLine(ship({ groups: [{ id: 'rail', hold: 'reloading', readySecs: 30 }, { id: 'sec', hold: 'firing' }] })))
      .toEqual({ label: 'GUNS', text: 'FIRING · Fighter', tone: 'fire' });
  });

  it('counts a reload down locally on game time', () => {
    const s = ship({ groups: [{ id: 'rail', hold: 'reloading', readySecs: 31 }] }, { elapsedSecs: 10.2 });
    expect(gunsLine(s).text).toBe('RELOADING 21 s · Fighter');
  });

  it('names the hold nearest to firing (the server codes, never re-derived)', () => {
    const s = ship({ groups: [{ id: 'rail', hold: 'out_of_reach' }, { id: 'sec', hold: 'friendly_in_line' }] });
    expect(gunsLine(s)).toEqual({ label: 'GUNS', text: 'HOLDING · friendly in the line', tone: 'warn' });
    expect(gunsLine(ship({ groups: [{ id: 'rail', hold: 'off_bearing' }] })).text).toBe('TURNING GUNS · Fighter');
  });

  it('shows a building lock with its time left', () => {
    expect(gunsLine(ship({ groups: [{ id: 'rail', hold: 'no_lock', lockSecs: 2.4 }] })).text).toBe('LOCKING 3 s · Fighter');
    expect(gunsLine(ship({ groups: [{ id: 'rail', lockSecs: 1.5 }] }, { elapsedSecs: 1 })).text).toBe('LOCKING 1 s · Fighter');
  });

  it('Hold fire wins over everything', () => {
    expect(gunsLine(ship({ stance: 'holdFire', groups: [{ id: 'rail', hold: 'firing' }] })).text).toBe('HOLD FIRE · Fighter');
  });

  it('says the target is gone when it died and nothing else is in reach', () => {
    const s = ship({ targetId: null, targetLost: { x: 1, y: 2, ageSecs: 0.4 } }, { targetName: undefined });
    expect(gunsLine(s)).toEqual({ label: 'GUNS', text: 'TARGET GONE · none in reach', tone: 'warn' });
  });

  it('rests with no target and nothing locked', () => {
    expect(gunsLine(ship({ targetId: null, activity: 'guarding' }, { targetName: undefined })).text).toBe('RESTING · no target');
  });

  it('not pulling the trigger: says what the locks say, never a vague "waiting"', () => {
    expect(gunsLine(ship({ groups: [{ id: 'rail' }], locks: [{ targetId: 'swarm-1', locked: true }] })).text).toBe('LOCKED · Fighter');
    expect(gunsLine(ship({ groups: [{ id: 'rail' }] })).text).toBe('NO LOCK · Fighter');
  });
});

describe('intent readout: the Course row', () => {
  it('a move order reads moving with the distance left', () => {
    expect(courseLine(ship({ orderKind: 'move', orderX: 0, orderY: 0, activity: 'moving' }, { courseDist: 9400 })))
      .toEqual({ label: 'COURSE', text: 'MOVING · 9.4 km', tone: 'course' });
  });

  it('a Target with no Course closes to range', () => {
    expect(courseLine(ship({ activity: 'chasing' })).text).toBe('CLOSING TO RANGE');
    expect(courseLine(ship({ activity: 'idle' })).text).toBe('NONE');
  });

  it('formats distances in m and km', () => {
    expect(formatDist(640)).toBe('640 m');
    expect(formatDist(44_120)).toBe('44.1 km');
    expect(formatDist(140_000)).toBe('140 km');
  });
});

describe('intent readout: pips and groups', () => {
  it('one pip per group, coloured by its own state, with its timer', () => {
    const s = ship({ groups: [{ id: 'rail', hold: 'reloading', readySecs: 31 }, { id: 'sec', hold: 'firing' }, { id: 'aa' }] });
    expect(groupPips(s)).toEqual([
      { label: 'RAILGUN', tone: 'warn', secs: 31 },
      { label: 'SECONDARY', tone: 'fire' },
      { label: 'AA', tone: 'mute' },
    ]);
  });

  it('no pips for a single-group ship', () => {
    expect(groupPips(ship({ groups: [{ id: 'rail', hold: 'firing' }] }))).toEqual([]);
  });

  it('several ships sum up: firing, reloading with the longest timer, moving', () => {
    const m = groupIntentModel([
      ship({ groups: [{ id: 'rail', hold: 'firing' }] }),
      ship({ groups: [{ id: 'rail', hold: 'firing' }], orderKind: 'move' }),
      ship({ groups: [{ id: 'rail', hold: 'reloading', readySecs: 12 }] }),
    ]);
    expect(m.lines[0]).toEqual({ label: '3 SHIPS', text: '2 FIRING · 1 RELOADING 12 s  ▸', tone: 'fire' });
    expect(m.lines[1]).toEqual({ label: 'COURSE', text: '1 MOVING', tone: 'course' });
  });
});
