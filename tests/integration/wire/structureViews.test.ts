/**
 * Sensors B2.2 (StateView trial): structure rows per client view, through the
 * real Colyseus schema encoder and a decoder per client (`SerializerSim`, the
 * serializer's own branches). Counting only (#Performance): rows each client
 * decodes after beats, and switch-off parity.
 */
import { describe, expect, it } from 'vitest';
import { Metadata } from '@colyseus/schema';
import { SectorState, ShipState, StructureState } from '../../../src/server/rooms/schema/SectorState.js';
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

// ── Sensors B1c: ship rows (`state.ships`) per client view ───────────────────

type ShipRowsMap = { size: number; has(k: string): boolean } | undefined;
const shipRowsOf = (c: SimClient): ShipRowsMap => (c.decoder!.state as unknown as { ships?: ShipRowsMap }).ships;
const shipCount = (c: SimClient): number => shipRowsOf(c)?.size ?? 0;

/** A sensors room with ships: pA flies `a1` and has a parked hull `a2`; pB
 *  flies `b1`; pC flies `c1`; an NPC-owned hull `n1`. `hidden` = what each
 *  side's B1 verdict hides (by ship key); `flies` = each player's active row. */
function shipRoom() {
  const state = new SensorsSectorState();
  const row = (key: string, owner: string, active = true): ShipState => {
    const s = new ShipState();
    s.playerId = owner; s.kind = 'fighter'; s.isActive = active; s.shipInstanceId = key;
    state.ships.set(key, s);
    return s;
  };
  row('a1', 'pA'); row('a2', 'pA', false); row('b1', 'pB'); row('c1', 'pC'); row('n1', 'npc:robots:b1', false);
  const clients = [simClient('a'), simClient('b'), simClient('c')];
  const players = new Map([['a', 'pA'], ['b', 'pB'], ['c', 'pC']]);
  const flies = new Map([['pA', 'a1'], ['pB', 'b1'], ['pC', 'c1']]);
  // Every foreign ship starts hidden from every side.
  const hidden = new Map<string, Set<string>>([['pA', new Set(['b1', 'c1', 'n1'])], ['pB', new Set(['a1', 'a2', 'c1', 'n1'])], ['pC', new Set(['a1', 'a2', 'b1', 'n1'])]]);
  const asked: string[] = [];
  const views = new StructureViews({
    rows: () => state.structures,
    structures: () => [],
    clients: () => clients,
    playerOf: (sid) => players.get(sid),
    sees: () => false,
    shipRows: () => state.ships,
    hidesShip: (side, key) => { asked.push(`${side}:${key}`); return hidden.get(side)?.has(key) === true; },
    activeShipOf: (pid) => { const k = flies.get(pid); return k === undefined ? undefined : state.ships.get(k); },
  });
  const sim = new SerializerSim(state);
  sim.patch([]);
  const join = (): void => { for (const c of clients) { views.ensure(c, players.get(c.sessionId)!); sim.join(c); } };
  return { state, row, clients, flies, hidden, asked, views, sim, join };
}

describe('Sensors B1c — switch-off parity (ship rows)', () => {
  it('SectorState.ships has no view tag; SensorsSectorState tags ships and structures, never the parent', () => {
    const meta = (cls: unknown, field: string): unknown => {
      const m = (cls as Record<symbol, Record<string, number>>)[Symbol.metadata]!;
      return Metadata.hasViewTagAtIndex(m as never, m[field]!);
    };
    expect(meta(SectorState, 'ships')).toBeFalsy();
    expect(meta(SectorState, 'structures')).toBeFalsy();
    expect(meta(SensorsSectorState, 'ships')).toBeTruthy();
    expect(meta(SensorsSectorState, 'structures')).toBeTruthy();
    expect(new SerializerSim(new SectorState()).hasFilters).toBe(false);
  });

  it('switch off: every client decodes every ship row with no view, identical bytes', () => {
    const state = new SectorState();
    for (const [k, o] of [['a1', 'pA'], ['b1', 'pB'], ['c1', 'pC']] as const) { const s = new ShipState(); s.playerId = o; state.ships.set(k, s); }
    const sim = new SerializerSim(state);
    const cs = [simClient('a'), simClient('b')];
    for (const c of cs) sim.join(c);
    expect(cs.map(shipCount)).toEqual([3, 3]);
    state.ships.get('b1')!.health = 10;
    sim.patch(cs);
    expect(cs[0]!.bytes).toBe(cs[1]!.bytes);
  });
});

describe('Sensors B1c — ship rows per client view', () => {
  it('a joiner holds its own ships only; a beat adds what its side is sent and drops what it is not', () => {
    const r = shipRoom();
    r.join();
    expect(r.clients.map(shipCount)).toEqual([2, 1, 1]); // pA: a1 + parked a2

    // pA's side now sees b1 and the NPC hull; pC sees a1.
    r.hidden.get('pA')!.delete('b1'); r.hidden.get('pA')!.delete('n1');
    r.hidden.get('pC')!.delete('a1');
    r.views.sync();
    expect([r.views.shipsAdded, r.views.shipsRemoved]).toEqual([3, 0]);
    r.sim.patch(r.clients);
    expect(r.clients.map(shipCount)).toEqual([4, 1, 2]);

    // b1 goes GONE for pA: its row leaves pA's view only.
    r.hidden.get('pA')!.add('b1');
    r.views.sync();
    expect([r.views.shipsAdded, r.views.shipsRemoved]).toEqual([0, 1]);
    r.sim.patch(r.clients);
    expect(r.clients.map(shipCount)).toEqual([3, 1, 2]);
    expect(shipRowsOf(r.clients[0]!)!.has('b1')).toBe(false);
    expect(r.state.ships.has('b1')).toBe(true);

    // A steady beat moves nothing and sends nothing.
    const before = r.clients.map((c) => c.bytes);
    r.views.sync();
    expect([r.views.shipsAdded, r.views.shipsRemoved]).toEqual([0, 0]);
    r.sim.patch(r.clients);
    expect(r.clients.map((c) => c.bytes)).toEqual(before);
  });

  it('own and side rows never ask the verdict; foreign rows ask it once per client per beat', () => {
    const r = shipRoom();
    r.join();
    r.asked.length = 0;
    r.views.sync();
    // pA asks for b1, c1, n1; pB for a1, a2, c1, n1; pC for a1, a2, b1, n1.
    expect(r.asked.length).toBe(11);
    expect(r.asked.filter((x) => x.startsWith('pA:a') || x.startsWith('pB:b') || x.startsWith('pC:c'))).toEqual([]);
  });

  it('your own rows never leave your view: hidden by the verdict, dead, parked while spectating', () => {
    const r = shipRoom();
    r.join();
    // A verdict that hides everything (even its own side) changes nothing for own rows.
    for (const set of r.hidden.values()) for (const k of ['a1', 'a2', 'b1', 'c1', 'n1']) set.add(k);
    r.state.ships.get('a1')!.alive = false; // dead, waiting to respawn
    r.flies.delete('pA'); // spectating: flies nothing, a1 / a2 parked
    for (let beat = 0; beat < 3; beat++) { r.views.sync(); r.sim.patch(r.clients); }
    expect(shipRowsOf(r.clients[0]!)!.has('a1')).toBe(true);
    expect(shipRowsOf(r.clients[0]!)!.has('a2')).toBe(true);
    expect(r.clients.map(shipCount)).toEqual([2, 1, 1]);
  });

  it('a hull you fly that is not yours (taken over since the beat) joins your view on the next snapshot and stays', () => {
    const r = shipRoom();
    r.join();
    expect(shipRowsOf(r.clients[0]!)!.has('n1')).toBe(false);
    r.flies.set('pA', 'n1'); // pA takes the controls of the NPC-owned hull
    r.views.ensure(r.clients[0]!, 'pA'); // the snapshot path, every snapshot
    r.sim.patch(r.clients);
    expect(shipRowsOf(r.clients[0]!)!.has('n1')).toBe(true);
    // The verdict hides n1 from pA's side, but pA flies it: the beat keeps it.
    for (let beat = 0; beat < 2; beat++) { r.views.sync(); r.sim.patch(r.clients); }
    expect(shipRowsOf(r.clients[0]!)!.has('n1')).toBe(true);
    expect(shipRowsOf(r.clients[1]!)!.has('n1')).toBe(false);
  });

  it('a new row (a join or arrival) goes at once to its side and to sides that see it on the spot', () => {
    const r = shipRoom();
    r.join();
    const s = r.row('b2', 'pB'); // pB's second pilot arrives
    r.hidden.get('pA')!.delete('b2'); // inside pA's eyes on the spot
    r.hidden.get('pC')!.add('b2');
    r.views.shipRowCreated(s, 'b2');
    r.sim.patch(r.clients);
    expect(r.clients.map((c) => shipRowsOf(c)!.has('b2'))).toEqual([true, true, false]);
    // The next beat agrees (nothing moves).
    r.views.sync();
    expect([r.views.shipsAdded, r.views.shipsRemoved]).toEqual([0, 0]);
  });

  it('a ship row change reaches only the clients holding it; a death is deleted for its holders only', () => {
    const r = shipRoom();
    r.hidden.get('pA')!.delete('b1');
    r.join();
    r.sim.patch(r.clients);
    const before = r.clients.map((c) => c.bytes);
    r.state.ships.get('b1')!.health = 12; // held by pA (sees it) and pB (own)
    r.sim.patch(r.clients);
    expect(r.clients.map((c, i) => c.bytes - before[i]! > 3)).toEqual([true, true, false]);
    const cBytes = r.clients[2]!.bytes;
    r.state.ships.delete('b1'); // death: deleted from the map
    r.sim.patch(r.clients);
    expect(r.clients.map((c) => shipRowsOf(c)!.has('b1'))).toEqual([false, false, false]);
    expect(r.clients[2]!.bytes - cBytes).toBeLessThanOrEqual(3); // pC never held it
  });
});
