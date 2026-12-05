/**
 * Long-range ordnance records (`WeaponCatalogue`'s extension point for new
 * weapon rows): the cruise missile and the torpedo. Pure data; the catalogue
 * imports, scales and registers them (`WEAPON_IDS` order lives there).
 */
import type { MissileWeaponDef } from './WeaponCatalogue.js';

/**
 * Cruise missile (plan ordnance cruise 1, owner-approved): leaves the tube at
 * 150 u/s, boosts to 900 u/s over 3 s, then cruises with no drag to its target
 * anywhere in the sector. ABSOLUTE (not `profiled`): its reach is the sector,
 * not a ship-scale distance. Lost target: coasts and is cleared after 30 s.
 * The missile frigate's two racks carry it (plan ordnance cruise 4).
 */
export const CRUISE_MISSILE_DEF: MissileWeaponDef = {
  id: 'cruise-missile',
  displayName: 'Cruise Missile',
  mode: 'missile',
  damage: 300, // 2x heat-seeker
  cooldownTicks: 180, // 2x heat-seeker
  energyCost: 60, // as heat-seeker
  speed: 900, // cruise speed
  launchSpeed: 150,
  boostTicks: 180,
  radius: 4,
  // = lostTargetTicks, so the snapshot's lifePct reads 1 while it has its
  // target and runs down over the lost-target coast.
  lifetimeTicks: 1800,
  lostTargetTicks: 1800,
  // Bends round the field and structures to a clear waypoint (plan 4b).
  steersAroundObstacles: true,
  unlimitedReach: true,
  // A third of the heat-seeker's 1.5 rad/s: a wide, gentle turn.
  turnRate: 0.5,
  splashRadius: 60,
  splashFalloffMin: 10,
  splashImpulse: 30,
  directImpulseBonus: 20,
  splashExcludeOwner: true,
  proximityFuseRadius: 0,
  // Two PDC rounds (owner take 10: "PDCs are effective"); the torpedo takes five.
  interceptHp: 2,
};

/**
 * Torpedo (plan ordnance 3b, owner-approved: "lock on + slow turn"): a slow,
 * fat capital-killer. 300 u/s is about half a fighter's top speed (530-670)
 * but nearly twice a capital's (~165), and 0.25 rad/s is a 1.2 km turn
 * circle: a fighter sidesteps or outruns it, a capital cannot. Five PDC rounds
 * (1 damage each) shoot one down. 4000 damage is in the railgun's league
 * (7500): two or three hits break a battleship (11.3k hull). ABSOLUTE like
 * the cruise missile. Reach = 300 x 2400 / 60 x 0.5 = 6 km, the bomber's
 * release distance (plan 3c).
 */
export const TORPEDO_DEF: MissileWeaponDef = {
  id: 'torpedo',
  displayName: 'Torpedo',
  mode: 'missile',
  damage: 4000,
  cooldownTicks: 600, // 10 s per tube
  energyCost: 120,
  aiStandOff: true,
  speed: 300,
  radius: 10,
  lifetimeTicks: 2400, // 40 s, 12 km of run
  turnRate: 0.25,
  splashRadius: 120,
  splashFalloffMin: 20,
  splashImpulse: 80,
  directImpulseBonus: 60,
  splashExcludeOwner: true,
  proximityFuseRadius: 0,
  interceptHp: 5,
};
