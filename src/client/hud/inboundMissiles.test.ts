import { describe, it, expect } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { FOCUS_GLIDE_MS, FOCUS_HOLD_MS, compassPoint, etaText, focusInbound, summariseInbound } from './inboundMissiles.js';

type M = { x: number; y: number; vx: number; vy: number; atYou?: boolean };
function mirror(missiles: M[], me = { x: 0, y: 0, vx: 0, vy: 0 }): RenderMirror {
  const ms = new Map<number, unknown>();
  missiles.forEach((m, i) => ms.set(i + 1, { angle: 0, weaponId: 'cruise-missile', ownerId: 'e', lifePct: 1, ...m }));
  return { localPlayerId: 'p1', ships: new Map([['p1', me]]), missiles: ms } as unknown as RenderMirror;
}

describe('compassPoint (north = +y)', () => {
  it('maps the eight points', () => {
    expect(compassPoint(0, 1)).toBe('N');
    expect(compassPoint(1, 1)).toBe('NE');
    expect(compassPoint(1, 0)).toBe('E');
    expect(compassPoint(1, -1)).toBe('SE');
    expect(compassPoint(0, -1)).toBe('S');
    expect(compassPoint(-1, -1)).toBe('SW');
    expect(compassPoint(-1, 0)).toBe('W');
    expect(compassPoint(-1, 1)).toBe('NW');
  });
});

describe('etaText', () => {
  it('formats m:ss, rounding up', () => {
    expect(etaText(6.2)).toBe('0:07');
    expect(etaText(83)).toBe('1:23');
    expect(etaText(-3)).toBe('0:00');
  });
});

describe('summariseInbound', () => {
  it('is null with no missiles locked on you', () => {
    expect(summariseInbound(mirror([]))).toBeNull();
    expect(summariseInbound(mirror([{ x: 0, y: 5000, vx: 0, vy: -900, atYou: false }]))).toBeNull();
  });

  it('counts only missiles at you and reports the nearest', () => {
    const s = summariseInbound(mirror([
      { x: 9000, y: 9000, vx: -600, vy: -600, atYou: true },
      { x: 0, y: 9000, vx: 0, vy: -900, atYou: true },
      { x: 100, y: 100, vx: 0, vy: 0, atYou: false },
    ]));
    expect(s).not.toBeNull();
    expect(s!.count).toBe(2);
    expect(s!.from).toBe('N');
    expect(s!.etaS).toBeCloseTo(10, 5);
  });

  it('has no ETA while the nearest missile is not closing', () => {
    const s = summariseInbound(mirror([{ x: 5000, y: 0, vx: 0, vy: 900, atYou: true }]));
    expect(s!.from).toBe('E');
    expect(s!.etaS).toBeNull();
  });

  it('subtracts your own velocity from the closing speed', () => {
    // Missile from the west at 900 m/s; you flee east at 300 m/s → 600 closing.
    const s = summariseInbound(mirror([{ x: -6000, y: 0, vx: 900, vy: 0, atYou: true }], { x: 0, y: 0, vx: 300, vy: 0 }));
    expect(s!.from).toBe('W');
    expect(s!.etaS).toBeCloseTo(10, 5);
  });
});

describe('focusInbound (FOCUS button)', () => {
  const cam = (): { calls: number[][]; glideCameraTo: (...a: number[]) => void } => {
    const calls: number[][] = [];
    return { calls, glideCameraTo: (...a: number[]) => { calls.push(a); } };
  };

  it('does nothing with no missile locked on you', () => {
    const c = cam();
    expect(focusInbound(mirror([{ x: 0, y: 5000, vx: 0, vy: -900, atYou: false }]), c)).toBe(false);
    expect(c.calls).toHaveLength(0);
  });

  it('looks at the nearest one, led to mid-hold, and comes back', () => {
    const c = cam();
    expect(focusInbound(mirror([
      { x: 0, y: 20000, vx: 0, vy: -1000, atYou: true },
      { x: 30000, y: 0, vx: -1000, vy: 0, atYou: true },
    ]), c)).toBe(true);
    const lead = (FOCUS_GLIDE_MS + FOCUS_HOLD_MS / 2) / 1000;
    expect(c.calls).toEqual([[0, 20000 - 1000 * lead, FOCUS_GLIDE_MS, 0, FOCUS_HOLD_MS]]);
  });

  it('never leads a close missile past your ship', () => {
    const c = cam();
    focusInbound(mirror([{ x: 0, y: 800, vx: 0, vy: -1000, atYou: true }]), c);
    expect(c.calls[0]![1]).toBeCloseTo(400, 5); // half way in, not behind you
  });
});
