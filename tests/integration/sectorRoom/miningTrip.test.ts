/**
 * The whole mining trip through the REAL room (playable base loop, job 2H):
 * a Mining Skiff cuts an ordinary rock (`mine-rock-a`, a showcase asteroid,
 * NOT a field rock), its tractors pull a piece into the hold as ONE rock chunk
 * (owner 2026-11-17: rock never becomes a pod or ore on pickup), the skiff
 * unloads at its base's Cargo Bay (the auto-unload dwell, `LootCollectors.
 * autoDepositTick`), the Refinery (set to `refine_rock_chunk` by the owner's
 * own `set_recipe`) breaks the chunk into its hidden ore, and the base's
 * mineral bank goes up.
 *
 * Real message path throughout: `fire` + locks for the laser and tractors,
 * `set_recipe` for the refinery; the unload and the refinery run on the room's
 * own timers (game clock, 4× time scale). Test hooks used: `prebuiltStructures`
 * (owned by the pilot) for the base, and `harness.lockTarget` for the locks
 * (the same as `miningSkiffTake.test.ts`). The base is laid on the deck by the
 * base generator (deck only 7h); the skiff parks beside the laid Cargo Bay
 * (inside `DEPOSIT_RANGE`) and mine-rock-a is moved off the deck to sit dead
 * ahead of it, so the trip home is no flight: the skiff mines at its own base.
 * Only mine-rock-a is in the room, so the base sits clear of every other rock.
 *
 * Was skipped (2026-11-20) on a step-1 stall: the S laser cut the rock to a
 * few L/XL pieces, then its lineage lock sat on a piece whose line was blocked
 * by a sibling, so the mount held fire (`BlockedLineHold`) and nothing moved
 * the lock. Fixed by the blocked-line re-key covering mining-laser groups
 * (`rekeyBlockedLine`, src/server/rooms/lockSplit.ts).
 *
 * The refinery drains a loaded chunk `CHUNK_REFINE_BATCH` per cycle (a big
 * chunk drains steadily), so step 4 asks for two batches (or the whole chunk
 * when smaller), not the whole of a real chunk's ore.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Room as ClientRoom } from 'colyseus.js';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import type { SectorState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';
import { SHOWCASE_BARGE_MINING_OPTS, SHOWCASE_BARGE_MINING_ROCKS } from '../../../src/server/rooms/showcaseBargeRooms.js';
import { TRACTOR_DEF } from '../../../src/core/combat/tractorSpec.js';
import { getHoldStore } from '../../../src/server/db/PersistenceWorker.js';
import { ROCK_CHUNK_PRODUCT, type PackedItem } from '../../../src/shared-types/items.js';
import { DEPOSIT_RANGE } from '../../../src/server/cargo/storageReach.js';
import { CHUNK_REFINE_BATCH } from '../../../src/shared-types/recipes.js';
import { prebuiltPoses } from '../../../src/server/rooms/prebuiltPoses.js';

/** Game speed (the sector time scale's top, 4×). */
const SPEED = 4;
const TRACTOR_LEASE = TRACTOR_DEF.tractor!.leaseTicks;
/** Game-time budgets (s): the cut-and-pull, then the unload and the refining. */
const MINE_GAME_S = 240;
const BANK_GAME_S = 120;
/** The base, laid on the deck: a Capital (the bank), a Refinery and a Cargo Bay. */
const BASE = [{ kind: 'capital' }, { kind: 'refinery' }, { kind: 'cargo_bay' }];
const BAY = prebuiltPoses(BASE).find((p) => p.kind === 'cargo_bay')!;
/** The skiff parks nose +y 350 u ahead of the laid Cargo Bay, with mine-rock-a
 *  (r 260) dead ahead of it, 700 u off the bow as in `miningSkiffTake`. */
const SHIP = { x: BAY.x, y: BAY.y + 350 };
const ROCK_A = SHOWCASE_BARGE_MINING_ROCKS.find((r) => r.id === 'mine-rock-a')!;
const ROCK = { ...ROCK_A, x: SHIP.x, y: SHIP.y + 700 };

describe('SectorRoom integration — the mining trip', () => {
  let harness: SectorTestHarness;
  afterEach(async () => { if (harness) await harness.cleanup(); }, 10_000);

  it('mining trip: rock to bank', { timeout: 300_000 }, async () => {
    const pid = randomUUID();
    harness = await bootSectorTestServer({
      ...SHOWCASE_BARGE_MINING_OPTS,
      asteroidConfig: [ROCK],
      prebuiltStructures: BASE,
      prebuiltStructuresOwner: pid,
      subcapWrecks: true,
      timeScale: SPEED,
    });
    const cr = (await harness.connectActive(pid, {
      shipKind: 'mining-skiff', spawnX: SHIP.x, spawnY: SHIP.y, instantLock: true, groupMode: 'manual',
    })) as ClientRoom<SectorState>;
    for (const t of ['laser_fired', 'swarm', 'damage', 'destroy', 'hit_ack', 'loot_collected', 'collision_resolved', 'snapshot', 'cargo_deposited']) cr.onMessage(t, () => {});
    const room = harness.getServerRoom() as unknown as SectorRoom;
    const int = (): SectorRoom['_internals'] => room._internals;
    const ship = [...room.state.ships.values()].find((s) => s.playerId === pid)!;
    expect(ship.kind).toBe('mining-skiff');
    // The join keeps a fresh hull its spawn clearance off every structure box
    // (the option-B Cargo Bay's reaches 190 u out): park it on the spot, heading kept.
    await harness.placeShip(pid, SHIP.x, SHIP.y, int().playerPose(pid)!.angle);
    const pose = int().playerPose(pid)!;
    expect(Math.hypot(pose.x - BAY.x, pose.y - BAY.y), 'the skiff is parked within unloading range of the bay').toBeLessThan(DEPOSIT_RANGE);
    const all = [...int().structureRegistry.all()];
    const bay = all.find((r) => r.kind === 'cargo_bay')!;
    const refinery = all.find((r) => r.kind === 'refinery')!;
    const capital = all.find((r) => r.kind === 'capital')!;
    expect(bay && refinery && capital, 'the base is built').toBeTruthy();

    // The owner sets the refinery to break down rock chunks (the real message).
    cr.send('set_recipe', { type: 'set_recipe', entityId: int().swarmRegistry.get(refinery.id)!.entityId, recipe: 'refine_rock_chunk' });
    const t0 = int().serverTick;
    while (refinery.recipe !== 'refine_rock_chunk' && int().serverTick - t0 < 600) await harness.advance(50);
    expect(refinery.recipe).toBe('refine_rock_chunk');

    const shipHold = () => getHoldStore().get(ship.shipInstanceId)?.hold;
    const shipChunks = (): PackedItem[] => (shipHold()?.packed ?? []).filter((p) => p.product === ROCK_CHUNK_PRODUCT);
    const bayChunks = (): PackedItem[] => (bay.hold?.packed ?? []).filter((p) => p.product === ROCK_CHUNK_PRODUCT);
    /** The base's mineral bank: the Capital's minerals plus every storage's minerals. */
    const bank = (): number => capital.minerals + (capital.hold?.goods.minerals ?? 0) + (bay.hold?.goods.minerals ?? 0);
    const shipMinerals0 = (shipHold()?.goods as Record<string, number> | undefined)?.minerals ?? 0;
    const bank0 = bank();

    // 1. Cut and pull: hold the laser and tractor triggers until a chunk is in the hold.
    harness.lockTarget(pid, 'mine-rock-a', 'laser');
    harness.lockTarget(pid, 'mine-rock-a', 'tractor');
    let shot = 0;
    const fire = (slotId: string): void => {
      cr.send('fire', { type: 'fire', tick: int().serverTick, clientShotId: `${slotId}${shot++}`, weapon: 'hitscan', dirAngle: 0, slotId });
    };
    let cut = false;
    const pods = new Set<string>();
    let chunk: PackedItem | undefined;
    const tick0 = int().serverTick;
    while (int().serverTick - tick0 < MINE_GAME_S * 60 && chunk === undefined) {
      cut ||= int().swarmRegistry.get('mine-rock-a') == null;
      for (const id of int().loot.podIds()) pods.add(id);
      chunk = shipChunks()[0] ? { ...shipChunks()[0]!, ore: { ...shipChunks()[0]!.ore } } : undefined;
      if (chunk !== undefined) break;
      fire('laser'); fire('tractor');
      const fired = int().serverTick;
      while (int().serverTick - fired < TRACTOR_LEASE / 2) await harness.advance(5);
    }
    cut ||= int().swarmRegistry.get('mine-rock-a') == null;
    console.log(`[miningTrip] mined in ${((int().serverTick - tick0) / 60).toFixed(1)} s game; cut ${cut}; chunk ${JSON.stringify(chunk)}`);
    expect(cut, 'the skiff laser cuts the rock').toBe(true);
    expect(chunk, 'a piece goes into the hold as a rock chunk').toBeDefined();
    expect(pods.size, 'a rock never turns into a pod').toBe(0);
    expect((shipHold()?.goods as Record<string, number> | undefined)?.minerals ?? 0, 'no ore in the hold on the way in').toBe(shipMinerals0);
    const chunkMinerals = chunk!.ore?.minerals ?? 0;
    expect(chunkMinerals, 'the chunk hides minerals').toBeGreaterThan(0);
    /** Two refinery batches, or the whole chunk when it hides less. */
    const wantBank = Math.min(chunkMinerals, 2 * CHUNK_REFINE_BATCH);

    // 2. Unload at the Cargo Bay, then 3. the refinery breaks it into the bank.
    // Stop firing so no new chunk comes in; the dwell and the refinery run on the room's clock.
    let unloaded = false;
    let seenAtBase = false;
    const tick1 = int().serverTick;
    while (int().serverTick - tick1 < BANK_GAME_S * 60) {
      unloaded ||= !shipChunks().some((p) => p.uid === chunk!.uid);
      seenAtBase ||= bayChunks().some((p) => p.uid === chunk!.uid) || refinery.prodChunk?.uid === chunk!.uid;
      if (unloaded && bank() - bank0 >= wantBank) break;
      await harness.advance(50);
    }
    console.log(`[miningTrip] bank ${bank0} -> ${bank()} (+${bank() - bank0}; chunk minerals ${chunkMinerals}) in ${((int().serverTick - tick1) / 60).toFixed(1)} s game; refinery state ${refinery.prodState}`);
    expect(unloaded, 'the skiff unloads the chunk at the Cargo Bay').toBe(true);
    expect(seenAtBase, 'the chunk reaches the base (bay or refinery) whole').toBe(true);
    expect(bank() - bank0, 'the refinery turns the chunk into minerals in the bank').toBeGreaterThanOrEqual(wantBank);
  });
});
