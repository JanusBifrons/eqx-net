/**
 * WS-4 Phase 3 / R2.27 — integration lock for the mining beam's light
 * player-damage RAY. The feature LIVES here (Invariant #13): a player who flies
 * into an active Miner's beam takes light damage through the real
 * structure-grid → tickMiners → damagePlayersInMiningBeam → applyDamage path.
 *
 * Geometry: a pre-built powered grid (Capital + Solar + Miner, laid on the deck by
 * the base generator, deck only 7h) mines a rock placed off the deck, straight out
 * from the base through the laid Miner and inside its mining range, so the beam runs
 * from the miner outwards to the rock. A player parked just past the miner box on
 * that line sits squarely in the beam.
 *
 * Drives the grid deterministically via the _internals seams (pulseStructureGrid
 * sets the miner's target; tickStructureTurrets ticks tickMiners → beam +
 * player damage) rather than waiting on the 1 Hz / 100 ms wall-clock timers.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { matchMaker } from 'colyseus';
import { bootSectorTestServer, type SectorTestHarness } from './harness.js';
import { getStructureKind, structureHalfExtents } from '../../../src/shared-types/structureKinds.js';
import { tuningFor } from '../../../src/shared-types/shipScale/lookup.js';
import { prebuiltPoses } from '../../../src/server/rooms/prebuiltPoses.js';
import type { SectorState, ShipState } from '../../../src/server/rooms/schema/SectorState.js';
import type { SectorRoom } from '../../../src/server/rooms/SectorRoom.js';

/** A Capital (power), a Solar (spare power) and the Miner, laid on the deck. */
const LAYOUT = [{ kind: 'capital' }, { kind: 'solar' }, { kind: 'miner' }];
const MINER = prebuiltPoses(LAYOUT).find((p) => p.kind === 'miner')!;
/** The beam runs straight out from the deck origin (the Capital) through the Miner. */
const OUT = { x: MINER.x / Math.hypot(MINER.x, MINER.y), y: MINER.y / Math.hypot(MINER.x, MINER.y) };
const along = (d: number, side = 0): { x: number; y: number } => ({
  x: MINER.x + OUT.x * d - OUT.y * side, y: MINER.y + OUT.y * d + OUT.x * side,
});
/** The rock: off the deck, just inside the Miner's mining range. */
const ROCK = along(getStructureKind('miner').miningRange! - 50);
/** Where the beam leaves the Miner's box (ray-box exit along OUT). */
const { hw, hh } = structureHalfExtents('miner', MINER.rot ?? 0);
const BOX_EXIT = Math.min(OUT.x !== 0 ? hw / Math.abs(OUT.x) : Infinity, OUT.y !== 0 ? hh / Math.abs(OUT.y) : Infinity);
// On the beam line, clear of the miner box by the fighter's spawn clearance
// (which grows with the ship scale), so the join doesn't nudge it off the line.
const IN_BEAM = along(BOX_EXIT + tuningFor('fighter').spawnClearance + 10);
/** Well off the beam: beside its middle, 1000 u to one side. */
const OFF_BEAM = along((getStructureKind('miner').miningRange! - 50) / 2, 1000);

function getRoomById(roomId: string): SectorRoom {
  return matchMaker.getLocalRoomById(roomId) as unknown as SectorRoom;
}

describe('SectorRoom integration — mining beam player hazard (WS-4 Phase 3 / R2.27)', () => {
  let harness: SectorTestHarness;
  beforeEach(async () => {
    harness = await bootSectorTestServer({
      sectorKey: 'sol-prime',
      droneCount: 0,
      testMode: true,
      asteroidConfig: [], // rock-free sector — the scenario seeds the only rock
      deck: true,
      prebuiltStructures: LAYOUT,
      scenarioAsteroids: [{ ...ROCK, radius: 30 }],
    });
  }, 15_000);
  afterEach(async () => {
    if (harness) await harness.cleanup();
  }, 10_000);

  function findShip(state: SectorState, pid: string): ShipState {
    for (const [, s] of state.ships) if (s.playerId === pid && s.isActive) return s;
    throw new Error('ship gone: ' + pid);
  }

  it('a player parked in an active mining beam takes light damage', async () => {
    const pid = randomUUID();
    // Spawn the player ON the miner→rock beam line (between the miner box and the rock).
    const cr = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: IN_BEAM.x, spawnY: IN_BEAM.y });
    await harness.events.waitFor({ tag: 'player_join', where: (d) => d['playerId'] === pid });
    const room = getRoomById(cr.roomId);
    const state = room.state as SectorState;
    const internal = room._internals;

    // Let the worker write the player's pose into shipPoseCache.
    await harness.advance(150);

    // Pulse the grid a few times: rebuild topology → power the miner (capital+50
    // + solar+30 − miner 60 = +20) → processMining sets the rock as the target.
    for (let i = 0; i < 4; i++) internal.pulseStructureGrid();
    await harness.advance(50);

    // The miner is powered + mining the rock (target set, beam endpoints cached).
    const miner = [...internal.structureRegistry.all()].find((r) => r.kind === 'miner')!;
    expect(miner.miningTargetEntityId, 'miner acquired the rock (powered + in range)').toBeDefined();

    const shieldBefore = findShip(state, pid).shield;
    const hullBefore = findShip(state, pid).health;

    // Force the next mining-beam broadcast: the room's own 100 ms timer may have
    // just fired a beam and tripped the wall-clock cadence gate, which would
    // suppress our manual tick and make the damage non-deterministic. Resetting
    // the gate guarantees this tick broadcasts the beam + applies the
    // player-damage ray to the ship sitting in it.
    miner.lastMiningBeamMs = undefined;
    internal.tickStructureTurrets();
    await harness.advance(50);

    const after = findShip(state, pid);
    const dropped = (shieldBefore - after.shield) + (hullBefore - after.health);
    // FAILS on current code: there is no mining-beam → player damage path, so a
    // player sitting in the beam is untouched (dropped === 0).
    expect(dropped, 'player took light mining-beam damage').toBeGreaterThan(0);
  }, 30_000);

  it('a player OUTSIDE the beam corridor is untouched', async () => {
    const pid = randomUUID();
    // Far off the beam line.
    const cr = await harness.connectActive(pid, { shipKind: 'fighter', spawnX: OFF_BEAM.x, spawnY: OFF_BEAM.y });
    await harness.events.waitFor({ tag: 'player_join', where: (d) => d['playerId'] === pid });
    const room = getRoomById(cr.roomId);
    const state = room.state as SectorState;
    const internal = room._internals;

    await harness.advance(150);
    for (let i = 0; i < 4; i++) internal.pulseStructureGrid();
    await harness.advance(50);

    const shieldBefore = findShip(state, pid).shield;
    internal.tickStructureTurrets();
    await harness.advance(50);

    expect(findShip(state, pid).shield).toBe(shieldBefore); // not in the beam → no damage
  }, 30_000);
});
