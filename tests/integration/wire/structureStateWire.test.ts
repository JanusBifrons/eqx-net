/**
 * A2 two-sided contract (invariant #15; plan soft-leaping-truffle v2).
 *
 * Structure grid state moved from the per-snapshot slice into Colyseus room
 * state. This test round-trips server `StructureState` rows through the REAL
 * schema encoder/decoder (the same bytes a client receives) and decodes them
 * with the client's `decodeStructureState`, asserting the mirror row equals
 * what the pre-A2 slice produced for the same structure — including the
 * quantisation (float32 net power, 0-100 hp percent) and the "absent"
 * conventions the renderer and inspector rely on.
 */
import { describe, expect, it } from 'vitest';
import { Decoder, Encoder } from '@colyseus/schema';
import { SectorState, StructureState } from '../../../src/server/rooms/schema/SectorState.js';
import { decodeStructureState, emptyStructureRow } from '../../../src/client/net/structureStateDecode.js';

const OWNERS = { ids: ['p1'], names: ['Ada'] };
const OWNERS_UNRESOLVED = { ids: ['p1'], names: [''] };
import {
  STRUCTURE_ETA_NONE,
  STRUCTURE_ETA_STALLED,
  STRUCTURE_FLAG_BUILT,
  STRUCTURE_FLAG_DECONSTRUCTING,
  STRUCTURE_FLAG_POWERED,
  STRUCTURE_FLAG_WALL_ACTIVE,
  STRUCTURE_FLAG_BREACH,
  STRUCTURE_FLAG_LOCK_HOLDING,
  STRUCTURE_RIG_CLIP_TARGET,
  encodeRigClip,
  decodeRigClipIndex,
  decodeRigHoldCargo,
  decodeRigHoldTicks,
  encodeRigHold,
} from '../../../src/shared-types/structureStateWire.js';
import { CRANE_CARGO_BOTH, CRANE_CARGO_IN } from '../../../src/core/articulation/craneCargo.js';
import { writeRigClipRow } from '../../../src/server/structures/structureRigClip.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import { writeConnToRow } from '../../../src/server/structures/structureStateRows.js';
import { CABLE_NO_SOCKET, Connection } from '../../../src/core/structures/Connection.js';
import { writeGaugeRow } from '../../../src/server/structures/structureStateRows.js';
import { GAUGE_STEPS, encodeGaugeSteps } from '../../../src/shared-types/structureStateWire.js';
import { encodeProdFrac } from '../../../src/shared-types/production.js';

function row(fields: Partial<StructureState> & { connTo?: number[] }): StructureState {
  const st = new StructureState();
  const { connTo, ...rest } = fields;
  Object.assign(st, rest);
  for (const c of connTo ?? []) st.connTo.push(c);
  return st;
}

function roundTrip(rows: Record<string, StructureState>): SectorState {
  const server = new SectorState();
  for (const [k, v] of Object.entries(rows)) server.structures.set(k, v);
  const bytes = new Encoder(server).encodeAll();
  const client = new SectorState();
  new Decoder(client).decode(bytes);
  return client;
}

describe('structure room-state wire — server row → client mirror row', () => {
  it('a built, powered battery decodes exactly like the pre-A2 slice row', () => {
    const c = roundTrip({
      '42': row({
        flags: STRUCTURE_FLAG_BUILT | STRUCTURE_FLAG_POWERED,
        hpPct: 87, level: 2, netPower: 37.5, minerals: 0, storedPower: 120, storedPowerMax: 300,
        shieldWallTo: -1, etaMs: STRUCTURE_ETA_NONE, connTo: [7, 9],
      }),
    });
    const out = emptyStructureRow();
    decodeStructureState(c.structures.get('42')!, OWNERS, out);
    expect(out).toEqual({
      powered: true, netPower: 37.5, connTo: [7, 9], connSockSelf: [-1, -1], connSockOther: [-1, -1], hpPct: 0.87, built: true, buildPct: 1,
      etaMs: undefined, deconstructPct: 0, isDeconstructing: undefined, minerals: undefined,
      storedPower: 120, storedPowerMax: 300, shieldWallTo: undefined, wallActive: undefined,
      owner: 'p1', ownerName: 'Ada', level: 2,
    });
  });

  it('a blueprint carries its build fraction and ETA; a stalled one reads null', () => {
    const c = roundTrip({
      '5': row({ flags: 0, hpPct: 10, buildPct: 0.25, etaMs: 12_000 }),
      '6': row({ flags: 0, hpPct: 10, buildPct: 0, etaMs: STRUCTURE_ETA_STALLED }),
    });
    const a = emptyStructureRow();
    decodeStructureState(c.structures.get('5')!, OWNERS_UNRESOLVED, a);
    expect(a.built).toBe(false);
    expect(a.buildPct).toBeCloseTo(0.25, 6);
    expect(a.etaMs).toBe(12_000);
    expect(a.ownerName).toBeUndefined(); // '' ⇒ unresolved owner
    expect(a.level).toBeUndefined(); // 1 ⇒ absent
    const b = emptyStructureRow();
    decodeStructureState(c.structures.get('6')!, OWNERS, b);
    expect(b.etaMs).toBeNull();
  });

  it('a pylon with an active wall, a deconstructing capital with minerals', () => {
    const c = roundTrip({
      '8': row({ flags: STRUCTURE_FLAG_BUILT | STRUCTURE_FLAG_POWERED | STRUCTURE_FLAG_WALL_ACTIVE, shieldWallTo: 11 }),
      '1': row({ flags: STRUCTURE_FLAG_BUILT | STRUCTURE_FLAG_DECONSTRUCTING, minerals: 4999.5, deconstructPct: 0.4 }),
    });
    const p = emptyStructureRow();
    decodeStructureState(c.structures.get('8')!, OWNERS, p);
    expect(p.shieldWallTo).toBe(11);
    expect(p.wallActive).toBe(true);
    const k = emptyStructureRow();
    decodeStructureState(c.structures.get('1')!, OWNERS, k);
    expect(k.isDeconstructing).toBe(true);
    expect(k.deconstructPct).toBeCloseTo(0.4, 6);
    expect(k.minerals).toBe(4999.5);
    expect(k.powered).toBe(false);
  });

  it('decoding into an existing row overwrites stale fields (in-place reuse)', () => {
    const c = roundTrip({
      '3': row({ flags: STRUCTURE_FLAG_BUILT, storedPowerMax: 0, shieldWallTo: -1 }),
    });
    const out = emptyStructureRow();
    out.storedPower = 50;
    out.storedPowerMax = 300;
    out.shieldWallTo = 4;
    out.wallActive = true;
    out.connTo.push(1, 2, 3);
    decodeStructureState(c.structures.get('3')!, OWNERS, out);
    expect(out.storedPower).toBeUndefined();
    expect(out.shieldWallTo).toBeUndefined();
    expect(out.connTo).toEqual([]);
    expect(out.connSockSelf).toEqual([]);
    expect(out.connSockOther).toEqual([]);
  });
});

describe('cable sockets on the wire (structure-restyle 0d slice 6)', () => {
  it('writeConnToRow → schema bytes → client decode gives each end its own socket pair', () => {
    // a—b cable (a's socket 4, b's socket 12); a—c fence link (no sockets).
    const conns = [new Connection(1, 'a', 'b', 100, 4, 12), new Connection(2, 'a', 'c', 100, CABLE_NO_SOCKET, CABLE_NO_SOCKET)];
    const reg = { connectionsOf: (id: string) => conns.filter((c) => c.hasNode(id)) };
    const eids: Record<string, number> = { a: 1, b: 2, c: 3 };
    const rows: Record<string, StructureState> = {};
    for (const id of ['a', 'b', 'c']) {
      const st = new StructureState();
      writeConnToRow(id, st, reg, (o) => eids[o]);
      rows[String(eids[id])] = st;
    }
    const c = roundTrip(rows);
    const decoded = (key: string) => {
      const out = emptyStructureRow();
      decodeStructureState(c.structures.get(key)!, OWNERS, out);
      return out;
    };
    const a = decoded('1');
    expect(a.connTo).toEqual([2, 3]);
    expect(a.connSockSelf).toEqual([4, CABLE_NO_SOCKET]);
    expect(a.connSockOther).toEqual([12, CABLE_NO_SOCKET]);
    const b = decoded('2');
    expect(b.connTo).toEqual([1]);
    expect(b.connSockSelf).toEqual([12]);
    expect(b.connSockOther).toEqual([4]);
    const fence = decoded('3');
    expect(fence.connSockSelf).toEqual([CABLE_NO_SOCKET]);
    expect(fence.connSockOther).toEqual([CABLE_NO_SOCKET]);
  });
});

describe('structure rig clip on the wire (restyle 2e, late-join safe)', () => {
  function rigRec(clip: StructureRecord['rigClip']): StructureRecord {
    return { id: 's-1', kind: 'freight_dock', rigClip: clip } as unknown as StructureRecord;
  }

  it('a playing clip with a target round-trips to the same clip, start tick and target', () => {
    const st = new StructureState();
    const tx = Math.fround(12.3), ty = Math.fround(-45.6);
    writeRigClipRow(rigRec({ clipId: 'arm-reach', startTick: 123456, target: { x: tx, y: ty } }), st);
    const c = roundTrip({ '5': st });
    const out = emptyStructureRow();
    decodeStructureState(c.structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip).toEqual({ clipId: 'arm-reach', startTick: 123456, targetX: tx, targetY: ty });
  });

  it('a clip without a target carries no target; clear and unknown kind decode to no clip', () => {
    const st = new StructureState();
    const rec = rigRec({ clipId: 'arm-retract', startTick: 9 });
    writeRigClipRow(rec, st);
    let out = emptyStructureRow();
    decodeStructureState(roundTrip({ '5': st }).structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip).toEqual({ clipId: 'arm-retract', startTick: 9, targetX: undefined, targetY: undefined });

    const st2 = new StructureState();
    writeRigClipRow(rec, st2);
    out = emptyStructureRow();
    decodeStructureState(roundTrip({ '5': st2 }).structures.get('5')!, OWNERS, out);
    expect(out.rigClip).toBeUndefined();

    const st3 = new StructureState();
    writeRigClipRow(rec, st3);
    rec.rigClip = null;
    writeRigClipRow(rec, st3);
    expect(st3.rigClip).toBe(0);
    out = emptyStructureRow();
    decodeStructureState(roundTrip({ '5': st3 }).structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip).toBeUndefined();
  });

  it('3e: a holding clip carries its hold length and cargo direction; the next clip drops them', () => {
    const st = new StructureState();
    const rec = rigRec({ clipId: 'arm-hold', startTick: 500, target: { x: 10, y: 460 }, holdTicks: 420, cargo: CRANE_CARGO_BOTH });
    writeRigClipRow(rec, st);
    expect(st.rigHold).toBe(encodeRigHold(420, CRANE_CARGO_BOTH));
    const out = emptyStructureRow();
    decodeStructureState(roundTrip({ '5': st }).structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip).toEqual({ clipId: 'arm-hold', startTick: 500, targetX: 10, targetY: 460, holdTicks: 420, cargo: CRANE_CARGO_BOTH });

    rec.rigClip = { clipId: 'arm-retract', startTick: 920, target: { x: 10, y: 460 } };
    writeRigClipRow(rec, st);
    expect(st.rigHold).toBe(0);
    const st2 = new StructureState();
    writeRigClipRow(rec, st2);
    decodeStructureState(roundTrip({ '5': st2 }).structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip!.holdTicks).toBeUndefined();
    expect(out.rigClip!.cargo).toBeUndefined();

    expect(decodeRigHoldTicks(encodeRigHold(600, CRANE_CARGO_IN))).toBe(600);
    expect(decodeRigHoldCargo(encodeRigHold(600, CRANE_CARGO_IN))).toBe(CRANE_CARGO_IN);
    expect(encodeRigHold(0, 0)).toBe(0);
    // D3: a reach carries the direction with no hold length (the bay word).
    expect(decodeRigHoldTicks(encodeRigHold(0, CRANE_CARGO_IN))).toBe(0);
    expect(decodeRigHoldCargo(encodeRigHold(0, CRANE_CARGO_IN))).toBe(CRANE_CARGO_IN);
    const reach = rigRec({ clipId: 'arm-reach', startTick: 7, target: { x: 0, y: 300 }, holdTicks: 0, cargo: CRANE_CARGO_IN });
    const st3 = new StructureState();
    writeRigClipRow(reach, st3);
    decodeStructureState(roundTrip({ '5': st3 }).structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigClip!.holdTicks).toBe(0);
    expect(out.rigClip!.cargo).toBe(CRANE_CARGO_IN);
  });

  it('the clip code packs index + 1 with a target bit', () => {
    expect(encodeRigClip(0, false)).toBe(1);
    expect(encodeRigClip(2, true)).toBe(3 | STRUCTURE_RIG_CLIP_TARGET);
    expect(decodeRigClipIndex(encodeRigClip(2, true))).toBe(2);
    expect(decodeRigClipIndex(0)).toBe(-1);
    expect(() => encodeRigClip(127, false)).toThrow();
  });
});

describe('structure flags wire — lockHolding (F2, bit 8: past a uint8)', () => {
  it('a holding territory lock decodes lockHolding with every lower flag intact', () => {
    const flags = STRUCTURE_FLAG_BUILT | STRUCTURE_FLAG_POWERED | STRUCTURE_FLAG_BREACH | STRUCTURE_FLAG_LOCK_HOLDING;
    const c = roundTrip({ '7': row({ flags }) });
    expect(c.structures.get('7')!.flags).toBe(flags); // fails if the schema narrows back to uint8
    const out = emptyStructureRow();
    decodeStructureState(c.structures.get('7')!, OWNERS, out);
    expect(out.lockHolding).toBe(true);
    expect(out.built).toBe(true);
    expect(out.powered).toBe(true);
    expect(out.breach).toBe(true);
  });

  it('a lock that is not holding decodes no lockHolding', () => {
    const c = roundTrip({ '7': row({ flags: STRUCTURE_FLAG_BUILT | STRUCTURE_FLAG_POWERED }) });
    const out = emptyStructureRow();
    decodeStructureState(c.structures.get('7')!, OWNERS, out);
    expect(out.lockHolding).toBeUndefined();
  });
});

describe('structure room-state wire — S10 gauge fields survive the schema', () => {
  it('ammoFill / fuelFill / stunFill and a lab prodFrac round-trip through the encoder', () => {
    const turret = new StructureState();
    writeGaugeRow({ kind: 'missile_turret', ammo: 3 } as StructureRecord, turret, 0);
    const reactor = new StructureState();
    writeGaugeRow({ kind: 'reactor', fueled: true, fuelTimer: 5 } as StructureRecord, reactor, 0);
    const pylon = new StructureState();
    writeGaugeRow({ kind: 'shield_pylon' } as StructureRecord, pylon, 2500);
    const lab = new StructureState();
    lab.prodFrac = encodeProdFrac(0.5);
    const c = roundTrip({ '1': turret, '2': reactor, '3': pylon, '4': lab });
    const read = (k: string, kind: string) => {
      const out = emptyStructureRow();
      decodeStructureState(c.structures.get(k)!, OWNERS, out, kind);
      return out;
    };
    expect(c.structures.get('1')!.ammoFill).toBe(encodeGaugeSteps(3, 8));
    expect(read('1', 'missile_turret').ammoFill).toBe(encodeGaugeSteps(3, 8) / GAUGE_STEPS);
    expect(read('2', 'reactor').fuelFill).toBeGreaterThan(0);
    expect(read('3', 'shield_pylon').stunFill).toBe(0.5);
    expect(read('4', 'research_lab').prodFrac).toBeCloseTo(0.5, 2);
    // A row with none of them encodes none (no bytes on an idle base).
    const idle = read('4', 'research_lab');
    expect(idle.ammoFill).toBeUndefined();
    expect(idle.fuelFill).toBeUndefined();
    expect(idle.stunFill).toBeUndefined();
  });
});
