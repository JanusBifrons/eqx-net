/**
 * Sensors S11a, build-mode camera: placing near your own base bounds the
 * camera to that base's deck plus a margin; placing a new Capital locks it
 * round your ship; anything else (or the switch off) leaves it free.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { PLATE_REACH, plateCentreWorldInto } from '../../core/hex/plates.js';
import {
  BUILD_BOUND_MARGIN, CAPITAL_LOCK_HALF, capitalLockOn, nearestPlateInto, plateIslandBoxInto, resetBuildCameraBounds,
  stepBuildCameraBounds, type BoundBox, type BoundPlates,
} from './buildCameraBounds.js';

/** A fake `PlateSet`: owner → plate list. */
function plateSet(owner: string, list: ReadonlyArray<[number, number]>): BoundPlates & { version: number; add(i: number, j: number): void } {
  const set = new Set(list.map(([i, j]) => `${i},${j}`));
  return {
    version: 1,
    hasPlate: (o, i, j) => o === owner && set.has(`${i},${j}`),
    forEachPlate: (o, visit) => { if (o === owner) for (const k of set) { const [i, j] = k.split(',').map(Number); visit(i!, j!); } },
    add(i: number, j: number) { set.add(`${i},${j}`); this.version++; },
  };
}

function centre(i: number, j: number): { x: number; y: number } {
  return plateCentreWorldInto(i, j, { x: 0, y: 0 });
}

function mirror(ships: Record<string, { x: number; y: number }> = {}): RenderMirror {
  return { localPlayerId: 'me', ships: new Map(Object.entries(ships)) } as unknown as RenderMirror;
}

const box = (): BoundBox => ({ x0: 0, y0: 0, x1: 0, y1: 0 });
const grow = PLATE_REACH + BUILD_BOUND_MARGIN;

beforeEach(() => resetBuildCameraBounds());

describe('plateIslandBoxInto', () => {
  it('covers the joined plates only, each out to its reach, plus the margin', () => {
    // (0,0)–(1,0) touch; (5,5) is another base.
    const plates = plateSet('me', [[0, 0], [1, 0], [5, 5]]);
    const out = box();
    expect(plateIslandBoxInto(plates, 'me', 0, 0, BUILD_BOUND_MARGIN, out)).toBe(true);
    const a = centre(0, 0), b = centre(1, 0);
    expect(out.x0).toBeCloseTo(Math.min(a.x, b.x) - grow);
    expect(out.x1).toBeCloseTo(Math.max(a.x, b.x) + grow);
    expect(out.y1).toBeCloseTo(Math.max(a.y, b.y) + grow);
    const far = centre(5, 5);
    expect(far.x > out.x1 || far.y > out.y1).toBe(true);
  });
  it('is false for a plate you do not have', () => {
    expect(plateIslandBoxInto(plateSet('me', [[0, 0]]), 'me', 3, 3, 0, box())).toBe(false);
    expect(plateIslandBoxInto(plateSet('me', [[0, 0]]), 'them', 0, 0, 0, box())).toBe(false);
  });
});

describe('nearestPlateInto', () => {
  it('finds the nearest own plate within range, else none', () => {
    const plates = plateSet('me', [[0, 0], [5, 5]]);
    const p = centre(5, 5);
    const out = { i: 0, j: 0 };
    expect(nearestPlateInto(plates, 'me', p.x + 10, p.y, 1000, out)).toBe(true);
    expect(out).toEqual({ i: 5, j: 5 });
    expect(nearestPlateInto(plates, 'me', p.x + 1e6, p.y, 1000, out)).toBe(false);
  });
});

describe('stepBuildCameraBounds', () => {
  const plates = plateSet('me', [[0, 0], [1, 0]]);
  const near = { viewX: centre(0, 0).x, viewY: centre(0, 0).y, viewHalf: 5000 };

  it('bounds the camera to the base in view while placing', () => {
    const b = stepBuildCameraBounds(true, true, 'solar', near, mirror(), plates, null);
    expect(b).not.toBeNull();
    expect(b!.x0).toBeCloseTo(Math.min(centre(0, 0).x, centre(1, 0).x) - grow);
  });

  it('is off with the sensors switch off, outside Build, or with nothing picked', () => {
    expect(stepBuildCameraBounds(false, true, 'solar', near, mirror(), plates, null)).toBeNull();
    expect(stepBuildCameraBounds(true, false, 'solar', near, mirror(), plates, null)).toBeNull();
    expect(stepBuildCameraBounds(true, true, null, near, mirror(), plates, null)).toBeNull();
  });

  it('is off with no own base in view', () => {
    const far = { viewX: 1e6, viewY: 1e6, viewHalf: 5000 };
    expect(stepBuildCameraBounds(true, true, 'solar', far, mirror(), plates, null)).toBeNull();
  });

  it('grows with the base when a plate is laid', () => {
    const p = plateSet('me', [[0, 0]]);
    const before = stepBuildCameraBounds(true, true, 'solar', near, mirror(), p, null)!.x1;
    p.add(1, 0);
    const after = stepBuildCameraBounds(true, true, 'solar', near, mirror(), p, null)!.x1;
    expect(after).toBeGreaterThan(before);
  });

  it('locks round the ship while a Capital is placed, following it', () => {
    const m = mirror({ hull1: { x: 100, y: 200 } });
    const b = stepBuildCameraBounds(true, true, 'capital', near, m, plates, 'hull1')!;
    expect(b.x0).toBeCloseTo(100 - CAPITAL_LOCK_HALF);
    expect(b.y1).toBeCloseTo(200 + CAPITAL_LOCK_HALF);
    m.ships.get('hull1')!.x = 900;
    expect(stepBuildCameraBounds(true, true, 'capital', near, m, plates, 'hull1')!.x0).toBeCloseTo(900 - CAPITAL_LOCK_HALF);
  });

  it('locks round the view when there is no ship, and ✕ (no kind) unlocks', () => {
    const b = stepBuildCameraBounds(true, true, 'capital', { viewX: 7, viewY: 9, viewHalf: 100 }, mirror(), plates, null)!;
    expect(b.x0).toBeCloseTo(7 - CAPITAL_LOCK_HALF);
    expect(stepBuildCameraBounds(true, true, null, near, mirror(), plates, null)).toBeNull();
  });
});

describe('capitalLockOn (the banner)', () => {
  it('shows only while a Capital is placed in Build in a sensors room', () => {
    expect(capitalLockOn(true, true, 'capital')).toBe(true);
    expect(capitalLockOn(false, true, 'capital')).toBe(false);
    expect(capitalLockOn(true, false, 'capital')).toBe(false);
    expect(capitalLockOn(true, true, 'solar')).toBe(false);
    expect(capitalLockOn(true, true, null)).toBe(false);
  });
});
