/**
 * Lazy sectors S4 — a logged-off player's ship is an AI ship like any other
 * (owner, 2026-11-30: "players aren't special"). It never keeps its sector
 * loaded (`sectorCold.test.ts`); when the room goes it is kept by the save
 * and parked with the AI ships, fights the same dice on the PLAYERS side,
 * and a death there deletes its roster row as a death in a loaded room does.
 * A rebuilt room restores it from the save and takes its pose and hull back
 * from the park.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthService.js', () => ({ getUser: () => null }));

// The unit config has no decorator transform: a plain stand-in for the schema class.
vi.mock('./schema/SectorState.js', () => ({ ShipState: class { displayName = ''; } }));

const rosterRows = new Map<string, { userId: string | null; lastSectorKey: string }>();
vi.mock('../db/PersistenceWorker.js', () => ({
  getPlayerShipStore: () => ({
    get: (id: string) => {
      const r = rosterRows.get(id);
      return r === undefined ? null : { shipId: id, level: 1, statAlloc: {}, mounts: [], ...r };
    },
    delete: (id: string) => rosterRows.delete(id),
  }),
}));

import { SectorSnapshotRestore, type SectorSnapshotRestoreHost } from './SectorSnapshotRestore.js';
import { LivingWorldBotHooks, type LivingWorldBotHooksDeps } from './LivingWorldBotHooks.js';
import { parkBot, parkedBot, parkedBotCount, takeParkedBots, type ParkedBot } from './coldBotPark.js';
import { ColdFights, planColdFight } from './coldSectorFights.js';
import { ColdSectorRoom } from './coldSectorRoom.js';
import { Bus } from '../../core/events/Bus.js';
import { HoldStore } from '../cargo/HoldStore.js';
import type { IPersistenceSink } from '../../core/contracts/IPersistenceSink.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { BotCarry } from '../livingworld/botTypes.js';
import {
  SLOT_ANGLE_OFF, SLOT_ANGVEL_OFF, SLOT_VX_OFF, SLOT_VY_OFF, SLOT_X_OFF, SLOT_Y_OFF, slotBase,
} from '../../shared-types/sabLayout.js';

const KEY = GALAXY_SECTORS[7]!.key;
const SINK: IPersistenceSink = {
  enqueueCritical: () => {}, enqueueVolatile: () => {},
  enqueueCriticalAwaitable: () => Promise.resolve({}), shutdown: () => Promise.resolve({ drained: 0 }),
};

interface FakeShip { playerId: string; shipInstanceId: string; kind: string; alive: boolean; isActive: boolean; health: number; maxHealth: number; shield: number }

function ship(id: string, playerId: string, isActive: boolean): FakeShip {
  return { playerId, shipInstanceId: id, kind: 'interceptor', alive: true, isActive, health: 80, maxHealth: 100, shield: 10 };
}

/** One room's save/restore half: its ships, slots and SAB. */
function restoreRoom() {
  const ships = new Map<string, FakeShip>();
  const sab = new Float32Array(64 * 1024);
  const playerToSlot = new Map<string, number>();
  const lingeringSlots = new Map<string, number>();
  const lingeringPoseCache = new Map<string, { x: number; y: number; vx: number; vy: number; angle: number; angvel?: number }>();
  const ownerlessShips = new Map<string, null>();
  const playerToSession = new Map<string, string>();
  const posted: unknown[] = [];
  const moves = new Map<string, { kind: 'move'; x: number; y: number; speed?: number }>();
  const issued: unknown[][] = [];
  const orders = new Map<string, unknown>();
  const host = {
    state: () => ({ ships }),
    sabF32: () => sab,
    freeSlots: () => [9, 8, 7],
    sectorKey: () => KEY,
    serverTick: () => 0,
    wingmen: () => ({ attachWingman: () => undefined }),
    lingeringSlots, lingeringPoseCache, ownerlessShips,
    playerToSlot: () => playerToSlot,
    playerToSession: () => playerToSession,
    snapshotRing: { registerEntity: () => undefined },
    fleet: {
      exportShip: () => undefined, isAttached: () => false, restoreShip: () => undefined,
      runningOrder: (id: string) => moves.get(id) ?? null,
      ordersOf: (id: string) => orders.get(id) ?? null,
      applyOrder: (...a: unknown[]) => { issued.push(a); return []; },
    },
    logger: { warn: () => undefined, error: () => undefined },
    shipHullMax: (m: number) => m,
    postToWorker: (c: unknown) => { posted.push(c); },
    applyStatMulToWorker: () => undefined,
  } as unknown as SectorSnapshotRestoreHost;
  return { restore: new SectorSnapshotRestore(host), ships, sab, playerToSlot, playerToSession, lingeringSlots, lingeringPoseCache, ownerlessShips, posted, moves, issued, orders };
}

function setPose(sab: Float32Array, slot: number, x: number, y: number): void {
  const b = slotBase(slot);
  sab[b + SLOT_X_OFF] = x; sab[b + SLOT_Y_OFF] = y; sab[b + SLOT_VX_OFF] = 1; sab[b + SLOT_VY_OFF] = 2;
  sab[b + SLOT_ANGLE_OFF] = 0.5; sab[b + SLOT_ANGVEL_OFF] = 0;
}

/** The room's living-world hooks, wired to its restore as SectorRoom wires them. */
function hooksFor(r: ReturnType<typeof restoreRoom>) {
  const spawned: string[] = [];
  const deps = {
    serverTick: () => 1,
    sectorKey: () => KEY,
    sabF32: r.sab,
    swarmHealth: new Map(),
    swarmRegistry: { get: () => undefined, all: () => [][Symbol.iterator]() },
    swarmSpawner: { spawnDrone: (s: { id: string }) => { spawned.push(s.id); return true; } },
    patrols: { attachShip: () => {}, factionOf: () => undefined },
    extendBroadcastGrace: () => {}, joinBroadcastGraceTicks: 1, broadcastWarpIn: () => {},
    bus: { emit: () => {} }, testHaulerRaiders: () => 0,
    ownedHulls: () => r.restore.parkedHulls(),
    settleOwnedHull: (p: ParkedBot) => r.restore.settleParkedHull(p),
  } as unknown as LivingWorldBotHooksDeps;
  return { hooks: new LivingWorldBotHooks(deps), spawned };
}

/** A room with one logged-off pilot's hull (LeaveHandler's linger: slot kept
 *  by playerId, `ownerlessShips` marker), one displaced hull, one active ship
 *  and one pending-join hull. */
function populated() {
  const r = restoreRoom();
  r.ships.set('ship-off', ship('ship-off', 'p-off', false));
  r.playerToSlot.set('p-off', 3);
  r.ownerlessShips.set('ship-off', null);
  setPose(r.sab, 3, 400, -250);
  r.ships.set('ship-displaced', ship('ship-displaced', 'p-2', false));
  r.lingeringSlots.set('ship-displaced', 4);
  r.ownerlessShips.set('ship-displaced', null);
  r.lingeringPoseCache.set('ship-displaced', { x: -10, y: 30, vx: 0, vy: 0, angle: 0, angvel: 0 });
  r.ships.set('ship-active', ship('ship-active', 'p-3', true));
  r.playerToSlot.set('p-3', 5);
  r.playerToSession.set('p-3', 'sess-3');
  r.ships.set('ship-joining', ship('ship-joining', 'p-4', false));
  r.playerToSlot.set('p-4', 6);
  r.playerToSession.set('p-4', 'sess-4');
  return r;
}

describe('lazy sectors S4: a logged-off hull is saved and parked like an AI ship', () => {
  afterEach(() => { takeParkedBots(KEY); rosterRows.clear(); });

  it('the save keeps a logged-off hull at its live pose; never an active or pending-join one', () => {
    const r = populated();
    const rows = [...r.restore.lingeringHulls()];
    expect(rows.map((h) => h.shipInstanceId).sort()).toEqual(['ship-displaced', 'ship-off']);
    const off = rows.find((h) => h.shipInstanceId === 'ship-off')!;
    expect([off.playerId, off.x, off.y, off.vx, off.vy, off.health]).toEqual(['p-off', 400, -250, 1, 2, 80]);
  });

  it('a disposing room clears the ownerless marker before its final save; the hull is still kept', () => {
    const r = populated();
    r.ownerlessShips.clear();
    expect([...r.restore.lingeringHulls()].map((h) => h.shipInstanceId).sort()).toEqual(['ship-displaced', 'ship-off']);
    expect(r.restore.parkedHulls().map((p) => p.botId).sort()).toEqual(['ship-displaced', 'ship-off']);
  });

  it('the disposing room parks its owned hulls with their owner; they are not drones on the map', () => {
    const r = populated();
    expect(hooksFor(r).hooks.parkBots()).toBe(2);
    expect(parkedBot(KEY, 'ship-off')).toMatchObject({ owner: 'p-off', carry: { x: 400, y: -250, health: 80 } });
    expect(parkedBotCount(KEY)).toBe(0);
  });

  it('a rebuilt room restores the hull from the save and takes its pose and hull from the park; no drone spawns', () => {
    rosterRows.set('ship-off', { userId: null, lastSectorKey: KEY });
    const a = populated();
    const save = [...a.restore.lingeringHulls()].filter((h) => h.shipInstanceId === 'ship-off');
    hooksFor(a).hooks.parkBots();
    // Time away: it drifted and was hurt in the dice.
    const p = parkedBot(KEY, 'ship-off')!;
    p.carry.x = 999; p.carry.health = 33;

    const b = restoreRoom();
    b.restore.restoreLingeringHulls(save);
    const { hooks, spawned } = hooksFor(b);
    expect(hooks.unparkBots()).toBe(1);
    expect(spawned).toEqual([]);
    const slot = b.lingeringSlots.get('ship-off')!;
    expect(b.sab[slotBase(slot) + SLOT_X_OFF]).toBe(999);
    expect(b.lingeringPoseCache.get('ship-off')?.x).toBe(999);
    expect(b.ships.get('ship-off')?.health).toBe(33);
    expect(b.posted).toContainEqual(expect.objectContaining({ type: 'SET_POSITION', entityId: 'linger-ship-off', x: 999 }));
  });

  it('a hull that died while parked is not restored (roster row gone) and nothing respawns it', () => {
    const a = populated();
    const save = [...a.restore.lingeringHulls()].filter((h) => h.shipInstanceId === 'ship-off');
    const b = restoreRoom();
    b.restore.restoreLingeringHulls(save);
    expect(b.ships.has('ship-off')).toBe(false);
    expect(b.restore.settleParkedHull({ botId: 'ship-off', owner: 'p-off', carry: carry('interceptor') })).toBe(false);
  });
});

describe('lazy sectors S4b: a parked hull flies its running Move order', () => {
  afterEach(() => { takeParkedBots(KEY); rosterRows.clear(); });

  it('parks with the order, flies it as a leg at its speed, and the rebuilt room re-issues it', async () => {
    const a = populated();
    a.moves.set('ship-off', { kind: 'move', x: 400 + 10_000, y: -250, speed: 0.5 });
    let now = 0;
    // The room makes its stand-in as it goes, then parks its ships.
    const standIn = new ColdSectorRoom(KEY, { structures: [], nets: new Map() }, new HoldStore({ persistence: () => SINK }), () => now);
    hooksFor(a).hooks.parkBots();
    expect(parkedBot(KEY, 'ship-off')?.moveTo).toEqual({ x: 10_400, y: -250, speed: 0.5 });
    expect(parkedBot(KEY, 'ship-displaced')?.moveTo).toBeUndefined();
    await Promise.resolve();
    now = 2000;
    standIn.retire();
    const flown = getShipKind('interceptor').maxSpeed * 0.5 * 2;
    expect(parkedBot(KEY, 'ship-off')!.carry.x).toBeCloseTo(400 + flown, 3);
    expect(parkedBot(KEY, 'ship-displaced')!.carry.x).toBe(-10);

    rosterRows.set('ship-off', { userId: null, lastSectorKey: KEY });
    const b = restoreRoom();
    b.restore.restoreLingeringHulls([...a.restore.lingeringHulls()].filter((h) => h.shipInstanceId === 'ship-off'));
    hooksFor(b).hooks.unparkBots();
    expect(b.lingeringPoseCache.get('ship-off')?.x).toBeCloseTo(400 + flown, 3);
    expect(b.issued).toEqual([['p-off', ['ship-off'], { kind: 'move', x: 10_400, y: -250, speed: 0.5 }]]);
  });

  it('a hull on Patrol with no Move loops its route while parked, from the waypoint it was flying to', async () => {
    const a = populated();
    const L = getShipKind('interceptor').maxSpeed; // one second of flying per side
    const route = new Float64Array([400, -250, 400 + L, -250, 400 + L, -250 + L, 400, -250 + L]);
    a.orders.set('ship-off', { mode: 'patrol', order: null, route, routeLen: 4, routeIdx: 1 });
    a.orders.set('ship-displaced', { mode: 'defend', order: null, route, routeLen: 4, routeIdx: 0 });
    let now = 0;
    const standIn = new ColdSectorRoom(KEY, { structures: [], nets: new Map() }, new HoldStore({ persistence: () => SINK }), () => now);
    hooksFor(a).hooks.parkBots();
    expect(parkedBot(KEY, 'ship-off')?.patrol).toEqual({ route: [...route], idx: 1 });
    expect(parkedBot(KEY, 'ship-displaced')?.patrol).toBeUndefined();
    await Promise.resolve();
    now = 1500; // past waypoint 1, half way to 2
    const p = standIn.getBotPose('ship-off')!;
    expect(p.x).toBeCloseTo(400 + L, 3);
    expect(p.y).toBeCloseTo(-250 + L / 2, 3);
    now = 4250; // on round the loop: 2, 3, 0, then a quarter of the way to 1
    standIn.retire();
    expect(parkedBot(KEY, 'ship-off')!.carry.x).toBeCloseTo(400 + L / 4, 3);
    expect(parkedBot(KEY, 'ship-off')!.carry.y).toBeCloseTo(-250, 3);
    expect(parkedBot(KEY, 'ship-displaced')!.carry.x).toBe(-10);
  });
});

function carry(kind: string, health?: number): BotCarry {
  return { kind: kind as BotCarry['kind'], health: health ?? getShipKind(kind).maxHealth, x: 0, y: 0, vx: 0, vy: 0, angle: 0, angvel: 0 };
}

describe('lazy sectors S4: a parked player hull fights the same dice', () => {
  afterEach(() => { takeParkedBots(KEY); });

  it('robots attack it on sight (PLAYERS side); drones leave it be (neutral)', () => {
    parkBot(KEY, { botId: 'ship-a', owner: 'p-a', carry: carry('interceptor') });
    parkBot(KEY, { botId: 'lwbot-1', carry: carry('fighter') });
    expect(planColdFight(KEY, 1000)).toBeNull();
    parkBot(KEY, { botId: 'rbot-1', carry: carry('robot-square') });
    expect(planColdFight(KEY, 1000)).not.toBeNull();
  });

  it('its death in the dice deletes its roster row, once', () => {
    let clock = 0;
    const queue: { at: number; fn: () => void }[] = [];
    const timers = {
      set: (fn: () => void, ms: number): unknown => { const e = { at: clock + ms, fn }; queue.push(e); return e; },
      clear: (e: unknown): void => { const i = queue.indexOf(e as never); if (i >= 0) queue.splice(i, 1); },
    };
    // A weak hull against many robots dies.
    parkBot(KEY, { botId: 'ship-a', owner: 'p-a', carry: carry('interceptor', 1) });
    for (let i = 0; i < 6; i++) parkBot(KEY, { botId: `rbot-${i}`, carry: carry('robot-square') });
    const lost: string[] = [];
    const bus = new Bus();
    const dead: string[] = [];
    bus.on('ENTITY_DESTROYED', (e) => { dead.push(e.entityId); });
    const fights = new ColdFights(KEY, bus, new HoldStore({ persistence: () => SINK }), () => clock, timers, (id) => { lost.push(id); });
    fights.poke();
    while (queue.length > 0) {
      queue.sort((x, y) => x.at - y.at);
      const e = queue.shift()!;
      clock = Math.max(clock, e.at);
      e.fn();
    }
    expect(dead).toContain('ship-a');
    expect(lost).toEqual(['ship-a']);
    expect(parkedBot(KEY, 'ship-a')).toBeUndefined();
  });
});
