/**
 * Freight dock D5 — the extra crane arms' clips (movement slots 1+) ride the
 * structure row's `rigArms` number list. Two-sided (#15): the server writer
 * (`writeRigArmsRow` via `writeRigClipRow`) and the client decoder
 * (`decodeStructureState` → `row.rigArms`) must agree through a real schema
 * encode / decode; this FAILS if either side changes alone.
 */
import { describe, expect, it } from 'vitest';
import { Decoder, Encoder } from '@colyseus/schema';
import { SectorState, StructureState } from '../../../src/server/rooms/schema/SectorState.js';
import { decodeStructureState, emptyStructureRow } from '../../../src/client/net/structureStateDecode.js';
import { writeRigClipRow } from '../../../src/server/structures/structureRigClip.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import { RIG_ARM_STRIDE, encodeRigHold } from '../../../src/shared-types/structureStateWire.js';
import { CRANE_CARGO_IN } from '../../../src/core/articulation/craneCargo.js';

const OWNERS = { ids: ['p1'], names: ['Ada'] };

function client(st: StructureState): StructureState {
  const server = new SectorState();
  server.structures.set('5', st);
  const c = new SectorState();
  new Decoder(c).decode(new Encoder(server).encodeAll());
  return c.structures.get('5')!;
}

function rec(main: StructureRecord['rigClip'], arms?: StructureRecord['rigArms']): StructureRecord {
  return { id: 's-1', kind: 'freight_dock', rigClip: main, rigArms: arms } as unknown as StructureRecord;
}

describe('rig arm slots on the structure row (freight dock D5)', () => {
  it('a kind with no extra arms sends no list and decodes no arms', () => {
    const st = new StructureState();
    writeRigClipRow(rec({ clipId: 'arm-reach', startTick: 7 }), st);
    expect(st.rigArms).toBeUndefined();
    const out = emptyStructureRow();
    decodeStructureState(client(st), OWNERS, out, 'freight_dock');
    expect(out.rigArms).toBeUndefined();
    expect(out.rigClip?.clipId).toBe('arm-reach');
  });

  it('each extra slot round-trips its clip, start, target, hold and cargo; a resting slot decodes undefined', () => {
    const st = new StructureState();
    const tx = Math.fround(-310.25), ty = Math.fround(455.5);
    writeRigClipRow(rec(null, [
      null,
      { clipId: 'arm-hold', startTick: 98765, target: { x: tx, y: ty }, holdTicks: 300, cargo: CRANE_CARGO_IN },
    ]), st);
    expect(st.rigArms!.length).toBe(2 * RIG_ARM_STRIDE);
    const out = emptyStructureRow();
    decodeStructureState(client(st), OWNERS, out, 'freight_dock');
    expect(out.rigClip).toBeUndefined();
    expect(out.rigArms).toEqual([
      undefined,
      { clipId: 'arm-hold', startTick: 98765, targetX: tx, targetY: ty, holdTicks: 300, cargo: CRANE_CARGO_IN },
    ]);
  });

  it('a clip without a target carries none; an unchanged record leaves the list as it is', () => {
    const st = new StructureState();
    const r = rec(null, [{ clipId: 'arm-retract', startTick: 4 }]);
    writeRigClipRow(r, st);
    const list = st.rigArms!;
    const before = Array.from({ length: list.length }, (_, i) => list.at(i));
    writeRigClipRow(r, st);
    expect(st.rigArms).toBe(list);
    expect(Array.from({ length: list.length }, (_, i) => list.at(i))).toEqual(before);
    const out = emptyStructureRow();
    decodeStructureState(client(st), OWNERS, out, 'freight_dock');
    expect(out.rigArms).toEqual([{ clipId: 'arm-retract', startTick: 4, targetX: undefined, targetY: undefined, holdTicks: undefined, cargo: undefined }]);
  });

  it('a slot that ends decodes undefined in place (same record array, never shorter), through a patch', () => {
    const st = new StructureState();
    const r = rec(null, [{ clipId: 'arm-reach', startTick: 10, holdTicks: 0, cargo: CRANE_CARGO_IN }]);
    writeRigClipRow(r, st);
    expect(st.rigArms!.at(4)).toBe(encodeRigHold(0, CRANE_CARGO_IN));
    const server = new SectorState();
    server.structures.set('5', st);
    const enc = new Encoder(server);
    const c = new SectorState();
    const dec = new Decoder(c);
    dec.decode(enc.encodeAll());
    enc.discardChanges();
    const out = emptyStructureRow();
    decodeStructureState(c.structures.get('5')!, OWNERS, out, 'freight_dock');
    const arms = out.rigArms!;
    expect(arms[0]?.clipId).toBe('arm-reach');
    r.rigArms![0] = null;
    writeRigClipRow(r, st);
    dec.decode(enc.encode());
    enc.discardChanges();
    decodeStructureState(c.structures.get('5')!, OWNERS, out, 'freight_dock');
    expect(out.rigArms).toBe(arms);
    expect(arms).toEqual([undefined]);
  });
});
