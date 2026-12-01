import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { GalaxyHoverEvent } from './GalaxyMapLayer.js';

/**
 * Smoke-test report: after a mouse-wheel zoom the hover card ("Scoria Drift 2")
 * stayed open while the player panned and zoomed. A pan or zoom gesture hides
 * the card (the map moves under it); plain pointer motion picks it again.
 * Drives the REAL layer through the renderer's pointer/wheel entry points.
 */
// Text measuring needs a DOM canvas; the fit itself is not under test here.
vi.mock('./galaxyHexDraw.js', async (orig) => ({ ...(await orig<object>()), fitSectorLabel: () => {} }));

beforeAll(() => {
  // Pixi's shared Ticker wants a RAF; node has none.
  const g = globalThis as unknown as Record<string, unknown>;
  g.requestAnimationFrame ??= () => 0;
  g.cancelAnimationFrame ??= () => {};
});

async function openMap(): Promise<{ layer: import('./GalaxyMapLayer.js').GalaxyMapLayer; last: () => GalaxyHoverEvent | null; centre: { x: number; y: number } }> {
  const { GalaxyMapLayer } = await import('./GalaxyMapLayer.js');
  let last: GalaxyHoverEvent | null = null;
  const layer = new GalaxyMapLayer({ onSelect: () => {}, onHover: (ev) => { last = ev; } });
  layer.setMode('selector');
  layer.resize(863, 360);
  layer.setVisible(true);
  const t = layer.getDebugTransform();
  // The screen point of world (0,0) is a hex centre (axial 0,0) if the galaxy has one;
  // else find any point that hovers a sector.
  let centre = { x: t.x, y: t.y };
  for (let y = 20; y < 360 && layer.hitTest(centre.x, centre.y) === null; y += 20) {
    for (let x = 20; x < 863; x += 20) if (layer.hitTest(x, y) !== null) { centre = { x, y }; break; }
  }
  return { layer, last: () => last, centre };
}

describe('galaxy map hover card vs pan/zoom gestures', () => {
  it('a wheel zoom hides the hover card', async () => {
    const { layer, last, centre } = await openMap();
    layer.onPointerMove(1, centre.x, centre.y); // mouse hover (no button)
    expect(last()?.sectorKey).toBeTruthy();
    layer.onWheel(-120, centre.x, centre.y);
    expect(last()?.sectorKey ?? null).toBeNull();
    layer.destroy();
  });

  it('a drag pan hides the hover card', async () => {
    const { layer, last, centre } = await openMap();
    layer.onPointerMove(1, centre.x, centre.y);
    expect(last()?.sectorKey).toBeTruthy();
    layer.onPointerDown(1, centre.x, centre.y, 0);
    layer.onPointerMove(1, centre.x + 30, centre.y + 4);
    expect(last()?.sectorKey ?? null).toBeNull();
    layer.onPointerUp(1, centre.x + 30, centre.y + 4, 500);
    layer.destroy();
  });

  it('a two-finger pinch hides the hover card', async () => {
    const { layer, last, centre } = await openMap();
    layer.onPointerMove(1, centre.x, centre.y);
    expect(last()?.sectorKey).toBeTruthy();
    layer.onPointerDown(1, centre.x - 20, centre.y, 0);
    layer.onPointerDown(2, centre.x + 20, centre.y, 0);
    layer.onPointerMove(2, centre.x + 60, centre.y);
    expect(last()?.sectorKey ?? null).toBeNull();
    layer.destroy();
  });
});

describe('galaxy map names at the opening view', () => {
  it('Pixel 7 landscape (863×360): the opening view binds sector names', async () => {
    // Stills from the real game showed NO names: 6 hexes across 360 px is
    // exactly NAME_MIN_PX, and the float px-per-hex came out a hair under it.
    for (const mode of ['overlay', 'selector'] as const) {
      const { GalaxyMapLayer } = await import('./GalaxyMapLayer.js');
      const layer = new GalaxyMapLayer({ onSelect: () => {} });
      layer.setCurrentSector('sol-prime');
      layer.setMode(mode);
      layer.resize(863, 360);
      layer.setVisible(true);
      (layer as unknown as { tick: () => void }).tick();
      expect(layer.getDebugLabelCount()).toBeGreaterThan(5);
      layer.destroy();
    }
  });
});
