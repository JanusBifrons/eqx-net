/**
 * WS-E #22 — roaming squads avoid active-combat sectors.
 *
 * USER REPORT (on-device): "Roaming ships should avoid sectors with active
 * combat … combat within 5 minutes."
 *
 * pickRoamGoal was combat-blind. The RecentCombatLog (5-min sliding window)
 * already exists per room; this wires the director's roamStep to skip any live
 * neighbour whose room reports recent combat (recentCombat() != null), and to
 * HOLD when every neighbour is unsafe.
 *
 * This integration test boots a real 4-sector galaxy (an entry, the interior
 * sector it leads into, and two of that sector's onward neighbours) and stubs
 * ONE onward neighbour's recentCombat to look "in combat", then watches where a
 * roaming squad drifts. On
 * current code the roamer would happily hop into the combat sector; with the fix
 * it routes to the safe neighbour instead.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootLivingWorldTestServer, type LivingWorldTestHarness } from './harness.js';
import { entryRoute } from '../../../src/core/galaxy/galaxyRoutes.testutil.js';
import type { RecentCombat } from '../../../src/shared-types/galaxySnapshot.js';

// Derived from the map: an ENTRY (edge) sector and the interior sector it
// leads into, then two of that sector's onward neighbours (all neutral ground),
// so the test survives a regenerated galaxy.
const { entry: ENTRY, inner: INNER, past: [SAFE, COMBAT] } = entryRoute();

describe('SectorRoom integration — roaming avoids active-combat sectors (WS-E #22)', () => {
  let h: LivingWorldTestHarness | undefined;
  afterEach(async () => {
    if (h) await h.cleanup();
    h = undefined;
  }, 15_000);

  it('a roaming squad drifts to the SAFE neighbour, not the active-combat one', async () => {
    // Entry sectors are dead ends, so the squad gathers at ENTRY, hops to INNER,
    // and there chooses between going back, SAFE and COMBAT. Flag COMBAT as in
    // active combat → the roamer must drift on into SAFE, never COMBAT.
    h = await bootLivingWorldTestServer({
      sectors: [ENTRY, INNER, SAFE, COMBAT],
      botCount: 8,
      seed: 11,
      director: { roamIntervalMs: 800, hopTravelMs: 30 },
    });

    // Stub COMBAT as "in combat within the window" (the room owns the real
    // RecentCombatLog; we override its summary to drive the director's predicate).
    const combatSummary: RecentCombat = {
      shipsDestroyed: 3,
      structuresDestroyed: 0,
      lastEventMs: Date.now(),
    };
    h.getRoom(COMBAT).recentCombat = () => combatSummary;

    // The squad gathers at its home entry (ENTRY) first.
    await h.waitUntil(
      () => h!.director.snapshot().perSector[ENTRY]!.bots === 8,
      6000,
      'squad gathered at its home edge',
    );

    // Then it roams. With COMBAT flagged in-combat, it must drift into the SAFE
    // neighbour, never the combat one.
    await h.waitUntil(
      () => h!.director.snapshot().perSector[SAFE]!.bots > 0,
      8000,
      'roaming squad drifted to the safe neighbour',
    );
    expect(h.director.snapshot().perSector[SAFE]!.bots).toBeGreaterThan(0);

    // Across MANY roam decisions (roamIntervalMs 800, ~10 s window ⇒ ~12 picks),
    // an UN-avoided roamer would land in COMBAT with high probability: from
    // INNER one pick in three is COMBAT, and when SAFE also neighbours COMBAT
    // one in two from there. With avoidance it NEVER does — poll the whole
    // window and assert the combat sector stays empty.
    let everEnteredCombat = false;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (h.director.snapshot().perSector[COMBAT]!.bots > 0) {
        everEnteredCombat = true;
        break;
      }
      await h.advance(200);
    }
    expect(everEnteredCombat).toBe(false);
  }, 40_000);
});
