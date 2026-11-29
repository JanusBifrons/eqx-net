import { matchMaker } from 'colyseus';
import type { Logger } from 'pino';
import type { SectorRoom } from '../rooms/SectorRoom.js';
import { galaxySectorsToBoot } from '../rooms/galaxyBoot.js';
import { GALAXY_SECTORS } from '../../core/galaxy/galaxy.js';
import { shouldRegisterSandboxRoom } from '../rooms/testRoomGating.js';
import { SANDBOX_ROOM_NAME } from '../rooms/testRooms/sandboxRoom.js';
import { getSectorRooms } from '../rooms/sectorRooms.js';

/**
 * Boot step 4 — eagerly create the galaxy rooms (and the E2E wave room when
 * armed). Returns the sector-key → room map the directors run over: a LIVE
 * view of the sector room list (`rooms/sectorRooms.ts`) holding the keys made
 * here, so a room re-created later (the dev reset) replaces the old one. A sealed
 * room created here (the sandbox) goes into `sealedRooms` when given: no
 * director runs over it, but sector sleep does (asleep while empty).
 */
export async function createGalaxyRooms(deps: { logger: Logger; sealedRooms?: Map<string, SectorRoom> }): Promise<ReadonlyMap<string, SectorRoom>> {
  const { logger } = deps;
  // Phase 8 — eagerly instantiate each galaxy room so they hydrate from
  // snapshots at boot (not on first traveller) and so future transit
  // reservations always find a live destination. Sequential await: the
  // matchmaker doesn't love parallel `create` calls during boot.
  const bootKeys = new Set<string>();
  // EQX_GALAXY_SECTORS (memory, 2026-11-07): which sectors boot eagerly. Unset
  // = all (normal play). A test or showcase server that only uses test rooms
  // boots none; a sector left out still starts on demand when someone joins.
  const bootSectors = galaxySectorsToBoot(GALAXY_SECTORS.map((s) => s.key));
  if (bootSectors.length !== GALAXY_SECTORS.length) logger.info({ sectors: bootSectors }, 'EQX_GALAXY_SECTORS: booting a subset of the galaxy');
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
