/**
 * Sensors B2.2 (StateView trial): structure rows per client view, through the
 * real Colyseus schema encoder and a decoder per client (`SerializerSim`, the
 * serializer's own branches). Counting only (#Performance): rows each client
 * decodes after beats, and switch-off parity.
 */
import { describe, expect, it } from 'vitest';
import { Metadata } from '@colyseus/schema';
import { SectorState, StructureState } from '../../../src/server/rooms/schema/SectorState.js';
import { SensorsSectorState, newSectorState } from '../../../src/server/rooms/schema/sensorsSectorState.js';
import { SerializerSim, type SimClient } from '../../../src/server/sensors/schemaSerializerSim.js';
import { StructureViews, type ViewStructure } from '../../../src/server/sensors/structureViews.js';

type Rows = { size: number; has(k: string): boolean } | undefined;
const rowsOf = (c: SimClient): Rows => (c.decoder!.state as unknown as { structures?: Rows }).structures;
const rowCount = (c: SimClient): number => rowsOf(c)?.size ?? 0;
const simClient = (sessionId: string): SimClient => ({ sessionId, bytes: 0 });

function populate(state: SectorState, owners: readonly [string, number][]): ViewStructure[] {
  const recs: ViewStructure[] = [];
  let n = 100;
  for (const [owner, count] of owners) {
    for (let i = 0; i < count; i++) {
      const key = String(n++);
      const st = new StructureState();
      st.hpPct = 100; st.flags = 1; st.level = 1;
      state.structures.set(key, st);
      recs.push({ id: `st-${key}`, owner, stateKey: key });
    }
  }
  return recs;
}

/** A sensors room: three sides, `seen` = what each side's picture holds. */
function sensorsRoom() {
  const state = new SensorsSectorState();
  const recs = populate(state, [['npc:robots:b1', 30], ['pA', 5], ['pB', 4]]);
  const clients = [simClient('a'), simClient('b'), simClient('c')];
  const players = new Map([['a', 'pA'], ['b', 'pB'], ['c', 'pC']]);
  const seen = new Map<string, Set<string>>([['pA', new Set()], ['pB', new Set()], ['pC', new Set()]]);
  const views = new StructureViews({
    rows: () => state.structures,
    structures: () => recs,
    clients: () => clients,
    playerOf: (sid) => players.get(sid),
    sees: (side, id) => seen.get(side)?.has(id) === true,
  });
  const sim = new SerializerSim(state);
  sim.patch([]); // the room ran with no client: pending changes discarded
  return { state, recs, clients, seen, views, sim };
}

describe('Sensors B2.2 — switch-off parity', () => {
  it('SectorState has no view tag and an unfiltered encoder (the serializer path is unchanged)', () => {
    const plain = new SerializerSim(new SectorState());
    expect(plain.hasFilters).toBe(false);
    expect(Metadata.hasViewTagAtIndex(SectorState[Symbol.metadata] as never, (SectorState[Symbol.metadata] as never as Record<string, number>)['structures']!)).toBeFalsy();
    expect(plain.encoder.context.has(SensorsSectorState)).toBe(false);
    expect(newSectorState(false).constructor).toBe(SectorState);
    expect(newSectorState(true).constructor).toBe(SensorsSectorState);
  });

  it('switch off: every client decodes every row with no view, identical bytes for all', () => {
    const state = new SectorState();
    populate(state, [['npc:robots:b1', 30], ['pA', 5]]);
    const sim = new SerializerSim(state);
    const cs = [simClient('a'), simClient('b')];
    for (const c of cs) sim.join(c);
    expect(cs.map(rowCount)).toEqual([35, 35]);
    expect(cs[0]!.bytes).toBe(cs[1]!.bytes);
    // A patch is one shared buffer: every client gets the same bytes.
    state.structures.get('100')!.hpPct = 50;
    sim.patch(cs);
    expect(cs[0]!.bytes).toBe(cs[1]!.bytes);
  });

  it('why a subclass: with the tag on, a client with NO view gets no row at all', () => {
    const state = new SensorsSectorState();
    populate(state, [['npc:robots:b1', 30]]);
    const sim = new SerializerSim(state);
    expect(sim.hasFilters).toBe(true);
    const c = simClient('a');
    sim.join(c);
    expect(rowCount(c)).toBe(0);
  });
});

describe('Sensors B2.2 — rows per client view', () => {
  it('a joiner holds its own side only; a beat adds what its side sees and drops what went GONE', () => {
    const r = sensorsRoom();
    for (const c of r.clients) { r.views.ensure(c, c.sessionId === 'a' ? 'pA' : c.sessionId === 'b' ? 'pB' : 'pC'); r.sim.join(c); }
    expect(r.clients.map(rowCount)).toEqual([5, 4, 0]);

    // pA sees 10 of the NPC base and pB's 4; pC sees 3 NPC rows.
    for (const rec of r.recs.slice(0, 10)) r.seen.get('pA')!.add(rec.id);
    for (const rec of r.recs.filter((x) => x.owner === 'pB')) r.seen.get('pA')!.add(rec.id);
    for (const rec of r.recs.slice(20, 23)) r.seen.get('pC')!.add(rec.id);
    r.views.sync();
    expect(r.views.added).toBe(17);
    r.sim.patch(r.clients);
    expect(r.clients.map(rowCount)).toEqual([19, 4, 3]);

    // pA loses 6 NPC rows (GONE); nothing else changes.
    for (const rec of r.recs.slice(0, 6)) r.seen.get('pA')!.delete(rec.id);
    r.views.sync();
    expect([r.views.added, r.views.removed]).toEqual([0, 6]);
    r.sim.patch(r.clients);
    expect(r.clients.map(rowCount)).toEqual([13, 4, 3]);

    // A steady beat changes nothing and sends nothing.
    const before = r.clients.map((c) => c.bytes);
    r.views.sync();
    expect([r.views.added, r.views.removed]).toEqual([0, 0]);
    r.sim.patch(r.clients);
    expect(r.clients.map((c) => c.bytes)).toEqual(before);
  });

  it('a row change reaches only the clients holding the row', () => {
    const r = sensorsRoom();
    r.seen.get('pA')!.add(r.recs[0]!.id);
    for (const c of r.clients) { r.views.ensure(c, ({ a: 'pA', b: 'pB', c: 'pC' } as Record<string, string>)[c.sessionId]!); r.sim.join(c); }
    r.sim.patch(r.clients); // settle the join
    const before = r.clients.map((c) => c.bytes);
    r.state.structures.get(r.recs[0]!.stateKey!)!.hpPct = 40; // NPC row seen by pA only
    r.sim.patch(r.clients);
    const grew = r.clients.map((c, i) => c.bytes - before[i]! > 3);
    expect(grew).toEqual([true, false, false]);
  });

  it('a new row goes straight into its own side views (rowCreated)', () => {
    const r = sensorsRoom();
    for (const c of r.clients) { r.views.ensure(c, ({ a: 'pA', b: 'pB', c: 'pC' } as Record<string, string>)[c.sessionId]!); r.sim.join(c); }
    const st = new StructureState();
    st.hpPct = 10;
    r.state.structures.set('999', st);
    r.views.rowCreated(st, 'pB');
    r.sim.patch(r.clients);
    expect(r.clients.map(rowCount)).toEqual([5, 5, 0]);
  });

  it('a destroyed row is deleted for its holders; a row leaving the view looks the same (gap for B2.3)', () => {
    const r = sensorsRoom();
    const npc0 = r.recs[0]!, npc1 = r.recs[1]!;
    r.seen.get('pA')!.add(npc0.id).add(npc1.id);
    for (const c of r.clients) { r.views.ensure(c, ({ a: 'pA', b: 'pB', c: 'pC' } as Record<string, string>)[c.sessionId]!); r.sim.join(c); }
    r.sim.patch(r.clients); // settle the join
    const a = r.clients[0]!, b = r.clients[1]!;
    expect(rowsOf(a)!.has(npc0.stateKey!)).toBe(true);

    // Death: the room deletes the row from the map. Only its holder hears it.
    const bBytes = b.bytes;
    r.state.structures.delete(npc0.stateKey!);
    r.sim.patch(r.clients);
    expect(rowsOf(a)!.has(npc0.stateKey!)).toBe(false);
    // pB never held it: at most an empty switch to the map (3 bytes), no key.
    expect(b.bytes - bBytes).toBeLessThanOrEqual(3);
    expect(rowCount(b)).toBe(4);

    // GONE: the row leaves pA's view. The client sees the very same delete.
    r.seen.get('pA')!.delete(npc1.id);
    r.views.sync();
    r.sim.patch(r.clients);
    expect(rowsOf(a)!.has(npc1.stateKey!)).toBe(false);
    expect(r.state.structures.has(npc1.stateKey!)).toBe(true);
  });
});
