/**
 * Sensors S1b: the `sns` snapshot list (docs/architecture/sensors.md "On the
 * wire"). One shared format (#15): the server's code and the client table's
 * read are tested against each other here, through both production encoders.
 */
import { describe, expect, it } from 'vitest';
import { Packr } from '@colyseus/msgpackr';
import {
  codeAgeSec, codeState, encodeContactCode, SensorContactTable, SENSOR_MAX_FADE_CODE, SENSOR_NO_CODE, type SensorWire,
} from '../../src/shared-types/sensors/sensorWire.js';
import { BASE_SIZE_LARGE } from '../../src/shared-types/sensors/baseCluster.js';
import { FADE_SECONDS, SENSOR_FADING, SENSOR_GONE, SENSOR_SEEN } from '../../src/shared-types/sensors/spotting.js';
import type { SnapshotMessage } from '../../src/shared-types/messages.js';
import { carryWreckDeltas } from '../../src/client/net/SnapshotCoalescer.js';
import { carriesWreckDeltas } from '../../src/client/net/dataChannelTransport.js';

const ENCODERS = {
  ws: new Packr({ useRecords: false }),
  webrtc: new Packr({ encodeUndefinedAsNil: false }),
};

describe('contact codes', () => {
  it('SEEN = 0, FADING = 1 + quarter seconds (capped), GONE is not sent', () => {
    expect(encodeContactCode(SENSOR_SEEN, 5)).toBe(0);
    expect(encodeContactCode(SENSOR_FADING, 0)).toBe(1);
    expect(encodeContactCode(SENSOR_FADING, 4.3)).toBe(1 + 17);
    expect(encodeContactCode(SENSOR_FADING, 99)).toBe(SENSOR_MAX_FADE_CODE);
    expect(encodeContactCode(SENSOR_GONE, 0)).toBe(SENSOR_NO_CODE);
  });
  it('decodes back to the state and the age (to 0.25 s)', () => {
    for (const age of [0, 0.25, 1.1, 4.3, FADE_SECONDS - 0.01]) {
      const code = encodeContactCode(SENSOR_FADING, age);
      expect(codeState(code)).toBe(SENSOR_FADING);
      expect(age - codeAgeSec(code)).toBeGreaterThanOrEqual(0);
      expect(age - codeAgeSec(code)).toBeLessThan(0.25);
    }
    expect(codeState(0)).toBe(SENSOR_SEEN);
    expect(codeState(undefined)).toBe(SENSOR_GONE);
    expect(codeState(SENSOR_MAX_FADE_CODE + 1)).toBe(SENSOR_GONE);
  });
});

describe('SensorContactTable', () => {
  it('round trip through both encoders: drones by entityId, hulls by key', () => {
    const wire: SensorWire = [101, 0, 4000, encodeContactCode(SENSOR_FADING, 2), 'inst-7', 0];
    for (const p of Object.values(ENCODERS)) {
      let t = 5000;
      const table = new SensorContactTable(() => t);
      table.apply(p.unpack(p.pack({ sns: wire })).sns as SensorWire);
      expect(table.swarm.get(101)).toBe(0);
      expect(codeAgeSec(table.swarm.get(4000)!)).toBe(2);
      expect(table.ships.get('inst-7')).toBe(0);
      expect(table.swarm.size + table.ships.size).toBe(3);
      t = 6500;
      expect(table.elapsedSec()).toBe(1.5); // game clock
    }
  });
  it('absent = no change; a new list replaces the old (GONE drops out); reset clears', () => {
    const table = new SensorContactTable(() => 0);
    table.apply([101, 0, 102, 0]);
    table.apply(undefined);
    expect(table.swarm.size).toBe(2);
    table.apply([102, 3]);
    expect([...table.swarm]).toEqual([[102, 3]]);
    table.apply('junk' as unknown as SensorWire); // no schema on snapshots: defensive
    expect(table.swarm.size).toBe(1);
    table.reset();
    expect(table.swarm.size).toBe(0);
    expect(table.elapsedSec()).toBe(0);
  });
  it('a superseded snapshot carrying the list is not lost (coalescer + DataChannel scan)', () => {
    const older = { sns: [101, 0] } as unknown as SnapshotMessage;
    const newer = {} as SnapshotMessage;
    carryWreckDeltas(older, newer);
    expect(newer.sns).toEqual([101, 0]);
    expect(carriesWreckDeltas(ENCODERS.webrtc.pack({ tick: 1, sns: [101, 0] }))).toBe(true);
    expect(carriesWreckDeltas(ENCODERS.webrtc.pack({ tick: 1 }))).toBe(false);
  });
});

describe('bytes per beat (printed; budgets: docs/architecture/perf-scenes.md)', () => {
  /** `n` contacts: 90 % drones/structures (u16 entityIds), 10 % pilot hulls,
   *  a third of them FADING. */
  const list = (n: number): SensorWire => {
    const w: SensorWire = [];
    for (let i = 0; i < n; i++) {
      w.push(i % 10 === 9 ? `inst-${i}` : 300 + i * 97, i % 3 === 0 ? 1 + (i % 40) : 0);
    }
    return w;
  };
  it.each([50, 500])('%i contacts', (n) => {
    for (const [name, p] of Object.entries(ENCODERS)) {
      const bytes = p.pack({ sns: list(n) }).byteLength;
      console.log(`sensors S1b: ${n} contacts = ${bytes} B per beat on ${name}`);
      // Counted, not timed: ~3 B a drone pair, ~10 B a hull pair.
      expect(bytes).toBeLessThan(n * 5 + 16);
    }
  });
});

describe('SensorContactTable rides the render mirror (structured clone)', () => {
  it('clones for the desktop worker renderer (no function fields)', () => {
    const t = new SensorContactTable(() => 1000);
    t.apply([7, 0, 'p:a', 5]);
    const c = structuredClone(t) as unknown as { swarm: Map<number, number>; ships: Map<string, number>; receivedAt: number };
    expect(c.swarm.get(7)).toBe(0);
    expect(c.ships.get('p:a')).toBe(5);
    expect(c.receivedAt).toBe(1000);
    expect(t.elapsedSec()).toBe(0);
  });
});

describe('sensors S10: base blips on the list (trailing array)', () => {
  const OWNER = 'npc:robots:b7';
  it('parses the blip through both encoders, keeps the pairs, and remembers the spot once it drops out', () => {
    const fading = encodeContactCode(SENSOR_FADING, 2);
    const wire: SensorWire = [101, 0, 'inst-7', fading, [OWNER, 0, 50_000, -2000, BASE_SIZE_LARGE]];
    for (const p of Object.values(ENCODERS)) {
      let t = 5000;
      const table = new SensorContactTable(() => t);
      table.apply(p.unpack(p.pack({ sns: wire })).sns as SensorWire);
      expect(table.swarm.size + table.ships.size).toBe(2);
      expect(table.bases.get(OWNER)).toBe(0);
      const m = table.baseMemory.blips.get(OWNER)!;
      expect([m.x, m.y, m.size, m.seenAt]).toEqual([50_000, -2000, BASE_SIZE_LARGE, 5000]);
      // Next beat: out of every radar. The live list forgets; the memory keeps the spot.
      t = 60_000;
      table.apply([101, 0]);
      expect(table.bases.size).toBe(0);
      expect(table.baseMemory.blips.size).toBe(1);
      expect(table.baseMemory.blips.get(OWNER)!.seenAt).toBe(5000);
    }
  });
  it('a pre-S10 reader (pairs while i + 1 < length) skips the trailing array', () => {
    const wire: SensorWire = [101, 0, [OWNER, 0, 1, 2, 0]];
    let pairs = 0;
    for (let i = 0; i + 1 < wire.length; i += 2) pairs++;
    expect(pairs).toBe(1);
  });
  it('first met FADING (a late joiner): recorded at its age; a FADING update does not move a known spot', () => {
    let t = 10_000;
    const table = new SensorContactTable(() => t);
    table.apply([[OWNER, encodeContactCode(SENSOR_FADING, 3), 100, 200, 0]]);
    expect(table.baseMemory.blips.get(OWNER)!.seenAt).toBe(7000);
    t = 11_000;
    table.apply([[OWNER, encodeContactCode(SENSOR_FADING, 4), 900, 900, 1]]);
    const m = table.baseMemory.blips.get(OWNER)!;
    expect([m.x, m.y, m.seenAt]).toEqual([100, 200, 7000]);
  });
  it('reset forgets; records are pooled; the table still clones', () => {
    const table = new SensorContactTable(() => 0);
    table.apply([[OWNER, 0, 1, 2, 3]]);
    const rec = table.baseMemory.blips.get(OWNER);
    const c = structuredClone(table) as unknown as SensorContactTable;
    expect(c.baseMemory.blips.get(OWNER)!.size).toBe(3);
    table.reset();
    expect(table.bases.size + table.baseMemory.blips.size).toBe(0);
    table.apply([['npc:robots:b9', 0, 5, 6, 0]]);
    expect(table.baseMemory.blips.get('npc:robots:b9')).toBe(rec); // reused
  });
});
