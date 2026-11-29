import { describe, expect, it, vi } from 'vitest';
import { pausablePatches, realTimeEvery } from './sleepTimers.js';

describe('sleepTimers', () => {
  it('pausablePatches: cancel stops patching, the next arm restores the first rate', () => {
    const room = { patchRate: 50 };
    const arm = pausablePatches(room);
    const t = arm();
    expect(room.patchRate).toBe(50);
    t.cancel();
    expect(room.patchRate).toBe(0);
    arm();
    expect(room.patchRate).toBe(50);
  });

  it('realTimeEvery fires until cancelled', () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const t = realTimeEvery(200, fn);
      vi.advanceTimersByTime(600);
      expect(fn).toHaveBeenCalledTimes(3);
      t.cancel();
      vi.advanceTimersByTime(600);
      expect(fn).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
});
