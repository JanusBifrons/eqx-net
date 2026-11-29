/**
 * Empty-sectors S6b: calibrate the off-screen fight resolver against real
 * fights (Starsector method: run the same matchups for real and through the
 * resolver, compare winners and losses, tune `OffscreenFightOptions`).
 *
 * Opt-in measurement, never on CI: `EQX_CALIBRATE=1`. Prints a table of real
 * vs resolver per matchup (win share, survivors per side, game seconds); it
 * asserts nothing about balance (CLAUDE.md "gate on counts, compare timings":
 * this is a comparison). Run through the heavy queue:
 *   pnpm heavy run --kind other --minutes 25 -- \
 *     cross-env EQX_CALIBRATE=1 vitest run --config vitest.integration.config.ts offscreenFightCalibration
 *
 * Real fights: two drone lines 3000 u apart, every cross-side pair marked
 * hostile (re-marked every 10 s, as the battle rooms do), real AI, real
 * morale. A ship alive but past `FIGHT_RADIUS` from the start centre has fled.
 */
import { describe, it, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { resolveFight, type FightShipInput } from '../../../src/server/livingworld/offscreenFight.js';

interface Matchup { a: string; na: number; b: string; nb: number }
// Cross-allegiance pairs: real fights are allegiance fights on sight (drones vs
// robots vs patrol); two drone-allegiance lines never engage, even marked.
const MATCHUPS: Matchup[] = [
  { a: 'fighter', na: 3, b: 'robot-square', nb: 3 },
  { a: 'fighter', na: 5, b: 'robot-square', nb: 2 },
  { a: 'gunship', na: 2, b: 'robot-circle', nb: 4 },
  { a: 'heavy', na: 2, b: 'robot-hexagon', nb: 3 },
  { a: 'interceptor', na: 3, b: 'patrol-fighter', nb: 2 },
  { a: 'robot-hexagon', na: 2, b: 'patrol-fighter', nb: 4 },
];
const RUNS = Number(process.env['EQX_CALIBRATE_RUNS'] ?? 5);
const RESOLVER_SEEDS = 200;
const GAP = 3000;
const FIGHT_RADIUS = 12_000;
const LIMIT_GAME_MS = 180_000;
const TIME_SCALE = 4;

interface Room {
  _internals: {
    swarmRegistry: { all(): Iterable<{ id: string; kind: number; shipKind?: string }> };
    swarmPose: (id: string) => { x: number; y: number } | null;
    swarmHealth: Map<string, number>;
  };
  aiController: { markHostile(id: string, other: string, tick: number): void };
  serverTick: number;
  gameClock: { now(): number };
}

interface Outcome { winner: 0 | 1 | null; aLeft: number; bLeft: number; gameS: number; firstHitS: number }

async function realFight(m: Matchup, run: number): Promise<{ o: Outcome; h: SectorTestHarness }> {
  const poses: { kind: string; x: number; y: number; angle: number }[] = [];
  for (let i = 0; i < m.na; i++) poses.push({ kind: m.a, x: -GAP / 2, y: (i - (m.na - 1) / 2) * 300 + run * 7, angle: Math.PI / 2 });
  for (let i = 0; i < m.nb; i++) poses.push({ kind: m.b, x: GAP / 2, y: (i - (m.nb - 1) / 2) * 300 - run * 7, angle: -Math.PI / 2 });
  const h = await bootSectorTestServer({
    sectorKey: null, droneCount: 0, testMode: true, asteroidConfig: [],
    dronePoses: poses.map((p) => ({ ...p, kind: p.kind as never })),
    defaultSpawnX: 0, defaultSpawnY: 40_000, timeScale: TIME_SCALE,
  });
  await h.connectAs(randomUUID());
  const room = h.getServerRoom() as unknown as Room;
  const recs = [...room._internals.swarmRegistry.all()].filter((r) => r.kind === 1);
  const sideOf = new Map<string, 0 | 1>();
  for (const r of recs) {
    const p = room._internals.swarmPose(r.id)!;
    sideOf.set(r.id, p.x < 0 ? 0 : 1);
  }
  const ids = [...sideOf.keys()];
  const mark = (): void => {
    for (const x of ids) for (const y of ids) if (sideOf.get(x) !== sideOf.get(y)) room.aiController.markHostile(x, y, room.serverTick);
  };
  const t0 = room.gameClock.now();
  let lastMark = -Infinity;
  const left = (): [number, number] => {
    let a = 0, b = 0;
    for (const id of ids) {
      const p = room._internals.swarmPose(id);
      if (!p || Math.hypot(p.x, p.y) > FIGHT_RADIUS) continue;
      if (sideOf.get(id) === 0) a++; else b++;
    }
    return [a, b];
  };
  const hp0 = new Map(ids.map((id) => [id, room._internals.swarmHealth.get(id) ?? 0]));
  let firstHit = -1;
  let [a, b] = left();
  while (room.gameClock.now() - t0 < LIMIT_GAME_MS) {
    if (room.gameClock.now() - lastMark > 10_000) { mark(); lastMark = room.gameClock.now(); }
    await h.advance(250);
    if (firstHit < 0 && ids.some((id) => (room._internals.swarmHealth.get(id) ?? 0) < hp0.get(id)!)) firstHit = room.gameClock.now() - t0;
    [a, b] = left();
    if (a === 0 || b === 0) break;
  }
  const winner = a > 0 && b === 0 ? 0 : b > 0 && a === 0 ? 1 : null;
  return { o: { winner, aLeft: a, bLeft: b, gameS: (room.gameClock.now() - t0) / 1000, firstHitS: firstHit / 1000 }, h };
}

function resolverFight(m: Matchup, seed: number): Outcome {
  const sa: FightShipInput[] = [];
  const sb: FightShipInput[] = [];
  for (let i = 0; i < m.na; i++) sa.push({ id: `a${i}-${seed}`, kind: m.a });
  for (let i = 0; i < m.nb; i++) sb.push({ id: `b${i}-${seed}`, kind: m.b });
  const f = resolveFight(sa, sb, seed);
  let aLeft = 0, bLeft = 0;
  for (const s of f.ships) if (s.state === 'fighting' || s.state === 'fallingBack') { if (s.side === 0) aLeft++; else bLeft++; }
  return { winner: f.winner, aLeft, bLeft, gameS: (f.round * f.opts.roundMs) / 1000, firstHitS: 0 };
}

function row(label: string, os: readonly Outcome[]): string {
  const n = os.length;
  const wa = os.filter((o) => o.winner === 0).length / n;
  const wb = os.filter((o) => o.winner === 1).length / n;
  const avg = (f: (o: Outcome) => number): string => (os.reduce((s, o) => s + f(o), 0) / n).toFixed(1);
  return `${label.padEnd(9)} A wins ${(wa * 100).toFixed(0).padStart(3)}%  B wins ${(wb * 100).toFixed(0).padStart(3)}%  A left ${avg((o) => o.aLeft)}  B left ${avg((o) => o.bLeft)}  ${avg((o) => o.gameS)} s (first hull hit ${avg((o) => o.firstHitS)} s)`;
}

describe.runIf(process.env['EQX_CALIBRATE'] === '1')('off-screen fight calibration (empty-sectors S6b)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  for (const m of MATCHUPS) {
    it(`${m.na} ${m.a} vs ${m.nb} ${m.b}`, { timeout: 30 * 60_000 }, async () => {
      const real: Outcome[] = [];
      for (let r = 0; r < RUNS; r++) {
        const { o, h } = await realFight(m, r);
        harness = h;
        real.push(o);
        await h.cleanup();
        harness = undefined;
      }
      const sim: Outcome[] = [];
      for (let s = 0; s < RESOLVER_SEEDS; s++) sim.push(resolverFight(m, s));
      console.log(`CALIB ${m.na} ${m.a} vs ${m.nb} ${m.b}\n  ${row('real', real)}\n  ${row('resolver', sim)}`);
    });
  }
});
