/* eslint-disable no-console -- a CLI: it reports on the console. */
/**
 * Sensors B2.2 perf gate (the StateView trial's go / no-go):
 *
 *   npx tsx --tsconfig tsconfig.server.json perf/structure-views.ts [--beats 30] [--citadel 400] [--churn 10]
 *
 * A big-base sector: an NPC citadel (`--citadel` rows, default 400) plus two
 * player bases of 50, and six clients on four sides. The same room state is
 * run twice through the real Colyseus schema encoder (`SerializerSim`, the
 * serializer's own branches; no sockets, no decode in the timed loop):
 *   - views:    `SensorsSectorState` + `StructureViews` (the B2.2 path);
 *   - no views: `SectorState` (today: every row to everyone).
 * Each beat (1 s) = one `StructureViews.sync()` (views only) + 20 patches
 * (the 50 ms patch rate). Every patch changes 20 rows' hull; every beat
 * changes every row's net power (the 1 Hz grid pulse) and, with views, moves
 * 10 % of the citadel in or out of each foreign side's picture.
 *
 * Prints ms per beat (sync, encode, total) and bytes per client per patch for
 * both cases. Timings are for comparison on one machine, never a gate.
 */
import { performance } from 'node:perf_hooks';
import { SectorState, StructureState } from '../src/server/rooms/schema/SectorState.js';
import { SensorsSectorState } from '../src/server/rooms/schema/sensorsSectorState.js';
import { SerializerSim, type SimClient } from '../src/server/sensors/schemaSerializerSim.js';
import { StructureViews, type ViewStructure } from '../src/server/sensors/structureViews.js';

const arg = (name: string, dflt: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const BEATS = arg('beats', 30);
const CITADEL = arg('citadel', 400);
const CHURN = arg('churn', 10); // % of the citadel moved in and out of each churning side's picture per beat
const PATCHES_PER_BEAT = 20;
const WARM_BEATS = 5;
const CLIENTS: readonly [string, string][] = [['s1', 'pA'], ['s2', 'pA'], ['s3', 'pB'], ['s4', 'pB'], ['s5', 'pC'], ['s6', 'pD']];
const OWNERS: readonly [string, number][] = [['npc:robots:citadel', CITADEL], ['pA', 50], ['pB', 50]];

interface Run { syncMs: number[]; encodeMs: number[]; patchMs: number[]; bytesPerPatch: number; rowsPerClient: number[] }

function run(views: boolean): Run {
  const state = views ? new SensorsSectorState() : new SectorState();
  const recs: ViewStructure[] = [];
  const rows: StructureState[] = [];
  let n = 1000;
  for (const [owner, count] of OWNERS) {
    for (let i = 0; i < count; i++) {
      const key = String(n++);
      const st = new StructureState();
      st.ownerIdx = 0; st.flags = 3; st.hpPct = 100; st.level = 1; st.netPower = 5;
      state.structures.set(key, st);
      rows.push(st);
      recs.push({ id: `st-${key}`, owner, stateKey: key });
    }
  }
  const clients: SimClient[] = CLIENTS.map(([sessionId]) => ({ sessionId, bytes: 0 }));
  const players = new Map(CLIENTS);
  // Each foreign side starts seeing the first half of the citadel; pA also sees pB's base.
  const seen = new Map<string, Set<string>>();
  for (const [, pid] of CLIENTS) seen.set(pid, new Set(recs.slice(0, CITADEL / 2).map((r) => r.id)));
  for (const r of recs) if (r.owner === 'pB') seen.get('pA')!.add(r.id);
  const sv = views ? new StructureViews({
    rows: () => state.structures, structures: () => recs, clients: () => clients,
    playerOf: (sid) => players.get(sid), sees: (side, id) => seen.get(side)!.has(id),
  }) : null;
  const sim = new SerializerSim(state);
  sim.patch([]); // the room ran empty: pending changes discarded
  for (const c of clients) { sim.join(c); if (sv) sv.ensure(c, players.get(c.sessionId)!); }
  sim.patch(clients); // settle the joins (decoded, so the counts below are real)
  sim.patch(clients);
  const rowsPerClient = clients.map((c) => (c.decoder!.state as unknown as SectorState).structures?.size ?? 0);
  for (const c of clients) c.decoder = undefined; // no client decode in the timed loop

  const out: Run = { syncMs: [], encodeMs: [], patchMs: [], bytesPerPatch: 0, rowsPerClient };
  let bytes = 0, patches = 0, cursor = 0;
  for (let beat = 0; beat < WARM_BEATS + BEATS; beat++) {
    const timed = beat >= WARM_BEATS;
    // The grid pulse: every row's net power moves.
    for (const st of rows) st.netPower = 5 + ((beat + st.hpPct!) % 7);
    let syncMs = 0;
    if (sv) {
      // Picture churn: CHURN % of the citadel leaves, the next CHURN % arrives, per foreign side.
      const step = Math.floor((CITADEL * CHURN) / 100);
      for (const [pid, set] of seen) {
        if (pid === 'pD') continue; // pD sees a steady half: no churn
        for (let i = 0; i < step; i++) {
          set.delete(recs[(cursor + i) % CITADEL]!.id);
          set.add(recs[(cursor + CITADEL / 2 + i) % CITADEL]!.id);
        }
      }
      cursor = (cursor + step) % CITADEL;
      const t0 = performance.now();
      sv.sync();
      syncMs = performance.now() - t0;
    }
    let encodeMs = 0;
    for (let p = 0; p < PATCHES_PER_BEAT; p++) {
      for (let k = 0; k < 20; k++) { const st = rows[(beat * 97 + p * 20 + k) % rows.length]!; st.hpPct = 50 + ((st.hpPct! + 1) % 50); }
      const before = clients.reduce((s, c) => s + c.bytes, 0);
      const t0 = performance.now();
      sim.patch(clients);
      const dt = performance.now() - t0;
      encodeMs += dt;
      if (timed) out.patchMs.push(dt);
      if (timed) { bytes += clients.reduce((s, c) => s + c.bytes, 0) - before; patches++; }
    }
    if (timed) { out.syncMs.push(syncMs); out.encodeMs.push(encodeMs); }
  }
  out.bytesPerPatch = bytes / patches / clients.length;
  return out;
}

const pct = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]!;
const fmt = (x: number): string => x.toFixed(3);

const off = run(false);
const on = run(true);
const total = (r: Run): number[] => r.syncMs.map((s, i) => s + r.encodeMs[i]!);
console.log(`structure views perf: ${CITADEL + 100} rows (citadel ${CITADEL} + 2 × 50), ${CLIENTS.length} clients on 4 sides, ${BEATS} beats × ${PATCHES_PER_BEAT} patches`);
for (const [name, r] of [['no views (today)', off], ['views (B2.2)', on]] as const) {
  console.log(`${name.padEnd(17)} sync p50 ${fmt(pct(r.syncMs, 0.5))} ms · encode/beat p50 ${fmt(pct(r.encodeMs, 0.5))} p95 ${fmt(pct(r.encodeMs, 0.95))} ms · total/beat p50 ${fmt(pct(total(r), 0.5))} p95 ${fmt(pct(total(r), 0.95))} ms · worst patch p99 ${fmt(pct(r.patchMs, 0.99))} max ${fmt(Math.max(...r.patchMs))} ms · ${r.bytesPerPatch.toFixed(0)} B/client/patch · rows per client ${r.rowsPerClient.join(',')}`);
}
