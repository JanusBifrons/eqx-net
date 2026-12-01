/**
 * Torpedo Bomber (plan ordnance 3c): a sub-cap that kills capitals. Two
 * torpedo tubs under the wings and a nose laser for anything that comes
 * close. It flies a run: close to its torpedoes' reach (~6 km), launch,
 * break off while it recharges, then run in again (the stand-off launch,
 * `aiStandOff` on the torpedo; `CombatSteer.standOff`).
 *
 * Tuning intent: the tubs come FIRST (`engagementProfile` reads the first
 * mount), so the AI flies it as a torpedo boat, not a laser ship. Faster
 * than its own 300 u/s torpedoes, so it out-runs a torpedo aimed at it and a
 * fighter out-runs it. Energy: a launch (both tubes, one slot) costs 120 of
 * the 260 pool (× ENERGY_POOL_MUL); regen is slow (~6/s), so a run is about two
 * launches before it breaks off for ~25 s to recharge.
 */

import { defineShipKind } from '../shipScale/defineShipKind.js';
import { type ShipKind } from './types.js';

export const TORPEDO_BOMBER: ShipKind = defineShipKind({
  id: 'torpedo-bomber',
  displayName: 'Torpedo Bomber',
  description: 'Capital killer. Two slow, heavy torpedoes from ~6 km, then it breaks off to recharge; a nose laser for close work.',
  thrustImpulse: 1.2,
  reverseFactor: 0.35,
  boostMultiplier: 1.8,
  maxAngvel: 1.1,        // ≈63°/s: between the heavy (1.4) and the frigate (0.8).
  maxSpeed: 720,         // between the frigate (600) and the heavy (950).
  linearDamping: 0.18,
  angularDamping: 0,
  lateralGrip: 0.012,
  radius: 20,            // between the heavy (16) and the frigate (24).
  maxHealth: 320,
  shieldMax: 300,
  shieldRegenDelayTicks: 300,
  shieldRegenRate: 300 / 120,
  energyMax: 130,        // authored 1×: the live pool is 260 (ENERGY_POOL_MUL).
  energyRegenRate: 0.1,  // ~6/s: a 10 s tube reload earns back half a launch.
  ai: { thrust: 0.55 },
  aiRole: 'missileBoat',
  shape: {
    kind: 'polygon',
    color: 0x3fb8a8,
    scale: 1,
    // Short fuselage, broad swept wings carrying the tubs.
    points: [
      [0, -20],
      [6, -12],
      [20, 4],
      [20, 12],
      [6, 10],
      [5, 18],
      [-5, 18],
      [-6, 10],
      [-20, 12],
      [-20, 4],
      [-6, -12],
    ],
  },
  mounts: [
    // Torpedo tubs under the wings (game-space: +y forward). Narrow fixed
    // arc: the bomber points its nose at the capital to launch.
    {
      id: 'tube-l',
      localX: -12,
      localY: 4,
      baseAngle: 0,
      arcMin: -Math.PI / 18,
      arcMax: Math.PI / 18,
      rotationSpeed: 1,
      weaponId: 'torpedo',
      size: 'L',
    },
    {
      id: 'tube-r',
      localX: 12,
      localY: 4,
      baseAngle: 0,
      arcMin: -Math.PI / 18,
      arcMax: Math.PI / 18,
      rotationSpeed: 1,
      weaponId: 'torpedo',
      size: 'L',
    },
    // Nose laser: a small-arc turret like the fighter's.
    {
      id: 'nose',
      localX: 0,
      localY: 16,
      baseAngle: 0,
      arcMin: -Math.PI / 6,
      arcMax: Math.PI / 6,
      rotationSpeed: 4,
      weaponId: 'laser',
    },
  ],
  slots: [
    { id: 'torpedoes', displayName: 'Torpedoes', mountIds: ['tube-l', 'tube-r'], colour: 0 },
    { id: 'laser', displayName: 'Laser', mountIds: ['nose'], colour: 1 },
  ],
});
