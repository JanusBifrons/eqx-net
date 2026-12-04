/* eslint-disable no-console -- a CLI: it reports on the console. */
/**
 * Sensors B1c perf (ship rows through the B2.2 StateView), the sibling of
 * `structure-views.ts`:
 *
 *   npx tsx --tsconfig tsconfig.server.json perf/ship-views.ts [--beats 30] [--ships 200] [--churn 10]
 *
 * `--ships` ShipState rows on three sides (a third each), six clients (two
 * per side, each flying one of its side's ships). The same room state is run
 * twice through the real Colyseus schema encoder (`SerializerSim`; no sockets,
 * no decode in the timed loop):
 *   - views:    `SensorsSectorState` + `StructureViews` with ship rows (B1c);
 *   - no views: `SectorState` (every row to everyone).
 * Each beat (1 s) = one `StructureViews.sync()` (views only) + 20 patches
 * (the 50 ms patch rate), each patch preceded by every client's per-snapshot
 * `ensure` (the flown-hull check). Every patch changes 20 ships' health;
 * with views, each side starts seeing half of each other side's ships and
 * `--churn` % of the foreign ships move in or out of its verdict per beat.
 *
 * Prints ms per beat (sync, ensure, encode, total) and bytes per client per
 * patch. Timings are for comparison on one machine, never a gate.
 */
import { performance } from 'node:perf_hooks';
import { SectorState, ShipState } from '../src/server/rooms/schema/SectorState.js';
import { SensorsSectorState } from '../src/server/rooms/schema/sensorsSectorState.js';
import { SerializerSim, type SimClient } from '../src/server/sensors/schemaSerializerSim.js';
import { StructureViews } from '../src/server/sensors/structureViews.js';

const arg = (name: string, dflt: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const BEATS = arg('beats', 30);
const SHIPS = arg('ships', 200);
const CHURN = arg('churn', 10);
const PATCHES_PER_BEAT = 20;
const WARM_BEATS = 5;
const SIDES = ['core', 'robots', 'traders'] as const;
const CLIENTS: readonly [string, string][] = SIDES.flatMap((f, i) => [[`s${2 * i + 1}`, `npc:${f}:c1`], [`s${2 * i + 2}`, `npc:${f}:c2`]] as [string, string][]);

interface Run { syncMs: number[]; ensureMs: number[]; encodeMs: number[]; patchMs: number[]; bytesPerPatch: number; rowsPerClient: number[] }

function run(views: boolean): Run {
  const state = views ? new SensorsSectorState() : new SectorState();
  const keys: string[] = [];
  const sideOfKey = new Map<string, string>();
  const rows: ShipState[] = [];
  for (let i = 0; i < SHIPS; i++) {
    const side = SIDES[i % 3]!;
    const key = `ship-${i}`;
    const s = new ShipState();
    s.playerId = i < 6 ? `npc:${side}:c${i < 3 ? 1 : 2}` : `npc:${side}:ai${i}`; // ships 0-5: the six clients' own
    s.kind = 'fighter'; s.displayName = `pilot ${i}`; s.shipInstanceId = key;
    state.ships.set(key, s);
    keys.push(key); rows.push(s); sideOfKey.set(key, side);
  }
  const flies = new Map<string, ShipState>();
  for (const s of rows) if (s.playerId.endsWith(':c1') || s.playerId.endsWith(':c2')) flies.set(s.playerId, s);
  const clients: SimClient[] = CLIENTS.map(([sessionId]) => ({ sessionId, bytes: 0 }));
  const players = new Map(CLIENTS);
  // Each side's verdict SHOWS a set of foreign keys; it starts at half of them.
  const shown = new Map<string, Set<string>>();
  const foreign = new Map<string, string[]>();
  for (const side of SIDES) {
    const f = keys.filter((k) => sideOfKey.get(k) !== side);
    foreign.set(side, f);
    shown.set(side, new Set(f.slice(0, f.length / 2)));
  }
  const sv = views ? new StructureViews({
    rows: () => state.structures, structures: () => [], sees: () => false,
    clients: () => clients, playerOf: (sid) => players.get(sid),
    shipRows: () => state.ships,
    hidesShip: (side, key) => !shown.get(side)!.has(key),
    activeShipOf: (pid) => flies.get(pid),
  }) : null;
  const sim = new SerializerSim(state);
  sim.patch([]);
  for (const c of clients) { if (sv) sv.ensure(c, players.get(c.sessionId)!); sim.join(c); }
  sim.patch(clients);
  sim.patch(clients);
  const rowsPerClient = clients.map((c) => (c.decoder!.state as unknown as SectorState).ships?.size ?? 0);
  for (const c of clients) c.decoder = undefined;

  const out: Run = { syncMs: [], ensureMs: [], encodeMs: [], patchMs: [], bytesPerPatch: 0, rowsPerClient };
  let bytes = 0, patches = 0, cursor = 0;
  for (let beat = 0; beat < WARM_BEATS + BEATS; beat++) {
    const timed = beat >= WARM_BEATS;
    let syncMs = 0;
    if (sv) {
      for (const side of SIDES) {
        const f = foreign.get(side)!, set = shown.get(side)!, step = Math.floor((f.length * CHURN) / 100);
        for (let i = 0; i < step; i++) {
          set.delete(f[(cursor + i) % f.length]!);
          set.add(f[(cursor + Math.floor(f.length / 2) + i) % f.length]!);
        }
      }
      cursor += Math.floor(((SHIPS * 2) / 3) * CHURN / 100);
      const t0 = performance.now();
      sv.sync();
      syncMs = performance.now() - t0;
    }
    let encodeMs = 0, ensureMs = 0;
    for (let p = 0; p < PATCHES_PER_BEAT; p++) {
      for (let k = 0; k < 20; k++) { const s = rows[(beat * 97 + p * 20 + k) % rows.length]!; s.health = 50 + ((s.health + 1) % 50); }
      if (sv) {
        const t1 = performance.now();
        for (const c of clients) sv.ensure(c, players.get(c.sessionId)!);
        ensureMs += performance.now() - t1;
      }
      const before = clients.reduce((s, c) => s + c.bytes, 0);
      const t0 = performance.now();
      sim.patch(clients);
      const dt = performance.now() - t0;
      encodeMs += dt;
      if (timed) { out.patchMs.push(dt); bytes += clients.reduce((s, c) => s + c.bytes, 0) - before; patches++; }
    }
    if (timed) { out.syncMs.push(syncMs); out.ensureMs.push(ensureMs); out.encodeMs.push(encodeMs); }
  }
  out.bytesPerPatch = bytes / patches / clients.length;
  return out;
}

const pct = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]!;
const fmt = (x: number): string => x.toFixed(3);

const off = run(false);
const on = run(true);
const total = (r: Run): number[] => r.syncMs.map((s, i) => s + r.ensureMs[i]! + r.encodeMs[i]!);
console.log(`ship views perf: ${SHIPS} ship rows on 3 sides, ${CLIENTS.length} clients, churn ${CHURN} %, ${BEATS} beats × ${PATCHES_PER_BEAT} patches`);
for (const [name, r] of [['no views (today)', off], ['views (B1c)', on]] as const) {
  console.log(`${name.padEnd(17)} sync p50 ${fmt(pct(r.syncMs, 0.5))} ms · ensure/beat p50 ${fmt(pct(r.ensureMs, 0.5))} ms · encode/beat p50 ${fmt(pct(r.encodeMs, 0.5))} p95 ${fmt(pct(r.encodeMs, 0.95))} ms · total/beat p50 ${fmt(pct(total(r), 0.5))} p95 ${fmt(pct(total(r), 0.95))} ms · worst patch p99 ${fmt(pct(r.patchMs, 0.99))} ms · ${r.bytesPerPatch.toFixed(0)} B/client/patch · rows per client ${r.rowsPerClient.join(',')}`);
}
