/**
 * Sensors S7f: each side's FADING ships with their last-seen spots, built
 * once per side per beat and only for a side that asks (a hunter).
 */
import { describe, expect, it } from 'vitest';
import { SensorPicture } from './SensorPicture.js';
import { SideFadingList } from './sideFadingList.js';
import { REFERENCE_SIGNATURE } from '../../shared-types/sensors/sensorRanges.js';
import { FADE_SECONDS, SENSOR_BEAT_MS } from '../../shared-types/sensors/spotting.js';

const REF = REFERENCE_SIGNATURE;

/** One beat: A's scout at (`ax`, 0); B's ships `b1` (a drone), `b2` (a pilot
 *  hull) and B's base `s1` where given. */
function beat(p: SensorPicture, now: number, ax: number, b1x: number): void {
  p.begin();
  p.add('scoutA', 'A', ax, 0, REF, REF, 1400, 0);
  p.add('scoutB', 'B', -9_000_000, 0, REF, REF, 1400, 0);
  p.add('b1', 'B', b1x, 0, REF, REF, 0, 0);
  p.add('b2', 'B', 0, 900, REF, REF, 0, 0);
  p.add('s1', 'B', 0, -900, REF, REF, 0, 0);
  p.run(now);
}

const ships = {
  shipOf(id: string, out: { allegiance: string; ownerId: string | null }): boolean {
    if (id === 'b1') { out.allegiance = 'robots'; out.ownerId = null; return true; }
    if (id === 'b2') { out.allegiance = 'players'; out.ownerId = 'pilot-2'; return true; }
    return false; // s1: a structure
  },
};

describe('SideFadingList (sensors S7f)', () => {
  it('lists FADING ships only, at the exact last-seen spot, with age and allegiance', () => {
    const p = new SensorPicture();
    const f = new SideFadingList(p, ships);
    expect(f.listFor('A')).toBeUndefined(); // before the first beat
    beat(p, 0, 0, 1000); // all SEEN by A
    expect(f.listFor('A')!.items.length).toBe(0);
    // A's scout leaves; b1 moves on: A sees all three FADING.
    beat(p, SENSOR_BEAT_MS, 9_000_000, 5000);
    beat(p, 2 * SENSOR_BEAT_MS, 9_000_000, 9000);
    const l = f.listFor('A')!;
    expect(l.beat).toBe(p.beat);
    const ids = l.items.map((c) => c.id).sort();
    expect(ids).toEqual(['b1', 'b2']); // the base is no ship
    const b1 = l.items.find((c) => c.id === 'b1')!;
    expect([b1.x, b1.y]).toEqual([1000, 0]); // where A last SAW it, not 9000
    expect(b1.ageSec).toBeCloseTo(2);
    expect(b1.allegiance).toBe('robots');
    expect(l.items.find((c) => c.id === 'b2')!.ownerId).toBe('pilot-2');
    // GONE after FADE_SECONDS: off the list.
    beat(p, (FADE_SECONDS + 1) * SENSOR_BEAT_MS, 9_000_000, 9000);
    expect(f.listFor('A')!.items.length).toBe(0);
  });

  it('is built once per side per beat, and never for a side that does not ask', () => {
    const p = new SensorPicture();
    const f = new SideFadingList(p, ships);
    beat(p, 0, 0, 1000);
    for (let i = 0; i < 20; i++) f.listFor('A'); // twenty hunters of side A
    expect(f.builds).toBe(1);
    const first = f.listFor('A');
    beat(p, SENSOR_BEAT_MS, 9_000_000, 1000);
    for (let i = 0; i < 20; i++) expect(f.listFor('A')).toBe(first); // pooled
    expect(f.builds).toBe(2);
    f.listFor('B');
    expect(f.builds).toBe(3);
  });
});
