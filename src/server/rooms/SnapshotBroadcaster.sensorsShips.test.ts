/**
 * Sensors B1: the snapshot per side (sensors rooms only). Counts what each
 * recipient is sent: `states` entries (pilots and parked / AI-flown hulls),
 * the `drones[]` slice, `boostingIds`, bolts and missiles. Own, side's and
 * allied ships always; another side's only while SEEN or FADING; a capital
 * always (S9 owner pick); switch off byte-identical. Also prints the cost at
 * ~200 ships and 6 clients on 3 sides (never asserted: counts only).
 * Guide: docs/architecture/sensors.md "B1 ships per side".
 */
import { describe, expect, it, vi } from 'vitest';
import { Packr } from '@colyseus/msgpackr';
import type { Client, ClientArray } from 'colyseus';
import type { Logger } from 'pino';
import type { MapSchema } from '@colyseus/schema';
import { SnapshotBroadcaster, type SnapshotBroadcasterDeps } from './SnapshotBroadcaster.js';
import type { ShipPhysicsState } from '../../core/physics/World.js';
import type { ShipState } from './schema/SectorState.js';
import type { SnapshotMessage } from '../../shared-types/messages.js';
import { slotBase, SLOT_X_OFF, SLOT_Y_OFF } from '../../shared-types/sabLayout.js';
import { SWARM_KIND_DRONE } from '../../shared-types/swarmWireFormat.js';
import { SensorSubsystem, type SensorHost } from './SensorSubsystem.js';
import { SHIP_EYE, SHIP_FAR, shipWorld, type ShipWorld } from '../sensors/__fixtures__/shipWorld.js';

const packr = new Packr({ useRecords: false });
const stubLogger = {
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, fatal: () => {}, trace: () => {}, silent: () => {},
  child: () => stubLogger,
} as unknown as Logger;

interface Pose { x: number; y: number }
interface Harness {
  b: SnapshotBroadcaster;
  /** The last snapshot each session got (decoded from the wire bytes). */
  last: Map<string, SnapshotMessage>;
  bytes: Map<string, number[]>;
  run(rounds?: number): void;
}

/** A broadcaster over `w` (pilots, hulls, drones at their SAB poses); one
 *  client per pilot. `sensors` false = the room passes no side view. */
function harness(w: ShipWorld, sensors = true, extra: Partial<SnapshotBroadcasterDeps> = {}): Harness {
  const shipOf = (h: { playerId: string; kind: string; isActive: boolean; shipInstanceId: string }): ShipState => ({
    alive: true, isActive: h.isActive, shipInstanceId: h.shipInstanceId, playerId: h.playerId, kind: h.kind,
    level: 1, mounts: [], warp: 0, poseEpoch: 0, shield: 1, energy: 50,
  } as unknown as ShipState);
  const pose = (slot: number): ShipPhysicsState & Pose => {
    const b = slotBase(slot);
    return { x: w.f[b + SLOT_X_OFF]!, y: w.f[b + SLOT_Y_OFF]!, vx: 0, vy: 0, angle: 0, angvel: 0 };
  };
  const playerToSlot = w.host.playerToSlot() as Map<string, number>;
  const lingeringSlots = w.host.lingeringSlots() as Map<string, number>;
  const active = new Map<string, ShipState>(), hulls = new Map<string, ShipState>();
  for (const [pid, h] of w.pilots) active.set(pid, shipOf(h));
  for (const [key, h] of w.hulls) hulls.set(key, shipOf(h));
  const shipPoseCache = new Map<string, ShipPhysicsState>(), lingeringPoseCache = new Map<string, ShipPhysicsState>();
  const refresh = (): void => {
    for (const [pid, slot] of playerToSlot) shipPoseCache.set(pid, pose(slot));
    for (const [key, slot] of lingeringSlots) lingeringPoseCache.set(key, pose(slot));
  };
  refresh();
  const clients = [...w.pilots.keys()].map((pid) => ({ sessionId: `s-${pid}`, socket: { bufferedAmount: 0 }, send: vi.fn(), leave: vi.fn() }));
  const drones = [...w.drones.values()];
  const last = new Map<string, SnapshotMessage>();
  const bytes = new Map<string, number[]>();
  const deps = {
    serverTick: () => 100,
    sabU32: new Uint32Array(slotBase(64)),
    clients: clients as unknown as ClientArray<Client>,
    sessionToPlayer: new Map(clients.map((c) => [c.sessionId, c.sessionId.slice(2)])),
    playerToSlot,
    getActiveShip: (pid: string) => active.get(pid),
    shipPoseCache,
    lingeringSlots,
    lingeringPoseCache,
    shipsMap: hulls as unknown as MapSchema<ShipState>,
    liveProjectiles: new Map([
      ['b1', { x: 0, y: 0, vx: 1, vy: 0, ownerId: 'foe', weaponId: 'laser' }],
      ['b2', { x: 0, y: 0, vx: 1, vy: 0, ownerId: 'me', weaponId: 'laser' }],
    ]),
    boostingPlayers: new Set(w.pilots.keys()),
    thrustingPlayers: new Set<string>(),
    swarmRegistry: {
      get: (id: string) => w.drones.get(id),
      getByEntityId: (eid: number) => drones.find((d) => d.entityId === eid) ?? null,
      forEachRecord: (visit: (rec: unknown) => void) => { for (const d of drones) visit(d); },
    },
    swarmHealth: new Map(),
    isDroneHostileTo: () => true,
    playerMountAngles: new Map(),
    droneMountAngles: new Map(),
    missileSim: {
      live: function* () {
        yield { id: 1, x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0, ownerId: 'foe', weaponId: 'missile', ticksRemaining: 10, weaponDef: { lifetimeTicks: 20 }, hp: 1, lockedTargetId: 'me' };
      },
    },
    logger: stubLogger,
    serverLogEvent: () => {},
    structureSliceFor: sensors ? (pid: string) => w.s.structureViewFor(pid) : undefined,
    sendSnapshot: (c: Client, snap: SnapshotMessage) => {
      const { serverSendPerfNow: _t, ...rest } = snap; // a real-time stamp: differs run to run
      const buf = packr.pack(rest);
      bytes.set(c.sessionId, Array.from(buf));
      last.set(c.sessionId, packr.unpack(buf) as SnapshotMessage);
    },
    ...extra,
  } as unknown as SnapshotBroadcasterDeps;
  const b = new SnapshotBroadcaster(deps);
  // Every drone in every client's interest window.
  for (const c of clients) b.interestScratch.set(c.sessionId, new Set(drones.map((d) => d.entityId)));
  return { b, last, bytes, run(rounds = 8) { refresh(); for (let i = 0; i < rounds; i++) b.broadcast(false); } };
}

const statesOf = (h: Harness, pid: string): string[] => Object.keys(h.last.get(`s-${pid}`)!.states).sort();
const dronesOf = (w: ShipWorld, h: Harness, pid: string): string[] =>
  (h.last.get(`s-${pid}`)!.drones ?? []).map((d) => [...w.drones.values()].find((x) => x.entityId === d.id)!.id).sort();

describe('sensors B1: snapshot ships per side', () => {
  it('entries per side: own and allied always, enemies never seen left out, capital drone always', () => {
    const w = shipWorld();
    w.beat();
    const h = harness(w);
    h.run();
    expect(statesOf(h, 'me')).toEqual(['hull-me', 'inst-me']);
    expect(statesOf(h, 'foe')).toEqual(['hull-foe', 'inst-foe']);
    expect(statesOf(h, 'third')).toEqual(['inst-third']);
    expect(dronesOf(w, h, 'me')).toEqual(['d-cap', 'd-mine']);
    expect(dronesOf(w, h, 'third')).toEqual(['d-cap']);
    const me = h.last.get('s-me')!;
    expect(me.boostingIds).toEqual(['me']);
    expect((me.projectiles ?? []).map((p) => p.ownerId)).toEqual(['me']); // the foe's bolt left out
    expect(me.missiles).toBeUndefined(); // the foe's missile (locked on me) left out
  });

  it('hidden, then SEEN: the very next snapshot after the beat carries it; FADING still sent; GONE left out again', () => {
    const w = shipWorld();
    w.beat();
    const h = harness(w);
    h.run();
    expect(statesOf(h, 'me')).not.toContain('inst-foe');
    w.place('foe', SHIP_EYE / 2); w.place('hull-foe', SHIP_EYE / 2, 200); w.place('d-foe', SHIP_EYE / 2, -200);
    w.beat();
    h.run();
    expect(statesOf(h, 'me')).toEqual(['hull-foe', 'hull-me', 'inst-foe', 'inst-me']);
    expect(dronesOf(w, h, 'me')).toEqual(['d-cap', 'd-foe', 'd-mine']);
    expect(h.last.get('s-me')!.missiles).toHaveLength(1);
    w.place('foe', SHIP_FAR); w.place('hull-foe', SHIP_FAR, 200); w.place('d-foe', SHIP_FAR, -200);
    for (let k = 0; k < 5; k++) w.beat();
    h.run();
    expect(statesOf(h, 'me')).toContain('inst-foe'); // FADING
    for (let k = 0; k < 10; k++) w.beat();
    h.run();
    expect(statesOf(h, 'me')).toEqual(['hull-me', 'inst-me']);
    expect(dronesOf(w, h, 'me')).toEqual(['d-cap', 'd-mine']);
  });

  it('a lock holds the target: it keeps flowing while locked', () => {
    const w = shipWorld();
    w.place('foe', SHIP_EYE / 2);
    w.beat();
    w.locks.push(['me', 'p:foe']);
    w.place('foe', SHIP_FAR);
    for (let k = 0; k < 20; k++) w.beat();
    const h = harness(w);
    h.run();
    expect(statesOf(h, 'me')).toContain('inst-foe');
  });

  it('switch off: byte-identical to a room with no side view', () => {
    const a = shipWorld(false), b = shipWorld(false);
    a.beat(); b.beat();
    const ha = harness(a, true), hb = harness(b, false);
    ha.run(); hb.run();
    expect(ha.bytes.size).toBe(3);
    for (const [sid, bytes] of hb.bytes) expect(ha.bytes.get(sid), sid).toEqual(bytes);
    expect(statesOf(ha, 'me')).toHaveLength(5);
  });
});

describe('sensors B1: cost at ~200 ships, 6 clients, 3 sides (printed, never asserted)', () => {
  it('snapshot round + per-side rebuild, sensors on vs off', () => {
    // Three clusters 1.5 eye-widths apart (a side sees part of the next), then all in sight (the filter hides nothing: pure overhead).
    for (const spread of [SHIP_EYE * 1.5, 0]) {
      const SIDES = ['a', 'b', 'c'];
      const HULLS = 60, DRONES = 140;
      const f = new Float32Array(slotBase(256));
      const pilots = new Map<string, { alive: boolean; isActive: boolean; playerId: string; kind: string; shipInstanceId: string }>();
      const hulls = new Map<string, { alive: boolean; isActive: boolean; playerId: string; kind: string; shipInstanceId: string }>();
      const drones = new Map<string, { id: string; kind: number; shipKind: string; entityId: number; slot: number; side: string }>();
      const playerSlots = new Map<string, number>(), hullSlots = new Map<string, number>();
      let slot = 0;
      const put = (s: number, x: number, y: number): void => { f[slotBase(s) + SLOT_X_OFF] = x; f[slotBase(s) + SLOT_Y_OFF] = y; };
      // Each side a cluster; clusters 3 eye-widths apart, so a side sees some of the next.
      for (let si = 0; si < SIDES.length; si++) {
        for (let k = 0; k < 2; k++) {
          const pid = `${SIDES[si]}${k}`;
          pilots.set(pid, { alive: true, isActive: true, playerId: pid, kind: 'scout', shipInstanceId: `inst-${pid}` });
          playerSlots.set(pid, slot); put(slot++, si * spread + k * 50, 0);
        }
      }
      for (let i = 0; i < HULLS; i++) {
        const si = i % 3, key = `hull${i}`;
        hulls.set(key, { alive: true, isActive: false, playerId: `${SIDES[si]}0`, kind: 'fighter', shipInstanceId: key });
        hullSlots.set(key, slot); put(slot++, si * spread + (i % 7) * 120, 300 + i * 10);
      }
      for (let i = 0; i < DRONES; i++) {
        const si = i % 3, id = `d${i}`;
        drones.set(id, { id, kind: SWARM_KIND_DRONE, shipKind: i % 20 === 0 ? 'battleship' : 'fighter', entityId: 1000 + i, slot, side: SIDES[si]! });
        put(slot++, si * spread + (i % 9) * 150, -300 - i * 10);
      }
      let t = 0;
      const host: SensorHost = {
        playerToSlot: () => playerSlots, getActiveShip: (pid) => pilots.get(pid),
        lingeringSlots: () => hullSlots, ship: (key) => hulls.get(key),
        swarmRegistry: {
          all: () => drones.values(), get: (id: string) => drones.get(id) ?? null,
          getByEntityId: (n: number) => drones.get(`d${n - 1000}`) ?? null,
        } as unknown as SensorHost['swarmRegistry'],
        structureRegistry: { all: () => [][Symbol.iterator](), get: () => undefined } as unknown as SensorHost['structureRegistry'],
        patrolFactionOf: (id) => drones.get(id)?.side, sabF32: () => f, isTravelling: () => false, now: () => t,
      };
      const s = new SensorSubsystem(host, true);
      const w = { s, host, f, pilots, hulls, drones, locks: [], t: 0, place: () => {}, beat: () => { t += 1000; s.beat(); }, hullOf: (id: string) => pilots.get(id) ?? hulls.get(id) } as unknown as ShipWorld;
      w.beat();
      const on = harness(w, true, { sendSnapshot: () => {} });
      const off = harness(w, false, { sendSnapshot: () => {} });
      const ROUNDS = 600;
      const time = (fn: () => void): number => { const t0 = performance.now(); fn(); return performance.now() - t0; };
      on.run(60); off.run(60); // warm
      const tOff = time(() => off.run(ROUNDS));
      const tOn = time(() => on.run(ROUNDS));
      const REB = 200;
      const tReb = time(() => { for (let k = 0; k < REB; k++) { w.beat(); for (const side of SIDES) s.structureViewFor(`${side}0`); } });
      const tBeat = time(() => { for (let k = 0; k < REB; k++) w.beat(); });
      const v = s.structureViewFor('a0')!;
      console.log(`[B1 cost] ${spread === 0 ? "all in sight" : "three clusters"}: ${HULLS + 6} hulls + ${DRONES} drones, 6 clients, 3 sides: broadcast ${(tOff / ROUNDS * 1000).toFixed(1)} us off, ` +
        `${(tOn / ROUNDS * 1000).toFixed(1)} us on (+${((tOn - tOff) / ROUNDS * 1000).toFixed(1)} us per broadcast call, ~2 of the 6 clients sent each call at the 20 Hz phase); ` +
        `side views ${(((tReb - tBeat) / REB / 3) * 1000).toFixed(1)} us/side/beat (1 Hz); sensor beat ${(tBeat / REB * 1000).toFixed(1)} us`);
      expect(v.stats.ships).toBe(HULLS + 6 + DRONES);
      expect(v.stats.fallbacks).toBe(0);
      }
  });
});
