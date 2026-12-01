/**
 * Freight dock D6b: a ship on ANY Freight Terminal bay (1300 out, well past
 * the terminal's deposit circle) is "at" the terminal for install, repair
 * and cargo reach (`nearStorage`), turned or not; the hub gap between bays
 * and a point past a bay's outer edge are not.
 */
import { describe, expect, it } from 'vitest';
import { FREIGHT_TERMINAL_BAYS } from '../../core/articulation/rigCatalogue.js';
import { depositRangeOf, nearStorage, takesHoverDeposit } from './storageReach.js';

describe('Freight Terminal cargo reach (D6b)', () => {
  for (const rot of [0, 120]) {
    it(`every bay centre is in reach, terminal turned ${rot}°`, () => {
      const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
      for (const b of FREIGHT_TERMINAL_BAYS) {
        const wx = 500 + b.cx * c - b.cy * s, wy = -300 + b.cx * s + b.cy * c;
        expect(Math.hypot(wx - 500, wy + 300)).toBeGreaterThan(depositRangeOf('freight_terminal'));
        expect(nearStorage({ kind: 'freight_terminal', x: 500, y: -300, rot }, wx, wy)).toBe(true);
      }
    });
  }
  it('past a bay\'s outer edge is out of reach; the terminal takes no hover deposit', () => {
    const b = FREIGHT_TERMINAL_BAYS[0]!;
    const d = Math.hypot(b.cx, b.cy);
    const far = d + b.apronInradius / (Math.sqrt(3) / 2) + 200;
    expect(nearStorage({ kind: 'freight_terminal', x: 0, y: 0, rot: 0 }, (b.cx / d) * far, (b.cy / d) * far)).toBe(false);
    expect(takesHoverDeposit('freight_terminal')).toBe(false);
  });
});
