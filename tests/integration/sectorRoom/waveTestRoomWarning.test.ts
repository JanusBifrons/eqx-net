/**
 * Integration lock for the wave E2E room (`galaxy-wave-test`,
 * tests/e2e/wave-attack.spec.ts): the owner joins their seeded READY base and
 * the incoming squad's "8 × Legionnaires" warp warning reaches them. Boots the
 * room with its OWN exported options (waveTestRoom.ts), so a layout change that
 * stops the wave (the e2e banner never showing) fails here first.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootLivingWorldTestServer, type LivingWorldTestHarness } from './harness.js';
import { GALAXY_WAVE_TEST_OPTIONS, WAVE_TEST_OWNER_ID } from '../../../src/server/rooms/testRooms/waveTestRoom.js';
import type { WarpWarningEvent } from '../../../src/shared-types/messages.js';

const WAVE_SECTOR = GALAXY_WAVE_TEST_OPTIONS.sectorKey;

describe('SectorRoom integration — the wave E2E room warns its owner of the incoming squad', () => {
  let h: LivingWorldTestHarness | undefined;
  afterEach(async () => {
    if (h) await h.cleanup();
    h = undefined;
  }, 15_000);

  it('the owner joining galaxy-wave-test gets an 8-ship warp warning', async () => {
    h = await bootLivingWorldTestServer({
      // greenfall is the galaxy ENTRY sector the squad homes in; the wave room
      // is added last, as galaxyRoomsBoot does under EQX_E2E_WAVE=1.
      sectors: ['greenfall', WAVE_SECTOR],
      botCount: 8, // one full squad
      seed: 5,
      roomOptions: { [WAVE_SECTOR]: GALAXY_WAVE_TEST_OPTIONS },
      director: { dispatchIntervalMs: 1, controlIntervalMs: 50, spoolMs: 2000, waveApproachSpoolMs: 2000 },
    });

    const room = h.getRoom(WAVE_SECTOR);
    // Listen BEFORE the ship activates: a warning (or its replay on arrival)
    // sent during the handshake was dropped by the client when the listener
    // was added after `connectActive` resolved (CI flake).
    const ownerRoom = await h.connectAs(WAVE_TEST_OWNER_ID, WAVE_SECTOR);
    const warnings: WarpWarningEvent[] = [];
    ownerRoom.onMessage('warp_warning', (m: WarpWarningEvent) => warnings.push(m));
    ownerRoom.send('client_ready', { type: 'client_ready' });

    // The seeded base must read READY with the owner present, or no wave is drawn.
    await h.waitUntil(
      () => room.factionBaseReadiness().some((r) => r.factionId === WAVE_TEST_OWNER_ID && r.ready),
      5000,
      'the seeded base reads ready for its present owner',
    );
    await h.waitUntil(
      () => warnings.some((w) => w.count === 8),
      15_000,
      'an 8-ship warp warning reaches the owner',
    );
    expect(warnings.some((w) => w.count === 8)).toBe(true);
  }, 30_000);
});
