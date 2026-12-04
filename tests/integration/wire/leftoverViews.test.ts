/**
 * Sensors B1d: the room-state leftovers per client view, through the real
 * Colyseus encoder and one decoder per client (`SerializerSim`): mine rows
 * (`state.mines`) and the owner table (`structureOwnerRows`, which replaces
 * the string tables `structureOwners` / `structureOwnerNames` in a sensors
 * room). Counting only. Non-capital structures only (S9 shows a broadcasting
 * Capital to every side). Guide: docs/architecture/sensors.md "B1d leftovers
 * per side".
 */
import { describe, expect, it } from 'vitest';
import { Metadata } from '@colyseus/schema';
import { MineState, SectorState, ShipState, StructureState } from '../../../src/server/rooms/schema/SectorState.js';
import { SensorsSectorState } from '../../../src/server/rooms/schema/sensorsSectorState.js';
import { StructureOwnerTable } from '../../../src/server/rooms/structureOwnerTable.js';
import { SerializerSim, type SimClient } from '../../../src/server/sensors/schemaSerializerSim.js';
import { StructureViews, type ViewMine, type ViewStructure } from '../../../src/server/sensors/structureViews.js';

type Keyed = { size: number; has(k: string): boolean; get(k: string): unknown } | undefined;
const field = (c: SimClient, f: string): Keyed => (c.decoder!.state as unknown as Record<string, Keyed>)[f];
const has = (c: SimClient, f: string, k: string): boolean => field(c, f)?.has(k) === true;
const size = (c: SimClient, f: string): number => field(c, f)?.size ?? 0;
const simClient = (sessionId: string): SimClient => ({ sessionId, bytes: 0 });
const PLAYERS: Record<string, string> = { a: 'pA', b: 'pB', c: 'pC' };

/**
 * A sensors room: an NPC base (`npc:robots:b1`, rows st-100..st-103, mine
 * layer st-103 with mines m1 near and m2 far from it), pA's building st-104,
 * pB's layer st-105 with mine m3, and one ship per player. `seen` = the
 * picture (side → structure ids SEEN or FADING); `eyes` = spots each side's
 * eyes cover; `remembers` = owners in each side's memory list.
 */
function room() {
  const state = new SensorsSectorState();
  const names = new Map([['pA', 'Ada'], ['pB', 'Bo'], ['pC', 'Cy'], ['npc:robots:b1', '']]);
  const owners = new StructureOwnerTable(() => state, (o) => names.get(o));
  const recs: ViewStructure[] = [];
  const addRow = (owner: string, key: string): StructureState => {
    const st = new StructureState();
    st.ownerIdx = owners.intern(owner); st.hpPct = 100; st.flags = 1;
    state.structures.set(key, st);
    recs.push({ id: `st-${key}`, owner, stateKey: key });
    return st;
  };
  for (const k of ['100', '101', '102', '103']) addRow('npc:robots:b1', k);
  addRow('pA', '104');
  addRow('pB', '105');
  const mines = new Map<string, ViewMine>();
  const lay = (id: string, owner: string, layerId: string, x: number): MineState => {
    const m: ViewMine = { owner, layerId, x, y: 0 };
    mines.set(id, m);
    const row = new MineState();
    row.ownerIdx = owners.intern(owner); row.x = x; row.y = 0;
    state.mines.set(id, row);
    return row;
  };
  lay('m1', 'npc:robots:b1', 'st-103', 500);
  lay('m2', 'npc:robots:b1', 'st-103', 9000);
  lay('m3', 'pB', 'st-105', -500);
  for (const [k, p] of [['sa', 'pA'], ['sb', 'pB'], ['sc', 'pC']] as const) {
    const s = new ShipState(); s.playerId = p; s.shipInstanceId = k; state.ships.set(k, s);
    owners.intern(p); // a turret's player target interns the pilot (B2 targets)
  }
  const clients = [simClient('a'), simClient('b'), simClient('c')];
  const seen = new Map<string, Set<string>>([['pA', new Set()], ['pB', new Set()], ['pC', new Set()]]);
  const eyes = new Map<string, number[]>([['pA', []], ['pB', []], ['pC', []]]);
  const remembers = new Map<string, string[]>([['pA', []], ['pB', []], ['pC', []]]);
  const shipSeen = new Map<string, Set<string>>([['pA', new Set()], ['pB', new Set()], ['pC', new Set()]]);
  const views = new StructureViews({
    rows: () => state.structures,
    structures: () => recs,
    clients: () => clients,
    playerOf: (sid) => PLAYERS[sid],
    sees: (side, id) => seen.get(side)?.has(id) === true,
    shipRows: () => state.ships,
    hidesShip: (side, key) => shipSeen.get(side)?.has(key) !== true,
    activeShipOf: (pid) => state.ships.get(`s${pid.slice(1).toLowerCase()}`),
    mineRows: () => state.mines,
    mines: () => mines,
    eyeCovers: (side, x) => eyes.get(side)!.includes(x),
    owners: () => owners,
    forEachRememberedOwner: (side, visit) => { for (const o of remembers.get(side)!) visit(o); },
  });
  const sim = new SerializerSim(state);
  sim.patch([]);
  const join = (): void => { for (const c of clients) { views.ensure(c, PLAYERS[c.sessionId]!); sim.join(c); } };
  const beat = (): void => { views.sync(); sim.patch(clients); };
  return { state, owners, names, recs, mines, lay, clients, seen, eyes, remembers, shipSeen, views, sim, join, beat };
}

describe('Sensors B1d — switch-off parity (mines, owner tables)', () => {
  it('SectorState keeps untagged mines and string owner tables; only the subclass tags mines and owner rows', () => {
    const tagged = (cls: unknown, f: string): unknown => {
      const m = (cls as Record<symbol, Record<string, number>>)[Symbol.metadata]!;
      return m[f] === undefined ? undefined : Metadata.hasViewTagAtIndex(m as never, m[f]!);
    };
    expect(tagged(SectorState, 'mines')).toBeFalsy();
    expect(tagged(SectorState, 'structureOwnerRows')).toBeUndefined();
    expect(tagged(SensorsSectorState, 'mines')).toBeTruthy();
    expect(tagged(SensorsSectorState, 'structureOwnerRows')).toBeTruthy();
    const plain = new SerializerSim(new SectorState());
    expect(plain.hasFilters).toBe(false);
    expect(plain.encoder.context.has(SensorsSectorState)).toBe(false);
  });

  it('switch off: the owner table writes the string maps as before; every client decodes every mine', () => {
    const state = new SectorState();
    const t = new StructureOwnerTable(() => state, () => 'Ada');
    expect([t.intern('pA'), t.intern('pB'), t.intern('pA')]).toEqual([0, 1, 0]);
    expect([state.structureOwners.get('1'), state.structureOwnerNames.get('0')]).toEqual(['pB', 'Ada']);
    expect(t.rowAt(0)).toBeUndefined();
    const m = new MineState(); m.ownerIdx = 1; m.x = 5; state.mines.set('m1', m);
    const sim = new SerializerSim(state);
    const cs = [simClient('a'), simClient('b')];
    for (const c of cs) sim.join(c);
    expect(cs.map((c) => size(c, 'mines'))).toEqual([1, 1]);
    expect(cs.map((c) => size(c, 'structureOwners'))).toEqual([2, 2]);
    expect(cs[0]!.bytes).toBe(cs[1]!.bytes);
  });

  it('a sensors room interns into owner rows and leaves the string maps empty', () => {
    const r = room();
    expect(r.state.structureOwners.size).toBe(0);
    expect(r.state.structureOwnerNames.size).toBe(0);
    expect(r.state.structureOwnerRows.size).toBe(4);
    expect(r.owners.ownersView.get('1')).toBe('pA');
    expect(r.owners.namesView.get('1')).toBe('Ada');
  });
});

describe('Sensors B1d — mine rows per client view', () => {
  it('own mines always; another side\'s only while its layer is seen or its spot is in an eye', () => {
    const r = room();
    r.join();
    expect(r.clients.map((c) => size(c, 'mines'))).toEqual([0, 1, 0]); // pB: its own m3

    r.seen.get('pA')!.add('st-103'); // pA sees the NPC layer: its whole field
    r.beat();
    expect(['m1', 'm2', 'm3'].map((k) => has(r.clients[0]!, 'mines', k))).toEqual([true, true, false]);

    r.seen.get('pA')!.delete('st-103'); // layer GONE; one eye still covers m2's spot
    r.eyes.get('pA')!.push(9000);
    r.beat();
    expect(['m1', 'm2'].map((k) => has(r.clients[0]!, 'mines', k))).toEqual([false, true]);
    expect(r.state.mines.has('m1')).toBe(true);
    expect(r.clients.map((c) => size(c, 'mines'))).toEqual([1, 1, 0]);

    // A steady beat sends nothing.
    const before = r.clients.map((c) => c.bytes);
    r.beat();
    expect(r.clients.map((c) => c.bytes)).toEqual(before);
  });

  it('a newly laid mine goes at once to its side and to sides that may see it; a detonation only to holders', () => {
    const r = room();
    r.seen.get('pC')!.add('st-103');
    r.join();
    const row = r.lay('m4', 'npc:robots:b1', 'st-103', 1200);
    r.views.mineRowCreated(row, 'm4');
    r.sim.patch(r.clients);
    expect(r.clients.map((c) => has(c, 'mines', 'm4'))).toEqual([false, false, true]);
    const pA = r.clients[0]!.bytes;
    r.state.mines.delete('m4');
    r.mines.delete('m4');
    r.sim.patch(r.clients);
    expect(has(r.clients[2]!, 'mines', 'm4')).toBe(false);
    expect(r.clients[0]!.bytes - pA).toBeLessThanOrEqual(3); // pA never held it
  });
});

describe('Sensors B1d — owner rows per client view', () => {
  const ownersOf = (c: SimClient): string[] => {
    const rows = field(c, 'structureOwnerRows') as unknown as { forEach(cb: (v: { id: string }) => void): void } | undefined;
    const out: string[] = [];
    rows?.forEach((v) => out.push(v.id));
    return out.sort();
  };

  it('a joiner holds only its own owner entry; a base owner joins with its rows and stays while remembered', () => {
    const r = room();
    r.join();
    expect(r.clients.map(ownersOf)).toEqual([['pA'], ['pB'], ['pC']]);

    r.seen.get('pA')!.add('st-100'); // one NPC row seen
    r.beat();
    expect(ownersOf(r.clients[0]!)).toEqual(['npc:robots:b1', 'pA']);
    expect(ownersOf(r.clients[2]!)).toEqual(['pC']);

    r.seen.get('pA')!.delete('st-100'); // GONE, but in pA's memory list
    r.remembers.get('pA')!.push('npc:robots:b1');
    r.beat();
    expect(ownersOf(r.clients[0]!)).toEqual(['npc:robots:b1', 'pA']);

    r.remembers.get('pA')!.length = 0; // forgotten
    r.beat();
    expect(ownersOf(r.clients[0]!)).toEqual(['pA']);
  });

  it('an owner rides along with a mine row or a ship row the view holds', () => {
    const r = room();
    r.join();
    r.eyes.get('pC')!.push(-500); // pC's eye covers pB's mine m3
    r.shipSeen.get('pA')!.add('sb'); // pA is sent pB's ship
    r.beat();
    expect(ownersOf(r.clients[2]!)).toEqual(['pB', 'pC']);
    expect(ownersOf(r.clients[0]!)).toEqual(['pA', 'pB']);
  });

  it('a structure row placed between beats brings its owner entry', () => {
    const r = room();
    r.join();
    const st = new StructureState();
    st.ownerIdx = r.owners.intern('pD');
    r.state.structures.set('106', st);
    r.views.rowCreated(st, 'pD');
    r.sim.patch(r.clients);
    expect(r.clients.map(ownersOf)).toEqual([['pA'], ['pB'], ['pC']]); // pD has no client here
    const st2 = new StructureState();
    st2.ownerIdx = r.owners.intern('pC');
    r.state.structures.set('107', st2);
    r.views.rowCreated(st2, 'pC');
    r.sim.patch(r.clients);
    expect(has(r.clients[2]!, 'structures', '107')).toBe(true);
    expect(ownersOf(r.clients[2]!)).toEqual(['pC']);
  });

  it('a name change reaches holders only; the client resolves a row\'s owner from the owner rows', () => {
    const r = room();
    r.seen.get('pA')!.add('st-100');
    r.join();
    r.beat();
    const before = r.clients.map((c) => c.bytes);
    r.names.set('npc:robots:b1', 'Robots');
    r.owners.intern('npc:robots:b1');
    r.sim.patch(r.clients);
    expect(r.clients.map((c, i) => c.bytes - before[i]! > 3)).toEqual([true, false, false]);
    // What the client decodes is what `StructureRowSync` reads (`structureOwnerRows.test.ts`).
    const rows = field(r.clients[0]!, 'structureOwnerRows') as unknown as Map<string, { id: string; name: string }>;
    expect(rows.get(String(r.owners.indexOf('npc:robots:b1')))).toMatchObject({ id: 'npc:robots:b1', name: 'Robots' });
  });
});
