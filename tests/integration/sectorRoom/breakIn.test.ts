/**
 * C2 (plan soft-leaping-truffle v3) — breaking into another player's cargo,
 * over the real `break_in` message, with the `breakInMs` bespoke trigger.
 *
 *  1. Undefended: the owner is alerted, the structure shows BREACH in room
 *     state while it lasts, and on success the cargo opens to the thief.
 *  2. Defended: starting is a HOSTILE ACT — the owner's turret engages the
 *     thief, and the hit interrupts the break-in.
 *
 * Both bases are laid on the hex deck (`prebuiltPoses`). The Capital fills its
 * plate and the deck puts guns on other plates, out of a turret's reach of the
 * Capital, so the defended thief breaks into a Cargo Bay the turret covers.
 * Spawns are read off the laid base, on open floor.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Room } from 'colyseus.js';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import type { BreakInNotice, CargoState } from '../../../src/shared-types/messages/cargoMessages.js';
import { STRUCTURE_FLAG_BREACH } from '../../../src/shared-types/structureStateWire.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import { prebuiltPoses, type PrebuiltEntry } from '../../../src/server/rooms/prebuiltPoses.js';
import { laidPose, layoutGap } from '../../../src/server/rooms/showcaseDefenceLayouts.js';
import { getStructureKind, structureHalfExtents } from '../../../src/shared-types/structureKinds.js';
import { CARGO_ACCESS_RANGE } from '../../../src/shared-types/messages/cargoMessages.js';
import { DEFAULT_SHIP_KIND } from '../../../src/shared-types/shipKinds.js';
import { tuningFor } from '../../../src/shared-types/shipScale/lookup.js';

/** How far a spawn must stand off every laid footprint (the join's nudge). */
const SPAWN_CLEAR = tuningFor(DEFAULT_SHIP_KIND).spawnClearance + 10;

/** Undefended: a lone Capital on the origin plate. The thief spawns off its
 *  south face: clear of it, inside cargo reach. */
const UNDEFENDED: PrebuiltEntry[] = [{ kind: 'capital' }];
const UNDEFENDED_POSES = prebuiltPoses(UNDEFENDED);
const THIEF_SPAWN = (() => {
  const cap = laidPose(UNDEFENDED_POSES, 'capital');
  return { x: cap.x, y: cap.y - structureHalfExtents('capital', cap.rot ?? 0).hh - (SPAWN_CLEAR + CARGO_ACCESS_RANGE) / 2 };
})();

/** Defended: a powered turret beside a Cargo Bay. The thief spawns on open
 *  floor in cargo reach of the bay, as near the turret as that allows (well
 *  inside its range). */
const DEFENDED: PrebuiltEntry[] = [{ kind: 'capital' }, { kind: 'solar' }, { kind: 'turret' }, { kind: 'cargo_bay' }];
const DEFENDED_POSES = prebuiltPoses(DEFENDED);
const DEFENDED_SPAWN = (() => {
  const bay = laidPose(DEFENDED_POSES, 'cargo_bay');
  const gun = laidPose(DEFENDED_POSES, 'turret');
  let best: { x: number; y: number; gap: number; toGun: number } | undefined;
  for (let i = -20; i <= 20; i++) {
    for (let j = -20; j <= 20; j++) {
      const x = bay.x + i * 50, y = bay.y + j * 50;
      const gap = layoutGap(DEFENDED_POSES, x, y);
      const toGun = Math.hypot(x - gun.x, y - gun.y);
      if (gap < SPAWN_CLEAR || layoutGap([bay], x, y) > CARGO_ACCESS_RANGE - 50) continue;
      if (best === undefined || toGun < best.toGun) best = { x, y, gap, toGun };
    }
  }
  if (best === undefined) throw new Error('breakIn: no open floor in reach of the laid Cargo Bay');
  return best;
})();

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return pred();
}

function ask(cr: Room, replies: CargoState[], type: 'cargo_query' | 'cargo_move', body: object): Promise<CargoState> {
  const n = replies.length;
  cr.send(type, { type, ...body });
  return until(() => replies.length > n, 4000).then(() => replies[replies.length - 1]!);
}

describe('SectorRoom integration — break-ins (C2)', () => {
  let harness: SectorTestHarness | undefined;
  afterEach(async () => {
    if (harness) await harness.cleanup();
    harness = undefined;
  });

  it('undefended: alarm + BREACH while it lasts, then the cargo opens to the thief', { timeout: 40_000 }, async () => {
    const owner = randomUUID();
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], breakInMs: 600,
      deck: true, prebuiltStructures: UNDEFENDED, prebuiltStructuresOwner: owner,
    });
    expect(layoutGap(UNDEFENDED_POSES, THIEF_SPAWN.x, THIEF_SPAWN.y), 'the thief spawns on open floor').toBeGreaterThanOrEqual(SPAWN_CLEAR);
    const crOwner = await harness.connectActive(owner, { spawnX: 0, spawnY: -3000 });
    const alarms: BreakInNotice[] = [];
    crOwner.onMessage('break_in_notice', (m: BreakInNotice) => alarms.push(m));
    const thief = randomUUID();
    const cr = await harness.connectActive(thief, { spawnX: THIEF_SPAWN.x, spawnY: THIEF_SPAWN.y });
    const thiefNotices: BreakInNotice[] = [];
    cr.onMessage('break_in_notice', (m: BreakInNotice) => thiefNotices.push(m));
    const replies: CargoState[] = [];
    cr.onMessage('cargo_state', (m: CargoState) => replies.push(m));

    const internal = harness.getServerRoom()!._internals;
    const cap = [...internal.structureRegistry.all()].find((r) => r.kind === 'capital')!;
    cap.hold = { goods: { alloy: 10 }, blueprints: [] };
    const entityId = internal.swarmRegistry.get(cap.id)!.entityId;

    const locked = await ask(cr, replies, 'cargo_query', { entityId });
    expect(locked.takeable, 'a stranger may look, not take (cargo-pods slice 13)').toBe(false);
    expect(locked.breakIn).toEqual({ pct: null, durationMs: 600 });

    cr.send('break_in', { type: 'break_in', entityId });
    expect(await until(() => alarms.length > 0, 3_000), 'the owner is alerted').toBe(true);
    expect(alarms[0]!.message).toMatch(/breaking into your Capital/);
    const flagsOf = (): number => (crOwner.state as unknown as SectorState).structures.get(String(entityId))?.flags ?? 0;
    expect(await until(() => (flagsOf() & STRUCTURE_FLAG_BREACH) !== 0, 3_000), 'BREACH rides room state').toBe(true);

    expect(await until(() => thiefNotices.some((n) => n.tone === 'good'), 5_000), 'the break-in succeeds').toBe(true);
    expect(await until(() => (flagsOf() & STRUCTURE_FLAG_BREACH) === 0, 3_000)).toBe(true);
    const open = await ask(cr, replies, 'cargo_query', { entityId });
    expect(open.open, open.message).toBe(true);
    const took = await ask(cr, replies, 'cargo_move', { entityId, dir: 'take', items: { goods: { alloy: 4 } } });
    expect(took.ok, took.message).toBe(true);
    let shipId = '';
    for (const [, s] of (harness.getServerRoom()!.state as SectorState).ships) if (s.playerId === thief && s.isActive) shipId = s.shipInstanceId;
    expect(getHoldStore().get(shipId)?.hold.goods.alloy).toBe(4);
  });

  it('defended: the owner turret engages the thief, and the hit interrupts the break-in', { timeout: 40_000 }, async () => {
    const owner = randomUUID();
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [], breakInMs: 20_000,
      deck: true, prebuiltStructures: DEFENDED, prebuiltStructuresOwner: owner,
    });
    expect(DEFENDED_SPAWN.toGun, 'the thief spawns in the turret range').toBeLessThan(getStructureKind('turret').weaponRange! - 100);
    await harness.connectActive(owner, { spawnX: 0, spawnY: -3000 });
    const thief = randomUUID();
    const cr = await harness.connectActive(thief, { spawnX: DEFENDED_SPAWN.x, spawnY: DEFENDED_SPAWN.y, initialHull: 5000 });
    const notices: BreakInNotice[] = [];
    cr.onMessage('break_in_notice', (m: BreakInNotice) => notices.push(m));
    const internal = harness.getServerRoom()!._internals;
    const bay = [...internal.structureRegistry.all()].find((r) => r.kind === 'cargo_bay')!;
    const turret = [...internal.structureRegistry.all()].find((r) => r.kind === 'turret')!;
    const entityId = internal.swarmRegistry.get(bay.id)!.entityId;
    for (let i = 0; i < 5; i++) internal.pulseStructureGrid();

    // Before: a player's turret never targets another pilot.
    internal.tickStructureTurrets();
    expect(turret.turretTargetPlayer).toBeUndefined();

    cr.send('break_in', { type: 'break_in', entityId });
    expect(await until(() => turret.turretTargetPlayer === thief, 3_000), 'the turret engages the thief').toBe(true);
    expect(await until(() => notices.some((n) => /You were hit/.test(n.message)), 8_000), 'the hit interrupts it').toBe(true);
  });
});
