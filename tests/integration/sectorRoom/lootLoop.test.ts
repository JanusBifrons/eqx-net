/**
 * Living World P1a-1 (plan peppy-jumping-pinwheel) — the loot loop end to end
 * through a real SectorRoom:
 *
 *  1. a combat-killed drone drops a loot pod where it died;
 *  2. opening a pod (the loot window's `cargo_move` take) moves its contents
 *     into the ship's hold, and the hold reaches the client on the OWN-ship
 *     snapshot slice (invariant #16);
 *  3. hardcore: when that ship dies, its hold spills as a pod and the ship hold
 *     is gone (no duplication).
 *
 * Bespoke triggers, no game-time waits: `_internals.applyDamage` kills, the
 * pod is seeded next to the ship, `initialCargo` seeds a hold.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchMaker } from 'colyseus';
import { bootSectorTestServer, withCapitalCrates, type SectorTestHarness } from './harness.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SnapshotMessage } from '../../../src/shared-types/messages/snapshotMessages.js';
import type { CargoState } from '../../../src/shared-types/messages/cargoMessages.js';
import { getHoldStore, getPlayerShipStore, getWallet } from '../../../src/server/db/PersistenceWorker.js';
import { POD_TIER_SPILL } from '../../../src/shared-types/shipKinds/cargoPod.js';
import { rollHullLoot } from '../../../src/server/cargo/hullLoot.js';

function room(id: string): SectorRoom {
  return matchMaker.getLocalRoomById(id) as unknown as SectorRoom;
}

type Asker = { send: (t: string, m: object) => void; onMessage: (t: string, cb: (m: CargoState) => void) => unknown };
const lastState = new WeakMap<object, CargoState>();

/** Open pod `podId` in the loot window, keep it open until the search has
 *  found everything (cargo-pods slice 12), then take `items`. */
async function takeFromPod(r: SectorRoom, cr: Asker, podId: string, items: object): Promise<void> {
  if (!lastState.has(cr)) {
    lastState.set(cr, { type: 'cargo_state', open: false, hold: null, used: 0, capacity: 0, ship: null, shipCapacity: 0 });
    cr.onMessage('cargo_state', (m) => lastState.set(cr, m));
  }
  const entityId = r._internals.swarmRegistry.get(podId)!.entityId;
  const end = Date.now() + 8_000;
  for (;;) {
    cr.send('cargo_query', { type: 'cargo_query', entityId });
    await new Promise((res) => setTimeout(res, 250));
    const st = lastState.get(cr)!;
    if ((st.open && st.hidden === undefined) || Date.now() > end) break;
  }
  cr.send('cargo_move', { type: 'cargo_move', entityId, dir: 'take', items });
}

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

describe('SectorRoom integration — loot loop (P1a-1)', () => {
  let harness: SectorTestHarness;
  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, keepAllOnDeath: true });
  }, 15_000);
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('a killed drone drops a pod; taking from it fills the hold (seen in the own-ship snapshot)', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, { spawnX: 0, spawnY: 0 });
    const r = room(cr.roomId);
    const internal = r._internals;

    // 1) A drone dies far from the player → a pod appears where it died.
    expect(internal.spawnTestDrone('loot-drone', 2000, 2000)).toBe(true);
    for (let i = 0; i < 10 && internal.swarmRegistry.get('loot-drone'); i++) {
      internal.applyDamage('loot-drone', 'someone', 9999);
    }
    expect(internal.swarmRegistry.get('loot-drone') ?? null).toBeNull();
    expect(internal.loot.podCount(), 'a combat kill must drop a loot pod').toBe(1);

    // 2) Seed a pod right next to the ship → the loot window takes it.
    const podId = internal.loot.drop({ goods: { salvage: 7 }, blueprints: [] }, 20, 0)!;
    const state = r.state as SectorState;
    let shipId = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;
    expect(shipId).not.toBe('');
    await takeFromPod(r, cr, podId, { goods: { salvage: 7 } });
    const picked = await until(() => (getHoldStore().get(shipId)?.hold.goods.salvage ?? 0) >= 7, 5_000);
    expect(picked, 'taking from a pod must move it into the ship hold').toBe(true);

    // The own-ship snapshot slice carries the authoritative cargo (#16).
    harness.sendThrust(cr);
    let sawCargo = false;
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline && !sawCargo) {
      const snap: SnapshotMessage = await harness.waitForSnapshot(cr, 2_000);
      const own = snap.states?.[shipId];
      if (own?.cargo && (own.cargo.goods['salvage'] ?? 0) >= 7) sawCargo = true;
    }
    expect(sawCargo, 'the own-ship snapshot entry must carry cargo').toBe(true);
  });

  it('hardcore: a ship that dies carrying cargo spills it as a pod and keeps nothing — but the WALLET is untouched',{ timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, {
      spawnX: 500, spawnY: 500,
      initialCargo: { goods: { alloy: 3 }, blueprints: [] },
      initialWallet: 120,
    });
    const r = room(cr.roomId);
    const internal = r._internals;
    const state = r.state as SectorState;
    let shipId = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;
    expect(getHoldStore().get(shipId)?.hold.goods.alloy).toBe(3);
    const hullKind = state.ships.get(shipId)!.kind;
    expect(getWallet().balance(pid)).toBe(120);
    const podsBefore = internal.loot.podCount();

    for (let i = 0; i < 10 && state.ships.get(shipId)?.alive !== false; i++) {
      internal.applyDamage(pid, 'killer', 99999);
    }
    expect(getHoldStore().get(shipId), 'the dead ship must keep NOTHING (no duplication)').toBeUndefined();
    expect(internal.loot.podCount()).toBe(podsBefore + 1);
    let spilled = 0;
    for (const id of internal.loot.podIds()) spilled += getHoldStore().get(id)?.hold.goods.alloy ?? 0;
    // The hold, plus the hull's own loot roll (every ship drops its kind's
    // hull loot, owner 2026-11-15; vaporiseSalvage.test.ts).
    expect(spilled).toBe(3 + (rollHullLoot(shipId, hullKind, false).goods.alloy ?? 0));
    // Economy v2 — credits are virtual: dying can never lose them.
    expect(getWallet().balance(pid)).toBe(120);
  });

  it('NPC drops use the ordinary loot tier; only a dead PLAYER spills the bright spill tier (owner 2026-11-13)', { timeout: 40_000 }, async () => {
    // Owner: "make them normal loot colour". NPC pods in the spill tier
    // (bright magenta) read as live ships among the dark wreckage. The tier
    // rides the wire as the pod's componentIndex; the client only maps it to
    // a colour, so the server's choice is the whole contract.
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, {
      spawnX: 500, spawnY: 500,
      initialCargo: { goods: { alloy: 3 }, blueprints: [] },
    });
    const r = room(cr.roomId);
    const internal = r._internals;
    const state = r.state as SectorState;

    expect(internal.spawnTestDrone('npc-drop', -2500, -2500)).toBe(true);
    for (let i = 0; i < 10 && internal.swarmRegistry.get('npc-drop'); i++) {
      internal.applyDamage('npc-drop', 'someone', 9999);
    }
    const npcPods = [...internal.loot.podIds()];
    expect(npcPods).toHaveLength(1);
    expect(internal.swarmRegistry.get(npcPods[0]!)?.componentIndex, 'an NPC drop is a normal loot pod')
      .not.toBe(POD_TIER_SPILL);

    let shipId = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;
    for (let i = 0; i < 10 && state.ships.get(shipId)?.alive !== false; i++) {
      internal.applyDamage(pid, 'killer', 99999);
    }
    const playerPods = [...internal.loot.podIds()].filter((id) => id !== npcPods[0]);
    expect(playerPods).toHaveLength(1);
    expect(internal.swarmRegistry.get(playerPods[0]!)?.componentIndex, 'a dead player spills the spill tier')
      .toBe(POD_TIER_SPILL);
  });

  it('an NPC kill drops its pod BESIDE the wreck, clear of the hull and out of the line of fire (owner v5 film 2026-11-13)', { timeout: 40_000 }, async () => {
    // Review of the v5 sub-cap film: the pod spawned at the dying hull's
    // centre, so the rest of the salvo hit it at once (a second explosion and
    // a climbing damage number ~1 s after each death) and it hid the break-up.
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, { spawnX: 500, spawnY: 500 });
    const internal = room(cr.roomId)._internals;

    // A killer due south of the victim: its line of fire runs along +y.
    expect(internal.spawnTestDrone('beside-victim', -2500, 2500)).toBe(true);
    expect(internal.spawnTestDrone('beside-killer', -2500, 1700)).toBe(true);
    const hullR = internal.swarmRegistry.get('beside-victim')!.radius;
    expect(hullR).toBeGreaterThan(0);
    for (let i = 0; i < 10 && internal.swarmRegistry.get('beside-victim'); i++) {
      internal.applyDamage('beside-victim', 'beside-killer', 9999);
    }
    const pods = [...internal.loot.podIds()];
    expect(pods).toHaveLength(1);
    const pod = getHoldStore().get(pods[0]!)!;
    const dx = pod.x! - -2500;
    const dy = pod.y! - 2500;
    expect(Math.hypot(dx, dy), 'the pod spawns outside the hull radius').toBeGreaterThanOrEqual(hullR);
    // Off the shot line (killer → victim is +y): mostly sideways.
    expect(Math.abs(dx), 'the pod sits to the side of the line of fire').toBeGreaterThanOrEqual(hullR);
  });

  it('P1a-2: abandoning a ship carrying cargo leaves a salvageable DERELICT', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    const cr = await harness.connectActive(pid, {
      spawnX: -600, spawnY: 300,
      initialCargo: { goods: { salvage: 12 }, blueprints: [] },
    });
    const r = room(cr.roomId);
    const internal = r._internals;
    const state = r.state as SectorState;
    let shipId = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;

    // Abandon = the roster row is deleted while the hull is alive (the poll reaps it).
    getPlayerShipStore().delete(shipId);
    const reaped = await until(() => state.ships.get(shipId) === undefined, 8_000);
    expect(reaped).toBe(true);
    expect(getHoldStore().get(shipId), 'the abandoned ship keeps nothing').toBeUndefined();
    const derelicts = [...internal.loot.podIds()].filter((id) => internal.loot.isDerelict(id));
    expect(derelicts, 'its hold becomes a derelict hulk').toHaveLength(1);
    expect(getHoldStore().get(derelicts[0]!)?.hold.goods.salvage).toBe(12);
  });
});

// Economy v2 W4a — its own boot with no asteroid field (the Capital footprint
// would overlap the default rocks near the origin).
describe('SectorRoom integration — packed loot (economy v2 W4a)', () => {
  let harness: SectorTestHarness;
  beforeEach(async () => {
    harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true, asteroidConfig: [] });
  }, 15_000);
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  it('economy v2 W4a: a looted PACKED structure rides the pod into the hold, the own-ship snapshot, then base storage', { timeout: 40_000 }, async () => {
    const pid = randomUUID();
    // The hold also carries the Capital's crate (placed below).
    const cr = await harness.connectActive(pid, { spawnX: 0, spawnY: 0, initialCargo: withCapitalCrates() });
    const r = room(cr.roomId);
    const internal = r._internals;
    const state = r.state as SectorState;
    let shipId = '';
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) shipId = s.shipInstanceId;

    const podId = internal.loot.drop({ goods: {}, blueprints: [], packed: [{ product: 'structure:smelter', quality: 42 }] }, 20, 0)!;
    await takeFromPod(r, cr, podId, { packed: ['structure:smelter'] });
    const picked = await until(() => (getHoldStore().get(shipId)?.hold.packed ?? []).some((p) => p.product === 'structure:smelter'), 5_000);
    expect(picked, 'the packed structure must move into the ship hold').toBe(true);
    let sawPacked = false;
    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline && !sawPacked) {
      const snap: SnapshotMessage = await harness.waitForSnapshot(cr, 2_000);
      if (snap.states?.[shipId]?.cargo?.packed?.some((p) => p.product === 'structure:smelter') === true) sawPacked = true;
    }
    expect(sawPacked, 'the own-ship cargo slice must carry the packed item (#16)').toBe(true);

    // Hover by my own Capital (340 u out, inside the 400 u circle): the hover drop banks it.
    cr.send('place_structure', { type: 'place_structure', kind: 'capital', x: 0, y: -340 });
    expect(await until(() => [...internal.structureRegistry.all()].some((s) => s.owner === pid), 5_000)).toBe(true);
    const cap = [...internal.structureRegistry.all()].find((s) => s.owner === pid)!;
    const banked = await until(() => (cap.hold?.packed?.length ?? 0) === 1, 15_000);
    expect(banked, 'the hover drop must move the packed structure into storage').toBe(true);
    expect(cap.hold!.packed![0]).toEqual({ product: 'structure:smelter', quality: 42 });
    expect(getHoldStore().get(shipId)?.hold.packed ?? []).toEqual([]);
  });
});
