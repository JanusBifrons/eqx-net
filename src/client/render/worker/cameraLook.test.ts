import { describe, it, expect } from 'vitest';
import { lookProgress } from './cameraLook.js';
import { Camera, glideEase, type CameraTarget } from './Camera.js';

describe('lookProgress (FOCUS: out, hold, back)', () => {
  const p = (ms: number): number => lookProgress(ms, 400, 1000, glideEase);
  it('swings out over the glide', () => {
    expect(p(0)).toBe(0);
    expect(p(200)).toBeCloseTo(0.5, 5);
  });
  it('holds on the look point', () => {
    expect(p(400)).toBe(1);
    expect(p(1399)).toBe(1);
  });
  it('swings back and ends on the ship', () => {
    expect(p(1600)).toBeCloseTo(0.5, 5);
    expect(p(1799)).toBeLessThan(0.01);
    expect(p(1800)).toBe(-1);
  });
});

describe('Camera look glide (glideTo with holdMs)', () => {
  function makeCam(): Camera {
    const target: CameraTarget = { x: 0, y: 0, scale: { x: 1, y: 1, set(s: number) { this.x = s; this.y = s; } } };
    const cam = new Camera(target, { minScale: 0.15, maxScale: 3, followLerpFactor: 1 });
    cam.setScreenSize(800, 600);
    cam.moveCenter(0, 0);
    return cam;
  }
  const run = (cam: Camera, ms: number): void => { for (let t = 0; t < ms; t += 10) cam.tick(10); };

  it('leaves the followed ship for the point, holds, and returns to the moving ship', () => {
    const cam = makeCam();
    const ship = { x: 0, y: 0 };
    cam.follow(ship);
    cam.glideTo(5000, 0, 400, 0, 1000);
    run(cam, 600);
    expect(cam.center.x).toBeCloseTo(5000, 3); // holding on the look point, not the ship
    ship.x = 300; // the ship flies on during the look
    run(cam, 1300);
    expect(cam.isGliding()).toBe(false);
    expect(cam.center.x).toBeCloseTo(300, 3); // back on the ship, no jump
  });

  it('a plain glide after a look is a plain glide again', () => {
    const cam = makeCam();
    cam.glideTo(5000, 0, 100, 0, 100);
    run(cam, 400);
    const ship = { x: 50, y: 0 };
    cam.follow(ship);
    cam.glideTo(-999, 0, 100);
    run(cam, 200);
    expect(cam.center.x).toBeCloseTo(50, 3); // glides to the live follow target
  });
});
