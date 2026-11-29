import { describe, it, expect } from 'vitest';
import { PulseCatchUp, SLEEP_CATCHUP_MAX_PULSES, SLEEP_CATCHUP_PULSES_PER_TICK } from './pulseCatchUp.js';

describe('PulseCatchUp', () => {
  it('owes one pulse per whole pulse slept and carries the remainder', () => {
    const c = new PulseCatchUp();
    c.owe(2_500, 1_000);
    expect(c.pending).toBe(2);
    c.owe(700, 1_000); // 500 carried + 700 = one more pulse, 200 carried
    expect(c.pending).toBe(3);
  });

  it('pays the debt a chunk at a time', () => {
    const c = new PulseCatchUp(1_000, 30);
    c.owe(75_000, 1_000);
    expect([c.take(), c.take(), c.take(), c.take()]).toEqual([30, 30, 15, 0]);
    expect(c.pending).toBe(0);
  });

  it('caps the debt', () => {
    const c = new PulseCatchUp();
    c.owe(10 * 3_600_000, 1_000);
    expect(c.pending).toBe(SLEEP_CATCHUP_MAX_PULSES);
    expect(c.take()).toBe(SLEEP_CATCHUP_PULSES_PER_TICK);
  });

  it('ignores non-positive input and clear drops debt and carry', () => {
    const c = new PulseCatchUp();
    c.owe(0, 1_000);
    c.owe(5_000, 0);
    c.owe(-1, 1_000);
    expect(c.pending).toBe(0);
    c.owe(1_500, 1_000);
    c.clear();
    c.owe(600, 1_000);
    expect(c.pending).toBe(0);
  });
});
