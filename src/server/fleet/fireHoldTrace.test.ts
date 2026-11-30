import { describe, it, expect } from 'vitest';
import { FireHoldTrace, FIRE_HOLD_STALE_TICKS, type FireHoldTraceGroups } from './fireHoldTrace.js';
import { FireHoldLedger } from '../rooms/fireHoldLedger.js';
import { FIRE_HOLD } from '../../shared-types/fireHold.js';

function setup(): { trace: FireHoldTrace; ledger: FireHoldLedger; logs: Array<Record<string, unknown>>; clock: { now: number } } {
  const ledger = new FireHoldLedger();
  const logs: Array<Record<string, unknown>> = [];
  const clock = { now: 1000 };
  const trace = new FireHoldTrace({
    fireHold: (s, g) => ledger.of(s, g),
    serverTick: () => clock.now,
    log: (tag, data) => { if (tag === 'fire_hold') logs.push(data); },
  });
  return { trace, ledger, logs, clock };
}

const locked: FireHoldTraceGroups = [{ id: 'main', l: [{ t: 's:enemy', s: 2 }] }];

describe('FireHoldTrace — logs why a ship holds fire, on change only', () => {
  it('logs the gate reason with the lock stage, then stays quiet while it holds', () => {
    const { trace, ledger, logs } = setup();
    ledger.record('bb', 'main', FIRE_HOLD.offBearing, 1000);
    trace.note('bb', locked);
    trace.note('bb', locked);
    expect(logs).toEqual([{ ship: 'bb', group: 'main', reason: 'off_bearing', lockStage: 2, target: 's:enemy', readyInTicks: undefined }]);
  });

  it('logs again when the reason changes, with the reload wait', () => {
    const { trace, ledger, logs, clock } = setup();
    ledger.record('bb', 'main', FIRE_HOLD.firing, 1000);
    trace.note('bb', locked);
    clock.now = 1010;
    ledger.record('bb', 'main', FIRE_HOLD.reloading, 1010, 1500);
    trace.note('bb', locked);
    expect(logs.map((l) => l.reason)).toEqual(['firing', 'reloading']);
    expect(logs[1]!.readyInTicks).toBe(490);
  });

  it('an old answer (or none) reads as not trying: nothing pulled the trigger', () => {
    const { trace, ledger, logs, clock } = setup();
    trace.note('bb', [{ id: 'main', l: [] }]);
    ledger.record('bb', 'main', FIRE_HOLD.firing, 1000);
    clock.now = 1000 + FIRE_HOLD_STALE_TICKS + 1;
    trace.note('bb', [{ id: 'main', l: [{ t: 's:enemy', s: 2, r: 1 }] }]); // released lock skipped
    expect(logs.map((l) => [l.reason, l.lockStage])).toEqual([['not_trying', -1]]);
  });
});
