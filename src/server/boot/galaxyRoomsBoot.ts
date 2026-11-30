import { matchMaker } from 'colyseus';
import type { Logger } from 'pino';
import type { SectorRoom } from '../rooms/SectorRoom.js';
import { galaxySectorsToBoot, isLazyGalaxyBoot } from '../rooms/galaxyBoot.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { shouldRegisterSandboxRoom } from '../rooms/testRoomGating.js';
import { SANDBOX_ROOM_NAME } from '../rooms/testRooms/sandboxRoom.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';
import { liveRoomListing } from '../rooms/sectorWarmup.js';
import { getColdSectorSummary } from '../livingworld/director/coldSectorSummary.js';
import { getTeleportBroker } from '../teleport/TeleportBroker.js';
import { getHoldStore, getPlayerShipStore } from '../db/PersistenceWorker.js';
import { db } from '../db/Database.js';
import { gameSetTimeout } from '../time/gameTime.js';
import { runFirstBuilds, seedColdNotes } from './lazyGalaxyBoot.js';

/**
 * Boot step 4 — the galaxy sectors (and the E2E wave room when armed). Normal
 * play builds none: each starts unloaded from its save's note, and one with no
 * usable note is built once in the background (lazy sectors S3,
 * `lazyGalaxyBoot.ts`). `EQX_GALAXY_SECTORS` names sectors to build here. Returns the sector-key → room map the directors run over: a LIVE
 * view of the sector room list (`rooms/sectorRooms.ts`) holding the keys made
 * here, so a room re-created later (the dev reset) replaces the old one. A sealed
 * room created here (the sandbox) goes into `sealedRooms` when given: no
 * director runs over it, but sector sleep does (asleep while empty).
 */
export async function createGalaxyRooms(deps: { logger: Logger; sealedRooms?: Map<string, SectorRoom> }): Promise<ReadonlyMap<string, SectorRoom>> {
  const { logger } = deps;
  // Sequential await: the matchmaker doesn't love parallel `create` calls during boot.
  const bootKeys = new Set<string>();
  // The cold stand-ins trade over the boot's HoldStore; made before any note
  // is seeded so a sector known from its save trades and takes hops at once.
  getColdSectorSummary().tradeWith(getHoldStore, (id) => { getPlayerShipStore().delete(id); }); // S4: a dice death
  if (isLazyGalaxyBoot()) {
    for (const s of GALAXY_SECTORS) bootKeys.add(s.key);
    const unbuilt = seedColdNotes([...bootKeys], {
      loadRow: (key) => db
        .prepare('SELECT snapshot FROM game_snapshots WHERE sector_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(key) as { snapshot: string } | undefined,
      recordNote: (key, note) => { getColdSectorSummary().recordNote(key, note); getTeleportBroker().recordNote(key, note); },
    });
    logger.info({ sectors: bootKeys.size, firstBuilds: unbuilt }, 'lazy sectors: no galaxy room built at boot');
    void runFirstBuilds(unbuilt, {
      build: (key) => liveRoomListing(`galaxy-${key}`),
      wait: (ms) => new Promise<void>((resolve) => { gameSetTimeout(resolve, ms); }),
      failed: (key, err) => { logger.error({ err, sectorKey: key }, 'lazy sectors: first build failed'); },
    });
  }
  // EQX_GALAXY_SECTORS: which sectors a test or showcase server builds here.
  const bootSectors = galaxySectorsToBoot(GALAXY_SECTORS.map((s) => s.key));
  if (bootSectors.length > 0) logger.info({ sectors: bootSectors }, 'EQX_GALAXY_SECTORS: booting a subset of the galaxy');
  for (const sector of GALAXY_SECTORS) {
    if (!bootSectors.includes(sector.key)) continue;
    try {
      await matchMaker.createRoom(`galaxy-${sector.key}`, {});
      bootKeys.add(sector.key);
      logger.info({ sectorKey: sector.key }, 'galaxy room created');
    } catch (err) {
      logger.error({ err, sectorKey: sector.key }, 'failed to eagerly create galaxy room');
    }
  }

  // Wave-system E2E — when EQX_E2E_WAVE=1, eager-create the player-owned
  // ready-base room and add it to the director's room map so the WaveDirector
  // polls it + sends a squad once the owner (`wave-tester`) joins. Boot-gated
  // so production never spins it up. Added AFTER the galaxy loop so no squad
  // homes here (squads home at sectorKeys[0..2]); the assigned squad warps IN
  // → fires the warp_warning banner the spec asserts on.
  if (process.env['EQX_E2E_WAVE'] === '1') {
    try {
      await matchMaker.createRoom('galaxy-wave-test', {});
      bootKeys.add('galaxy-wave-test');
      logger.info('E2E wave-attack room created + director-managed (EQX_E2E_WAVE=1)');
    } catch (err) {
      logger.error({ err }, 'failed to create E2E wave-attack room');
    }
  }
  // Sandbox (docs/features/sandbox.md): eagerly create the ONE sandbox room so
  // every joiner finds it (SandboxRoom refuses a second create). NOT added to
  // `galaxyRooms`: that map feeds the living world, economy and trade, and the
  // sandbox is sealed from all of them.
  if (shouldRegisterSandboxRoom()) {
    try {
      const listing = await matchMaker.createRoom(SANDBOX_ROOM_NAME, {});
      const room = matchMaker.getLocalRoomById(listing.roomId) as unknown as SectorRoom | undefined;
      if (room) deps.sealedRooms?.set(SANDBOX_ROOM_NAME, room);
      logger.info('sandbox room created');
    } catch (err) {
      logger.error({ err }, 'failed to create the sandbox room');
    }
  }
  // Only SectorRoom joins the list (onCreate), so its view is a SectorRoom map.
  // In boot order, even after a reset re-creates a room (squads home by order).
  return getSectorRooms().viewOf(bootKeys) as unknown as ReadonlyMap<string, SectorRoom>;
}
