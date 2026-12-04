/**
 * Trailer B6 (owner, 2026-12-04, beat 1 review): "the wing formation doesn't
 * look great, too loose and jerky". A V of four fighters escorting the
 * fighter the owner flies (a scene `fleet` step, `mode: 'escort'`, wedge, as
 * the trailer room builds it) holds a TIGHT V while the pilot flies at full
 * throttle, and keeps its noses near the course through a weave.
 *
 * Measured before the fix (same script): the inner pair ~330 u and the outer
 * ~700 u behind the leader; through a weave the noses 36° off the course.
 * After, over several runs: the outer pair 316-380 u, the weave 12-15° off.
 * Fix: an escort's slots at FLOCK_ESCORT_SPACING_FRAC
 * of the group-Move spacing, and the sideways slot correction capped beside a
 * moving leader (FLOCK_SLOT_ACROSS_TAN), flockMode.ts.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';

interface Pose { x: number; y: number; vx: number; vy: number; angle: number; angvel: number }

const SPAWN = { x: 0, y: 0 };
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

describe('escort V on a pilot at full throttle', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => { if (harness) await harness.cleanup(); harness = undefined; }, 15_000);

  it('holds a tight V and flies it smoothly, straight and through a weave', { timeout: 120_000 }, async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'test-escort-v', testMode: true, droneCount: 0, asteroidConfig: [], maxClients: 2,
      defaultSpawnX: SPAWN.x, defaultSpawnY: SPAWN.y,
      sceneScript: [{ atMs: 0, action: 'fleet', tag: 'v', kind: 'fighter', count: 4, x: SPAWN.x, y: SPAWN.y - 400, spread: 200, mode: 'escort', shape: 'wedge', stance: 'aggressive' }],
    });
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: SPAWN.x, spawnY: SPAWN.y });
    const room = harness.getServerRoom()!;
    const state = room.state as SectorState;
    await harness.advance(3000);
    let lead = '';
    const wing: string[] = [];
    for (const [, s] of state.ships) {
      if (s.playerId !== pid) continue;
      if (s.isActive) lead = s.shipInstanceId; else wing.push(s.shipInstanceId);
    }
    expect(wing.length, 'four wingmen').toBe(4);
    const r = room as unknown as { wingmen: { entityPoseInto: (id: string, out: Pose) => boolean } };
    const lp: Pose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
    const wp: Pose = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };

    // Per sample: each wingman's nose off the leader's course, whether it is
    // turning, a turn the other way from its last one (a flip), and its gap.
    const stat = { n: 0, off: 0, flips: 0, gaps: [] as number[] };
    const lastSign = new Map<string, number>();
    const sample = (): void => {
      r.wingmen.entityPoseInto(lead, lp);
      const course = Math.atan2(-lp.vx, lp.vy);
      wing.forEach((id, i) => {
        r.wingmen.entityPoseInto(id, wp);
        stat.n++; stat.off += Math.abs(wrap(wp.angle - course));
        const sg = Math.sign(Math.round(wp.angvel * 10));
        const prev = lastSign.get(id) ?? 0;
        if (sg !== 0 && prev !== 0 && sg !== prev) stat.flips++;
        if (sg !== 0) lastSign.set(id, sg);
        stat.gaps[i] = Math.max(stat.gaps[i] ?? 0, Math.hypot(wp.x - lp.x, wp.y - lp.y));
      });
    };
    const take = (): { offDeg: number; flips: number; gaps: number[] } => {
      const out = { offDeg: (stat.off / stat.n) * 180 / Math.PI, flips: stat.flips, gaps: stat.gaps.map(Math.round).sort((a, b) => a - b) };
      stat.n = 0; stat.off = 0; stat.flips = 0; stat.gaps = []; lastSign.clear();
      return out;
    };

    // Full throttle straight for 6 s; measure the last 4 s.
    for (let i = 0; i < 120; i++) { harness.sendThrust(client); await harness.advance(50); if (i >= 40) sample(); }
    const straight = take();
    // A weave through debris: ~60° left, 2 s on, ~60° right, 2 s on, twice.
    for (let k = 0; k < 4; k++) {
      const left = k % 2 === 0;
      for (let i = 0; i < 40; i++) {
        const turn = i < 5;
        client.send('input', { type: 'input', tick: 0, thrust: true, turnLeft: turn && left, turnRight: turn && !left });
        await harness.advance(50);
        sample();
      }
    }
    const weave = take();
    const msg = `straight ${straight.offDeg.toFixed(1)}° off, ${straight.flips} flips, gaps ${straight.gaps.join('/')}; weave ${weave.offDeg.toFixed(1)}° off, ${weave.flips} flips, gaps ${weave.gaps.join('/')}`;

    // Old code: outer pair ~700 u back, weave ~36° off. Straight-line nose
    // error and turn flips are reported, not gated: they swing run to run
    // (2-6°, 2-31 flips on the same code, the pilot's timing on a busy host).
    expect(straight.gaps[3]!, `the V is tight on the leader (${msg})`).toBeLessThan(480);
    expect(weave.offDeg, `noses near the course through the weave (${msg})`).toBeLessThan(22);
    expect(weave.gaps[3]!, `the V holds together through the weave (${msg})`).toBeLessThan(520);
    await harness.disconnectClient(client);
  });
});
