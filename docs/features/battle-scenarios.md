# Battle scenarios

<!-- showcase-exempt: play-test rooms for feeling out battles, not a feature of the game world -->

Ten ready-made battles for feeling out how a fight plays, as a pilot or as a
commander. No bases, no turrets, no rocks: two fleets in empty space.

## Why

The owner wanted to feel battles at fleet scale (capital lines, sub-cap
swarms, mixed fleets) without building them by hand. Earlier test setups put
both sides inside weapons range at the start, so the fight was already on when
the room opened. Here the fleets **start apart and fly in**: the opening
seconds are the lines closing, and the first shots come as they pull into
range.

## The rooms

Open with `?room=<name>&shipKind=<hull>` (on the phone lane: the lane link
plus those). Add `&startMode=command` to start in command view. Sign in first
so the fleet is yours to command.

| Room | Your side | Enemy | Join as | Start gap |
|---|---|---|---|---|
| `battle-capitals` | you + battlecruiser, heavy + light cruiser, 2 destroyers | battleship, battlecruiser, heavy + light cruiser, 2 destroyers | `battleship` | 42 km |
| `battle-caps-vs-subcaps` | you + heavy + light cruiser, 2 destroyers | 16 fighters, 8 heavies, 6 gunships, 4 missile frigates | `battleship` | 40 km |
| `battle-subcaps-vs-caps` | you + 7 fighters, 4 heavies, 4 gunships, 2 missile frigates | battleship, heavy + light cruiser, 2 destroyers | `fighter` | 40 km |
| `battle-subcaps` | you + 6 fighters, 3 heavies, 2 gunships, 2 missile frigates | 8 fighters, 2 interceptors, 4 heavies, 3 gunships, 2 missile frigates | `fighter` | 8 km |
| `battle-mixed` | you + heavy cruiser, destroyer; a wing of 6 fighters, 3 heavies, 2 gunships 4 km ahead | battleship, heavy cruiser, destroyer; a wing of 7 fighters, 3 heavies, 2 gunships, 2 missile frigates 4 km ahead | `battleship` | 46 km |
| `battle-railguns` | you + a second rail battleship, 2 destroyers | battleship, battlecruiser, heavy + light cruiser, 2 destroyers | `battleship-rail` | 44 km |
| `battle-railguns-close` | you + 2 rail battleships | heavy cruiser, 2 light cruisers, 2 destroyers | `battleship-rail` | 20 km (already in railgun range) |
| `battle-missile-storm` | you + 2 destroyers | 6 missile frigates | `battleship` | ~50 km (8 km past your longest gun) |
| `battle-missile-storm-swarm` | you + 7 missile frigates | battleship + a destroyer to its north | `missile-frigate` | ~46 km (4 km past its longest gun) |
| `battle-scout-race` | you (a scout, ~8.7 km ahead) + 4 fighters, 2 heavies, 2 gunships, 2 missile frigates | the mirror: an AI scout ahead of the same strike group | `scout` | ~22 km line to line (scouts ~4.5 km apart) |

Each side is a north-south line, every hull nose north, so the fleets start
side-on. Every sub-cap wing starts in the fleet's own wedge (the group Move's
slots, spaced by the kind's `flockSeparation` and never closer than a hull
width plus a hull radius sideways), tip on the group point and pointing at the
enemy, so no ship has a sister in its forward lane: a frigate at the back no
longer fires its fixed missile racks into one ahead. Only the START is a
wedge: once the fight is on, each AI pilot flies its own target (formation
holding is a peacetime flock job). Your hull sits in the gap in the middle of
your line. Each gap is a
little past the longest gun on the field (a battleship reaches ~38.7 km),
except `battle-railguns-close`, a test bed that starts inside railgun reach,
the two missile storms and the scout race (below).
A unit test checks that no ship's guns reach any enemy at the start and that
first contact comes within 30 s at full closing speed. Missile frigates carry
cruise missiles, which reach the whole sector, so in every room with frigates
they fire on their first lock; the test leaves sector-wide weapons out.

### Missile storm (point defence)

You fly a battleship while missile frigates pour cruise missiles into it; the yellow PDC streams snap round and pick missiles off,
and some still get through. The second start, `battle-missile-storm-swarm`,
puts you in a missile frigate swarming a battleship, so you feel the PDCs from
the other side. Two starts are two rooms, like `battle-caps-vs-subcaps` and
`battle-subcaps-vs-caps`: a battle room never reads client options, so the
room name picks the side and `shipKind` picks the hull.

Cruise missiles reach the whole sector, so the frigates fire from the start.
Every frigate starts outside the battleship's longest gun (the naval_xl,
~38.7 km from its hull edge; the gap is derived from `shipLockRange`, the
hull radius and a small margin): ~50 km in the first start, so you must
close ~8 km before your guns answer, and ~46 km in the swarm start. Point
defence needs 2 hits per cruise missile (the catalogue's `interceptHp`; no
room overrides it). There are no robots in either start.
Lock: `battleRooms.test.ts` (kinds, counts, cruise racks, start past the guns,
sector bounds).

### Scout race (sensors)

In the battle rooms each side sees only what its own eyes and radar spot
([sensors](../architecture/sensors.md)), and nothing locks a target its side
cannot see. Here you fly a scout ahead of a small strike group; the enemy
mirrors it with an AI scout. At the start there is no enemy on screen: the
two strike groups are too far apart for any of their radars, and each scout
sits just outside the other scout's. Fly on and your scout finds the enemy
scout, then the enemy group, before either group could see the other; from
then your whole fleet can lock what your scout sees. Whoever finds the other
fleet first gets the first lock.

Every gap comes from the sensor rules, not fixed distances: each scout leads
its group by the furthest a scout spots any strike-group hull (`spotReach`:
the eye, or the radar scaled by the target's signature, to its hull edge,
plus how far the group's wedge reaches), and the scouts start 1 km outside spotting each
other. Lock: `battleRooms.test.ts` (no strike ship spots the enemy group at
the start, nobody spots any enemy at the start, and each scout spots the
enemy group before the groups could spot each other at full closing speed).

Leaving and rejoining starts a fresh battle: the room is thrown away when the
last pilot leaves, and a new one clears the last run's ships first.

## How it works

Built on the perf-scene timeline (`sceneScript`, `SceneScriptRunner`), with
no new system:

- **Your side** is a `fleet` step: parked hulls owned by you, flown by the AI
  pilot (hunt, aggressive). Command them like any fleet.
- **The enemy** is `spawn` steps marked hostile. A hostile mark is forgotten
  after ~30 s without a hit, so a repeating `aggro` step re-marks each enemy
  group every 20 s for 10 minutes and they keep closing. The mark covers
  every pilot in the room, flying or parked in Command view, so a commander
  gets the same battle as a pilot (lock: `battleCapitalsShellsFire.test.ts`).
- **Sealed** like the [sandbox](sandbox.md) (`sealedSectors.ts`): never saved,
  no exits, no real credits, and its ships never reach your real Hangar.

Code: `src/server/rooms/testRooms/battleRooms.ts` (the layouts and
`BattleRoom`). Registered with the sandbox (`shouldRegisterSandboxRoom`), so
they are on the phone lane. Like the sandbox, client create options never
reach the room. A scene script now runs in testMode rooms and in sealed
sectors. Lock: `battleRooms.test.ts`.

## The trailer battle room

`showcase-trailer-battle` (showcaseTrailerRooms.ts) is the battle the
trailer's beats 1-5 are filmed in, one take per beat. It needs a pre-built
base, so it is a testMode showcase room, not a sealed battle room, but it is
made the same way (scene `fleet`, hostile `spawn` + `aggro`, `warp`):

- **The battery:** a Capital, two Reactors and a shield pylon inside the
  fence, and five 80 cm siege guns the base generator lays on bastions
  outside it, each turned 30° west of south (a kind-only
  `prebuiltStructures` entry may give `rot`). Every shot hits the first
  thing in its path, own side included, and a laid battery stands in a
  clump: on an unfenced deck the guns stand one behind another, and a gun's
  shell hit the gun in front. From the bastions every gun's path to the rail
  battleship's arrival (south-south-west, 13-17 km off) is clear of every
  footprint of the base. No other hostile is inside any gun's ±30° arc, so
  the one shell each gun has every two minutes is saved for the rail ship.
  Flight time is about 9-12 s, and the shells' paths pass clear of your line.
- **Your line:** a heavy cruiser and a battlecruiser at 40 % hit points and a
  battleship at 70 % (the light cruiser's turrets fire back; at 40 % the
  battleship lost the broadside) in a row running east from the arrival, so the rail ship's slugs
  run down it. A warp sets a ship down clear of other hulls, each kept off by
  both ships' `spawnClearance` (~10 km for these two): the head stands 1 km
  past that, so the rail ship lands on the point. The head is still nearer
  the arrival than any building: a heavy gun ranks capitals and buildings
  alike and takes the nearer, and a slug flies on through every deck plate
  it kills. Your fighter and a V of four fighters (`escort`, wedge) start by
  a wreck field north of the battleship.
- **The enemy, in story order:** six fighters south-east of your battleship
  from the start; a light cruiser that waits far east and warps in beside
  them at 20 s (it lands about 18 s later, and your battleship's broadside
  kills it 16-38 s after that: its guns share their fire with the fighters);
  then the rail battleship, which waits 60 km off and warps to the arrival
  at 100 s, landing 20° off your line. Head-on (from the west) its bow
  masked its main guns; at 30-40° its turrets (4°/s) and charge (6 s) were
  too slow and the volley killed it first. At 20°, without test caps, its
  first slug kills down your line ~10.6 s after it lands and the siege
  volley erases it ~13 s after (beat 4, then beat 5). A cruiser seeded on its spot was dead 11 s after the room
  opened, before a take could start (the art bakes for ~15 s), so each
  beat's take is timed off these warps (`showcase/shots/trailerBeats.ts`).

Lock: `trailerBattleRoom.test.ts` (the arcs, the reach and flight time, the
shell paths clear of every footprint of the base and of the line, the line
nearer than the base, the interest sizes the shots were framed for, and the
seeded room) and `trailerSiegeVolley.test.ts` (the ship lands on the point,
all five guns lock and fire on it, the shells that land on it destroy it
within 4 s, and the rest land in its wreck, hitting nothing else), and
`trailerBattleTimeline.test.ts` (at the real rules, your line kills the
cruiser after its warp and before the rail ship's).

`trailerRailPierce.test.ts` locks beat 4: one rail slug kills two or more of
your line, flying on down it. An enemy capital's turrets aim at your AI-flown
fleet ships too (`fleetHullMountTargets.ts`; before that the rail ship never
fired down your line). Known gap: your own capitals' small shells can kill
your battlecruiser while they fire at the fighters among your line.

## Future plans

- Pretty room names in the HUD (it shows the raw room name).
- More mixes as the owner asks: fleet sizes, carriers, an ambush from the side.
- A pick-your-battle list in the Hangar instead of links.

## History

- **2026-11-27.** First five rooms. The owner's brief: capitals against
  capitals, capitals against sub-caps, many sub-caps, and mixed fleets,
  nowhere near any base, "just pulling into weapons range now".
- **2026-11-30.** `battle-railguns`: the owner wanted to try railgun
  capitals; you fly a rail battleship with a second one and a destroyer screen
  against an ordinary naval capital line.
- **2026-11-30.** `battle-railguns-close`: the owner wanted railgun re-cuts
  easy to test, with the ships already in range; three rail battleships start
  20 km from a cruiser and destroyer line (unit test: every own ship reaches
  every enemy at the start).
- **2026-11-30.** Owner play test: "the other ships aren't firing". Joined
  in Command view, neither line ever fired: the `aggro` mark reached only
  pilots flying. It now reaches every pilot in the room.
- **2026-12-01.** `battle-missile-storm` and `battle-missile-storm-swarm`
  (plan ordnance 1d): a room to feel point defence from both sides of a
  missile attack.
- **2026-12-01.** Cruise missiles (plan ordnance cruise 4): the missile
  frigate's racks carry cruise missiles in every room; both storms start the
  frigates past the battleship's longest gun (~50 km and ~46 km), and the
  robot flank left start A, so you have to fly in to bring the guns back.
