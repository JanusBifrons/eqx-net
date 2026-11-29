import { describe, it, expect } from 'vitest';
import { SLEEP_RESAVE_MS, SectorSleep, SectorSleepDriver, isSectorSleepEnabled, type SleepableRoom } from './SectorSleep.js';

function setup(canSleep = true) {
  const log: string[] = [];
  let armed = 0, cancelled = 0;
  const state = { canSleep, gameMs: 0 };
  const woke: number[] = [];
  const resave: { ms: number; fn: () => void; live: boolean }[] = [];
  const s = new SectorSleep({
    startTicks: () => log.push('start'),
    stopTicks: () => log.push('stop'),
    armTimers: () => { armed += 2; return [{ cancel: () => { cancelled++; } }, { cancel: () => { cancelled++; } }]; },
    post: (c) => log.push(`${c.type}:${(c as { paused: boolean }).paused}`),
    canSleep: () => state.canSleep,
    persist: () => log.push('persist'),
    everyRealMs: (ms, fn) => { const r = { ms, fn, live: true }; resave.push(r); return { cancel: () => { r.live = false; } }; },
    gameNow: () => state.gameMs,
    onWake: (ms) => { woke.push(ms); },
  });
  return { s, log, state, woke, resave, timers: () => ({ armed, cancelled }) };
}

describe('SectorSleep', () => {
  it('keeps re-saving while asleep (a save older than 24 h is thrown away on boot) and stops on wake', () => {
    const { s, log, resave } = setup();
    s.start();
    s.sleep();
    expect(resave).toHaveLength(1);
    expect(resave[0]!.ms).toBe(SLEEP_RESAVE_MS);
    expect(SLEEP_RESAVE_MS).toBeLessThan(24 * 60 * 60 * 1000);
    log.length = 0;
    resave[0]!.fn();
    expect(log).toEqual(['persist']);
    s.wake();
    expect(resave[0]!.live).toBe(false);
    s.sleep();
    s.dispose();
    expect(resave[1]!.live).toBe(false);
  });

  it('sleep saves, leaves the pump, cancels the timers and pauses the world', () => {
    const { s, log, timers } = setup();
    s.start();
    log.length = 0;
    expect(s.sleep()).toBe(true);
    expect(log).toEqual(['persist', 'stop', 'SET_PAUSED:true']);
    expect(timers()).toEqual({ armed: 2, cancelled: 2 });
    expect(s.isAsleep).toBe(true);
  });

  it('wake resumes the world, re-arms the timers and rejoins the pump', () => {
    const { s, log, timers } = setup();
    s.start();
    s.sleep();
    log.length = 0;
    s.wake();
    expect(log).toEqual(['SET_PAUSED:false', 'start']);
    expect(timers().armed).toBe(4);
    expect(s.isAsleep).toBe(false);
  });

  it('wake reports the game time slept (S4 catch-up)', () => {
    const { s, state, woke } = setup();
    s.start();
    state.gameMs = 1_000;
    s.sleep();
    state.gameMs = 61_500;
    s.wake();
    s.wake();
    expect(woke).toEqual([60_500]);
  });

  it('sleep and wake are idempotent', () => {
    const { s, log } = setup();
    s.start();
    s.wake();
    s.sleep();
    log.length = 0;
    expect(s.sleep()).toBe(true);
    expect(log).toEqual([]);
  });

  it('refuses to sleep while the room needs its tick (a client connected)', () => {
    const { s, log, state } = setup(false);
    s.start();
    log.length = 0;
    expect(s.sleep()).toBe(false);
    expect(log).toEqual([]);
    state.canSleep = true;
    expect(s.sleep()).toBe(true);
  });

  it('never sleeps or wakes after dispose', () => {
    const { s, log } = setup();
    s.start();
    s.dispose();
    log.length = 0;
    expect(s.sleep()).toBe(false);
    s.wake();
    expect(log).toEqual([]);
  });
});

describe('SectorSleepDriver', () => {
  function room(canSleep = true): SleepableRoom & { asleep: boolean; canSleep: boolean } {
    return {
      asleep: false, canSleep,
      setSectorAsleep(want) {
        if (!want) this.asleep = false;
        else if (this.canSleep) this.asleep = true;
        return this.asleep;
      },
    };
  }

  it('applies attention to every room and reports only switches, with the count', () => {
    const rooms = new Map([['a', room()], ['b', room()]]);
    const awake = new Set(['a']);
    const reports: Array<[string, boolean, number]> = [];
    const d = new SectorSleepDriver(rooms, (k, asleep, n) => reports.push([k, asleep, n]));
    d.apply((k) => awake.has(k));
    expect(reports).toEqual([['b', true, 1]]);
    reports.length = 0;
    d.apply((k) => awake.has(k));
    expect(reports).toEqual([]);
    awake.add('b');
    d.apply((k) => awake.has(k));
    expect(reports).toEqual([['b', false, 0]]);
  });

  it('retries a refused sleep on later ticks', () => {
    const r = room(false);
    const d = new SectorSleepDriver(new Map([['a', r]]));
    d.apply(() => false);
    expect(d.isAsleep('a')).toBe(false);
    r.canSleep = true;
    d.apply(() => false);
    expect(d.isAsleep('a')).toBe(true);
  });
});

describe('isSectorSleepEnabled', () => {
  it('is on unless EQX_SECTOR_SLEEP is 0 or false (S8)', () => {
    expect(isSectorSleepEnabled({})).toBe(true);
    expect(isSectorSleepEnabled({ EQX_SECTOR_SLEEP: '0' })).toBe(false);
    expect(isSectorSleepEnabled({ EQX_SECTOR_SLEEP: 'false' })).toBe(false);
    expect(isSectorSleepEnabled({ EQX_SECTOR_SLEEP: '1' })).toBe(true);
    expect(isSectorSleepEnabled({ EQX_SECTOR_SLEEP: 'true' })).toBe(true);
  });
});
