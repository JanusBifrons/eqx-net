# Sensors: who knows where whom is

<!-- showcase-exempt: S1a is server-only; nothing on screen changes until S1b sends the picture to clients -->

Each SIDE keeps one picture of the sector: for every ship, drone and structure in it, whether that side SEES it now, saw it a moment ago (FADING), or has lost it (GONE). Slice S1a builds the picture on the server. Nothing reads it yet: S1b sends it to clients, and later slices let AI pilots and the HUD use it.

## The rules

Shared rule code: `src/shared-types/sensors/spotting.ts` (one source for server and, later, client, #15). Ranges: `src/shared-types/sensors/sensorRanges.ts` (S0, see [ai-pilots](ai-pilots.md)).

- **Sides.** A side is `parseOwner(owner).faction`, the same model the control meter counts by (`sectorLiveCounts.ts`): a pilot hull (active or lingering, so AI wingmen too) is on its player's side; an NPC drone on its patrol faction, else its kind's allegiance; a structure on its owner's. NPC factions are their own sides. Allies (`AllianceProvider`) share one picture.
- **Eyes.** Every live ship, drone and built structure on the side. A side always SEES its own entities.
- **Ranges.**
  - Ship eye = `eyeRangeFor(kind)`, the circle the flying view shows at its zoom floor.
  - Ship radar = `roleSensorRange(aiRole, engagementProfile(kind).fireRange)`, the same number `HostileDroneBehaviour` uses.
  - **Structures** have no AI role or flying view, so (`structureSenses` in `SensorSubsystem.ts`): eye = `eyeRangeFor({ radius })`, the hull-floor view a ship of that size would have (~1.4 km); radar = `roleSensorRange('capital', weaponRange ?? 0)`, 1.5 × weapon reach, floored at `ON_SIGHT_ENGAGE_RANGE` for unarmed buildings. A blueprint (not built) is a target but not an eye.
- **Distance** is to the target's hull EDGE: centre distance minus its radius, floored at 0.
- **Spotting.** Inside any friendly eye: certain. Beyond, out to `detectionRange(radar, signature)` (linear in signature over the fighter's, never capped): ONE die per (side, target) per beat with chance `s/(s+1)`, `s = signature / REFERENCE_SIGNATURE`. A fighter rolls 1/2 at the edge of radar; a battleship is spotted from far away within a beat or two.
- **Dice** are seeded by (beat index, side, target) (`fnvMixU32`), so a replay rolls the same.
- **States.** Spotted this beat: SEEN. Last seen under `FADE_SECONDS` (10 s) of game time ago: FADING. Otherwise, or never seen: GONE.
- **TRAVELLING** ships (warp, player or NPC) neither see nor are seen (#17).

## How it runs

- `SensorSubsystem` (`src/server/rooms/SensorSubsystem.ts`) walks, once per `SENSOR_BEAT_MS` (1 s) of GAME time on the room's `gameClock` (#20; it stops while the sector sleeps): active pilots (`isPilotedActive`), lingering hulls (`isLingeringHull`), swarm drones, structures. Pilot hulls are not in the swarm registry or grid, so they are walked separately.
- `SensorPicture` (`src/server/sensors/SensorPicture.ts`) holds everything in pooled typed arrays that grow only past their high-water mark (#14). Per beat it sorts the eyes into coarse per-side cells (16 km) with each cell's widest eye and radar, tests a target against whole cells first, and only refines to single eyes in a cell that might reach. Reads (`stateOf`, `lastSeenAt`) are O(1) and allocate nothing.
- A target that is not listed in a beat (dead, left, warping) loses its column: when it is seen again it starts fresh.

**Cost.** `SensorPicture.test.ts` prints the beat at 2,500 entities (500 ships + 2,000 drones, 5 sides, clustered fleets): about 6 ms per beat on the dev laptop, once a second; ~190 k cell tests and ~57 k eye tests instead of 5 M eye × target pairs. The test gates on the counts, never the time.

## The switch

The `sensors` room switch (`sensorsOnFor`) is on for the sealed sectors only (sandbox and the battle rooms) until the feature is tuned for the galaxy. Off: no beat is armed and `beat()` returns at once. The welcome carries `sensors: true` when on (rides with the wreck flags in `wreckWelcomeFields`).

## Future

- S1b: send each client its side's picture; the client hides or fades what its side does not see.
- AI pilots and fire control read the picture instead of raw distance.

## History

- S0: shared ranges (`sensorRanges.ts`).
- S1a: the server picture, the switch and the welcome flag.
