import { describe, it, expect } from 'vitest';
import { SpectatorViews, MAX_VIEW_HALF, MAX_VIEW_REACH } from './SpectatorViews.js';
import { SpatialGrid } from './SpatialGrid.js';

describe('SpectatorViews', () => {
  it('keeps one view per player per tick and clamps half to MAX_VIEW_HALF', () => {
    const v = new SpectatorViews();
    expect(v.accept('p', 10, 20, 1e9, 5)).toBe(true);
    expect(v.accept('p', 99, 99, 1, 5), 'second view in the same tick is dropped').toBe(false);
    const pt = v.pointOf('p', true)!;
    expect([pt.x, pt.y, pt.half]).toEqual([10, 20, MAX_VIEW_HALF]);
    expect(SpatialGrid.viewerReachFor(MAX_VIEW_HALF)).toBe(MAX_VIEW_REACH);
    expect(v.accept('p', 30, 40, 500, 6)).toBe(true);
    expect(v.pointOf('p', true)!.x).toBe(30);
  });

  it('forgets the view once the player flies again or leaves', () => {
    const v = new SpectatorViews();
    v.accept('p', 1, 2, 3, 1);
    expect(v.pointOf('p', false)).toBeNull();
    expect(v.pointOf('p', true), 'flying cleared it').toBeNull();
    v.accept('q', 1, 2, 3, 1);
    v.forget('q');
    expect(v.pointOf('q', true)).toBeNull();
  });
});
