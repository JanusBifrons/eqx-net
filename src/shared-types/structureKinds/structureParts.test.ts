import { describe, it, expect } from 'vitest';
import { STRUCTURE_KINDS_LIST } from './catalogueOrder.js';
import { STRUCTURE_PARTS_STYLE, structureOutline, structureParts } from './outline.js';
import { SOCKET_OUTLINE_STYLE } from './structureSockets.js';

type P = { x: number; y: number };

/** Andrew's monotone chain, CCW, collinear points dropped. */
function hull(points: readonly P[]): P[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: P, a: P, b: P): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: P[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: P[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

describe('structureParts (structure shapes S0)', () => {
  it('follows the house style the sockets use', () => {
    expect(STRUCTURE_PARTS_STYLE).toBe(SOCKET_OUTLINE_STYLE);
  });

  it("every kind has one part whose outer hull equals today's outline", () => {
    for (const kind of STRUCTURE_KINDS_LIST) {
      const parts = structureParts(kind.id);
      const outline = structureOutline(kind.id, STRUCTURE_PARTS_STYLE);
      expect(parts.length, kind.id).toBe(1);
      expect(parts[0], kind.id).toEqual(outline);
      expect(hull(parts.flat()), kind.id).toEqual(hull(outline));
    }
  });

  it('is precomputed: the same frozen array on every call', () => {
    const a = structureParts('solar');
    expect(structureParts('solar')).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a[0])).toBe(true);
  });

  it("an unknown kind gets the Capital's parts", () => {
    expect(structureParts('nope')).toBe(structureParts('capital'));
    expect(structureParts(null)).toBe(structureParts('capital'));
  });
});
