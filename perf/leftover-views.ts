/* eslint-disable no-console -- a CLI: it reports on the console. */
/**
 * Sensors B1d perf (mine rows and owner rows through the B2.2 StateView, the
 * point-event eye test and the held deaths), the sibling of `ship-views.ts`:
 *
 *   npx tsx --tsconfig tsconfig.server.json perf/leftover-views.ts [--beats 30] [--structures 400] [--mines 60] [--ships 200] [--churn 10]
 *
 * A citadel-sized sector: `--structures` NPC rows on one base owner plus 12
 * per client, `--mines` mines of the NPC base (two layers), `--ships` ship
 * rows on three sides, six clients (two per side, each flying one). Each
 * client's side sees half of the NPC base and `--churn` % of it moves in or
 * out per beat (so mines and the base owner come and go with their layer).
 * The same state is run through the real Colyseus encoder (`SerializerSim`):
 *   - no views:  `SectorState` (every row, mine and owner to everyone);
 *   - B1c hooks: `SensorsSectorState` + `StructureViews` with structure and
 *     ship rows only (mines and owner rows reach nobody: sync cost baseline);
 *   - B1d:       the same plus mine rows, owner rows and the memory owners.
 * Each beat = one `sync()` + 20 patches; every patch changes 20 ships' health.
 * Then the gate: `pointEvent` per call with a radar-only subject (the B1d eye
 * test) on the ship fixture, and the held-death round trip.
 *
 * Prints ms per beat and bytes per client per patch. Timings compare on one
 * machine; never a gate.
 */
import { performance } from 'node:perf_hooks';
import { Encoder } from '@colyseus/schema';
import { MineState, SectorState, ShipState, StructureState } from '../src/server/rooms/schema/SectorState.js';
import { SensorsSectorState } from '../src/server/rooms/schema/sensorsSectorState.js';
import { StructureOwnerTable } from '../src/server/rooms/structureOwnerTable.js';
import { SerializerSim, type SimClient } from '../src/server/sensors/schemaSerializerSim.js';
import { StructureViews, type ViewMine, type ViewStructure } from '../src/server/sensors/structureViews.js';
import { SideEventGate } from '../src/server/sensors/sideEventGate.js';
import { SHIP_FAR, shipWorld } from '../src/server/sensors/__fixtures__/shipWorld.js';
import type { Client } from 'colyseus';

const arg = (name: string, dflt: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const BEATS = arg('beats', 30);
const STRUCTURES = arg('structures', 400);
const MINES = arg('mines', 60);
const SHIPS = arg('ships', 200);
const CHURN = arg('churn', 10);
const PATCHES_PER_BEAT = 20;
Encoder.BUFFER_SIZE = 128 * 1024; // a citadel's full state is over the 8 KB default (the room raises it too)
const WARM_BEATS = 5;
const SIDES = ['core', 'robots', 'traders'] as const;
const CLIENTS: readonly [string, string][] = SIDES.flatMap((f, i) => [[`s${2 * i + 1}`, `npc:${f}:c${1}`], [`s${2 * i + 2}`, `npc:${f}:c2`]] as [string, string][]);
const BASE = 'npc:pirates:citadel';

type Mode = 'off' | 'b1c' | 'b1d';
interface Run { syncMs: number[]; encodeMs: number[]; bytesPerPatch: number; mines: number[]; owners: number[] }

function run(mode: Mode): Run {
  const state = mode === 'off' ? new SectorState() : new SensorsSectorState();
  const owners = new StructureOwnerTable(() => state, (o) => `name of ${o}`);
  const recs: ViewStructure[] = [];
  const base: string[] = [];
  let key = 100;
  const addRow = (owner: string): string => {
    const k = String(key++);
    const st = new StructureState();
    st.ownerIdx = owners.intern(owner); st.hpPct = 100; st.flags = 1; st.level = 1;
    state.structures.set(k, st);
    recs.push({ id: `st-${k}`, owner, stateKey: k });
    return `st-${k}`;
  };
  for (let i = 0; i < STRUCTURES; i++) base.push(addRow(BASE));
  for (const [, pid] of CLIENTS) for (let i = 0; i < 12; i++) addRow(pid);
  const mines = new Map<string, ViewMine>();
  for (let i = 0; i < MINES; i++) {
    const layerId = base[i % 2]!; // two layers
    mines.set(`m${i}`, { owner: BASE, layerId, x: 1000 + i * 50, y: 0 });
    const row = new MineState(); row.ownerIdx = owners.intern(BASE); row.x = 1000 + i * 50; row.y = 0;
    state.mines.set(`m${i}`, row);
  }
  const ships: ShipState[] = [];
  for (let i = 0; i < SHIPS; i++) {
    const side = SIDES[i % 3]!;
    const s = new ShipState();
    s.playerId = i < 6 ? `npc:${side}:c${i < 3 ? 1 : 2}` : `npc:${side}:ai${i}`; s.kind = 'fighter'; s.shipInstanceId = `ship-${i}`;
    state.ships.set(`ship-${i}`, s); ships.push(s);
  }
  const clients: SimClient[] = CLIENTS.map(([sessionId]) => ({ sessionId, bytes: 0 }));
  const players = new Map(CLIENTS);
  const flies = new Map<string, ShipState>();
  for (const s of ships) if (/:c[12]$/.test(s.playerId)) flies.set(s.playerId, s);
  // Each side sees half the base (a window that slides by `CHURN` % a beat).
  const seenFrom = new Map<string, number>(SIDES.map((s, i) => [s, (i * STRUCTURES) / 3]));
  const baseIdx = new Map(base.map((id, i) => [id, i]));
  const seesFast = (side: string, id: string): boolean => {
    const i = baseIdx.get(id);
    if (i === undefined) return false;
    return ((i - seenFrom.get(side)! + STRUCTURES) % STRUCTURES) < STRUCTURES / 2;
  };
  const sv = mode === 'off' ? null : new StructureViews({
    rows: () => state.structures, structures: () => recs, sees: seesFast,
    clients: () => clients, playerOf: (sid) => players.get(sid),
    shipRows: () => state.ships, hidesShip: (_side, k) => Number(k.slice(5)) % 2 === 0,
    activeShipOf: (pid) => flies.get(pid),
    ...(mode === 'b1d' ? {
      mineRows: () => state.mines, mines: () => mines,
      eyeCovers: () => false, owners: () => owners,
      forEachRememberedOwner: (_side: string, visit: (o: string) => void) => { visit(BASE); },
    } : {}),
  });
  const sim = new SerializerSim(state);
  sim.patch([]);
  for (const c of clients) { if (sv) sv.ensure(c, players.get(c.sessionId)!); sim.join(c); }
  sim.patch(clients);
  const st = (c: SimClient, f: string): number => ((c.decoder!.state as unknown as Record<string, { size: number } | undefined>)[f]?.size ?? 0);
  const out: Run = { syncMs: [], encodeMs: [], bytesPerPatch: 0, mines: clients.map((c) => st(c, 'mines')), owners: clients.map((c) => st(c, mode === 'off' ? 'structureOwners' : 'structureOwnerRows')) };
  for (const c of clients) c.decoder = undefined;
  let bytes = 0, patches = 0;
  for (let beat = 0; beat < WARM_BEATS + BEATS; beat++) {
    const timed = beat >= WARM_BEATS;
    for (const side of SIDES) seenFrom.set(side, (seenFrom.get(side)! + Math.floor((STRUCTURES * CHURN) / 100)) % STRUCTURES);
    let syncMs = 0;
    if (sv) { const t0 = performance.now(); sv.sync(); syncMs = performance.now() - t0; }
    let encodeMs = 0;
    for (let p = 0; p < PATCHES_PER_BEAT; p++) {
      for (let k = 0; k < 20; k++) { const s = ships[(beat * 97 + p * 20 + k) % ships.length]!; s.health = 50 + ((s.health + 1) % 50); }
      const before = clients.reduce((s, c) => s + c.bytes, 0);
      const t0 = performance.now();
      sim.patch(clients);
      encodeMs += performance.now() - t0;
      if (timed) { bytes += clients.reduce((s, c) => s + c.bytes, 0) - before; patches++; }
    }
    if (timed) { out.syncMs.push(syncMs); out.encodeMs.push(encodeMs); }
  }
  out.bytesPerPatch = bytes / patches / clients.length;
  return out;
}

/** The gate: µs per `pointEvent` with a radar-only subject (B1d eye test per recipient). */
function gateBench(): { pointUs: number; plainUs: number; heldUs: number } {
  const w = shipWorld(true);
  const clients = ['me', 'foe', 'third', 'p-new'].map((sessionId) => ({ sessionId, send: () => {} })) as unknown as Client[];
  const gate = new SideEventGate({
    enabled: () => true, viewFor: (pid) => w.s.structureViewFor(pid), clients: () => clients, playerOf: (sid) => sid,
    swarm: () => w.host.swarmRegistry as never, hullOf: (id) => w.hullOf(id), broadcast: () => {},
    eyeCovers: (side, x, y, r) => w.s.picture.sideEyeCovers(side, x, y, r),
    pointSubjectSeen: (side, id) => w.s.pointSubjectSeen(side, id),
  });
  w.locks.push(['me', 'p:foe']); // the foe is SEEN by my lock, not in my eyes
  w.beat();
  const msg = { type: 'shell_blast' };
  const N = 20_000;
  for (let i = 0; i < 2000; i++) gate.pointEvent('shell_blast', msg, SHIP_FAR, 0, 50, 'foe');
  let t0 = performance.now();
  for (let i = 0; i < N; i++) gate.pointEvent('shell_blast', msg, SHIP_FAR, 0, 50, 'foe');
  const pointUs = ((performance.now() - t0) * 1000) / N;
  t0 = performance.now();
  for (let i = 0; i < N; i++) gate.route('shield', { type: 'shield', targetId: 'foe' });
  const plainUs = ((performance.now() - t0) * 1000) / N;
  // Held death round trip (hold + deliver), on the structure fixture's path.
  t0 = performance.now();
  const M = 2000;
  for (let i = 0; i < M; i++) { gate.deathLearned('me', 999_999); }
  const heldUs = ((performance.now() - t0) * 1000) / M;
  return { pointUs, plainUs, heldUs };
}

const pct = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]!;
const fmt = (x: number): string => x.toFixed(3);
console.log(`leftover views perf: ${STRUCTURES} NPC rows + ${CLIENTS.length * 12} player rows, ${MINES} mines, ${SHIPS} ships, ${CLIENTS.length} clients, churn ${CHURN} %, ${BEATS} beats × ${PATCHES_PER_BEAT} patches`);
for (const [name, mode] of [['no views', 'off'], ['B1c hooks', 'b1c'], ['B1d', 'b1d']] as const) {
  const r = run(mode);
  const total = r.syncMs.map((s, i) => s + r.encodeMs[i]!);
  console.log(`${name.padEnd(10)} sync p50 ${fmt(pct(r.syncMs, 0.5))} p95 ${fmt(pct(r.syncMs, 0.95))} ms · encode/beat p50 ${fmt(pct(r.encodeMs, 0.5))} ms · total/beat p50 ${fmt(pct(total, 0.5))} p95 ${fmt(pct(total, 0.95))} ms · ${r.bytesPerPatch.toFixed(0)} B/client/patch · mines per client ${r.mines.join(',')} · owners per client ${r.owners.join(',')}`);
}
const g = gateBench();
console.log(`gate: pointEvent with a radar-only subject ${g.pointUs.toFixed(2)} µs/call (4 clients) · a plain ship event ${g.plainUs.toFixed(2)} µs/call · deathLearned miss ${g.heldUs.toFixed(2)} µs/call`);
