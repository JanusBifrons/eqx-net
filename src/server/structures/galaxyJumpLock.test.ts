/**
 * Teleporter roles R5 — a jump between sectors locks on to the far sector:
 * it charges at least `TP_GALAXY_MIN_CHARGE_MS` (today's ARMED), on until the
 * far sector is loaded and awake, and cancels cleanly past
 * `TP_GALAXY_LOCK_CAP_MS`. Both sectors are held awake for the whole cycle.
 * Game time is the `nowMs` handed to `update` (no real waits).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const warms: string[] = [];
vi.mock('../rooms/sectorWarmup.js', () => ({
  // The far sector "loads" only when the test re-lists its room.
  liveRoomListing: (roomName: string) => { warms.push(roomName); return new Promise(() => undefined); },
}));

import { TeleporterSubsystem, type TeleporterHooks } from './TeleporterSubsystem.js';
import { getTeleportBroker } from '../teleport/TeleportBroker.js';
import { getSectorRooms, type ListedSectorRoom } from '../rooms/sectorRooms.js';
import { sectorIsNeeded } from '../rooms/sectorCold.js';
import { TELEPORT_HOP_DISTANCE_U, TP_GALAXY_LOCK_CAP_MS, TP_GALAXY_MIN_CHARGE_MS, TP_PHASE, jumpCharge } from '../../shared-types/teleport.js';
import { lockFailedText } from '../../shared-types/teleportLock.js';
import { getSector } from '../../core/galaxy/galaxy.js';
import type { TeleportRoom } from '../teleport/teleportRoom.js';
import type { StructureRecord } from './StructureRegistry.js';

const A = 'sol-prime';
const B = 'vega-reach';
const NEED = jumpCharge(TELEPORT_HOP_DISTANCE_U);

interface Side {
  sys: TeleporterSubsystem;
  pad: StructureRecord;
  listed: ListedSectorRoom;
  asleep: boolean;
  swaps: number;
  tollsSettled: number;
  notices: Array<{ pid: string; text: string }>;
}

function side(sectorKey: string, uid: string): Side {
  const pad = { id: `s-${uid}`, uid, kind: 'teleporter_large', owner: 'alice', x: 0, y: 0, isConstructed: true } as unknown as StructureRecord;
  const s = { pad, asleep: false, swaps: 0, tollsSettled: 0, notices: [] } as unknown as Side;
  const hooks = {
    registry: { all: () => [pad].values(), get: () => pad },
    storage: {},
    sectorKey: () => sectorKey,
    isPowered: () => true,
    cycleScale: () => 1,
    shipsOnPad: () => 0,
    onChanged: () => undefined,
    remoteFind: (sk: string, u: string) => {
      const f = getTeleportBroker().find(sk, u);
      return f ? { rec: f.rec, sys: f.room.teleporters } : null;
    },
    hopsTo: () => 1,
    onSwapRemote: () => { s.swaps++; },
    onTollSettle: () => { s.tollsSettled++; },
  } as unknown as TeleporterHooks;
  s.sys = new TeleporterSubsystem(hooks);
  const teleportRoom = {
    sectorKey,
    teleporters: s.sys,
    teleporterByUid: (u: string) => (u === uid ? pad : null),
    ownTeleporters: () => [pad],
    structures: () => [pad],
    collectRiders: () => ({ pilots: [{ playerId: 'bob', dx: 0, dy: 0 }], hulls: [], bots: [] }),
    sendToPlayer: (pid: string, _t: string, msg: { text: string }) => {
      if (pid !== 'alice' && pid !== 'bob') return false;
      s.notices.push({ pid, text: msg.text });
      return true;
    },
  } as unknown as TeleportRoom;
  s.listed = {
    teleportRoom,
    isSectorAsleep: () => s.asleep,
    setSectorAsleep: (v: boolean) => { s.asleep = v; return v; },
  };
  return s;
}

/** Leave the room list without `clear()` (that drops the broker's listeners). */
const made: Side[] = [];
function unlistAll(): void {
  for (const s of made.splice(0)) for (const k of [A, B]) getSectorRooms().remove(k, s.listed);
  getTeleportBroker().clear();
}

/** Two paired large pads, both rooms listed; `a` is charged. */
function pair(): { a: Side; b: Side } {
  const a = side(A, 'pa'), b = side(B, 'pb');
  made.push(a, b);
  getSectorRooms().add(A, a.listed);
  getSectorRooms().add(B, b.listed);
  expect(a.sys.pair(a.pad, b.pad, b.sys)).toBe(true);
  a.pad.tpCharge = NEED;
  return { a, b };
}

/** B goes cold (its room leaves the list, a record of its pad stays). */
function goCold(b: Side): void {
  getSectorRooms().remove(B, b.listed);
}

describe('teleporter roles R5 — locking on to the far sector', () => {
  beforeEach(() => {
    unlistAll();
    warms.length = 0;
  });

  it('far sector already live: today\'s timing (charge, close, seal, swap)', () => {
    const { a, b } = pair();
    expect(a.sys.fire(a.pad, 0)).toBe(true);
    expect(b.pad.tpPhase).toBe(TP_PHASE.ARMED);
    a.sys.update(TP_GALAXY_MIN_CHARGE_MS - 1);
    expect(a.pad.tpPhase).toBe(TP_PHASE.ARMED);
    a.sys.update(TP_GALAXY_MIN_CHARGE_MS);
    expect(a.pad.tpPhase).toBe(TP_PHASE.CLOSING);
    expect(b.pad.tpPhase).toBe(TP_PHASE.CLOSING);
    expect(a.pad.tpLockOn).toBeUndefined();
    a.sys.update(TP_GALAXY_MIN_CHARGE_MS + 4000);
    a.sys.update(TP_GALAXY_MIN_CHARGE_MS + 7000);
    expect(a.swaps).toBe(1);
    expect(a.pad.tpPhase).toBe(TP_PHASE.OPEN);
    expect(warms).toEqual([]);
  });

  it('far sector cold: one press arms, loads it, charges on ("Locking on"), then jumps once it is up', () => {
    const { a, b } = pair();
    goCold(b);
    expect(a.sys.required(a.pad)).toBe(NEED); // a cold far end keeps its price
    expect(a.sys.fire(a.pad, 0)).toBe(true);
    expect(warms).toEqual([`galaxy-${B}`]); // the press starts the load
    expect(a.pad.tpPhase).toBe(TP_PHASE.ARMED);
    expect(b.pad.tpPhase ?? TP_PHASE.IDLE).toBe(TP_PHASE.IDLE);
    // Past the normal charge: still charging, and the row names the far sector.
    a.sys.update(TP_GALAXY_MIN_CHARGE_MS + 15_000);
    expect(a.pad.tpPhase).toBe(TP_PHASE.ARMED);
    expect(a.pad.tpLockOn).toBe(B);
    expect(a.swaps).toBe(0);
    // A is held awake, and B is held as the jump's target.
    expect(a.sys.holdsSectorAwake()).toBe(true);
    expect(getTeleportBroker().isJumpTarget(B)).toBe(true);
    // B loads 20 s in, asleep: the lock wakes it and its pad joins the cycle.
    b.asleep = true;
    getSectorRooms().add(B, b.listed);
    a.sys.update(20_000);
    expect(b.asleep).toBe(false);
    expect(a.pad.tpLockOn).toBeUndefined();
    expect(a.pad.tpPhase).toBe(TP_PHASE.CLOSING);
    expect(b.pad.tpPhase).toBe(TP_PHASE.CLOSING);
    expect(b.sys.holdsSectorAwake()).toBe(true);
    a.sys.update(24_000);
    a.sys.update(27_000);
    expect(a.swaps).toBe(1);
    expect(a.pad.tpCharge).toBe(0);
    a.sys.update(29_000);
    expect(a.pad.tpPhase ?? TP_PHASE.IDLE).toBe(TP_PHASE.IDLE);
    expect(a.sys.holdsSectorAwake()).toBe(false);
    expect(b.sys.holdsSectorAwake()).toBe(false);
  });

  it('past the cap: the jump cancels, nothing moves or is spent, and a notice goes out', () => {
    const { a, b } = pair();
    goCold(b);
    expect(a.sys.fire(a.pad, 0)).toBe(true);
    a.sys.update(TP_GALAXY_LOCK_CAP_MS - 1);
    expect(a.pad.tpPhase).toBe(TP_PHASE.ARMED);
    a.sys.update(TP_GALAXY_LOCK_CAP_MS);
    expect(a.pad.tpPhase).toBe(TP_PHASE.IDLE);
    expect(a.pad.tpInitiator).toBe(false);
    expect(a.pad.tpLockOn).toBeUndefined();
    expect(a.swaps).toBe(0);
    expect(a.tollsSettled).toBe(0);
    expect(a.pad.tpCharge).toBe(NEED);
    const text = lockFailedText(getSector(B)!.name);
    expect(a.notices).toEqual([{ pid: 'alice', text }, { pid: 'bob', text }]);
    expect(a.sys.holdsSectorAwake()).toBe(false);
    expect(getTeleportBroker().isJumpTarget(B)).toBe(false);
  });
});

describe('teleporter roles R5 — the sleep checks hold both sectors', () => {
  beforeEach(() => {
    unlistAll();
  });

  it('both rooms report needed while a cycle is in flight, and not after', () => {
    const { a, b } = pair();
    const deps = { teleporting: (k: string) => getTeleportBroker().room(k)?.teleporters.holdsSectorAwake() ?? false };
    expect(sectorIsNeeded(A, deps)).toBe(false);
    expect(sectorIsNeeded(B, deps)).toBe(false);
    a.sys.fire(a.pad, 0);
    expect(sectorIsNeeded(A, deps)).toBe(true);
    expect(sectorIsNeeded(B, deps)).toBe(true);
    expect(b.sys.holdsSectorAwake()).toBe(true);
    for (const t of [5000, 9000, 12_000, 14_000]) a.sys.update(t);
    expect(a.pad.tpPhase ?? TP_PHASE.IDLE).toBe(TP_PHASE.IDLE);
    expect(sectorIsNeeded(A, deps)).toBe(false);
    expect(sectorIsNeeded(B, deps)).toBe(false);
  });

  it('a waiting jump holds its far sector even before that sector\'s pad has joined', () => {
    const { a, b } = pair();
    goCold(b);
    a.sys.fire(a.pad, 0);
    getSectorRooms().add(B, b.listed); // just loaded; its pad is not in the cycle yet
    expect(b.pad.tpPhase ?? TP_PHASE.IDLE).toBe(TP_PHASE.IDLE);
    expect(b.sys.holdsSectorAwake()).toBe(true);
  });
});
