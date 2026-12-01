/**
 * Freight dock D6b: the Freight Terminal's six bays each have their own arm
 * on its own movement slot, so the bay cycle (`CraneBays.dockDwell`) serves
 * ships on different bays at once, and a ship waits only while ITS bay's arm
 * is out. Drives the real dwell (a player ship plus convoy haulers, the
 * ships that share one owner's dock today) with a host that stores rig clips
 * per slot, like `SectorRoom.startStructureRigClip`.
 */
import { describe, expect, it } from 'vitest';
import { CraneBays, type CraneBayHost } from './craneBays.js';
import { DOCK_CRANE_REACH_TICKS, DOCK_SETTLE_TICKS, FREIGHT_TERMINAL_BAYS, craneArmSlotOfClip, dockUnloadHoldTicks } from '../../../core/articulation/rigCatalogue.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import type { Hold } from '../../../shared-types/goods.js';
import { DEPOSIT_WAITING } from '../../../shared-types/messages/snapshotMessages.js';
import type { CraneHaulJob } from '../../economy/convoyRoom.js';
import type { LootCollector } from '../../cargo/LootSubsystem.js';
import type { StructureRecord } from '../../structures/StructureRegistry.js';
import { rigSlotClip } from '../../structures/structureRigClip.js';

type Clip = NonNullable<StructureRecord['rigClip']>;

function ship(id: string, bay: number, dx = 0): LootCollector {
  const b = FREIGHT_TERMINAL_BAYS[bay]!;
  return { playerId: id, shipInstanceId: 'ship-' + id, x: b.cx + dx, y: b.cy, angle: 0, vx: 0, vy: 0, shieldUp: true, capacity: 100, kind: getShipKind('scout') };
}

function rig() {
  const dock = {
    id: 'term-1', kind: 'freight_terminal', x: 0, y: 0, rot: 0, owner: 'p1', isConstructed: true,
    hold: { goods: {}, blueprints: [] },
  } as unknown as StructureRecord;
  const players: LootCollector[] = [];
  const haulers = new Map<string, LootCollector>();
  const hold: Hold = { goods: { minerals: 10 }, blueprints: [] };
  const started: Array<{ slot: number; clipId: string }> = [];
  let tick = 1000;
  const host = {
    structures: () => ({ get: (id: string) => (id === dock.id ? dock : undefined), all: () => [dock], size: 1 }),
    lootCollectors: {
      forEach: (fn: (c: LootCollector) => void) => players.forEach(fn),
      fillShip: (botId: string, c: LootCollector) => { const h = haulers.get(botId); if (h) Object.assign(c, h); return h !== undefined; },
    },
    manualCargo: new Set<string>(),
    serverTick: () => tick,
    storage: () => ({
      nearestOwnStorage: () => dock, nearestHoverDropOff: () => null,
      deposit: () => ({ goods: {}, blueprints: [] }), loadOutlet: () => ({ goods: {}, blueprints: [] }), outletLoadWeight: () => 0,
    }),
    shipHold: () => hold,
    autoUnloadOn: () => true,
    startStructureRigClip: (_id: string, clipId: string | null, target?: { x: number; y: number }, h?: { holdTicks: number; cargo: number }, startTick?: number) => {
      if (clipId === null) return true;
      const slot = craneArmSlotOfClip(dock.kind, clipId);
      const clip = { clipId, startTick: startTick ?? tick, target, holdTicks: h?.holdTicks, cargo: h?.cargo } as Clip;
      if (slot === 0) dock.rigClip = clip;
      else { const arms = ((dock as { rigArms?: (Clip | null)[] }).rigArms ??= []); while (arms.length < slot) arms.push(null); arms[slot - 1] = clip; }
      started.push({ slot, clipId });
      return true;
    },
    noteDeposited: () => {},
  } as unknown as CraneBayHost;
  const bays = new CraneBays(host);
  const job = (): CraneHaulJob & { done: number } => {
    const j = { dockId: dock.id, owner: 'p1', cargo: 'unload' as const, weight: 10, done: 0, atHoldEnd: () => { j.done++; } };
    return j;
  };
  /** Run the bay tick until `t` ticks have passed (it runs every 6). */
  const run = (t: number) => { const end = tick + t; while (tick < end) { bays.tick(); tick += 6; } };
  return { dock, bays, started, players, haulers, job, run };
}

describe('Freight Terminal bays are served at once (D6b)', () => {
  it('a player on bay 0 and a hauler on bay 3 each get their own arm, on their own slots, at the same time', () => {
    const r = rig();
    r.players.push(ship('p1', 0));
    r.haulers.set('bot-1', ship('bot-1', 3));
    expect(r.bays.craneServe('bot-1', r.job())).toBe('serving');
    r.run(DOCK_SETTLE_TICKS + 12);
    const reaches = r.started.filter((s) => s.clipId.endsWith('-reach'));
    expect(reaches.map((s) => s.slot).sort()).toEqual([0, 3]);
    expect(rigSlotClip(r.dock, 0)?.clipId).toMatch(/-reach$/);
    expect(rigSlotClip(r.dock, 3)?.clipId).toMatch(/-reach$/);
    expect(r.bays.progressOf('ship-p1')).not.toBe(DEPOSIT_WAITING);
  });

  it('hold and retract play on the serving arm\'s slot; the other arms never move', () => {
    const r = rig();
    const j = r.job();
    r.haulers.set('bot-1', ship('bot-1', 4));
    r.bays.craneServe('bot-1', j);
    r.run(DOCK_SETTLE_TICKS + DOCK_CRANE_REACH_TICKS + dockUnloadHoldTicks(10, 100) + 30);
    expect(j.done).toBe(1);
    expect(r.started.map((s) => s.slot)).toEqual([4, 4, 4]);
    expect(r.started.map((s) => s.clipId.replace(/.*-/, ''))).toEqual(['reach', 'hold', 'retract']);
    expect(r.dock.rigClip ?? null).toBeNull();
  });

  it('a second ship on a bay whose arm is out waits; the first leaving retracts that arm only', () => {
    const r = rig();
    const a = ship('bot-a', 2);
    r.haulers.set('bot-a', a);
    r.haulers.set('bot-c', ship('bot-c', 5));
    r.bays.craneServe('bot-a', r.job());
    r.bays.craneServe('bot-c', r.job());
    r.run(DOCK_SETTLE_TICKS + 12);
    expect(rigSlotClip(r.dock, 2)?.clipId).toMatch(/-reach$/);
    expect(rigSlotClip(r.dock, 5)?.clipId).toMatch(/-reach$/);
    // bot-b parks on bay 2 too (beside bot-a): bay 2's arm is out, so it waits.
    r.haulers.set('bot-b', ship('bot-b', 2, 40));
    r.bays.craneServe('bot-b', r.job());
    r.run(DOCK_SETTLE_TICKS + 12);
    expect(r.bays.progressOf('ship-bot-b')).toBe(DEPOSIT_WAITING);
    // bot-a flies off mid-cycle: bay 2's arm retracts; bay 5's keeps going.
    a.vx = 300;
    r.run(6);
    expect(rigSlotClip(r.dock, 2)?.clipId).toMatch(/-retract$/);
    expect(rigSlotClip(r.dock, 5)?.clipId).not.toMatch(/-retract$/);
  });
});
