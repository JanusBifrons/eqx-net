# Battle scenarios

<!-- showcase-exempt: play-test rooms for feeling out battles, not a feature of the game world -->

Eleven ready-made battles for feeling out how a fight plays, as a pilot or as a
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
| `battle-torpedo-run` | you + 2 destroyers | 6 torpedo bombers, 4 fighters | `battleship` | ~43 km (3 km past your longest gun) |
| `battle-torpedo-run-bombers` | you + 5 torpedo bombers, 4 fighters | battleship, destroyer | `torpedo-bomber` | ~43 km |

Each side is a north-south line, every hull nose north, so the fleets start
side-on. Your hull sits in the gap in the middle of your line. Each gap is a
little past the longest gun on the field (a battleship reaches ~38.7 km),
except `battle-railguns-close`, a test bed that starts inside railgun reach,
and the two missile storms (below).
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
hull radius and the frigates' spread): ~50 km in the first start, so you must
close ~8 km before your guns answer, and ~46 km in the swarm start. Point
defence needs 3 hits per cruise missile (the catalogue's `interceptHp`; no
room overrides it). There are no robots in either start.

### Torpedo run

Torpedo bombers attack a battleship. The bombers fly a run: they close to
their torpedoes' reach (~6 km), launch both tubes, break off while they
recharge (~25 s), then run in again. The fat teal torpedoes crawl in at
300 u/s; point defence needs 5 hits on each (the catalogue's `interceptHp`;
no room overrides it), and two or three hits threaten to break a capital up.
`battle-torpedo-run` puts you in the battleship with two destroyers against
6 bombers and a fighter escort; `battle-torpedo-run-bombers` puts you in the
bomber wing (5 more bombers, 4 fighters) against a battleship and a
destroyer. Both start ~43 km apart, 3 km past the battleship's guns, so the
bombers cross its whole gun reach before their torpedoes bear. Unlike the
missile storms these pass the ordinary "start apart, contact within 30 s"
check: a torpedo's reach is finite.
Lock: `battleRooms.test.ts` (kinds, counts, cruise racks, start past the guns,
sector bounds).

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
- **2026-12-01.** `battle-torpedo-run` and `battle-torpedo-run-bombers`
  (plan ordnance 3d): torpedo bombers against a battleship, from both sides.
