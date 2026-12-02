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
