/**
 * Sensors S1a: the per-side picture's rules (docs/architecture/sensors.md).
 * Feeds `SensorPicture` directly with explicit ranges; the room feed
 * (sides, wingmen, structures, warp, the switch) is SensorSubsystem.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { SensorPicture } from './SensorPicture.js';
import { REFERENCE_SIGNATURE } from '../../shared-types/sensors/sensorRanges.js';
import {
  FADE_SECONDS,
  SENSOR_BEAT_MS,
  SENSOR_FADING,
  SENSOR_GONE,
  SENSOR_SEEN,
  contactState,
  edgeDistance,
  needsRoll,
  spotChance,
  spotOutcome,
} from '../../shared-types/sensors/spotting.js';

const REF = REFERENCE_SIGNATURE;
const EYE = 1400;
const RADAR = 10_000;

describe('shared spotting rule', () => {
  it('spotChance is s/(s+1) of signature over the reference', () => {
    expect(spotChance(REF)).toBeCloseTo(0.5);
    expect(spotChance(REF * 3)).toBeCloseTo(0.75);
    expect(spotChance(0)).toBe(0);
  });
  it('edge distance floors at 0', () => {
    expect(edgeDistance(100, 30)).toBe(70);
    expect(edgeDistance(10, 30)).toBe(0);
  });
  it('contactState: SEEN, FADING inside FADE_SECONDS, then GONE', () => {
    expect(contactState(0, true, 500)).toBe(SENSOR_SEEN);
    expect(contactState(0, false, FADE_SECONDS * 1000 - 1)).toBe(SENSOR_FADING);
    expect(contactState(0, false, FADE_SECONDS * 1000)).toBe(SENSOR_GONE);
    expect(contactState(NaN, false, 0)).toBe(SENSOR_GONE);
  });
  it("spotOutcome: eye certain, held contact needs no roll, dice only to acquire, none outside detection", () => {
    // Eye: certain, whatever the roll.
    expect(spotOutcome(true, false, false, 0.99, 0)).toBe(true);
    expect(needsRoll(true, true, false)).toBe(false);
    // Held: seen last beat, still inside detection, a bad roll changes nothing.
    expect(spotOutcome(false, true, true, 0.99, 0.01)).toBe(true);
    expect(needsRoll(false, true, true)).toBe(false);
    // Acquire: the die decides.
    expect(needsRoll(false, true, false)).toBe(true);
    expect(spotOutcome(false, true, false, 0.2, 0.5)).toBe(true);
    expect(spotOutcome(false, true, false, 0.7, 0.5)).toBe(false);
    // Outside every detection range: not spotted, even if held last beat.
    expect(needsRoll(false, false, true)).toBe(false);
    expect(spotOutcome(false, false, true, 0, 1)).toBe(false);
  });
});

/** One beat with a scout of side A at (ax, ay) and a list of B targets. */
function beat(p: SensorPicture, now: number, ax: number, ay: number, targets: ReadonlyArray<[string, number, number, number]>): void {
  p.begin();
  p.add('scoutA', 'A', ax, ay, REF, REF, EYE, RADAR);
  for (const [id, x, y, sig] of targets) p.add(id, 'B', x, y, sig, sig, 0, 0);
  p.run(now);
}

describe('SensorPicture', () => {
  it('a scout near a fleet sees it; it fades with age, then is gone after 10 s of game time', () => {
    const p = new SensorPicture();
    const fleet: [string, number, number, number][] = [['b1', 1000, 0, REF], ['b2', 0, 1200, REF]];
    beat(p, 0, 0, 0, fleet);
    expect(p.stateOf('A', 'b1', 0).state).toBe(SENSOR_SEEN);
    expect(p.stateOf('A', 'b2', 0).state).toBe(SENSOR_SEEN);
    expect(p.lastSeenAt('A', 'b1')).toBe(0);
    // The scout leaves: far beyond eye and radar.
    let t = 0;
    for (let i = 0; i < 4; i++) { t += SENSOR_BEAT_MS; beat(p, t, 5_000_000, 0, fleet); }
    const r = p.stateOf('A', 'b1', t);
    expect(r.state).toBe(SENSOR_FADING);
    expect(r.ageSec).toBeCloseTo(4);
    while (t < FADE_SECONDS * 1000) { t += SENSOR_BEAT_MS; beat(p, t, 5_000_000, 0, fleet); }
    expect(p.stateOf('A', 'b1', t).state).toBe(SENSOR_GONE);
  });

  it('own entities are always SEEN to their own side; never-seen targets are GONE', () => {
    const p = new SensorPicture();
    beat(p, 0, 0, 0, [['far', 9_000_000, 0, REF]]);
    expect(p.stateOf('A', 'scoutA', 0).state).toBe(SENSOR_SEEN);
    expect(p.stateOf('B', 'far', 0).state).toBe(SENSOR_SEEN);
    expect(p.stateOf('A', 'far', 0).state).toBe(SENSOR_GONE);
    expect(p.lastSeenAt('A', 'far')).toBeNaN();
    expect(p.stateOf('A', 'nobody', 0).state).toBe(SENSOR_GONE);
  });

  it('distance is to the hull edge: a battleship whose centre is past the eye but bow inside is certain', () => {
    const p = new SensorPicture();
    const sig = 2900; // ~battleship radius, more than a fighter's eye range
    beat(p, 0, 0, 0, [['bs', EYE + sig - 10, 0, sig]]);
    expect(p.stats.rolls).toBe(0); // certain: no dice
    expect(p.stateOf('A', 'bs', 0).state).toBe(SENSOR_SEEN);
  });

  it('a battleship far away is spotted within a few beats by the dice', () => {
    const p = new SensorPicture();
    const sig = REF * 40;
    const far = RADAR * 30; // inside detectionRange(RADAR, sig) = 40 × RADAR, far past the eye
    let firstSeenBeat = -1;
    for (let i = 0; i < 10 && firstSeenBeat < 0; i++) {
      beat(p, i * SENSOR_BEAT_MS, 0, 0, [['bs', far, 0, sig]]);
      if (p.stateOf('A', 'bs', i * SENSOR_BEAT_MS).state === SENSOR_SEEN) firstSeenBeat = i;
    }
    expect(firstSeenBeat).toBeGreaterThanOrEqual(0);
    expect(firstSeenBeat).toBeLessThan(3);
  });

  it('a fighter-sized target far out is never seen; acquisition inside radar uses the dice (about half on a first beat)', () => {
    const p = new SensorPicture();
    const fresh: [string, number, number, number][] = [['farF', RADAR * 35, 0, REF]];
    for (let j = 0; j < 200; j++) fresh.push([`mid${j}`, RADAR * 0.8, j * 3, REF]);
    beat(p, 0, 0, 0, fresh);
    expect(p.stateOf('A', 'farF', 0).state).toBe(SENSOR_GONE);
    expect(p.stats.rolls).toBe(200); // one die per never-seen target in radar; none for farF
    let seen = 0;
    for (let j = 0; j < 200; j++) if (p.stateOf('A', `mid${j}`, 0).state === SENSOR_SEEN) seen++;
    expect(seen / 200).toBeGreaterThan(0.35);
    expect(seen / 200).toBeLessThan(0.65);
  });

  it('a held contact never flickers inside detection range, even at a low spot chance; once out of range it fades, then is GONE', () => {
    const p = new SensorPicture();
    const sig = REF * 0.1; // spotChance ~0.09; detectionRange(RADAR, sig) = RADAR / 10
    const near = RADAR * 0.08; // inside detection, far past the small eye below
    const feed = (now: number, x: number): void => {
      p.begin();
      p.add('scoutA', 'A', 0, 0, REF, REF, 50, RADAR);
      p.add('sneak', 'B', x, 0, 10, sig, 0, 0);
      p.run(now);
    };
    let t = 0;
    let acquired = false;
    for (let i = 0; i < 500 && !acquired; i++) {
      t += SENSOR_BEAT_MS;
      feed(t, near);
      acquired = p.stateOf('A', 'sneak', t).state === SENSOR_SEEN;
    }
    expect(acquired).toBe(true);
    for (let i = 0; i < 30; i++) {
      t += SENSOR_BEAT_MS;
      feed(t, near);
      expect(p.stateOf('A', 'sneak', t).state).toBe(SENSOR_SEEN);
      expect(p.stats.rolls).toBe(0); // held: no dice
    }
    // Out of every detection range: FADING at once, GONE after FADE_SECONDS.
    const lost = t;
    t += SENSOR_BEAT_MS;
    feed(t, RADAR);
    expect(p.stateOf('A', 'sneak', t).state).toBe(SENSOR_FADING);
    while (t - lost < FADE_SECONDS * 1000 - SENSOR_BEAT_MS) { t += SENSOR_BEAT_MS; feed(t, RADAR); }
    expect(p.stateOf('A', 'sneak', t).state).toBe(SENSOR_FADING);
    t += SENSOR_BEAT_MS;
    feed(t, RADAR);
    expect(p.stateOf('A', 'sneak', t).state).toBe(SENSOR_GONE);
  });

  it('inside the eye spotting stays certain every beat, with no dice', () => {
    const p = new SensorPicture();
    for (let i = 0; i < 30; i++) {
      beat(p, i * SENSOR_BEAT_MS, 0, 0, [['close', EYE * 0.5, 0, REF * 0.01]]);
      expect(p.stateOf('A', 'close', i * SENSOR_BEAT_MS).state).toBe(SENSOR_SEEN);
      expect(p.stats.rolls).toBe(0);
    }
  });

  it('the dice are deterministic per (beat, side, target)', () => {
    const run = (): number[] => {
      const p = new SensorPicture();
      const out: number[] = [];
      for (let i = 0; i < 30; i++) {
        beat(p, i * SENSOR_BEAT_MS, 0, 0, [['midF', RADAR * 0.8, 0, REF]]);
        out.push(p.stateOf('A', 'midF', i * SENSOR_BEAT_MS).state);
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('a target that leaves the listing comes back GONE (no stale memory on a reused slot)', () => {
    const p = new SensorPicture();
    beat(p, 0, 0, 0, [['b1', 500, 0, REF]]);
    beat(p, 1000, 0, 0, []);
    expect(p.stateOf('A', 'b1', 1000).state).toBe(SENSOR_GONE);
    beat(p, 2000, 5_000_000, 0, [['b9', 500, 0, REF]]); // reuses b1's slot
    expect(p.stateOf('A', 'b9', 2000).state).toBe(SENSOR_GONE);
  });

  it('allies share one picture', () => {
    const p = new SensorPicture({ areAllied: (a, b) => (a === 'A' && b === 'C') || (a === 'C' && b === 'A') });
    p.begin();
    p.add('scoutA', 'A', 0, 0, REF, REF, EYE, RADAR);
    p.add('c1', 'C', 9_000_000, 0, REF, REF, EYE, RADAR);
    p.add('b1', 'B', 1000, 0, REF, REF, 0, 0);
    p.run(0);
    expect(p.stateOf('C', 'b1', 0).state).toBe(SENSOR_SEEN);
    expect(p.stateOf('A', 'c1', 0).state).toBe(SENSOR_SEEN);
  });

  it('beat cost at ~500 ships + ~2000 drones (printed, counted, never timed as a gate)', () => {
    const p = new SensorPicture();
    let seed = 1;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
    const sides = ['p1', 'p2', 'robots', 'drones', 'traders'];
    // Fleets cluster: each side holds a few blobs across a ±150 km sector.
    const blobs: [number, number][] = [];
    for (let i = 0; i < 20; i++) blobs.push([(rnd() - 0.5) * 300_000, (rnd() - 0.5) * 300_000]);
    const ents: [string, string, number, number, number][] = [];
    for (let i = 0; i < 2500; i++) {
      const b = blobs[i % blobs.length]!;
      const sig = i < 500 ? REF * (1 + rnd() * 60) : REF;
      ents.push([`e${i}`, sides[i % sides.length]!, b[0] + (rnd() - 0.5) * 20_000, b[1] + (rnd() - 0.5) * 20_000, sig]);
    }
    const feed = (now: number): void => {
      p.begin();
      for (const [id, side, x, y, sig] of ents) p.add(id, side, x, y, sig, sig, EYE, RADAR);
      p.run(now);
    };
    for (let i = 0; i < 3; i++) feed(i * 1000); // warm up
    const N = 10;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) feed((i + 3) * 1000);
    const ms = (performance.now() - t0) / N;
    const s = p.stats;
    console.log(`[sensors] beat: ${ms.toFixed(2)} ms for ${s.entities} entities, ${s.sides} sides; cellTests=${s.cellTests} eyeTests=${s.eyeTests} rolls=${s.rolls}`);
    expect(s.entities).toBe(2500);
    // Counted work: far below every eye × every target (2500 × 2000 = 5 M).
    expect(s.cellTests + s.eyeTests).toBeLessThan(1_000_000);
  });
});

describe('SensorPicture last-known spot (sensors S7d)', () => {
  const out = { x: 0, y: 0 };
  it('the spot is the pose of the last beat the side SAW it, never the live pose', () => {
    const p = new SensorPicture();
    beat(p, 0, 0, 0, [['b1', 1000, 0, REF]]);
    beat(p, SENSOR_BEAT_MS, 0, 0, [['b1', 1100, 50, REF]]);
    expect(p.lastKnownInto('A', 'b1', out)).toBe(true);
    expect(out).toEqual({ x: 1100, y: 50 });
    // It slips far beyond eye and radar and keeps flying.
    beat(p, 2 * SENSOR_BEAT_MS, 0, 0, [['b1', 5_000_000, 0, REF]]);
    beat(p, 3 * SENSOR_BEAT_MS, 0, 0, [['b1', 6_000_000, 7, REF]]);
    expect(p.stateOf('A', 'b1', 3 * SENSOR_BEAT_MS).state).toBe(SENSOR_FADING);
    expect(p.lastKnownInto('A', 'b1', out)).toBe(true);
    expect(out).toEqual({ x: 1100, y: 50 });
    // Never seen: no spot.
    expect(p.lastKnownInto('A', 'nobody', out)).toBe(false);
  });

  it('allies share the spot', () => {
    const p = new SensorPicture({ areAllied: (a, b) => (a === 'A' && b === 'C') || (a === 'C' && b === 'A') });
    p.begin();
    p.add('scoutA', 'A', 0, 0, REF, REF, EYE, RADAR);
    p.add('c1', 'C', 9_000_000, 0, REF, REF, EYE, RADAR);
    p.add('b1', 'B', 1000, 20, REF, REF, 0, 0);
    p.run(0);
    expect(p.lastKnownInto('C', 'b1', out)).toBe(true);
    expect(out).toEqual({ x: 1000, y: 20 });
  });

  it("a lock hold stamps that beat's pose", () => {
    const p = new SensorPicture();
    beat(p, 0, 0, 0, [['b1', 1000, 0, REF]]);
    beat(p, SENSOR_BEAT_MS, 0, 0, [['b1', 5_000_000, 3, REF]]);
    p.holdSeen('A', 'b1');
    expect(p.lastKnownInto('A', 'b1', out)).toBe(true);
    expect(out).toEqual({ x: 5_000_000, y: 3 });
    p.holdKnown('b1');
    expect(p.lastKnownInto('A', 'b1', out)).toBe(true);
    expect(out).toEqual({ x: 5_000_000, y: 3 });
  });

  it('a released slot has no spot', () => {
    const p = new SensorPicture();
    beat(p, 0, 0, 0, [['b1', 1000, 0, REF]]);
    beat(p, SENSOR_BEAT_MS, 0, 0, []);
    expect(p.lastKnownInto('A', 'b1', out)).toBe(false);
    beat(p, 2 * SENSOR_BEAT_MS, 5_000_000, 0, [['b9', 500, 0, REF]]); // reuses b1's slot
    expect(p.lastKnownInto('A', 'b9', out)).toBe(false);
  });
});
