import { afterEach, describe, expect, it } from 'vitest';
import { applyFleetStatus, resetFleetStatus, setFleetStatusClock } from '../fleet/fleetStatus.js';
import { readoutFor } from './IntentReadout.js';

afterEach(() => {
  resetFleetStatus();
  setFleetStatusClock(() => 0);
});

const base = { mode: 'defend', stance: 'defensive', activity: 'attacking', targetId: null } as const;

describe('IntentReadout: readoutFor', () => {
  it('nothing when no selected ship reports (the hull you fly has no fleet row)', () => {
    expect(readoutFor(['flown'], 0)).toBeNull();
  });

  it('one ship: its Course and Guns', () => {
    applyFleetStatus([{ id: 'a', ...base, groups: [{ id: 'primary', hold: 'firing' }], groupsAtMs: 0 }]);
    const out = readoutFor(['a'], 0)!;
    expect(out.reporting).toBe(1);
    expect(out.model.lines.map((l) => l.label)).toEqual(['COURSE', 'GUNS']);
    expect(out.model.lines[1]!.text).toBe('FIRING');
  });

  it('timers count down on the stream clock', () => {
    setFleetStatusClock(() => 10_000);
    applyFleetStatus([{ id: 'a', ...base, groups: [{ id: 'primary', hold: 'reloading', readySecs: 30 }], groupsAtMs: 0 }]);
    expect(readoutFor(['a'], 0)!.model.lines[1]!.text).toBe('RELOADING 20 s');
  });

  it('several ships: summary first, then a tap steps through each and wraps', () => {
    applyFleetStatus([
      { id: 'a', ...base, groups: [{ id: 'primary', hold: 'firing' }], groupsAtMs: 0 },
      { id: 'b', ...base, groups: [{ id: 'primary', hold: 'out_of_reach' }], groupsAtMs: 0 },
    ]);
    expect(readoutFor(['a', 'b'], 0)!.model.lines[0]!.label).toBe('2 SHIPS');
    expect(readoutFor(['a', 'b'], 1)!.model.lines[1]!.text).toBe('FIRING');
    expect(readoutFor(['a', 'b'], 2)!.model.lines[1]!.text).toBe('OUT OF RANGE');
    expect(readoutFor(['a', 'b'], 3)!.model.lines[0]!.label).toBe('2 SHIPS');
  });
});
