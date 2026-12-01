import { describe, it, expect } from 'vitest';
import { PhysicsWorld } from './World.js';
import {
  SHIP_KINDS,
  SHIP_KIND_CATALOGUE_VERSION,
} from '../../shared-types/shipKinds.js';
import { AT_AUTHORED_SHIP_SCALE } from '../../../src/shared-types/shipScale/config.js';

/**
 * ABSOLUTE-VALUE regression lock for the 2026-05-18 "slow down gameplay" tune
 * (plan: i-d-like-you-to-silly-penguin — 0.5× speed / +50% hull / 10× warp).
 *
 * `ShipKindPhysics.test.ts` only asserts *ordering* and derives its `expected`
 * speed FROM the catalogue, so it would NOT catch a revert, a typo, or a
 * forgotten kind (the wrong number flows into both sides of its own check).
 * This file pins the post-tune numbers as **hardcoded literals** so any drift
 * back toward the old fast/fragile values fails loudly before merge.
 *
 * Cruise terminal (no boost, below the maxSpeed clamp for every kind) is the
 * exact fixed point of the per-tick recurrence
 *   v* = thrustImpulse / (1 - e^(-linearDamping / 60))
 * which the sibling test already validates to <5% against the live sim. We
 * assert each kind's measured cruise within 6% of the literal expected value;
 * the pre-tune thrust was exactly 2× these, so a revert misses by ~100% and
 * trips the bound immediately.
 */

// maxHealth: the 2026-05-18 +50 % hull, then the arcade toughness layer
// (owner 2026-11-13: "make it more like micro machines and make fights a bit
// longer"): light ×1.6 (scout, interceptor), medium/heavy ×1.75. Cruise is
// unchanged by that layer (thrust scales with damping).
const EXPECTED = {
  scout: { cruise: 361, maxHealth: 144 },
  fighter: { cruise: 401, maxHealth: 263 },
  heavy: { cruise: 451, maxHealth: 473 },
  interceptor: { cruise: 376, maxHealth: 192 },
  gunship: { cruise: 421, maxHealth: 368 },
} as const;

async function measureCruise(kindKey: keyof typeof EXPECTED): Promise<number> {
  const w = await PhysicsWorld.create();
  w.spawnShip('t', 0, 0, kindKey);
  // 1500 ticks (25 s) — ≥5 e-folds even for Heavy's 5 s time constant
  // (linearDamping 0.2), so every kind is >99% of terminal. No boost so the
  // cruise number is clamp-free (all new maxSpeed values exceed cruise).
  for (let i = 0; i < 1500; i++) {
    w.applyInput('t', { thrust: true, turnLeft: false, turnRight: false, boost: false });
    w.tick(1 / 60);
  }
  const s = w.getShipState('t')!;
  const speed = Math.hypot(s.vx, s.vy);
  w.dispose();
  return speed;
}

// Locks authored 1× numbers; other scales: tests/unit/shipScaleInvariants.test.ts.
describe.runIf(AT_AUTHORED_SHIP_SCALE)('ship-kind tuning lock (2026-05-18 slow-down pass)', () => {
  it('catalogue version lock', () => {
    // 3 → 4 on 2026-05-27: appended `missile-frigate` kind (heat-seeker
    // weapon platform).
    // 4 → 5 on 2026-05-27: appended `crossguard` kind (the T-ship for
    // engineering-room collision testing).
    // 5 → 6 on 2026-05-28: bumped `crossguard.radius` 200 → 213 so the
    // shield ball (radius + SHIELD_RADIUS_PAD = 223) fully encloses the
    // scaled polygon's bounding circle (~213).
    // 6 → 7 on 2026-05-28: appended `el` (L-shape) kind for the
    // ramming-probe diagnostic harness.
    // 7 → 8 on 2026-06-01: weapons/energy/AI overhaul — per-kind mount
    // weapon reassignment (bolts/beams/missiles), weapon stat rebalance,
    // and new per-kind energyMax / energyRegenRate fields.
    // 8 → 9 on 2026-06-11: crossguard polygon cleaned to a true right-angle
    // T (reflex y=-8 → -10, removing the obsolete ear-clipper elbow slope).
    // 9 → 10 on 2026-06-13 (P3.11b): raised every gameplay kind's DRONE
    // `ai.thrust` ≈3.6× (to ≈0.45× the player thrustImpulse) so pursuing
    // drones stop crawling. PLAYER thrustImpulse/maxHealth are unchanged, so
    // the cruise/hull literals below still hold.
    // 10 → 11 on 2026-06-13 (composite-ships P1): appended composite kind
    // `havok` (Equinox debug.js port). Pure append — no existing kind's
    // physics changed, so the cruise/hull literals below still hold.
    // 11 → 12 on Phase 4 WS-B3 (dynamic mounts): added the `latentMounts` field
    // to the ship-kind record + two latent wing hardpoints on the fighter. A
    // record-SHAPE change (not a physics edit), so the cruise/hull literals hold.
    // 14 → 15 on Living World P1b: appended robot-circle + robot-hexagon (pure
    // append — existing kinds unchanged). 15 → 16 on P2: appended trader-hauler.
    // 16 → 17 on P3: appended robot-nexus. 17 → 18 on P3b: robot-harvester.
    // 18 → 19 on P3c: robot-circle's mount → charge-laser. 19 → 20 on turrets
    // T3: the gunship's two mounts moved to the nose / tail (positions only).
    // 23 → 24 on Fire Control (#367): real weapon groups per kind (gunship fore/aft,
    // frigate missiles + PD, crossguard port/stbd, capitals main/sec/AA), on top
    // of the capital hull-style bump (#366) that took main to 23.
    // 24 → 25 on 2026-11-13: arcade (Micro Machines) handling + toughness layer
    // (owner: "make it more like micro machines and make fights a bit longer").
    // 25 → 26 on 2026-11-14: nose guns become small-arc turrets.
    // 26 → 27 on 2026-11-14: energy pool ×2 for every kind (ENERGY_POOL_MUL).
    // 29 → 30 on 2026-11-18: barge side mounts swing ±45° (SIDE_MOUNT_ARC).
    // 30 → 31 on 2026-11-20: appended the `mining-skiff` kind (base loop job 1D).
    // 31 → 32 on 2026-12-01: missile frigate racks become `cruise-missile`.
    expect(SHIP_KIND_CATALOGUE_VERSION).toBe(32);
  });

  for (const kindKey of Object.keys(EXPECTED) as (keyof typeof EXPECTED)[]) {
    const exp = EXPECTED[kindKey];

    it(`${kindKey}: cruise terminal ≈ ${exp.cruise} u/s (halved)`, async () => {
      const measured = await measureCruise(kindKey);
      expect(Math.abs(measured - exp.cruise) / exp.cruise).toBeLessThan(0.06);
      // Hard ceiling well below the pre-tune cruise (~2×) so a partial revert
      // (e.g. only thrust restored) still fails here.
      expect(measured).toBeLessThan(exp.cruise * 1.3);
    });

    it(`${kindKey}: hull (+50 % then arcade toughness) with shield mirror and time-preserving regen`, () => {
      const k = SHIP_KINDS[kindKey];
      expect(k.maxHealth).toBe(exp.maxHealth);
      // Shield mirrors hull (catalogue contract) ...
      expect(k.shieldMax).toBe(exp.maxHealth);
      // ... and regen rate scaled with it so full-shield regen TIME is held
      // constant at ~2 s (maxHealth / 120 per tick → 120 ticks to full).
      expect(k.shieldRegenRate).toBeCloseTo(exp.maxHealth / 120, 10);
      expect(k.shieldRegenDelayTicks).toBe(300); // delay unchanged
    });
  }
});
