/**
 * Showcase capture rooms (docs/architecture/showcase-pipeline.md).
 *
 * Staged scenes for the repeatable showcase video. Each exists because no
 * existing engineering room stages that scene. Registered in `index.ts` inside
 * the test-room gate (S6) with `filterBy(['testId'])`; exported here so the
 * integration test boots EXACTLY the options the server registers.
 */
import { SCENARIO, STRUCTURE_SCENARIO_PREBUILT } from './scenarioLayouts.js';
import { CUT_FIELD_LOOK_SEED, SHOWCASE_CUT_FIELD_OPTS } from './showcaseCutFieldRooms.js';
import { weaponCutsRoomOpts } from './showcaseWeaponCutsRooms.js';

/**
 * The pilot identity base shots join as (anonymous join, seeded `eqxPlayerId`).
 * Owning the prebuilt base makes it "yours": the build preview draws green
 * links to it (cross-owner hubs are skipped by design) and the inspector reads
 * "you" instead of "Unknown". A valid UUID — the client rejects anything else.
 */
import { TIER_LEVEL_CAP, TIER_WEALTH, type BaseProfile } from '../../core/bases/baseProfile.js';
import { growBase } from '../../core/bases/growBase.js';
import { deckExtent } from '../../core/bases/baseSite.js';
import { deckBaseOriginInto } from '../../core/bases/growDeck.js';
import { TELEPORT_TEST, TELEPORT_TEST_PREBUILT, padPoint } from './teleportTestLayout.js';
import {
  COASTAL_AA_DRONES, COASTAL_AA_PREBUILT, COASTAL_AA_SPAWN, COASTAL_DRONES, COASTAL_DUEL_DRONES, COASTAL_DUEL_PREBUILT,
  COASTAL_DUEL_SPAWN, COASTAL_LINE, COASTAL_PREBUILT, COASTAL_SPAWN, DEFENCE_DRONES, DEFENCE_PREBUILT, DEFENCE_SPAWN,
} from './showcaseDefenceLayouts.js';
import { linkId } from '../../core/bases/transitNetwork.js';
import { HEART_SUPER_GUNS, heartSuperGunFunds } from '../../core/bases/galaxyBases.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import { SHOWCASE_BARGE_ROOMS } from './showcaseBargeRooms.js';
import { SHOWCASE_LEVELUP_OPTS, SHOWCASE_LOOT_OPTS } from './showcaseLevelupRooms.js';

export const SHOWCASE_PILOT_ID = '5ca5e000-0000-4000-8000-000000000001';

/** The six player ship kinds parked peacefully in a line-up. */
export const SHOWCASE_SHIP_GALLERY_OPTS = {
  testMode: true,
  asteroidConfig: [],
  peacefulDrones: true,
  dronePoses: [
    { kind: 'scout', x: -750, y: 350, angle: 0 },
    { kind: 'fighter', x: -450, y: 350, angle: 0 },
    { kind: 'interceptor', x: -150, y: 350, angle: 0 },
    { kind: 'heavy', x: 150, y: 350, angle: 0 },
    { kind: 'gunship', x: 450, y: 350, angle: 0 },
    { kind: 'missile-frigate', x: 750, y: 350, angle: 0 },
  ],
  defaultSpawnX: 0,
  defaultSpawnY: -150,
  maxClients: 4,
} as const;

/**
 * Capital-ship R&D (plan eager-sauteeing-curry): the five capitals parked side
 * by side, nose up, spaced by their beams (so either size mapping fits), with a
 * fighter and a base core for scale. Join with `startHostile=1` and they turn
 * and fire (the broadside shot).
 */
const CAPITAL_IDS = ['destroyer', 'light-cruiser', 'heavy-cruiser', 'battlecruiser', 'battleship'] as const;
function capitalLineup(spread: 'beam' | 'turn' = 'beam'): Array<{ kind: string; x: number; y: number; angle: number }> {
  const beamOf = (id: string): number => {
    const hull = (getShipKind(id).shape as { hull?: ReadonlyArray<readonly [number, number]> }).hull ?? [];
    let w = 10;
    for (const [x] of hull) w = Math.max(w, Math.abs(x));
    return 2 * w;
  };
  let gap = 0;
  // Parked: 2.6 beams apart. Fighting (`turn`): clear of each other at any
  // heading — a turning hull sweeps a circle of its radius.
  for (const id of CAPITAL_IDS) gap = Math.max(gap, spread === 'turn' ? getShipKind(id).radius * 2.2 : beamOf(id) * 2.6);
  const n = CAPITAL_IDS.length;
  const poses = CAPITAL_IDS.map((kind, i) => ({ kind: kind as string, x: (i - (n - 1) / 2) * gap, y: 0, angle: 0 }));
  poses.push({ kind: 'fighter', x: -((n - 1) / 2) * gap - gap * 0.8, y: 0, angle: 0 });
  // A parked wing of fighters south of the fleet, for scale (and the far-zoom
  // dots in the capital-pilot shot, round 3 F).
  for (let i = 0; i < 8; i++) poses.push({ kind: 'fighter', x: -1400 + (i % 4) * 260 + (i >= 4 ? 130 : 0), y: -4600 - (i >= 4 ? 220 : 0), angle: 0 });
  return poses;
}
/** Clear of every hull in the line-up (ships sit at y = 0, so their sterns
 *  reach -radius): the pilot and the base must not spawn inside a 10x hull. */
const CAPITAL_CLEAR_Y = -Math.max(...CAPITAL_IDS.map((id) => getShipKind(id).radius));
/** The pilot's Capital (deck only s6: at a deck plate centre, its ±1.9 km
 *  footprint well south of the line-up, the spawn and the fighter wing). */
const CAPITALS_BASE_AT = deckBaseOriginInto(2000, CAPITAL_CLEAR_Y - 6000, { x: 0, y: 0 });
export const SHOWCASE_CAPITALS_OPTS = {
  testMode: true,
  deck: true,
  asteroidConfig: [],
  peacefulDrones: true,
  dronePoses: capitalLineup(),
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: [{ kind: 'capital', x: CAPITALS_BASE_AT.x, y: CAPITALS_BASE_AT.y }],
  defaultSpawnX: 0,
  defaultSpawnY: Math.round(CAPITAL_CLEAR_Y - 1200),
  maxClients: 4,
};

/** Capitals Phase 3: the same line-up with live drone brains, so a join with
 *  `startHostile=1` draws real broadsides (the main room is peaceful). */
export const SHOWCASE_CAPITALS_COMBAT_OPTS = { ...SHOWCASE_CAPITALS_OPTS, peacefulDrones: false, dronePoses: capitalLineup('turn') };

/** Capitals Phase 3 review: one battleship and the pilot 4,000 u off its
 *  starboard beam — beyond every gun but the 16" main battery. */
export const SHOWCASE_CAPITAL_DUEL_OPTS = {
  ...SHOWCASE_CAPITALS_COMBAT_OPTS,
  dronePoses: [{ kind: 'battleship', x: 0, y: 0, angle: 0 }],
  prebuiltStructures: [],
  defaultSpawnX: 4000,
  defaultSpawnY: 0,
};

/** Weapon cuts shots (beam-slice, beam-vaporise-subcap, rail-channel, beam-collateral-subcap): showcaseWeaponCutsRooms.ts. */
export const { beamSlice: SHOWCASE_BEAM_SLICE_OPTS, railChannel: SHOWCASE_RAIL_CHANNEL_OPTS, beamCollateral: SHOWCASE_BEAM_COLLATERAL_OPTS, beamCollateralEdge: SHOWCASE_BEAM_COLLATERAL_EDGE_OPTS } = weaponCutsRoomOpts(SHOWCASE_CAPITALS_COMBAT_OPTS);

/** Real-scale ranges (docs/architecture/real-scale-ranges.md): the pilot
 *  (join `shipKind=battleship`) at the origin, nose +y, and an NPC battleship
 *  30 km off its starboard beam with a live brain. Needs a server and a page at
 *  real naval ranges (the default; the showcase `naval` profile also sets
 *  `EQX_NAVAL_RANGE=real` / `?navalRange=real` explicitly). */
export const SHOWCASE_LONG_GUNS_OPTS = {
  ...SHOWCASE_CAPITALS_COMBAT_OPTS,
  dronePoses: [{ kind: 'battleship', x: 30_000, y: 0, angle: 0 }],
  prebuiltStructures: [],
  defaultSpawnX: 0,
  defaultSpawnY: 0,
};

/** A mixed fight between two NPC sides that fight on sight: a drone pack in
 *  two ranks west, a robot squad in two ranks east, shields up. Rear ranks
 *  shoot past their own front ranks (friendly fire and line-of-fire holds),
 *  and the pilot spawns south of the melee. */
export const SHOWCASE_MELEE_OPTS = {
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  dronePoses: [
    // Drones, facing east.
    { kind: 'fighter', x: -450, y: -130, angle: -Math.PI / 2 },
    { kind: 'heavy', x: -450, y: 0, angle: -Math.PI / 2 },
    { kind: 'fighter', x: -450, y: 130, angle: -Math.PI / 2 },
    { kind: 'gunship', x: -620, y: -70, angle: -Math.PI / 2 },
    { kind: 'heavy', x: -620, y: 70, angle: -Math.PI / 2 },
    { kind: 'fighter', x: -540, y: -260, angle: -Math.PI / 2 },
    { kind: 'fighter', x: -540, y: 260, angle: -Math.PI / 2 },
    { kind: 'scout', x: -700, y: 0, angle: -Math.PI / 2 },
    // Robots, facing west: a bigger squad, so the fight lasts.
    { kind: 'robot-square', x: 520, y: -150, angle: Math.PI / 2 },
    { kind: 'robot-circle', x: 520, y: -50, angle: Math.PI / 2 },
    { kind: 'robot-circle', x: 520, y: 50, angle: Math.PI / 2 },
    { kind: 'robot-square', x: 520, y: 150, angle: Math.PI / 2 },
    { kind: 'robot-hexagon', x: 700, y: -90, angle: Math.PI / 2 },
    { kind: 'robot-hexagon', x: 700, y: 90, angle: Math.PI / 2 },
    { kind: 'robot-circle', x: 700, y: -240, angle: Math.PI / 2 },
    { kind: 'robot-circle', x: 700, y: 240, angle: Math.PI / 2 },
    { kind: 'robot-square', x: 840, y: -60, angle: Math.PI / 2 },
    { kind: 'robot-square', x: 840, y: 60, angle: Math.PI / 2 },
  ],
  defaultSpawnX: 0,
  defaultSpawnY: -1100,
  maxClients: 4,
};

/**
 * RTS command layer sign-off film: the pilot owns five fighters (its own hull
 * plus four more), all parked and AI-flown, with three robot cubes (the
 * weakest robot) holding position ~2 km north, just outside either side's
 * 1.6 km on-sight range of the parked fleet. Robots are hostile to players on
 * sight (allegiance stance, no 30 s decay), so a fleet sent a few hundred
 * units north and set to Hunt finds them. Roster-backed (real sectorKey,
 * outside the galaxy graph) because a Command-view join and parked hulls need
 * one. The four extra hulls come from the scene script's `fleet` step when
 * the pilot is ready; join with `startMode=command`.
 */
export const SHOWCASE_RTS_OPTS = {
  sectorKey: 'showcase-rts',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  dronePoses: [
    { kind: 'robot-square', x: 150, y: 2000, angle: Math.PI },
    { kind: 'robot-square', x: 350, y: 2050, angle: Math.PI },
    { kind: 'robot-square', x: 250, y: 2200, angle: Math.PI },
  ],
  sceneScript: [
    { atMs: 0, action: 'fleet', tag: 'wing', kind: 'fighter', count: 4, x: 0, y: 0, spread: 360 },
  ],
  defaultSpawnX: 0,
  defaultSpawnY: 0,
  maxClients: 4,
};

/**
 * Wrap-up W2c: a flagship fleet to film warping (the NPC warp). A style-B
 * battleship at the origin with a destroyer on each beam. The pilot sits south, clear
 * of the hull. Cue the jump with `test_fleet_warp` once the art has baked.
 */
const FLEET_BS_R = getShipKind('battleship-b').radius;
export const SHOWCASE_FLEET_WARP_OPTS = {
  testMode: true,
  asteroidConfig: [],
  peacefulDrones: true,
  solarSectors: true,
  dronePoses: [
    { kind: 'battleship-b', x: 0, y: 0, angle: Math.PI / 2 },
    // Destroyers abreast, a little astern (staging: gunships are a few pixels
    // at capital zoom, so the staged fleet is capitals only).
    { kind: 'destroyer-c', x: Math.round(FLEET_BS_R * 0.3), y: Math.round(FLEET_BS_R * 0.45), angle: Math.PI / 2 },
    { kind: 'destroyer', x: Math.round(FLEET_BS_R * 0.3), y: -Math.round(FLEET_BS_R * 0.45), angle: Math.PI / 2 },
  ],
  defaultSpawnX: 0,
  defaultSpawnY: -Math.round(FLEET_BS_R * 2.2),
  maxClients: 4,
};

/**
 * A powered fenced deck base (deck only s6): a shield-pylon WALL, battery,
 * bolt + missile turrets on a bastion outside it and a drone pack beyond the
 * bastion (join with `startHostile=1`). The spawn sits INSIDE the fence, so
 * drone fire lands on the wall. Laid by the base generator
 * (`showcaseDefenceLayouts.ts`).
 */
export const SHOWCASE_DEFENCE_OPTS = {
  testMode: true,
  deck: true,
  asteroidConfig: [],
  structureGridPulseMs: 100,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: DEFENCE_PREBUILT,
  // P2d — missile turrets spend munitions; stock the Capital.
  prebuiltStorageGoods: { munitions: 50 },
  dronePoses: DEFENCE_DRONES,
  defaultSpawnX: DEFENCE_SPAWN.x,
  defaultSpawnY: DEFENCE_SPAWN.y,
  maxClients: 4,
} as const;

/**
 * A small powered base OWNED by the showcase pilot: Capital, two connector
 * relays, two solars, a miner on an asteroid and a turret facing a parked
 * drone (the `structure-scenario-test` layout). Room to the north-east for the
 * build shot to place into.
 */
export const SHOWCASE_BASE_OPTS = {
  testMode: true,
  asteroidConfig: [],
  peacefulDrones: true,
  structureGridPulseMs: 250,
  deck: true,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  // The shared scenario base, laid on the deck (scenarioLayouts.ts).
  prebuiltStructures: [...STRUCTURE_SCENARIO_PREBUILT],
  scenarioAsteroids: [{ ...SCENARIO.asteroid }],
  scenarioDrones: [{ ...SCENARIO.drone }],
  defaultSpawnX: SCENARIO.spawn.x,
  defaultSpawnY: SCENARIO.spawn.y,
  maxClients: 4,
} as const;

/**
 * A dense field for the scale shot: 500 bodies (60 % asteroids, the rest
 * peaceful drones) packed into a 2500 u radius — inside one client's interest
 * window, so it reads as dense on screen. (`swarm-tidi`'s 4000 are spread over
 * 32 000 u, so they look sparse and cost ~5 fps to film on a laptop.)
 */
export const SHOWCASE_SWARM_OPTS = {
  testMode: true,
  swarmCount: 500,
  swarmRatio: 0.6,
  swarmRadius: 2500,
  peacefulDrones: true,
  defaultSpawnX: 0,
  defaultSpawnY: 0,
  maxClients: 4,
} as const;

/**
 * The pilot's home base, roster-backed (real sectorKey, outside the galaxy
 * graph) so cargo can be hauled home: join with `initialCargo` far to the
 * south-west, fly past the Miner drilling its asteroid, and hover by the
 * Capital to unload (hover drop, structure-shapes S9). Peaceful — no drones.
 */
export const SHOWCASE_HOMESTEAD_OPTS = {
  sectorKey: 'showcase-homestead',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  peacefulDrones: true,
  structureGridPulseMs: 250,
  deck: true,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: [...STRUCTURE_SCENARIO_PREBUILT],
  scenarioAsteroids: [{ ...SCENARIO.asteroid }],
  // Open floor south-west of the deck base, beyond the Miner and the Turret.
  defaultSpawnX: -4000,
  defaultSpawnY: -2500,
  maxClients: 4,
} as const;

/**
 * A named elite with a bounty and two escorts, on cue (the EliteDirector only
 * sends them on its own schedule). Roster-backed so the bounty pays into the
 * killer's wallet. Join with `startHostile=1`.
 */
export const SHOWCASE_BOUNTY_OPTS = {
  sectorKey: 'showcase-bounty',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  dronePoses: [
    { kind: 'heavy', x: 0, y: 650, angle: Math.PI, hullExposed: true, elite: { name: 'Kestrel Vane', healthMul: 0.35 } },
    { kind: 'fighter', x: -260, y: 760, angle: Math.PI, hullExposed: true },
    { kind: 'fighter', x: 260, y: 760, angle: Math.PI, hullExposed: true },
  ],
  defaultSpawnX: 0,
  defaultSpawnY: -150,
  maxClients: 4,
} as const;

/**
 * v4 T1/T2 — a paired teleporter pair that fires when a ship boards: the
 * teleport-test base on the deck (teleportTestLayout.ts). The pilot spawns
 * off the first pad's outer (+y) doorway, flies onto it, is warned, the doors
 * close, and the jump lands it on the other pad. Capacitors kept full.
 */
/** Off the first pad's outer doorway (local +y), on open floor. */
export const SHOWCASE_TP_SPAWN = padPoint(TELEPORT_TEST.from, 0, 1100);
export const SHOWCASE_TELEPORT_OPTS = {
  sectorKey: 'showcase-teleport',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  peacefulDrones: true,
  structureGridPulseMs: 100,
  teleportCycleScale: 0.6,
  deck: true,
  prebuiltStructures: TELEPORT_TEST_PREBUILT,
  prebuiltStructuresOwner: 'scenario',
  pairTeleporters: true,
  teleportShipBoards: true,
  teleportFullCharge: true,
  defaultSpawnX: SHOWCASE_TP_SPAWN.x,
  defaultSpawnY: SHOWCASE_TP_SPAWN.y,
  maxClients: 4,
} as const;

// ── Coastal defences (plan coastal-defences) ───────────────────────────────
const COASTAL_STOCK = { munitions: 400, fuel: 400 } as const;
export { COASTAL_LINE };

/**
 * The gun catalogue on the range: every battery on the bastions of a fenced
 * deck base (deck only s6), owned by the pilot, with parked targets at each
 * gun's reach — fighters for the AA, gunships for the 5", a destroyer for the
 * coastal guns and a battleship far out for the super-guns. Peaceful targets:
 * the guns do the shooting (a player's guns engage every combat drone).
 */
export const SHOWCASE_COASTAL_OPTS = {
  testMode: true,
  deck: true,
  asteroidConfig: [],
  peacefulDrones: true,
  structureGridPulseMs: 100,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: COASTAL_PREBUILT,
  prebuiltStorageGoods: COASTAL_STOCK,
  dronePoses: COASTAL_DRONES,
  defaultSpawnX: COASTAL_SPAWN.x,
  defaultSpawnY: COASTAL_SPAWN.y,
  maxClients: 4,
};

/**
 * The AA screen: quad Bofors and 5" mounts on the bastions, the pilot inside
 * the fence, and a fighter pack with gunships that attacks (join with
 * `startHostile=1`). The AA takes the fighters, the 5" the gunships (calibre
 * priority).
 */
export const SHOWCASE_COASTAL_AA_OPTS = {
  testMode: true,
  deck: true,
  asteroidConfig: [],
  structureGridPulseMs: 100,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: COASTAL_AA_PREBUILT,
  prebuiltStorageGoods: COASTAL_STOCK,
  dronePoses: COASTAL_AA_DRONES,
  defaultSpawnX: COASTAL_AA_SPAWN.x,
  defaultSpawnY: COASTAL_AA_SPAWN.y,
  maxClients: 4,
};

/**
 * The coastal duel: an 8" casemate, an 11" triple turret and a 16" barbette
 * on the bastions against a battleship standing off 5 km out. The pilot (who
 * can't die) sits inside the fence; `test_aggro` turns the battleship on, and
 * its broadsides and the battery's salvos cross the gap.
 */
export const SHOWCASE_COASTAL_DUEL_OPTS = {
  testMode: true,
  deck: true,
  asteroidConfig: [],
  structureGridPulseMs: 100,
  prebuiltStructuresOwner: SHOWCASE_PILOT_ID,
  prebuiltStructures: COASTAL_DUEL_PREBUILT,
  prebuiltStorageGoods: COASTAL_STOCK,
  dronePoses: COASTAL_DUEL_DRONES,
  defaultSpawnX: COASTAL_DUEL_SPAWN.x,
  defaultSpawnY: COASTAL_DUEL_SPAWN.y,
  maxClients: 4,
};

/** v4 M — a region power's garrison (a fenced gun-base) with its patrol.
 *  Coastal defences: a region-heart garrison, so it mounts the super-guns. */
const GARRISON_PROFILE: BaseProfile = {
  tier: 'stronghold',
  role: 'military',
  ownerFaction: 'core',
  wealth: TIER_WEALTH.stronghold[1] * 2 + heartSuperGunFunds(),
  levelCap: TIER_LEVEL_CAP.stronghold[1],
  fenced: true,
  superGuns: HEART_SUPER_GUNS,
};
/** Laid on the deck (the room is a deck room): its plates count too. */
export const GARRISON_EXTENT = deckExtent(growBase(GARRISON_PROFILE, 7, [], { deck: true }).placements);
export const SHOWCASE_GARRISON_OPTS = {
  sectorKey: 'showcase-garrison',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  deck: true,
  npcBases: [{ baseId: 'mil', role: 'military', tier: 'stronghold', seed: 7, x: 0, y: 0, side: 'core', profile: GARRISON_PROFILE }],
  defaultSpawnX: 0,
  // South of the patrol's corners (they fly 500 u outside the base).
  defaultSpawnY: Math.round(GARRISON_EXTENT.y0 - 900),
  maxClients: 4,
};

/**
 * v4 H — a transit hub and a trade port it links to, side by side in one
 * room (the link's two ends; galaxy links join two sectors). The pilot spawns
 * on the hub's link pad with credits: it is asked the toll, pays, the doors
 * close, and it lands at the port.
 */
const HUB_LINK = linkId({ sector: 'showcase-hub', baseId: 'hub' }, { sector: 'showcase-hub', baseId: 'port' });
const HUB_PROFILE: BaseProfile = {
  tier: 'settlement', role: 'transit', ownerFaction: 'traders', wealth: 20_000, levelCap: 2, fenced: false, links: [HUB_LINK],
};
const PORT_PROFILE: BaseProfile = {
  tier: 'outpost', role: 'trade', ownerFaction: 'traders', wealth: 6_000, levelCap: 1, fenced: false, links: [HUB_LINK],
};
const HUB_GROWN = growBase(HUB_PROFILE, 11, ['station'], { deck: true });
const PORT_GROWN = growBase(PORT_PROFILE, 12, ['station'], { deck: true });
const HUB_EXT = deckExtent(HUB_GROWN.placements);
const PORT_EXT = deckExtent(PORT_GROWN.placements);
/** Capital positions: the two deck bases side by side, each on a plate
 *  centre (where the room seeds a deck base), at least 700 u apart. */
const HUB_AT = deckBaseOriginInto(-HUB_EXT.x1 - 350, 0, { x: 0, y: 0 });
const PORT_AT = { x: 0, y: 0 };
for (let x = HUB_AT.x + HUB_EXT.x1 - PORT_EXT.x0 + 700; deckBaseOriginInto(x, 0, PORT_AT).x + PORT_EXT.x0 < HUB_AT.x + HUB_EXT.x1 + 700; x += 500);
export const SHOWCASE_HUB_X = HUB_AT.x;
export const SHOWCASE_PORT_X = PORT_AT.x;
const HUB_PAD = HUB_GROWN.placements.find((p) => p.link === HUB_LINK)!;
const PORT_PAD = PORT_GROWN.placements.find((p) => p.link === HUB_LINK)!;
/** Where the two link pads end up (the shot frames them). */
export const SHOWCASE_HUB_PAD = { x: HUB_AT.x + HUB_PAD.x, y: HUB_AT.y + HUB_PAD.y };
export const SHOWCASE_PORT_PAD = { x: PORT_AT.x + PORT_PAD.x, y: PORT_AT.y + PORT_PAD.y };
export const SHOWCASE_HUB_OPTS = {
  sectorKey: 'showcase-hub',
  testMode: true,
  droneCount: 0,
  asteroidConfig: [],
  peacefulDrones: true,
  sectorFeatures: ['station'],
  teleportCycleScale: 0.6,
  teleportFullCharge: true,
  deck: true,
  npcBases: [
    { baseId: 'hub', role: 'transit', tier: 'settlement', seed: 11, x: HUB_AT.x, y: HUB_AT.y, side: 'traders', features: ['station'], profile: HUB_PROFILE },
    { baseId: 'port', role: 'trade', tier: 'outpost', seed: 12, x: PORT_AT.x, y: PORT_AT.y, side: 'traders', features: ['station'], profile: PORT_PROFILE },
  ],
  defaultSpawnX: SHOWCASE_HUB_PAD.x,
  defaultSpawnY: SHOWCASE_HUB_PAD.y,
  maxClients: 4,
};

/** Cut-field shots: showcaseCutFieldRooms.ts; level-up / loot shots: showcaseLevelupRooms.ts. */
export { CUT_FIELD_LOOK_SEED, SHOWCASE_CUT_FIELD_OPTS, SHOWCASE_LEVELUP_OPTS, SHOWCASE_LOOT_OPTS };

/** Room name → options, registered in `index.ts`. */
export const SHOWCASE_ROOMS = {
  'showcase-cut-field': SHOWCASE_CUT_FIELD_OPTS,
  'showcase-ship-gallery': SHOWCASE_SHIP_GALLERY_OPTS,
  'showcase-base': SHOWCASE_BASE_OPTS,
  'showcase-defence': SHOWCASE_DEFENCE_OPTS,
  'showcase-levelup': SHOWCASE_LEVELUP_OPTS,
  'showcase-loot': SHOWCASE_LOOT_OPTS,
  'showcase-swarm': SHOWCASE_SWARM_OPTS,
  'showcase-homestead': SHOWCASE_HOMESTEAD_OPTS,
  'showcase-bounty': SHOWCASE_BOUNTY_OPTS,
  'showcase-teleport': SHOWCASE_TELEPORT_OPTS,
  'showcase-garrison': SHOWCASE_GARRISON_OPTS,
  'showcase-hub': SHOWCASE_HUB_OPTS,
  'showcase-capitals': SHOWCASE_CAPITALS_OPTS,
  'showcase-capitals-combat': SHOWCASE_CAPITALS_COMBAT_OPTS,
  'showcase-capital-duel': SHOWCASE_CAPITAL_DUEL_OPTS,
  'showcase-beam-slice': SHOWCASE_BEAM_SLICE_OPTS,
  'showcase-rail-channel': SHOWCASE_RAIL_CHANNEL_OPTS,
  'showcase-beam-collateral': SHOWCASE_BEAM_COLLATERAL_OPTS,
  'showcase-beam-collateral-edge': SHOWCASE_BEAM_COLLATERAL_EDGE_OPTS,
  'showcase-long-guns': SHOWCASE_LONG_GUNS_OPTS,
  'showcase-melee': SHOWCASE_MELEE_OPTS,
  'showcase-coastal': SHOWCASE_COASTAL_OPTS,
  'showcase-coastal-aa': SHOWCASE_COASTAL_AA_OPTS,
  'showcase-coastal-duel': SHOWCASE_COASTAL_DUEL_OPTS,
  'showcase-fleet-warp': SHOWCASE_FLEET_WARP_OPTS,
  ...SHOWCASE_BARGE_ROOMS,
  'showcase-rts': SHOWCASE_RTS_OPTS,
} as const;
