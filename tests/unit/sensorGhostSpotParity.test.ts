/**
 * Sensors S7d (#15): the spot an AI pilot chases (`SensorPicture.lastKnownInto`,
 * via `SensorSubsystem.aiLastKnown`) is the spot the client draws the grey
 * ghost at (`freezeSensorGhosts`): the pose on the last beat the side SAW the
 * contact, never its live pose. Fails if either side changes which pose it
 * keeps. Guide: docs/architecture/sensors.md "S7d chase".
 */
import { describe, expect, it } from 'vitest';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import { SensorPicture } from '../../src/server/sensors/SensorPicture.js';
import { REFERENCE_SIGNATURE } from '../../src/shared-types/sensors/sensorRanges.js';
import { SENSOR_BEAT_MS, SENSOR_FADING, SENSOR_SEEN } from '../../src/shared-types/sensors/spotting.js';
import { SensorContactTable, encodeContactCode } from '../../src/shared-types/sensors/sensorWire.js';
import { freezeSensorGhosts } from '../../src/client/sensors/sensorFogView.js';

const REF = REFERENCE_SIGNATURE;
const EYE = 1400;
const RADAR = 10_000;
const ENTITY = 101;

describe('sensors S7d: server last-known spot = client ghost', () => {
  it('over a fade-out, the AI spot and the ghost are the same pose', () => {
    const p = new SensorPicture();
    const table = new SensorContactTable(() => 0);
    const swarm = new Map<number, { kind: number; x: number; y: number; angle: number; vx: number; vy: number }>();
    const m = {
      localPlayerId: 'me', sensors: true, sensorContacts: table,
      ships: new Map(), swarm, structures: new Map(), localGroups: [], localLockedBy: [],
    } as unknown as RenderMirror;
    const spot = { x: 0, y: 0 };
    let faded = 0;
    // The target flies straight out along +x at 900 u a beat: SEEN inside the
    // scout's eye and radar, then FADING once past them.
    for (let beat = 0; beat < 30; beat++) {
      const t = beat * SENSOR_BEAT_MS;
      const x = 500 + beat * 900, y = 40 + beat * 3;
      p.begin();
      p.add('scoutA', 'A', 0, 0, REF, REF, EYE, RADAR);
      p.add('b1', 'B', x, y, REF, REF, 0, 0);
      p.run(t);
      const r = p.stateOf('A', 'b1', t);
      // The client: the snapshot's live pose plus this beat's contact code.
      swarm.set(ENTITY, { kind: 1, x, y, angle: 0, vx: 0, vy: 0 });
      table.apply([ENTITY, encodeContactCode(r.state, r.ageSec)]);
      freezeSensorGhosts(m);
      if (r.state === SENSOR_SEEN) continue;
      if (r.state !== SENSOR_FADING) break;
      faded++;
      expect(p.lastKnownInto('A', 'b1', spot)).toBe(true);
      const g = table.ghosts.swarm.get(ENTITY);
      expect(g, 'client froze a ghost').toBeDefined();
      expect([g!.x, g!.y]).toEqual([spot.x, spot.y]);
      expect(spot.x).not.toBe(x); // never the live pose
    }
    expect(faded, 'the fade-out was exercised').toBeGreaterThan(2);
  });
});
