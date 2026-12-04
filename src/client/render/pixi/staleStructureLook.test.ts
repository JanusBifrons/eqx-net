/**
 * Sensors S8 smoke bug: a remembered base was near-black (faint dark plates,
 * hub / solars / batteries invisible up close; almost nothing zoomed out).
 * Causes: the silhouettes sat UNDER the ship layer, so the deck plates drew
 * over them; and the stale look was a multiply tint of the dark steel art at
 * a low alpha. Locks: the ghost greys land in a readable band (clearly above
 * the sky, clearly under a live light), and the silhouettes sit over the deck
 * floor bands and under every body.
 */
import { describe, expect, it } from 'vitest';
import { Container, Graphics } from 'pixi.js';
import { STALE_STRUCTURE_ALPHA, STALE_STRUCTURE_TINT } from '../../../shared-types/sensors/sensorFog.js';
import { STRUCTURE_KINDS_LIST } from '../../../shared-types/structureKinds.js';
import {
  SPACE_BG, STALE_GHOST_ALPHA, STALE_PLATE_ALPHA, STALE_PLATE_FILL, STALE_PLATE_OUTLINE, lumaOf, overLuma, staleGrey,
} from './staleStructureLook.js';
import { DECK_FILL, DECK_OUTLINE, DECK_UNDER_Z } from './structureDeckPlates.js';
import { DECK_ZONE_Z } from './structureDeckZones.js';
import { RIG_UNDER_Z } from './structureRigs.js';
import { STRUCTURE_GHOST_Z, StructureGhostLayer } from './structureGhosts.js';
import { buildStructureGfx } from './spriteBuilders.js';

/** Multiply tint (what Pixi does) of `c` by `tint`. */
function tinted(c: number, tint: number): number {
  const ch = (s: number): number => Math.round((((c >> s) & 0xff) * ((tint >> s) & 0xff)) / 255);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

const SKY = lumaOf(SPACE_BG);
/** The ghost floor as it lands on the sky. */
const GHOST_FLOOR = overLuma(STALE_PLATE_FILL, STALE_PLATE_ALPHA, SPACE_BG);

describe('sensors S8: a remembered structure reads clearly (Fog lighter)', () => {
  it('the old look (tint × dark steel at the stale alpha) was near-black: the bug', () => {
    expect(overLuma(tinted(DECK_FILL, STALE_STRUCTURE_TINT), STALE_STRUCTURE_ALPHA, SPACE_BG) - SKY).toBeLessThan(0.05);
  });

  it('ghost floor: clearly above the sky (readable zoomed out), its rim brighter still', () => {
    expect(GHOST_FLOOR).toBeGreaterThan(SKY * 3);
    expect(GHOST_FLOOR).toBeGreaterThanOrEqual(lumaOf(DECK_FILL)); // "Fog lighter" than the live floor
    expect(GHOST_FLOOR).toBeLessThan(0.4); // still a dim floor
    expect(overLuma(STALE_PLATE_OUTLINE, STALE_PLATE_ALPHA, SPACE_BG)).toBeGreaterThan(GHOST_FLOOR);
  });

  it('ghost silhouette: every plan colour reads over the ghost floor, dimmer than a live light', () => {
    const floor = Math.round(GHOST_FLOOR * 255);
    const floorGrey = (floor << 16) | (floor << 8) | floor;
    for (const c of [DECK_OUTLINE, 0x000000, DECK_FILL, 0x3fa9f5, 0xffd34d, 0xffffff]) {
      const l = overLuma(staleGrey(c), STALE_GHOST_ALPHA, floorGrey);
      expect(l - GHOST_FLOOR).toBeGreaterThan(0.12); // a visible silhouette, never near-black
      expect(l).toBeLessThan(0.8); // a live light (alpha 0.95 on its colour) stays brighter
    }
    expect(STALE_GHOST_ALPHA).toBeGreaterThanOrEqual(0.5);
    expect(STALE_GHOST_ALPHA).toBeLessThan(1);
  });

  it('staleGrey drops hue and keeps the building\'s light / dark shapes', () => {
    const g = staleGrey(0xff0000);
    expect(Math.abs(((g >> 16) & 0xff) - ((g >> 8) & 0xff))).toBeLessThanOrEqual(12);
    expect(lumaOf(staleGrey(0xffffff))).toBeGreaterThan(lumaOf(staleGrey(0x000000)));
  });

  it('the ghost art is repainted (every fill grey), not tinted', () => {
    const live = buildStructureGfx(STRUCTURE_KINDS_LIST[0].id, 40, 1);
    const ghost = buildStructureGfx(STRUCTURE_KINDS_LIST[0].id, 40, 1, undefined, staleGrey);
    expect(ghost.tint).toBe(0xffffff);
    expect(ghost.context.instructions.length).toBe(live.context.instructions.length);
    live.destroy(); ghost.destroy();
  });

  it('the silhouettes sit over the deck floor bands and under every body', () => {
    expect(STRUCTURE_GHOST_Z).toBeGreaterThan(DECK_UNDER_Z);
    expect(STRUCTURE_GHOST_Z).toBeGreaterThan(DECK_ZONE_Z);
    expect(STRUCTURE_GHOST_Z).toBeGreaterThan(RIG_UNDER_Z);
    expect(STRUCTURE_GHOST_Z).toBeLessThan(0);
    const layer = new StructureGhostLayer();
    expect(layer.container.zIndex).toBe(STRUCTURE_GHOST_Z);
    // In a sorted ship layer, the ghost container draws after a deck plate.
    const ship = new Container({ sortableChildren: true });
    const plate = new Graphics(); plate.zIndex = DECK_UNDER_Z;
    ship.addChild(layer.container); ship.addChild(plate);
    ship.sortChildren();
    expect(ship.children.indexOf(layer.container)).toBeGreaterThan(ship.children.indexOf(plate));
    layer.destroy();
  });
});
