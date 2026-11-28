/** With the Capital's ring fortress switched OFF (today), the Capital's
 *  style C art, footprint and bake key are exactly today's (structure shapes
 *  A-capital; the live art is in `structureStyleC.coreFortress.test.ts`). */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { buildStructureVisual } from './structureVisuals.js';
import { structureStyleVersion } from './structureStyles.js';
import { artFramePx, capitalFortressLive, outlinePx } from './structureStyleKit.js';

describe('Capital art with the ring fortress off', () => {
  it('is today\'s beacon, byte for byte', () => {
    expect(capitalFortressLive()).toBe(false);
    const v = buildStructureVisual('capital', { accent: 0x66ccaa, style: 'c', livery: true, seed: 3 });
    expect(v.footprint).toEqual({ w: 560, h: 560 });
    expect(artFramePx('capital', 'c')).toEqual(outlinePx('capital', 'c'));
    expect(structureStyleVersion('c', 'capital')).toBe('');
    const hash = createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
    expect(hash).toBe('06cbcd89fe447a06');
  });
});
