import { describe, expect, it } from 'vitest';
import {
  ALIEN_GATE_INTERVAL_MS, PAD_SPECS, TELEPORTER_KINDS, alienGateOffsetMs, isPadChamberKind, isPolyPadKind, nextAlienGateJumpMs, onPad, padDoorwayHalf,
  padHalfExtent, padIrisSpanCount, padReach, pairReachOk, pairReachRefusal, padPostCenters, padPostHalf, padPostNormals, padPushDir,
} from './teleport.js';
import { SHIP_KINDS_LIST } from './shipKinds/catalogueOrder.js';
import { tuningFor } from './shipScale/lookup.js';
import { sizeClassOf } from './shipScale/tuning.js';

describe('pad geometry (v4 T2)', () => {
  it('posts sit inside the footprint, in perimeter order', () => {
    for (const k of TELEPORTER_KINDS) {
      const pts = padPostCenters(k);
      expect(pts).toHaveLength(PAD_SPECS[k].posts);
      const h = padHalfExtent(k);
      for (const [x, y] of pts) {
        if (PAD_SPECS[k].floor === 'hex') { // inside the hull hex's corner circle
          expect(Math.hypot(x, y) + PAD_SPECS[k].post / 2).toBeLessThanOrEqual((2 * h) / Math.sqrt(3));
          continue;
        }
        expect(Math.abs(x) + PAD_SPECS[k].post / 2).toBeLessThanOrEqual(h);
        expect(Math.abs(y) + PAD_SPECS[k].post / 2).toBeLessThanOrEqual(h);
      }
      // Each post's neighbour shares a side of the square (perimeter order);
      // the hex and plate chambers' towers are checked in teleportPadFloor.test.
      if (isPolyPadKind(k)) continue;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[(i + 1) % pts.length]!;
        expect(ax === bx || ay === by, `${k} posts ${i}→${i + 1}`).toBe(true);
      }
    }
  });

  it('only the Ancients\' gate has an iris (a chamber seals with its doors)', () => {
    for (const k of TELEPORTER_KINDS) expect(padIrisSpanCount(k) > 0, k).toBe(k === 'alien_gate');
  });

  it('a ship on the open pad is on it; one by a post is not', () => {
    expect(onPad('teleporter', 0, 0, 100, -200)).toBe(true);
    expect(onPad('teleporter', 0, 0, 0, PAD_SPECS.teleporter.padRadius + 1)).toBe(false);
  });
});

describe('padPushDir (the closing iris)', () => {
  const out = { x: 0, y: 0 };
  const half = 320;
  it('pushes a straddler on the pad side inward and one outside outward', () => {
    expect(padPushDir(0, 0, half, 300, 10, 30, out)).toBe(true);
    expect(out).toEqual({ x: -1, y: 0 });
    expect(padPushDir(0, 0, half, 340, 10, 30, out)).toBe(true);
    expect(out).toEqual({ x: 1, y: 0 });
    expect(padPushDir(0, 0, half, 10, -310, 30, out)).toBe(true);
    expect(out).toEqual({ x: 0, y: 1 });
  });

  it('leaves ships well inside or well outside alone', () => {
    expect(padPushDir(0, 0, half, 0, 0, 30, out)).toBe(false);
    expect(padPushDir(0, 0, half, 1000, 0, 30, out)).toBe(false);
  });

  it('a bigger hull straddles over a wider band', () => {
    expect(padPushDir(0, 0, half, 150, 0, 30, out)).toBe(false);
    expect(padPushDir(0, 0, half, 150, 0, 213, out)).toBe(true);
  });
});

describe('alien gate timetable (v4 A)', () => {
  it('both ends of a pair agree on the offset; different pairs differ', () => {
    expect(alienGateOffsetMs('sol-prime', 'vega-reach')).toBe(alienGateOffsetMs('vega-reach', 'sol-prime'));
    expect(alienGateOffsetMs('sol-prime', 'vega-reach')).not.toBe(alienGateOffsetMs('sol-prime', 'cygnus-arm'));
    expect(alienGateOffsetMs('a', 'b')).toBeLessThan(ALIEN_GATE_INTERVAL_MS);
  });

  it('the next jump is strictly after now, within one interval, on the offset', () => {
    const off = 12_345;
    for (const now of [0, 12_345, 12_346, 59_999, 1_000_000, 1_793_656_000_000]) {
      const next = nextAlienGateJumpMs(now, off);
      expect(next).toBeGreaterThan(now);
      expect(next - now).toBeLessThanOrEqual(ALIEN_GATE_INTERVAL_MS);
      expect(((next - off) % ALIEN_GATE_INTERVAL_MS + ALIEN_GATE_INTERVAL_MS) % ALIEN_GATE_INTERVAL_MS).toBe(0);
    }
  });

  it('a test speed-up shortens the interval', () => {
    expect(nextAlienGateJumpMs(0, 0, 600)).toBe(600);
    expect(nextAlienGateJumpMs(600, 0, 600)).toBe(1200);
  });
});

describe('teleporter chamber (redesign T1)', () => {
  const CHAMBERS = ['teleporter', 'teleporter_large', 'pocket_pad'] as const;
  const out = { x: 0, y: 0 };

  it('the three built/transit pads are chambers; the Ancients\' gate is not', () => {
    for (const k of CHAMBERS) expect(isPadChamberKind(k)).toBe(true);
    expect(isPadChamberKind('alien_gate')).toBe(false);
    expect(TELEPORTER_KINDS.filter(isPadChamberKind)).toEqual(['teleporter', 'teleporter_large', 'pocket_pad']);
  });

  it('footprints: the hex chambers are 1038 across the flats (S7), the plate chamber 3638 door to door (P10)', () => {
    expect(2 * padHalfExtent('teleporter')).toBe(1038);
    expect(2 * padHalfExtent('pocket_pad')).toBe(1038);
    expect(2 * padHalfExtent('teleporter_large')).toBe(3638);
  });

  it('doorway: wider than every non-capital hull with its shield; no capital fits a doorway', () => {
    expect(2 * padDoorwayHalf('teleporter')).toBe(320);
    expect(2 * padDoorwayHalf('teleporter_large')).toBe(430);
    const widest = Math.min(...CHAMBERS.map((k) => 2 * padDoorwayHalf(k)));
    for (const k of SHIP_KINDS_LIST) {
      if (k.engineeringOnly) continue;
      const across = 2 * (k.radius + tuningFor(k.id).shieldPad);
      if (sizeClassOf(k) === 'capital') {
        expect(across, `${k.id} would fit the large doorway`).toBeGreaterThan(2 * padDoorwayHalf('teleporter_large'));
      } else {
        expect(across, `${k.id} through the doorway`).toBeLessThan(widest);
      }
    }
  });

  it('every tower stands clear of both doorways (never on a ±y end between the corners)', () => {
    for (const k of CHAMBERS) {
      const h = padHalfExtent(k) - PAD_SPECS[k].post / 2;
      const door = padDoorwayHalf(k);
      const pts = padPostCenters(k);
      expect(pts).toHaveLength(PAD_SPECS[k].posts);
      for (const [x, y] of pts) {
        if (Math.abs(y) === h) expect(Math.abs(x), `${k} tower on a doorway end`).toBe(h); // corners only
        expect(Math.abs(x) - PAD_SPECS[k].post / 2, `${k} tower in a doorway`).toBeGreaterThanOrEqual(door);
      }
    }
  });

  it('large teleporter (P10): 8 towers on the side petal tips, none on a doorway petal', () => {
    expect(padPostCenters('teleporter_large')).toEqual([
      [1607, 650], [1367, 1067], [-1367, 1067], [-1607, 650], [-1607, -650], [-1367, -1067], [1367, -1067], [1607, -650],
    ]);
    expect(padPostHalf('teleporter_large')).toBe(66.5);
    for (const [nx, ny] of padPostNormals('teleporter_large')) expect(Math.hypot(nx, ny)).toBeCloseTo(1);
    // S7: the small pads are the one-hex chamber, six corner towers facing out.
    expect(padPostCenters('teleporter')).toEqual([[542, 0], [271, 469], [-271, 469], [-542, 0], [-271, -469], [271, -469]]);
    for (const [i, [nx, ny]] of padPostNormals('teleporter').entries()) {
      const [x, y] = padPostCenters('teleporter')[i]!;
      expect(Math.hypot(nx, ny)).toBeCloseTo(1);
      expect(nx * y - ny * x).toBeCloseTo(0);
    }
  });

  it('Ancients\' gate: no posts (redesign A3; its inner ring seals it)', () => {
    expect(PAD_SPECS.alien_gate.posts).toBe(0);
    expect(padPostCenters('alien_gate')).toEqual([]);
    expect(padPostNormals('alien_gate')).toEqual([]);
  });

  it('onPad turns with the chamber (0, 90, 180 degrees); the Ancients\' gate ignores the angle', () => {
    for (const a of [0, Math.PI / 2, Math.PI]) {
      expect(onPad('teleporter', 100, 50, 100, 50 + 300, a)).toBe(true);
      expect(onPad('teleporter', 100, 50, 100 + 520, 50, a)).toBe(false); // past the hex corner (507)
    }
    // The hex floor (S7): toward a corner along +x at 0°; a 30° turn puts a flat side there.
    expect(onPad('teleporter', 0, 0, 480, 0, 0)).toBe(true);
    expect(onPad('teleporter', 0, 0, 480, 0, Math.PI / 6)).toBe(false);
    // The plate chamber (P10): a side petal 30° off +x is floor, the notch on
    // +x is not; a 30° turn swaps them.
    const [px, py] = [1450 * Math.cos(Math.PI / 6), 1450 * Math.sin(Math.PI / 6)];
    expect(onPad('teleporter_large', 0, 0, px, py, 0)).toBe(true);
    expect(onPad('teleporter_large', 0, 0, 1450, 0, 0)).toBe(false);
    expect(onPad('teleporter_large', 0, 0, 1450, 0, Math.PI / 6)).toBe(true);
    // The Ancients' gate rides a disc (its seal, redesign A3): any angle.
    expect(onPad('alien_gate', 0, 0, 700, 0, Math.PI / 4)).toBe(onPad('alien_gate', 0, 0, 700, 0, 0));
  });

  it('push runs along the doorway axis only, turned with the chamber, never into a wall', () => {
    const half = PAD_SPECS.teleporter.padRadius;
    for (const [a, ax, ay] of [[0, 0, 1], [Math.PI / 2, -1, 0], [Math.PI, 0, -1]] as const) {
      // Local point (lx, ly) to world.
      const w = (lx: number, ly: number): [number, number] => [lx * Math.cos(a) - ly * Math.sin(a), lx * Math.sin(a) + ly * Math.cos(a)];
      // On the pad just inside the +y doorway: pushed in (toward -local y).
      expect(padPushDir(0, 0, half, ...w(0, half - 10), 30, out, a)).toBe(true);
      expect(out.x).toBeCloseTo(-ax, 9); expect(out.y).toBeCloseTo(-ay, 9);
      // Just outside it: pushed out (+local y).
      expect(padPushDir(0, 0, half, ...w(40, half + 10), 30, out, a)).toBe(true);
      expect(out.x).toBeCloseTo(ax, 9); expect(out.y).toBeCloseTo(ay, 9);
      // By a side wall (local ±x edge): no sideways push into the wall.
      expect(padPushDir(0, 0, half, ...w(half - 10, 0), 30, out, a)).toBe(false);
      expect(padPushDir(0, 0, half, ...w(-(half + 10), 0), 30, out, a)).toBe(false);
      // Beside the chamber, level with a doorway: left alone.
      expect(padPushDir(0, 0, half, ...w(half + 200, half), 30, out, a)).toBe(false);
    }
    // Property: whatever it pushes, it pushes along the doorway axis.
    for (let i = 0; i < 400; i++) {
      const x = ((i * 37) % 800) - 400, y = ((i * 91) % 800) - 400;
      if (padPushDir(0, 0, half, x, y, 40, out, 0)) expect(Math.abs(out.x)).toBe(0);
    }
  });

  it('with no doorAngle and not round the push is the open square-pad push', () => {
    expect(padPushDir(0, 0, 640, 620, 10, 30, out)).toBe(true);
    expect(out).toEqual({ x: -1, y: 0 });
  });
});

describe('pad reach (teleporter roles R1)', () => {
  it('small and pocket pads reach their own sector; large pads and gates reach other sectors', () => {
    expect(padReach('teleporter')).toBe('sector');
    expect(padReach('pocket_pad')).toBe('sector');
    expect(padReach('teleporter_large')).toBe('galaxy');
    expect(padReach('alien_gate')).toBe('galaxy');
  });

  it('a small pad pairs only in the same sector', () => {
    expect(pairReachOk('teleporter', 'teleporter', true)).toBe(true);
    expect(pairReachRefusal('teleporter', 'teleporter', false)).toBe('sector_only');
  });

  it('a large pad pairs only with another sector', () => {
    expect(pairReachOk('teleporter_large', 'teleporter_large', false)).toBe(true);
    expect(pairReachRefusal('teleporter_large', 'teleporter_large', true)).toBe('galaxy_only');
  });

  it('both pads need the same reach', () => {
    expect(pairReachRefusal('teleporter', 'teleporter_large', true)).toBe('reach_mismatch');
    expect(pairReachRefusal('teleporter_large', 'teleporter', false)).toBe('reach_mismatch');
    expect(pairReachOk('pocket_pad', 'pocket_pad', true)).toBe(true);
  });
});
