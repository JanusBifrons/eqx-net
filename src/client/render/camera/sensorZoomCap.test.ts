/**
 * Sensors S5: the Fly-view zoom-out limit (eye circle fits the screen).
 */
import { describe, expect, it } from 'vitest';
import { shipSenses } from '@core/sensors/kindSenses';
import { FIGHTER } from '@shared-types/shipKinds/fighters';
import { BATTLESHIP } from '@shared-types/shipKinds/capitals';
import { zoomRangeForKind } from '@shared-types/shipScale/tuning';
import type { ShipKind } from '@shared-types/shipKinds/types';
import { eyeFitScale, sensorZoomFloor } from './sensorZoomCap';
import { RendererCameraDirector, type RendererCameraDeps } from '../pixi/cameraDirector';
import type { RenderMirror } from '@core/contracts/IRenderer';

/** Pixel 7 held sideways / upright, and a 1080p desktop window (CSS px). */
const SCREENS = { landscape: [915, 412], portrait: [412, 915], desktop: [1920, 1080] } as const;

function capFor(kind: ShipKind, w: number, h: number, sensors: boolean): { floor: number; ceiling: number; cap: number; eye: number } {
  const r = zoomRangeForKind(kind, 0.5, { minScale: 0, startZoom: 0 }, undefined, w, h);
  const eye = shipSenses(kind.id).eye;
  return { floor: r.minScale, ceiling: r.maxScale, cap: sensorZoomFloor(r.minScale, r.maxScale, eye, w, h, sensors), eye };
}

describe('eyeFitScale (Sensors S5)', () => {
  it('fits the eye circle to the shorter screen side, either orientation', () => {
    expect(eyeFitScale(1000, 915, 412)).toBeCloseTo(0.206, 6);
    expect(eyeFitScale(1000, 412, 915)).toBeCloseTo(0.206, 6);
    expect(eyeFitScale(0, 915, 412)).toBe(0);
    expect(eyeFitScale(1000, 0, 0)).toBe(0);
  });
});

describe('sensorZoomFloor (Sensors S5)', () => {
  it('sensors off: today\'s floor, every hull and screen', () => {
    for (const kind of [FIGHTER, BATTLESHIP]) {
      for (const [w, h] of Object.values(SCREENS)) {
        const c = capFor(kind, w, h, false);
        expect(c.cap).toBe(c.floor);
      }
    }
  });

  it('fighter: the eye circle meets the short edge; on the Pixel 7 that is today\'s floor', () => {
    for (const [w, h] of [SCREENS.landscape, SCREENS.portrait]) {
      const c = capFor(FIGHTER, w, h, true);
      expect(c.cap).toBeCloseTo(206 / c.eye, 9);
      expect(c.cap).toBeCloseTo(c.floor, 9); // the eye was defined on this phone's floor
      expect(Math.min(w, h) / 2 / c.cap).toBeCloseTo(c.eye, 6);
    }
    const d = capFor(FIGHTER, 1920, 1080, true);
    expect(d.cap).toBeCloseTo(540 / d.eye, 9); // a bigger screen stops further in
    expect(d.cap).toBeGreaterThan(d.floor);
    expect(d.cap).toBeLessThanOrEqual(d.ceiling);
  });

  it('battleship: a wide eye never zooms in past today\'s floor or the hull-fit cap', () => {
    for (const [w, h] of Object.values(SCREENS)) {
      const c = capFor(BATTLESHIP, w, h, true);
      expect(c.cap).toBeGreaterThanOrEqual(c.floor);
      expect(c.cap).toBeLessThanOrEqual(c.ceiling);
      expect(Math.min(w, h) / 2 / c.cap).toBeLessThanOrEqual(c.eye + 1e-6); // nothing past the eye shows on the short side
    }
  });

  it('never rises above the zoom-in cap, even for a tiny eye on a huge screen', () => {
    expect(sensorZoomFloor(0.15, 3, 10, 8000, 8000, true)).toBe(3);
    expect(sensorZoomFloor(0.15, 0.1, 10, 8000, 8000, true)).toBe(0.15); // a broken cap keeps the floor
    expect(sensorZoomFloor(0.15, 3, 1e9, 915, 412, true)).toBe(0.15); // an eye past the floor view keeps the floor
  });
});

describe('RendererCameraDirector Fly-view cap (Sensors S5)', () => {
  function rig(spectator = false) {
    const mins: number[] = [];
    const camera = {
      setMinScale: (v: number) => { mins.push(v); },
      setMaxScale: () => undefined,
      setScreenSize: () => undefined,
      setZoom: () => undefined,
    };
    const deps = { camera, lastMirror: null, sprites: new Map(), swarmSpriteKinds: new Map(), spectator, initialized: true, halo: {} } as unknown as RendererCameraDeps;
    const d = new RendererCameraDirector(deps);
    const m = { localPlayerId: 'me', ships: new Map([['me', { kind: FIGHTER.id, x: 0, y: 0 }]]), sensors: false } as unknown as RenderMirror;
    return { d, m, mins };
  }

  it('raises the floor when sensors turn on and drops it back when they turn off', () => {
    const { d, m, mins } = rig();
    d.setViewSize(1920, 1080);
    d.applyHullZoom(m);
    const off = mins[mins.length - 1]!;
    m.sensors = true;
    d.applyHullZoom(m);
    const on = mins[mins.length - 1]!;
    expect(on).toBeCloseTo(540 / shipSenses(FIGHTER.id).eye, 9);
    expect(on).toBeGreaterThan(off);
    const n = mins.length;
    for (let i = 0; i < 10; i++) d.applyHullZoom(m); // steady state: no re-apply
    expect(mins.length).toBe(n);
    m.sensors = false;
    d.applyHullZoom(m);
    expect(mins[mins.length - 1]).toBe(off);
  });

  it('Command view keeps its own floor with sensors on', () => {
    const { d, m, mins } = rig(true);
    d.setViewSize(1920, 1080);
    d.applyHullZoom(m);
    const off = mins[mins.length - 1]!;
    m.sensors = true;
    d.applyHullZoom(m);
    expect(mins[mins.length - 1]).toBe(off);
  });
});
