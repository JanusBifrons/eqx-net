/**
 * Sensors S11a: the build-mode camera bound. The clamp is a bound on the
 * existing Camera (pan + zoom-out), not a new camera.
 */
import { describe, it, expect } from 'vitest';
import { CameraBounds, boundsFitScale, clampAxis } from './cameraBounds.js';
import { Camera, type CameraTarget } from '../Camera.js';

describe('clampAxis', () => {
  it('leaves a centre that keeps the view inside alone', () => {
    expect(clampAxis(50, 10, 0, 100)).toBe(50);
  });
  it('pulls the centre in so the view edge meets the box edge', () => {
    expect(clampAxis(-500, 10, 0, 100)).toBe(10);
    expect(clampAxis(500, 10, 0, 100)).toBe(90);
  });
  it('centres a view wider than the box', () => {
    expect(clampAxis(-500, 80, 0, 100)).toBe(50);
  });
});

describe('boundsFitScale', () => {
  it('is the scale at which the box just fits (the smaller ratio)', () => {
    expect(boundsFitScale(1000, 500, 900, 400)).toBeCloseTo(0.8);
  });
  it('is 0 for an empty box or screen', () => {
    expect(boundsFitScale(0, 10, 900, 400)).toBe(0);
    expect(boundsFitScale(10, 10, 0, 400)).toBe(0);
  });
});

describe('CameraBounds', () => {
  it('raises the zoom-out floor while on, never past the zoom-in cap', () => {
    const b = new CameraBounds();
    expect(b.floor(0.01, 3)).toBe(0.01);
    expect(b.set(true, 0, 0, 1000, 1000, 900, 400)).toBe(true);
    expect(b.floor(0.01, 3)).toBeCloseTo(0.4);
    expect(b.floor(0.01, 0.2)).toBe(0.2);
    b.set(false, 0, 0, 0, 0, 900, 400);
    expect(b.floor(0.01, 3)).toBe(0.01);
  });
});

function makeCam(): { cam: Camera; target: CameraTarget } {
  const target: CameraTarget = { x: 0, y: 0, scale: { x: 1, y: 1, set(s: number) { this.x = s; this.y = s; } } };
  const cam = new Camera(target, { minScale: 0.005, maxScale: 3, followLerpFactor: 1 });
  cam.setScreenSize(1000, 500);
  cam.setZoom(1);
  return { cam, target };
}

describe('Camera.setBounds', () => {
  it('keeps the pan inside the box and frees it when cleared', () => {
    const { cam } = makeCam();
    cam.setBounds(true, -2000, -2000, 2000, 2000);
    cam.moveCenter(10_000, 10_000);
    cam.tick(16);
    const c = cam.centerInto({ x: 0, y: 0 });
    expect(c.x).toBeCloseTo(1500); // 2000 − half view (500)
    expect(c.y).toBeCloseTo(1750); // 2000 − 250
    cam.setBounds(false);
    cam.moveCenter(10_000, 10_000);
    cam.tick(16);
    expect(cam.centerInto({ x: 0, y: 0 }).x).toBeCloseTo(10_000);
  });

  it('stops the zoom-out where the whole box fits', () => {
    const { cam, target } = makeCam();
    cam.setBounds(true, -2000, -2000, 2000, 2000);
    cam.setZoom(0.01);
    expect(target.scale.x).toBeCloseTo(500 / 4000); // the box's height fits
  });

  it('eases a zoom already under the new floor back up', () => {
    const { cam, target } = makeCam();
    cam.setZoom(0.01);
    cam.setBounds(true, -2000, -2000, 2000, 2000);
    for (let i = 0; i < 120; i++) cam.tick(16);
    expect(target.scale.x).toBeCloseTo(0.125, 3);
  });
});
