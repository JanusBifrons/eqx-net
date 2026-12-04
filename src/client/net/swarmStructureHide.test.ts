/**
 * Sensors B2.4 (client side): in a sensors room the server leaves a structure
 * the side cannot see out of the binary swarm stream. Leaving the stream is
 * NOT a death: the decoder never sweeps a structure on absence (its lifetime
 * is the room-state row's, or an explicit destroy), so no death effect starts
 * and the S8 drawing (live sprite hidden by the fog, the remembered image
 * from `sensorContacts.memory`) takes over. Drones keep their full-snapshot
 * sweep. Guide: docs/architecture/sensors.md "B2.4 per-side structure swarm".
 */
import { describe, expect, it } from 'vitest';
import { decodeSwarmPacket } from './BinarySwarmDecoder.js';
import type { RenderMirror } from '../../core/contracts/IRenderer.js';
import {
  SWARM_HEADER_BYTES, SWARM_RECORD_BYTES, SWARM_REC_RADIUS_OFF, SWARM_FLAG_FULL, SWARM_WIRE_VERSION,
  SWARM_KIND_DRONE, SWARM_KIND_STRUCTURE,
} from '../../shared-types/swarmWireFormat.js';

/** A packet of (entityId, kind, x) records, all else zero. */
function packet(tick: number, full: boolean, recs: [number, number, number][]): Uint8Array {
  const buf = new ArrayBuffer(SWARM_HEADER_BYTES + recs.length * SWARM_RECORD_BYTES);
  const v = new DataView(buf);
  v.setUint8(0, SWARM_WIRE_VERSION);
  v.setUint8(1, full ? SWARM_FLAG_FULL : 0);
  v.setUint16(2, recs.length, true);
  v.setUint32(4, tick, true);
  let off = SWARM_HEADER_BYTES;
  for (const [id, kind, x] of recs) {
    v.setUint16(off, id, true);
    v.setUint8(off + 2, kind);
    v.setFloat32(off + 4, x, true);
    v.setFloat32(off + SWARM_REC_RADIUS_OFF, 20, true);
    off += SWARM_RECORD_BYTES;
  }
  return new Uint8Array(buf);
}

function mirror(): RenderMirror {
  return { ships: new Map(), localPlayerId: null, explodingShips: new Set() } as RenderMirror;
}

describe('sensors B2.4: a structure leaving the swarm stream is not a death', () => {
  it('kept (at its last pose) across full snapshots that leave it out; no death effect', () => {
    const m = mirror();
    decodeSwarmPacket(packet(60, true, [[5, SWARM_KIND_STRUCTURE, 300], [6, SWARM_KIND_DRONE, 10]]), m, 0);
    expect(m.swarm!.has(5)).toBe(true);
    // Hidden for this side: the next full snapshots carry no record for it.
    for (let k = 2; k <= 4; k++) decodeSwarmPacket(packet(60 * k, true, []), m, k * 1000);
    expect(m.swarm!.get(5)?.x).toBe(300); // still there, frozen at its last pose
    expect(m.swarm!.has(6)).toBe(false); // a drone's absence from a full snapshot still sweeps it
    expect(m.explodingShips!.size).toBe(0); // no blast, no wreck
  });

  it('seen again: the reveal resend updates the same entry', () => {
    const m = mirror();
    decodeSwarmPacket(packet(60, true, [[5, SWARM_KIND_STRUCTURE, 300]]), m, 0);
    const entry = m.swarm!.get(5);
    decodeSwarmPacket(packet(120, true, []), m, 1000);
    decodeSwarmPacket(packet(126, false, [[5, SWARM_KIND_STRUCTURE, 320]]), m, 1100);
    expect(m.swarm!.get(5)).toBe(entry);
    expect(m.swarm!.get(5)!.x).toBe(320);
  });

  it('never sent (never seen): no entry at all', () => {
    const m = mirror();
    decodeSwarmPacket(packet(60, true, [[6, SWARM_KIND_DRONE, 10]]), m, 0);
    expect(m.swarm!.has(5)).toBe(false);
    expect(m.explodingShips!.size).toBe(0);
  });
});
