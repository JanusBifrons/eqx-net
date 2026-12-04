/**
 * Shots from the dark D: the in-sight span of a beam (`sightSpan.ts`, via
 * `EyeCircles.clipSegment`): first entry into any eye to the last exit, or
 * the end if it ends inside; a tangent touch or a miss is no span.
 */
import { describe, expect, it } from 'vitest';
import { EyeCircles } from './placementSight.js';
import { newSightSpan } from './sightSpan.js';

const span = newSightSpan();
function clip(eyes: Array<[number, number, number]>, x0 = -100, y0 = 0, x1 = 100, y1 = 0): number[] | null {
  const e = new EyeCircles();
  for (const [x, y, r] of eyes) e.add(x, y, r);
  return e.clipSegment(x0, y0, x1, y1, span) ? [span.fromX, span.fromY, span.toX, span.toY, span.t0, span.t1] : null;
}

describe('shots from the dark D: clip a beam to the eyes', () => {
  it('crossing one eye: from its entry to its exit', () => {
    expect(clip([[0, 0, 50]])).toEqual([-50, 0, 50, 0, 0.25, 0.75]);
  });

  it('fully inside: the whole beam', () => {
    expect(clip([[0, 0, 500]])).toEqual([-100, 0, 100, 0, 0, 1]);
  });

  it('tangent: no span', () => {
    expect(clip([[0, 50, 50]])).toBeNull();
  });

  it('two eyes: first entry to last exit (the gap between is drawn too)', () => {
    expect(clip([[60, 0, 10], [-60, 0, 10]])).toEqual([-70, 0, 70, 0, 0.15, 0.85]);
  });

  it('ends inside: from the entry to the end', () => {
    expect(clip([[100, 0, 50]])).toEqual([50, 0, 100, 0, 0.75, 1]);
  });

  it('misses: off to the side, behind the start, past the end, or no eyes', () => {
    expect(clip([[0, 500, 50]])).toBeNull();
    expect(clip([[-300, 0, 50]])).toBeNull();
    expect(clip([[300, 0, 50]])).toBeNull();
    expect(clip([])).toBeNull();
  });

  it('a zero-length beam: in sight only inside an eye', () => {
    expect(clip([[0, 0, 10]], 1, 1, 1, 1)).toEqual([1, 1, 1, 1, 0, 1]);
    expect(clip([[0, 0, 10]], 50, 0, 50, 0)).toBeNull();
  });
});
