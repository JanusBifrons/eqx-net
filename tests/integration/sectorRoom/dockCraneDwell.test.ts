/**
 * structure-restyle 3b — "stop = go": a ship parked still on its own freight
 * dock's bay is served by the dock's crane. Settle → `arm-reach` at the ship
 * → `arm-hold` for the load-scaled hold → bank at hold END → `arm-retract`.
 * Moving / leaving during reach or hold aborts (retract, nothing banked); one
 * ship per crane; the dock's import orders filter what it takes (no orders at
 * all ⇒ everything; export-only ⇒ nothing). The hover deposit (the Capital
 * and a Cargo Bay; structure-shapes S9) is locked by `capitalHoverDrop.test.ts`.
 * "The bay beats a nearer Capital" is unit-tested over a fake host
 * (`src/server/rooms/features/craneBays.bayPriority.test.ts`): since the
 * Capital grew (structure-shapes) no non-overlapping layout puts a dock's bay
 * inside a Capital's deposit range, so no room can stage it.
 *
 * Dock at (0, 0), rot 0: its bay centre is world (0, 460) (`DOCK_BAY_CY`);
 * the import-orders case lays a real base on the deck (`prebuiltPoses`).
 * Real game rules, real time: one cycle ≈ 0.75 s settle + 1 s reach + 3 s
 * hold (light load) + 1 s retract.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { shipHitBound } from '../../../src/core/combat/shipHitShape.js';
import { randomUUID } from 'node:crypto';
import type { Room } from 'colyseus.js';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { StructureRecord } from '../../../src/server/structures/StructureRegistry.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import { DEPOSIT_FLOW_STEP, DEPOSIT_WAITING, depositFlowOf, depositPctOf } from '../../../src/shared-types/messages/snapshotMessages.js';
import { decodeRigHoldTicks } from '../../../src/shared-types/structureStateWire.js';
import { CRANE_CARGO_IN } from '../../../src/core/articulation/craneCargo.js';
import { DOCK_UNLOAD_HOLD_MIN_TICKS, FREIGHT_DOCK_BAY, craneBayWorldCentre } from '../../../src/core/articulation/rigCatalogue.js';
import { prebuiltPoses, type PrebuiltEntry } from '../../../src/server/rooms/prebuiltPoses.js';
import { craneArmAt } from '../../../src/server/structures/structureRigClip.js';
import type { CraneArm } from '../../../src/core/articulation/rigCatalogue.js';

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

const CARGO = { goods: { salvage: 6, alloy: 3 }, blueprints: [] };

/** A player's base laid on the deck: a Capital and a Freight Dock. */
const DECK_LAYOUT: PrebuiltEntry[] = [{ kind: 'capital' }, { kind: 'freight_dock' }];
const DECK_DOCK = prebuiltPoses(DECK_LAYOUT).find((p) => p.kind === 'freight_dock')!;
/** The laid dock's crane bay centre (where the pilot parks). */
const DECK_BAY = craneBayWorldCentre(FREIGHT_DOCK_BAY, DECK_DOCK.x, DECK_DOCK.y, DECK_DOCK.rot ?? 0);

describe('SectorRoom integration — dock crane dwell (structure-restyle 3b)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  }, 10_000);

  /** Boot with the dock owned by `pid` (hand-placed at the origin, or `deck`:
   *  kind-only entries laid on the hex deck), then fly `pid` in, parked at (x, y)
   *  carrying `CARGO` (`arm` serves that spot). `before` runs on the dock before the pilot activates. */
  async function boot(
    pid: string, x: number, y: number,
    opts: { deck?: PrebuiltEntry[]; before?: (room: SectorRoom, dock: StructureRecord) => void } = {},
  ): Promise<{ room: SectorRoom; dock: StructureRecord; cr: Room<SectorState>; shipId: string; arm: CraneArm }> {
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [],
      ...(opts.deck
        ? { prebuiltStructures: opts.deck }
        : { prebuiltStructures: [{ kind: 'freight_dock', x: 0, y: 0 }] }),
      prebuiltStructuresOwner: pid,
    });
    // A bystander seat opens the room so the dock can be staged first.
    await harness.connectAs(randomUUID());
    const room = harness.getServerRoom()!;
    const dock = [...room._internals.structureRegistry.all()].find((r) => r.kind === 'freight_dock')!;
    opts.before?.(room, dock);
    const cr = await harness.connectActive(pid, { spawnX: x, spawnY: y, initialCargo: CARGO });
    expect(await until(() => shipIdOf(cr, pid) !== '', 3_000)).toBe(true);
    // The join nudges a fresh hull its spawn clearance off the dock's box,
    // which covers most of the open apron: put it on the spot as parked.
    await harness.placeShip(pid, x, y);
    const shipId = shipIdOf(cr, pid);
    expect(aboard(shipId), 'the cargo is aboard at the start').toEqual(CARGO.goods);
    // The arm that serves a ship parked there (two arms; the nearer one).
    return { room, dock, cr, shipId, arm: craneArmAt(dock, x, y)! };
  }

  function shipIdOf(cr: Room<SectorState>, pid: string): string {
    for (const [, s] of cr.state.ships) if (s.playerId === pid && s.isActive) return s.shipInstanceId;
    return '';
  }

  const clipOf = (dock: StructureRecord): string | undefined => dock.rigClip?.clipId;
  const aboard = (shipId: string): Record<string, number> => ({ ...(getHoldStore().get(shipId)?.hold.goods ?? {}) });

  it('park + still → reach at the ship → hold → bank at hold end → retract (no orders = takes everything)', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const { dock, shipId, arm } = await boot(pid, 120, 480);

    expect(await until(() => clipOf(dock) === arm.reachClip, 5_000), 'a still ship on the bay draws the crane').toBe(true);
    const t = dock.rigClip!.target!;
    // The crane grips the hull edge facing it (`craneGripTarget`), not the centre.
    expect(Math.hypot(t.x - 120, t.y - 480)).toBeLessThan(shipHitBound(null) + 15);

    expect(await until(() => clipOf(dock) === arm.holdClip, 3_000)).toBe(true);
    expect(aboard(shipId), 'nothing is banked before the hold ends').toEqual(CARGO.goods);

    expect(await until(() => clipOf(dock) === arm.retractClip, 12_000)).toBe(true);
    expect(getHoldStore().get(shipId), 'a dock with no orders takes the whole hold').toBeUndefined();
    expect(dock.hold?.goods).toEqual(CARGO.goods);
  });

  it('a moving ship on the bay draws no crane', { timeout: 30_000 }, async () => {
    const pid = randomUUID();
    const { dock, cr, shipId } = await boot(pid, 0, 600);
    harness!.sendThrust(cr); // held: the ship never comes to rest
    await harness!.advance(2_500);
    expect(clipOf(dock)).toBeUndefined();
    expect(aboard(shipId)).toEqual(CARGO.goods);
  });

  it('leaving mid-hold aborts: the arm retracts and nothing is banked', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const { dock, cr, shipId, arm } = await boot(pid, 0, 460);
    expect(await until(() => clipOf(dock) === arm.holdClip, 6_000)).toBe(true);
    harness!.sendThrust(cr);
    expect(await until(() => clipOf(dock) === arm.retractClip, 3_000), 'moving off aborts the hold').toBe(true);
    await harness!.advance(4_000);
    expect(aboard(shipId), 'an aborted unload banks nothing').toEqual(CARGO.goods);
    expect(dock.hold === undefined || Object.keys(dock.hold.goods).length === 0).toBe(true);
  });

  it('one ship per crane: a parked ship waits while the arm is out, then is served', { timeout: 40_000 }, async () => {
    // Docks serve only their owner's ships, and a pilot flies one hull, so the
    // other claimant is staged as the arm already holding at the pad's far
    // corner (what another ship's cycle leaves on the dock record).
    const pid = randomUUID();
    let staged = false;
    const { room, dock, shipId, arm } = await boot(pid, 150, 460, {
      before: (r, d) => { staged = r.startStructureRigClip(d.id, 'arm-hold', { x: -300, y: 600 }); },
    });
    expect(staged).toBe(true);
    const busyStart = dock.rigClip!.startTick;
    await harness!.advance(2_000);
    expect(dock.rigClip!.clipId, 'the waiting ship does not take the arm').toBe('arm-hold');
    expect(dock.rigClip!.startTick).toBe(busyStart);
    expect(aboard(shipId)).toEqual(CARGO.goods);
    // The other ship's cycle ends; once the arm is home the waiting ship is next.
    room.startStructureRigClip(dock.id, 'arm-retract', { x: -300, y: 600 });
    expect(await until(() => clipOf(dock) === arm.reachClip, 4_000)).toBe(true);
    expect(Math.abs(dock.rigClip!.target!.x - 150)).toBeLessThan(shipHitBound(null) + 15);
  });

  it('3e: the waiting ship reads "waiting" (not a stuck 0 %), then is served with a timed cargo hold', { timeout: 40_000 }, async () => {
    // Same staging as above: another ship's cycle holds the arm.
    const pid = randomUUID();
    const { room, dock, cr, shipId, arm } = await boot(pid, 150, 460, {
      before: (r, d) => { r.startStructureRigClip(d.id, 'arm-hold', { x: -300, y: 600 }); },
    });
    // The own-ship `depositing` readout, as the client receives it.
    const seen: Array<number | undefined> = [];
    cr.onMessage('snapshot', (snap: { states?: Record<string, { playerId?: string; depositing?: number }> }) => {
      for (const k in snap.states ?? {}) {
        const s = snap.states![k]!;
        if (s.playerId === pid) seen.push(s.depositing);
      }
    });
    expect(await until(() => seen.includes(DEPOSIT_WAITING), 4_000), 'a parked ship on a busy dock reads waiting').toBe(true);
    expect(seen.some((v) => v !== undefined && depositPctOf(v) > 0), 'no progress while waiting').toBe(false);
    expect(aboard(shipId)).toEqual(CARGO.goods);

    // The other ship's cycle ends: this ship is next, its readout counts up.
    room.startStructureRigClip(dock.id, 'arm-retract', { x: -300, y: 600 });
    expect(await until(() => clipOf(dock) === arm.holdClip && dock.rigClip!.startTick > 0 && dock.rigClip!.holdTicks !== undefined, 6_000)).toBe(true);
    // The hold length and the cargo direction ride the clip (wire `rigHold`).
    expect(dock.rigClip!.holdTicks).toBeGreaterThanOrEqual(DOCK_UNLOAD_HOLD_MIN_TICKS);
    expect(dock.rigClip!.cargo, 'a dock with no orders only unloads').toBe(CRANE_CARGO_IN);
    // The server writes the row when the hold starts; the client sees it at
    // the next state patch, so wait for that patch rather than read at once.
    const holdRow = () => [...cr.state.structures.values()].find((s) => decodeRigHoldTicks(s.rigHold ?? 0) > 0);
    expect(await until(() => holdRow() !== undefined, 1_000), 'the client row carries the hold').toBe(true);
    const st = holdRow();
    expect(decodeRigHoldTicks(st!.rigHold!)).toBe(dock.rigClip!.holdTicks);
    const last = seen[seen.length - 1];
    expect(last !== undefined && last >= 0, 'served: the readout is progress again').toBe(true);
    // The readout says it is an unload (the HUD drains its bar), not a fill.
    expect(last !== undefined && last >= DEPOSIT_FLOW_STEP && depositFlowOf(last), 'served: an unload readout').toBe(CRANE_CARGO_IN);
    expect(await until(() => clipOf(dock) === arm.retractClip, 12_000)).toBe(true);
    expect(getHoldStore().get(shipId), 'served after the first ship').toBeUndefined();
  });

  it('an export-only dock (an outlet) takes nothing and draws no crane', { timeout: 30_000 }, async () => {
    const pid = randomUUID();
    const { dock, shipId } = await boot(pid, 0, 460, {
      before: (_r, d) => { d.freightOrders = [{ good: 'alloy', mode: 'export', level: 5 }]; },
    });
    await harness!.advance(3_000);
    expect(clipOf(dock)).toBeUndefined();
    expect(aboard(shipId)).toEqual(CARGO.goods);
  });

  it('import orders filter the unload', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    // A real base on the deck; the pilot parks on the laid dock's bay.
    const { dock, shipId, arm } = await boot(pid, DECK_BAY.x, DECK_BAY.y, {
      deck: DECK_LAYOUT,
      before: (_r, d) => { d.freightOrders = [{ good: 'alloy', mode: 'import', level: 50 }]; },
    });
    expect(await until(() => clipOf(dock) === arm.retractClip, 12_000)).toBe(true);
    expect(dock.hold?.goods).toEqual({ alloy: 3 });
    expect(aboard(shipId), 'goods the dock does not import stay aboard').toEqual({ salvage: 6 });
  });
});
