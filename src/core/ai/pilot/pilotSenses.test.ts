import { describe, expect, it } from 'vitest';
import type { AiEntity, IAiNeighbourQuery } from '../../contracts/IAiBehaviour.js';
import { makeTacticalContext } from '../tactics/manoeuvre.js';
import { PilotSenses } from './pilotSenses.js';

interface Entry { id: string; x: number; y: number; side: string; pilot: boolean }

/** A brute-force neighbour index over a fixed list (nearest first). */
function fakeGrid(entries: readonly Entry[]): IAiNeighbourQuery {
  return {
    count: entries.length,
    queryNeighbours(x, y, r, maxK, out, excludeId) {
      const hits = entries
        .map((e, i) => ({ i, d2: (e.x - x) ** 2 + (e.y - y) ** 2, id: e.id }))
        .filter((h) => h.d2 <= r * r && h.id !== excludeId)
        .sort((a, b) => a.d2 - b.d2 || a.i - b.i);
      const n = Math.min(hits.length, maxK, out.length);
      for (let k = 0; k < n; k++) out[k] = hits[k]!.i;
      return n;
    },
    idAt: (i) => entries[i]!.id,
    xAt: (i) => entries[i]!.x,
    yAt: (i) => entries[i]!.y,
    vxAt: () => 0,
    vyAt: () => 0,
    radiusAt: () => 10,
    sideAt: (i) => entries[i]!.side,
    isPilotAt: (i) => entries[i]!.pilot,
    isCapitalAt: () => false,
  };
}

const self: AiEntity = { id: 'me', x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };

describe('PilotSenses — flee/morale scans count only what the side sees', () => {
  const grid = fakeGrid([
    { id: 'seenFoe', x: 100, y: 0, side: 'players', pilot: true },
    { id: 'hiddenFoe', x: -100, y: 0, side: 'players', pilot: true },
    { id: 'hiddenFoe2', x: 0, y: 150, side: 'players', pilot: true },
    { id: 'friend', x: 0, y: -100, side: 'robots', pilot: false },
  ]);
  const sees = (observerId: string, targetId: string): boolean => observerId === 'me' && targetId === 'seenFoe';

  it('an enemy the side cannot see does not count toward flee/morale; a seen one still does', () => {
    const senses = new PilotSenses(new Int32Array(8), 'robots', false, 1000, 500);
    const c = makeTacticalContext();
    senses.countSides(self, grid, c, sees);
    senses.scanSensors(self, grid, c, sees);
    expect(c.enemies).toBe(1);
    expect(c.allies).toBe(1);
    expect(c.sensorEnemies).toBe(1);
    expect(senses.sensorAllies).toBe(1);
    // Flee runs from the seen foe only.
    expect(c.threatX).toBeCloseTo(100);
    expect(c.threatY).toBeCloseTo(0);
  });

  it('with no sight picture (sensors off) every enemy in range counts', () => {
    const senses = new PilotSenses(new Int32Array(8), 'robots', false, 1000, 500);
    const c = makeTacticalContext();
    senses.countSides(self, grid, c);
    senses.scanSensors(self, grid, c);
    expect(c.enemies).toBe(3);
    expect(c.sensorEnemies).toBe(3);
  });
});
