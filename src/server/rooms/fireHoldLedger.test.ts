import { describe, expect, it } from 'vitest';
import { FIRE_HOLD } from '../../shared-types/fireHold.js';
import { FIRE_HOLD_PRUNE_TICKS, FireHoldLedger } from './fireHoldLedger.js';

describe('FireHoldLedger', () => {
  it('records in place and forgets a shooter', () => {
    const l = new FireHoldLedger();
    l.record('a', 'rail', FIRE_HOLD.reloading, 10, 40);
    const e = l.of('a', 'rail')!;
    l.record('a', 'rail', FIRE_HOLD.firing, 11);
    expect(l.of('a', 'rail')).toBe(e);
    expect(e).toEqual({ code: FIRE_HOLD.firing, tick: 11, readyTick: 0 });
    l.forget('a');
    expect(l.of('a', 'rail')).toBeUndefined();
  });

  // A shooter that dies or leaves never records again, so nothing else drops
  // it: the ledger prunes shooters silent for FIRE_HOLD_PRUNE_TICKS, checked
  // once per that period from record() (no timer, no per-record scan).
  it('drops shooters silent for FIRE_HOLD_PRUNE_TICKS, keeps live ones', () => {
    const l = new FireHoldLedger();
    l.record('gone', 'rail', FIRE_HOLD.firing, 0);
    l.record('live', 'rail', FIRE_HOLD.firing, 0);
    l.record('live', 'sec', FIRE_HOLD.firing, FIRE_HOLD_PRUNE_TICKS);
    expect(l.shooterCount).toBe(2);
    l.record('live', 'rail', FIRE_HOLD.firing, FIRE_HOLD_PRUNE_TICKS + 1);
    expect(l.of('gone', 'rail')).toBeUndefined();
    expect(l.of('live', 'sec')).toBeDefined();
    expect(l.shooterCount).toBe(1);
  });
});
