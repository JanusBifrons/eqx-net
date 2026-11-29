/**
 * RTS command layer — wingmen actually win a fight they should win.
 *
 * Reported while filming the RTS shot (room `showcase-rts`,
 * `showcase/shots/rtsCommand.ts`, 2026-11-14): "5 player-owned AI-flown
 * fighters set to Hunt + Aggressive vs 3 robot cubes: all 5 die in ~16 s,
 * kill only 1 cube. Several switch to 'Retreating' while hull 100 %."
 *
 * Control experiment (same room, same positions): 5 NPC fighters of the
 * drones side beat the same 3 cubes in ~9 s, losing 1, landing 51 hits.
 * The wingmen landed 2 hits on the cubes and 29 on EACH OTHER. Causes:
 *   1. `PlayerFireResolver.fireHull` read the shooter pose from the lag-comp
 *      ring; a scene / restored hull is registered there but never recorded,
 *      so it read (0, 0, angle 0): every bolt left the world ORIGIN heading
 *      north (through the wingmen parked near it);
 *   2. the brain never pointed the nose at what it was fighting: it flew the
 *      stand-off velocity, so a fixed forward gun rarely bore (and backing off
 *      from a closing cube turned its tail to it, 180° off);
 *   3. morale counted SHIELD damage as hull damage, so a few shield hits
 *      rolled a retreat at hull 100 %.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { SHOWCASE_RTS_OPTS } from '../../../src/server/rooms/showcaseRooms.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { HostileDroneBehaviour } from '../../../src/core/ai/HostileDroneBehaviour.js';
import { MORALE_OUTCOME } from '../../../src/core/ai/tactics/morale.js';

describe('SectorRoom integration — wingmen vs robot cubes (RTS take)', () => {
  let harness: SectorTestHarness | undefined;

  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  // RTS Part B slice 6 (Hunt) fixed the chase: every run kills all three cubes (32–49 s; 8 runs).
  // Squadmate-hit bar (owner decision 2026-11-15): owned AI-flown ships must hit each other no more
  // often than the AI pilots' own fighters do in the same fight. Baseline, 8 runs each, this scene
  // (5 fighters vs the 3 showcase-rts robot cubes), squadmate hits per fight:
  //   AI-pilot drone fighters: 1,2,2,0,5,2,2,2 (mean 2.1, max 5)
  //   owned ships:             2,4,3,5,2,3,2,0 (mean 2.6)
  // The limit is the AI fighters' per-fight max (5): "no worse than the AI pilots' own fighters",
  // not a loosening for convenience. The integration harness is not lockstep (room loop and physics
  // worker run on separate clocks; see DETERMINISM.md), so outcomes vary run to run.
  it('five hunting, aggressive wingmen kill three robot cubes without shooting each other', async () => {
    harness = await bootSectorTestServer(structuredClone(SHOWCASE_RTS_OPTS) as unknown as Record<string, unknown>);
    const pid = randomUUID();
    const client = await harness.connectAs(pid, { shipKind: 'fighter', startMode: 'command' });
    client.send('client_ready', { type: 'client_ready' });
    await harness.events.waitFor({ tag: 'command_start', where: (d) => d['playerId'] === pid }, 5_000);
    await harness.advance(500);
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    const internals = room._internals;
    const ids = [...state.ships.values()]
      .filter((s) => s.playerId === pid && internals.fleet.ordersOf(s.shipInstanceId) !== null)
      .map((s) => s.shipInstanceId);
    expect(ids.length).toBeGreaterThanOrEqual(5);
    const robots = [...internals.swarmRegistry.all()].filter((r) => r.shipKind.startsWith('robot-')).map((r) => r.id);
    expect(robots).toHaveLength(3);

    // Count who hits whom (the room's one damage choke point).
    const r = room as unknown as { applyDamage: (t: string, s: string, d: number, x?: number, y?: number) => void };
    const orig = r.applyDamage.bind(room);
    const own = new Set(ids);
    let wingOnRobot = 0;
    const hitBy = new Map<string, number>(); const boltBy = new Map<string, number>();
    let wingOnWing = 0;
    r.applyDamage = (t, s, d, x, y) => {
      if (own.has(s) && robots.includes(t)) { wingOnRobot++; hitBy.set(s, (hitBy.get(s) ?? 0) + 1); }
      if (own.has(s) && own.has(t)) wingOnWing++;
      orig(t, s, d, x, y);
    };
    // Where each wingman bolt starts, relative to the hull that fired it.
    const pipe = (room as unknown as { projectiles: { spawn: (o: string, x: number, y: number, ...rest: unknown[]) => void } }).projectiles;
    const poses = (room as unknown as { lingeringPoseCache: Map<string, { x: number; y: number }> }).lingeringPoseCache;
    const origSpawn = pipe.spawn.bind(pipe);
    let bolts = 0;
    let worstOrigin = 0;
    pipe.spawn = (o, x, y, ...rest) => {
      const p = poses.get(o);
      if (own.has(o) && p !== undefined) {
        bolts++; boltBy.set(o, (boltBy.get(o) ?? 0) + 1);
        worstOrigin = Math.max(worstOrigin, Math.hypot(x - p.x, y - p.y));
      }
      origSpawn(o, x, y, ...rest);
    };

    // The take: move the group north, then Hunt + Aggressive.
    client.send('fleet_order', { type: 'fleet_order', shipIds: ids, kind: 'move', x: 200, y: 700 });
    await harness.advance(4000);
    internals.fleet.setMode(pid, ids, 'hunt');
    internals.fleet.setStance(pid, ids, 'aggressive');

    const robotsLeft = (): number => robots.filter((id) => internals.swarmHealth.has(id)).length;
    // A runtime ceiling (80 s), not a kill-time gate (slice 6 measured 32–49 s).
    // TEMP CI probe (#1415): CI-only loss; dump the fight every 5 s.
    const dump = (i: number): void => {
      const w = ids.map((id) => {
        const p = poses.get(id); const b = internals.aiBrainOf(id) as unknown as Record<string, () => unknown> | null;
        const call = (k: string): unknown => (b !== null && typeof b[k] === "function" ? b[k]!() : "-");
        return `${id.slice(-1)}:${state.ships.get(id)?.alive === true ? "A" : "D"}@${Math.round(p?.x ?? NaN)},${Math.round(p?.y ?? NaN)} st=${String(call("getState"))} mv=${String(call("getManoeuvre"))} tg=${String(call("getTargetId"))} hunt=${String(call("isHunting"))} fl=${String(call("getFlockLeaderId"))} tr=${String(call("getTravelState"))} ord=${internals.fleet.ordersOf(id)?.order?.kind ?? "none"} b=${boltBy.get(id) ?? 0} h=${hitBy.get(id) ?? 0} en=${String(call("getEnergyFrac"))} hold=${String(call("isHoldingFire"))} wm=${String(call("getWeaponMode"))} lk=${JSON.stringify(internals.locksOf(id) ?? null)}`;
      }).join(" | ");
      const rb = robots.map((id) => { const q = internals.swarmPose(id); return `${id}:${internals.swarmHealth.get(id) ?? "dead"}@${Math.round(q?.x ?? NaN)},${Math.round(q?.y ?? NaN)}`; }).join(" ");
      console.log(`WFR t=${i / 2}s hits=${wingOnRobot}/${wingOnWing} ${rb} || ${w}`);
    };
    for (let i = 0; i < 160 && robotsLeft() > 0; i++) { if (i % 10 === 0) dump(i); await harness.advance(500); }
    dump(-2);

    const alive = ids.filter((id) => state.ships.get(id)?.alive === true).length;
    expect(bolts).toBeGreaterThan(0);
    // A scene / restored hull is registered in the lag-comp ring but never
    // recorded there; its "rewound" pose read back (0, 0, angle 0), so every
    // bolt left the world origin heading north.
    expect(worstOrigin, 'every wingman bolt leaves its own hull').toBeLessThan(150);
    expect({ robotsLeft: robotsLeft(), wingOnRobot, wingOnWing, alive }).toMatchObject({ robotsLeft: 0 });
    expect(wingOnRobot, 'the wingmen land their shots on the cubes').toBeGreaterThanOrEqual(20);
    expect(wingOnWing, 'and never shoot each other').toBeLessThanOrEqual(5);
    expect(alive, 'five fighters beat three cubes (the NPC control loses 1; before the fix all 5 died)').toBeGreaterThanOrEqual(2);
  }, 120_000);

  // RTS Part B slice 4: the hit's hull loss reaches the AI pilot brain's morale
  // through `AiController.noteDamage`; an owned ship's roll is always Fight on.
  it('shield hits alone never roll morale; hull loss still does (and the owned ship fights on)', async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
    const pid = randomUUID();
    const client = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: 0, spawnY: 0 });
    const room = harness.getServerRoom()! as unknown as SectorRoom;
    const state = room.state as SectorState;
    let sid = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) sid = s.shipInstanceId;
    client.send('spectate', { type: 'spectate' });
    await harness.advance(300);
    const internals = room._internals;
    expect(internals.fleet.isAttached(sid)).toBe(true);
    expect(internals.spawnTestDrone('pest', 0, 900, 'fighter')).toBe(true);
    const ship = state.ships.get(sid)!;
    const brain = internals.aiBrainOf(sid);
    expect(brain).toBeInstanceOf(HostileDroneBehaviour);
    const pilot = brain as HostileDroneBehaviour;
    expect(ship.shield, 'precondition: a full shield').toBeGreaterThan(ship.maxHealth * 0.6);

    // 60 % of max hull in shield hits inside one second: the burst trigger
    // (20 % of max hull in 2 s) would fire if shield damage counted.
    const hit = Math.round(ship.maxHealth * 0.15);
    for (let i = 0; i < 4; i++) {
      internals.applyDamage(sid, 'pest', hit);
      await harness.advance(150);
    }
    expect(ship.health, 'precondition: the shield took every hit').toBe(ship.maxHealth);
    expect(pilot.getLastMoraleOutcome(), 'no morale roll on shield damage').toBe(-1);

    // Shield gone: the next blows land on the hull and the burst trigger rolls.
    for (let i = 0; i < 8 && ship.health > ship.maxHealth * 0.6; i++) {
      internals.applyDamage(sid, 'pest', hit);
      await harness.advance(100);
    }
    expect(ship.health).toBeLessThan(ship.maxHealth);
    // The roll happens at the brain's next decision.
    for (let i = 0; i < 10 && pilot.getLastMoraleOutcome() === -1; i++) await harness.advance(100);
    expect(pilot.getLastMoraleOutcome(), 'hull loss rolls the morale die: an owned ship fights on').toBe(MORALE_OUTCOME.FightOn);
    await harness.disconnectClient(client);
  }, 60_000);
});
