import { describe, it, expect } from 'vitest';
import {
  createTickPump, nextSleepEstimate, tickPumpDecision,
  type TickPumpHost, type TickPumpSource,
} from './tickPump.js';

/** A fake host: a manual clock and a queue of pending callbacks. */
function fakeHost(sleepLengthMs: number) {
  let t = 0;
  const queue: { kind: 'sleep' | 'turn'; cb: () => void }[] = [];
  const host: TickPumpHost = {
    now: () => t,
    sleep: (cb) => { queue.push({ kind: 'sleep', cb }); },
    yieldTurn: (cb) => { queue.push({ kind: 'turn', cb }); },
  };
  /** Run queued callbacks until `untilMs` of fake time; a turn costs 0.1 ms. */
  const runUntil = (untilMs: number): void => {
    while (t < untilMs) {
      const next = queue.shift();
      if (!next) return;
      t += next.kind === 'sleep' ? sleepLengthMs : 0.1;
      next.cb();
    }
  };
  return { host, runUntil, pending: () => queue.length, setTime: (v: number) => { t = v; } };
}

/** A 60 Hz schedule that records the time each tick ran. */
function sixtyHz(periodMs = 1000 / 60): TickPumpSource & { ran: number[] } {
  let next = 0;
  const ran: number[] = [];
  return {
    ran,
    pump(now) {
      if (now >= next) { ran.push(now); next += periodMs; }
      return next;
    },
  };
}

describe('tickPumpDecision', () => {
  it('runs at once when a tick is already due', () => {
    expect(tickPumpDecision(0, 15.5, 1)).toBe('now');
    expect(tickPumpDecision(-3, 1, 1)).toBe('now');
  });
  it('sleeps only when the measured sleep lands by the due time plus tolerance', () => {
    expect(tickPumpDecision(16, 15.5, 1)).toBe('sleep');
    expect(tickPumpDecision(10, 15.5, 1)).toBe('spin'); // Windows: a sleep would be 5.5 ms late
    expect(tickPumpDecision(10, 1.1, 1)).toBe('sleep'); // Linux: lands in time
  });
  it('infinite tolerance always sleeps when nothing is due (the physics worker)', () => {
    expect(tickPumpDecision(0.2, 15.5, Number.POSITIVE_INFINITY)).toBe('sleep');
  });
  it('an unmeasured (NaN) sleep never sleeps for a finite tolerance', () => {
    expect(tickPumpDecision(16, Number.NaN, 1)).toBe('spin');
  });
});

describe('nextSleepEstimate', () => {
  it('takes the first sample and any longer sample at once', () => {
    expect(nextSleepEstimate(Number.NaN, 15.5)).toBe(15.5);
    expect(nextSleepEstimate(1, 15.5)).toBe(15.5);
  });
  it('falls slowly toward a shorter sample', () => {
    const e = nextSleepEstimate(15.5, 1);
    expect(e).toBeLessThan(15.5);
    expect(e).toBeGreaterThan(14);
  });
});

describe('createTickPump', () => {
  it('calibrates with one sleep before the first pass', () => {
    const f = fakeHost(15.5);
    const pump = createTickPump(f.host, { lateToleranceMs: 1 });
    const src = sixtyHz();
    pump.add(src);
    pump.start();
    expect(src.ran).toHaveLength(0);
    f.runUntil(15.5);
    expect(pump.sleepEstimateMs()).toBe(15.5);
    expect(src.ran).toHaveLength(1);
  });

  it('on a coarse (Windows-like) timer, ticks stay on time by spinning', () => {
    const f = fakeHost(15.5);
    const pump = createTickPump(f.host, { lateToleranceMs: 1 });
    const src = sixtyHz();
    pump.add(src);
    pump.start();
    f.runUntil(1000);
    // ~60 ticks in a second, none more than a turn late.
    expect(src.ran.length).toBeGreaterThanOrEqual(59);
    for (let i = 0; i < src.ran.length; i++) {
      const due = i * (1000 / 60);
      expect((src.ran[i] ?? 0) - due).toBeLessThan(15.5 + 0.2); // first tick waits out calibration
      if (i > 0) expect((src.ran[i] ?? 0) - due).toBeLessThanOrEqual(1 + 0.2);
    }
  });

  it('on a fine (Linux-like) timer, the loop mostly sleeps instead of spinning', () => {
    const f = fakeHost(1.05);
    const pump = createTickPump(f.host, { lateToleranceMs: 1 });
    const src = sixtyHz();
    pump.add(src);
    pump.start();
    f.runUntil(1000);
    expect(src.ran.length).toBeGreaterThanOrEqual(59);
    expect(pump.counts.sleeps).toBeGreaterThan(pump.counts.spins * 5);
  });

  it('drives many sources from one loop, each on its own schedule', () => {
    const f = fakeHost(1.05);
    const pump = createTickPump(f.host, { lateToleranceMs: 1 });
    const a = sixtyHz();
    const b = sixtyHz(1000 / 30); // a sector at half speed
    pump.add(a);
    pump.add(b);
    pump.add(a); // adding twice is a no-op
    pump.start();
    f.runUntil(1000);
    expect(a.ran.length).toBeGreaterThanOrEqual(59);
    expect(b.ran.length).toBeGreaterThanOrEqual(29);
    expect(b.ran.length).toBeLessThanOrEqual(31);
  });

  it('a removed source stops ticking; stop ends the loop; start after stop never doubles it', () => {
    const f = fakeHost(1.05);
    const pump = createTickPump(f.host, { lateToleranceMs: 1 });
    const src = sixtyHz();
    pump.add(src);
    pump.start();
    f.runUntil(100);
    pump.remove(src);
    expect(pump.size()).toBe(0);
    const n = src.ran.length;
    f.runUntil(200);
    expect(src.ran.length).toBe(n);
    pump.stop();
    pump.start(); // a callback is still queued: no second loop
    expect(f.pending()).toBe(1);
    pump.stop();
    f.runUntil(300);
    expect(f.pending()).toBe(0);
  });
});
