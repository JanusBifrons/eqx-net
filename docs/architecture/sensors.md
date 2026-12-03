# Sensors: who knows where whom is

<!-- showcase-exempt: S1a is server-only; S1b adds only a SEEN / FADING chip in the Contacts list of the sealed sandbox and battle rooms; the shot comes with the slice that hides and fades contacts; S6 (Command-view fog) is filmed by the stream with S5 as one Fog shot -->

Each SIDE keeps one picture of the sector: for every ship, drone and structure in it, whether that side SEES it now, saw it a moment ago (FADING), or has lost it (GONE). Slice S1a builds the picture on the server; S1b sends each player its side's picture and the Contacts list shows it as a chip. Later slices let AI pilots and the rest of the HUD use it.

## The rules

Shared rule code: `src/shared-types/sensors/spotting.ts` (one source for server and, later, client, #15). Ranges: `src/shared-types/sensors/sensorRanges.ts` (S0, see [ai-pilots](ai-pilots.md)).

- **Sides.** A side is `parseOwner(owner).faction`, the same model the control meter counts by (`sectorLiveCounts.ts`): a pilot hull (active or lingering, so AI wingmen too) is on its player's side; an NPC drone on its patrol faction, else its kind's allegiance; a structure on its owner's. NPC factions are their own sides. Allies (`AllianceProvider`) share one picture.
- **Eyes.** Every live ship, drone and built structure on the side. A side always SEES its own entities.
- **Ranges.**
  - Ship eye = `eyeRangeFor(kind)`, the circle the flying view shows at its zoom floor.
  - Ship radar = `roleSensorRange(aiRole, engagementProfile(kind).fireRange)`, the same number `HostileDroneBehaviour` uses.
  - **Structures** have no AI role or flying view, so (`structureSenses` in `SensorSubsystem.ts`): eye = `eyeRangeFor({ radius })`, the hull-floor view a ship of that size would have (~1.4 km); radar = `roleSensorRange('capital', weaponRange ?? 0)`, 1.5 × weapon reach, floored at `ON_SIGHT_ENGAGE_RANGE` for unarmed buildings. A blueprint (not built) is a target but not an eye.
- **Distance** is to the target's hull EDGE: centre distance minus its radius, floored at 0.
- **Spotting** (`spotOutcome`). Inside any friendly eye: certain. Beyond, out to `detectionRange(radar, signature)` (linear in signature over the fighter's, never capped, measured to the hull edge): the dice are only for ACQUIRING a contact. A target the side SAW on the previous beat and that is still inside some friendly detection range stays SEEN with no roll, so a held contact never flickers. Otherwise ONE die per (side, target) per beat with chance `s/(s+1)`, `s = signature / REFERENCE_SIGNATURE`: a fighter rolls 1/2 at the edge of radar; a battleship is acquired from far away within a beat or two. Outside every friendly detection range a contact is not spotted and starts FADING.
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

## On the wire

- **Where:** the optional `sns` key on each recipient's snapshot (`SnapshotMessage.sns`), set by `SnapshotBroadcaster` through the room's `sensorsFor(client, playerId)` dep, the same per-recipient path as `lockedBy`. No new channel. Format and client table: `src/shared-types/sensors/sensorWire.ts` (one source, #15); server side: `SensorWireCache` (`src/server/sensors/sensorWireCache.ts`), reached via `SensorSubsystem.wireFor`.
- **Shape:** flat pairs `[id, code, id, code, …]`, every non-own, non-allied contact the recipient's side SEES or sees FADING. `id` = swarm entityId (number: drones and structures, as the binary swarm wire names them) or a pilot hull's mirror key (string: playerId while flown, shipInstanceId while parked or AI-flown). `code` 0 = SEEN; 1–40 = FADING with age `(code − 1) / 4` game seconds. Absent from the list = GONE or never seen.
- **Full state, once a beat.** The picture only changes on the 1 s beat, so each recipient gets its side's whole list on its first snapshot after each beat and nothing in between (absent key = no change). A late joiner has it on its first snapshot (#16), a lost one is replaced a beat later, and there is no baseline or resync to keep. Deltas would save a few hundred bytes a second at most. Each side's list is built once per beat into a reused array and shared by reference (#14). The client coalescer and the DataChannel's superseded-frame scan carry `sns` forward like the wreck deltas, so a dropped frame never loses it.
- **Bytes** (`tests/unit/sensorWire.test.ts`, both encoders): 50 contacts ≈ 235 B a beat (0.23 KB/s), 500 ≈ 2.3 KB a beat (2.3 KB/s); a drone pair is ~4 B, a hull pair ~10 B. Against the 17–418 KB/s rx budgets ([perf-scenes](perf-scenes.md)) that is ≤ 1 %. The perf scenes run with the switch off, so their bytes are unchanged.
- **Switch off:** `wireFor` returns undefined and no `sns` key is written: snapshots are byte-identical (`snapshotAbsentKeys.test.ts`).
- **Client:** `SensorContactTable` on the render mirror (`mirror.sensorContacts`, next to `localLockedBy`; not the store, #2), filled in `ColyseusClient.handleSnapshot`, reset on welcome; `mirror.sensors` is the welcome flag. `elapsedSec()` is on the GAME clock (#20), so a FADING age counts up at the sector's speed between beats.

## S2 client fog

With the switch on, the client draws only what its side's picture holds. Fogged = an enemy mover (another player's ship, an NPC ship or sub-cap) that is not a capital; own and allied ships, structures, capitals (owner pick: visible until M5) always draw; a fogged shooter's shots draw only inside my side's eyes, and its beams not at all. Switch off = everything draws as before.

- **One rule:** `sensorFogDraw` (`src/shared-types/sensors/sensorFog.ts`) says LIVE (SEEN), GHOST (FADING, under `FADE_SECONDS` counting client game time since the list) or HIDDEN (GONE). `src/client/sensors/sensorFogView.ts` (`fogOfShip`, `fogOfSwarm`) applies it to mirror entries; every consumer asks there.
- **World:** the gate is `FarZoomIcons.update` (runs right after the ship and swarm sprite passes): a fogged sprite is hidden (its mounts, engine FX and warp FX follow); a ghost is the existing far-icon chevron at the frozen last-seen pose plus a thin "could be here" ring (one unit-radius `Graphics` circle, `pixelLine`, scaled per frame; radius = last speed × age, at least the hull, capped at 4000 u); alpha 0.8 fading to 0 over 10 s. Labels are hidden for ghosts too (they would leak the live pose).
- **Per-ship overlays:** a hidden or ghost ship shows none of them (`fogHidesShip` / `fogHidesSwarm` / `fogHidesId`): shield aura and its hit / break flashes (`fxShieldPose` is false for a hidden sprite), legacy thrust / boost particles, health bar, selection and hover brackets, the selection tag, fleet order and target lines (`resolveDrawnSelectable`, FleetOverlay's resolver), the tactical overlay round a fogged Command focus and its in-range brackets. The focus itself, and what acts on it, still resolves (`resolveSelectable`). Lock marks are left to S3a.
- **Hits and taps:** a hit on a hidden or ghost ship draws no floating damage number (`spawnDamageNumbers` drain) and no impact spark or shield flash (`updateHitEvents` drain, any trigger carrying the ship as `entityId`), whatever pushed it (server hit or predicted hit); a ghost's hit lands at its LIVE pose, so it is dropped too. A tap there selects nothing (`pickEntityAt` skips fogged ships). Hits on my own ship from an unseen shooter still show. Gated at the render drains, so the worker clone gets it too.
- **Death blasts:** a hidden or ghost enemy that dies draws no blast (`spawnShipExplosions` asks `FarZoomIcons.hidByFog`). The dead entry has already left the mirror by then (`killEntity`), so the verdict is the one the far-icon pass recorded last frame, in a reused `Set` of sprite keys (empty with the switch off). A sub-cap held for its wreck stays hidden (nothing re-shows its sprite); its wreck pieces are swarm entities, not ships, so they are not fogged.
- **Beams:** a remote beam is drawn from its shooter's live barrel, so a hidden or ghost shooter's beams (and drill beams) are not drawn at all (`updateBeams` skips the shooter, `fogHidesId`); its shield contact flash on the target goes with it. A shooter missing from the mirror (out of interest) still falls back to the wire end points.
- **Shots:** a bolt, tracer, shell, slug or missile whose shooter is fogged (`fogHidesId` on its `ownerId`) draws only inside one of my side's eyes (`src/client/sensors/sensorShotFog.ts`: my ships' and built structures' `eyeRangeFor` circles, listed once per pass only when such a shot exists), with no streak or slug wake back toward the gun; its hitscan lines and muzzle flashes (children of its hidden sprite) never draw, so you see what flies at you, not where it came from. The incoming-fire warning (fall-point marker and the edge radar's incoming chevron) counts only shells that draw (`shotHidden`), so it never points back at a hidden gun.
- **Edge radar:** `render/halo/radarFog.ts`: GONE has no arrow; a ghost is an arrow at the frozen bearing at 0.6 × its fade alpha; a wedge group of only ghosts takes its brightest ghost's dim, any live member keeps it full.
- **Contacts list:** GONE enemy rows leave; FADING rows stay with their chip, ranged from the ghost.
- **Ghost freeze:** `freezeSensorGhosts` runs once per received list (in `handleSnapshot`), freezing each newly FADING contact at the pose it had on its last SEEN beat (recorded every beat in a client-only, pooled `SensorGhosts` kept per table in a `WeakMap`, so it never rides the mirror); a contact that arrives already FADING (a late joiner) falls back to its current pose wound back by velocity × fade age. Ghosts are pooled records on the table (`SensorGhosts`); SEEN or GONE releases them. `SensorContactTable.tick()` (each frame, game clock) refreshes the plain `elapsed` field, so the worker renderer's structured clone needs no methods. The table's clock lives in a module `WeakMap`, not a field: a function field made the mirror fail to clone.
- Cost: one Map read per fogged entity per consumer; nothing allocated per frame.

## Locks

Slice S3a, CLAUDE.md #19 (owner-approved 2026-12-01): a lock needs your side to see the target.

- **One predicate** (#15): `canLockState` in `src/shared-types/sensors/lockGate.ts`, true for SEEN or FADING. The server calls it in `SensorSubsystem.lockTrackable(lockerId, key)`; the client in `src/client/net/fireControl/sensorLockSight.ts` over its `SensorContactTable` (`liveCodeState` counts the FADING age up between beats as the server does). `tests/unit/sensorLockGateParity.test.ts` checks both agree through a fade-out.
- **Starting and building.** `lock_request`, a held lock line (`lock_track`) and an AUTO pick are refused when the target is GONE for the locker's side (on top of the range rule). An unfinished lock keeps building while the target stays SEEN or FADING and fails the moment it goes GONE. The gate lives once, in the shared `stepLock` (`src/core/combat/lockState.ts`) as its `trackable` input; `LockSubsystem` gets it through its optional `trackable` dep (wired in `fireControlLocks.ts`).
- **A completed lock is a sensor.** While it holds, its target counts as SEEN for the locker's whole side: after each beat's `run`, `SensorSubsystem` visits every completed lock (`LockSubsystem.forEachLocked`, through the host's `lockedTargets` hook) and calls `SensorPicture.holdSeen(side, id)`, which stamps the target seen this beat. No closure or allocation per beat (the subsystem is the visitor; `p:` key slices are cached). The lock still breaks on the range rules and `lostGraceSeconds`; once it does, the target starts FADING.
- **Keys to picture ids.** `s:<entityId>` → the swarm record id (drones, structures); `p:<mirrorKey>` → the hull's mirror key. Neutral terrain (rocks, pods, wreck pieces) is never on a picture and is always lockable.
- **Client.** With `mirror.sensors` on, the lock line (`_lgVisitShip` / `_lgVisitSwarm`), the Lock action (`useTargetLock`) and `lockSelected` offer only SEEN / FADING contacts. The Lock hexes (the personal Lock and the fleet Lock / Attack, `targetLock.ts`) ask `focusLockSighted`, the same SEEN / FADING rule as the server (a building greyed for under 10 s can still be locked; a long-remembered one is GONE and cannot); a lock already held keeps showing, and an unseen fleet focus leaves Attack disabled. Switch off: unchanged everywhere.
- **AI + turrets (S3b).** The same rule for every locker. Its side is the owner for players, wingmen and structures, and the NPC allegiance (`patrolFactionOf ?? allegianceOfKind`) for drones (`SensorSubsystem.sideOf`). `SensorSubsystem.trackableOn(lockerId, targetId)` is the one check (switch off: always true), over picture ids (drone and structure record ids, pilot pids).
  - **AI pilots.** `NpcLockSubsystem` runs its own progress loop, so it calls `unseenLockFails(locked, trackable)` (`lockState.ts`, the line `stepLock` uses) with its `trackable` dep: no lock starts on a GONE pilot, a building one fails at GONE (visited or swept), a completed one holds.
  - **Wingmen** lock as their owner (`lockTrackable(owner, key)`). **Capital turrets** (`WeaponMountTicker`, `trackable` dep) and **structure turrets** (`StructureMountTicker`, sink `trackable` from `StructureGridSubsystem`'s `turretTrackable` hook) pass it to `stepLock`; `turretSight.ts` adapts it (a missile is no contact: always).
  - **Pickers skip GONE**, one O(1) picture read per candidate and no allocation: `TargetPick` (`AiWorldView.sees`, set on `AiController`; a fleet attack order on a GONE contact never picks it, so it never locks), `autoPickFor` (wingman AUTO), and the capital and structure turret searches. A held turret target that goes GONE is let go unless its lock is complete.
  - **Their completed locks are sensors too.** `lockedTargets` visits `FireControlLocks.forEachCompletedLock` (player; wingman re-keyed to its owner; `NpcLockSubsystem.forEachLocked`), `WeaponMountTicker.forEachLocked` and `StructureGridSubsystem.forEachTurretLock`; the visitor's `lockedOn(lockerId, id)` calls `holdSeen(sideOf(lockerId), id)`.
  - Tests: `src/server/rooms/sensorsAiTurretLocks.test.ts`, `SensorSubsystem.test.ts` (S3b block).
- **Known gaps.** A spectate-parked pilot is on the picture under its hull key, but AI locks and turret targets use the pid, so it reads GONE to them. Before the first beat everything is GONE, so a sensors room refuses player locks for its first second. Allies would be SEEN on the server but are not in the client's `sns` list; moot while rooms use no alliances.

## Locked by

Slice S4 (owner-decided 2026-12-01): the "locked by" warning in a sensors room.

- **Rules.** No warning while a lock builds; it fires once the lock is COMPLETE. A locker your side can see (SEEN or FADING, `sideSees`) is NAMED: a row on `lockedBy` as before. One your side cannot see gets a BEARING tick on the edge radar instead: direction only, no id, no distance. Player lockers count too, not just AI pilots.
- **Server.** `SensorLockedBy` (`src/server/rooms/sensorLockedBy.ts`), held by `FireControlLocks` (`fireLocks.lockedBy`), feeds the snapshot's `lockedByOf` / `lockedByTotalOf` / `lockedByLockedOf` / `lockedByBearingsOf` deps. It rebuilds lazily once per server tick from the completed locks only: `NpcLockSubsystem.forEachLocked` (AI pilots, visitor gets the wire key `s:<entityId>`), `LockSubsystem.forEachLocked` (players) and the wingman lock machine, each keyed `p:<pid>` for the pilot locked. Positions come from `SensorSubsystem.positionOf` (SAB pose). Rows, arrays and per-pilot records are pooled (#14). Named rows are `{t, s:2, p:100}` with the locker's usual lock key, so the in-world tint and lock marks work unchanged.
- **Wire.** `lockedByB?: number[]` on the own-ship snapshot entry, next to `lockedByL`: one integer per unseen locker, the game-space bearing (y up, `atan2(locker − pilot)`) quantised to 64 steps. Codec: `src/shared-types/sensors/lockedByBearing.ts` (one source, #15). `lockedByN` / `lockedByL` count named lockers only. Each snapshot carries the full list, so a late joiner has it at once (#16).
- **Client.** `mirror.localLockedByBearings` (set in `ColyseusClient`, reset in `resetPrediction`). `LockBearingTicks` (`src/client/render/halo/lockBearingTicks.ts`, owned by `HaloRadar` as `lockTicks`) draws one pooled threat-red bar per bearing on the radar track, clear of the HUD blocks. `LockStatusBand` counts them as locked and names them "Unknown".
- **Switch off:** `SensorLockedBy` passes straight through to `NpcLockSubsystem` (acquiring rows included, players not listed) and sends no `lockedByB`: unchanged.
- **Tests:** `src/server/rooms/sensorLockedBy.test.ts`, `src/shared-types/sensors/lockedByBearing.test.ts`, `src/client/render/HaloRadar.lockedBy.test.ts`, `src/client/hud/LockStatusBand.test.ts` (S4 block), and the two-sided `tests/unit/lockedByBearingParity.test.ts`.
- **Known gaps.** Structure-turret and capital-turret (`WeaponMountTicker`) locks are not listed (an AI capital's pilot lock is). A spectate-parked pilot is matched only by `p:<pid>`, not its hull key. Named rows are not ranked by distance. Rows and bearings are each capped at `LOCKED_BY_WIRE_ROWS`.

## Command-view fog

Slice S6 (plan M3 "Fog", owner-approved 2026-12-01): in Command view, inside your side's eye circles is clear, the radar band is lightly fogged, everything else is fogged. Fly view shows the same fog since S5 (below).

- **Where.** Part of the tactical overlay's world-space layers: `TacticalFogLayer` (`src/client/render/tacticalFog.ts`), owned by `AimFeedbackRenderer` under the tactical stencils, updated from `updateHudOverlays` (`frameViewUpdater.ts`) next to `updateTactical`. Command view = the renderer's `spectator` flag (`setSpectator`, works on the worker path). Pure half: `src/client/render/sensorFog.ts`.
- **Look** (`FOG_LOOK`). Two flat dark blue-grey washes, each behind an INVERSE stencil mask (the aim layers' trick: overlapping discs cover once, never stack): the band wash (alpha 0.3) is masked by the union of eye discs, the outer wash (0.45) by the union of radar discs, so beyond every radar both show (~0.62; tuned by the owner on real-game stills). Both washes use the multiply blend, so they only darken: the colour is brighter than the sky, and a normal blend lifted the sky and hid the fog (docs/LESSONS.md, 2026-12-01). A translucent wash: rock fields, bases and the sky stay visible, dimmed. Entity visibility is not changed here.
- **Coverage.** Your side's eyes: ships with `isOwnedByMe` (the hull you fly and your AI-flown hulls) and built structures with `isOwnStructureId` (owner = you), the same set the server lists for your side. Blueprints and enemy eyes never clear fog. Ranges from `src/core/sensors/kindSenses.ts` (`shipSenses` / `structureSenses`, moved out of `SensorSubsystem`, which re-exports them; #15). `tests/unit/sensorFogParity.test.ts` checks every ship and structure kind against the server's numbers.
- **Cost** (#14, phone target). Per frame: one walk of `mirror.ships` + `mirror.structures` into a pooled `Float64Array` (bound visitors; growth only past the high-water mark) and two transform writes for the washes (a unit square scaled to the view plus a 50 % margin). The two mask Graphics are redrawn only when an eye is added or removed or moves more than 5 % of its eye radius (`FogDrawState`): a still fleet never, a ship at 300 u/s about 4 times a second. Each redraw is one disc per eye per mask (`arcSubpath`, ~130 segments for a 1.4 km eye). Tests: `src/client/render/sensorFog.test.ts` (60 still frames = 1 redraw).
- **Switch off** (`mirror.sensors` unset): hidden, nothing drawn or walked. Command and Fly view both show it (S5).
- **Known gaps.** TRAVELLING own ships still clear fog (the server drops them as eyes). Allies have no client carrier, so only your own entities clear it.

## Flying zoom limit

Slice S5 (owner-approved 2026-12-01): in Fly view, with the sensors switch on, the furthest you can zoom out is where your own ship's EYE circle meets the screen's shorter edge (the whole eye circle fits the screen), and everything past your side's eyes is fogged as in Command view.

- **Cap.** `sensorZoomFloor` (`src/client/render/camera/sensorZoomCap.ts`, pure) is one more clamp in the existing zoom path: `RendererCameraDirector.applyZoomCap` (`pixi/cameraDirector.ts`) passes it today's floor (`zoomFloorFor`), the hull-fit zoom-in cap (`zoomCeilingForView`) and the flown kind's eye (`shipSenses(kind).eye`, #15). It returns `max(floor, shortSide / 2 / eye)`, never above the zoom-in cap (a broken cap below the floor keeps the floor). It only ever RAISES today's floor. Re-applied on a change of hull, viewport, view mode or sensors switch (`applyHullZoom` compares one boolean per frame); never per frame. The Camera eases a player already zoomed out past it back in (`easeUnderCap`), as for any raised floor. Command view keeps its own floor.
- **Numbers.** The eye range is defined on a Pixel 7 held sideways at today's floor (`EYE_VIEW_HALF_PX` = 206), so on that phone the cap equals today's floor: fighter 0.15 (eye 1,373 u: the short half shows 1,373 u, the long half ~3,050 u), battleship 0.0048 (eye ~42.6 km = its gun reach, which already fixes its floor). Upright (412 × 915) is the same: the short side is the same 412 px. A bigger screen stops further in: a 1080p window caps a fighter at 0.393 (vs 0.15) so it shows the same 1,373 u to the short edge; a battleship there stays at its floor 0.0127, whose short half is already its eye.
- **Fog in Fly view.** `TacticalFogLayer.update` no longer takes a view-mode flag: with sensors on it draws in both views. Fly clears the same union of your side's eye circles as Command view (your wingmen and bases are your side's eyes too, and a contact they see is a contact you see), with the same lighter radar band; at the cap the band shows only in the corners and the long-side margins. One look keeps the two views consistent.
- **Worker path.** Nothing new crosses the boundary: the cap reads `mirror.sensors` (already a structured-cloneable mirror boolean) and the `spectator` flag (`setSpectator`), both already on the worker's `PixiRenderer`.
- **Tests.** `src/client/render/camera/sensorZoomCap.test.ts` (fighter + battleship, sensors on / off, Pixel 7 landscape / portrait and 1080p; the camera director raising and dropping the floor on the switch, Command view untouched); `src/client/render/sensorFog.test.ts` (fog on with sensors in either view, off without).
- **Known gaps.** The speed zoom-out (`Camera.setSpeedZoom`, a few % at top speed) still pulls the drawn view slightly past the cap; the fog covers what it reveals. A cinematic script keeps the constructor's limits. The eye uses the flown hull only, not the union (a wingman's eye may reach past the screen edge; it is cleared under the fog all the same).

## AI sight

Slice S7a (plan M4): an AI pilot sees, chases and picks only what its SIDE SEES now.

- **Predicate.** `SensorSubsystem.aiSees(observerId, targetId)`: the observer's side (`sideOf`: a drone's allegiance, a pilot's or AI-flown hull's owner) must have the target SEEN on the picture. Switch off: always true. Every brain gets it as `AiWorldView.sees` (`AiController.sees`, one bound closure set in `SectorRoom`).
- **FADING does not count.** The brain steers on the target's LIVE pose and keeps no last-known spot, so chasing a FADING contact would leak where the ship really is. Locks keep `trackableOn` (SEEN or FADING): a lock may build through FADING, but the pilot no longer picks or chases the target; a completed lock keeps its target SEEN anyway (S3a).
- **The "see anything" fallback is gone.** `TargetPick.pick` falls back to an uncapped pick of any known (ledger) foe when nothing is inside the pilot's sensor range. `TargetPick.build` marks a candidate hostile only when `view.sees` says SEEN, so in a sensors room that fallback reaches a known foe only while the side's picture has it (an ally's eye counts: the picture is shared). Attack orders and kept locks go through the same build.
- **Nothing seen.** A pilot whose side sees no foe flies its peacetime job (`pilotJob`: flock, travel, course, guard post, the Hunt search square, else the orbit). It does not come looking unless it is hunting or ordered to move.
- **Cost** (#14). Per candidate one `stateOf` read: two `Map.get`s, one clock read and a reused read object; `sideOf` is two registry `get`s and a cached `parseOwner`. No allocation. Switch off: one closure call returning true.
- **Tests:** `src/server/rooms/sensorsAiSight.test.ts` (SEEN only; switch off; steady-state counts; a drone ignores a far known foe until its side sees it and drops it once it fades; switch off chases as before).
- **Known gaps.** The flee and morale scan (`PilotSenses.scanSensors`) still counts every enemy inside the pilot's sensor range, seen or not. Missile picks: "Missile sight" below. Off-screen fights: "Off-screen fights" below. Pilots with no job (a scout included) orbit where they are rather than search.

## Missile sight

Slice S7b: a guided missile or torpedo picks a NEW target only from what its owner's side SEES.

- **Where.** `MissileSimulation.lockOnTarget` builds the candidate set for the pick at launch (no pilot lock) and the re-acquire every 10 ticks; each player and swarm candidate passes `missileMayPick` (`src/server/rooms/missileSight.ts`) first. The predicate is the `sees` dep, wired in `SectorRoom` to `SensorSubsystem.aiSees` (SEEN only, the S7a rule: the seeker homes on the live pose). The side is the missile owner's (`sideOf`: a playerId, an NPC swarm id or a hull key).
- **The lock holds.** A missile launched on a completed pilot lock homes on it with no scan, and a target it already picked stays its target when it turns FADING or GONE; only the lock-lost re-acquire is gated.
- **Switch off** (or no `sees` dep): `aiSees` is always true, so the pick is the nearest hostile as before.
- **Cost** (#14): one predicate call per candidate in a scan that already runs only at launch and every 10 ticks; no closure or allocation added.
- **Tests:** `src/server/rooms/MissileSimulation.sensors.test.ts`.
- **Known gaps.** Point defence (`pdcRoundSweep`, `forEachMissileNear`) targets missiles, which are never on a picture: ungated by design. A sub-cap drone's idle mount slew (`WeaponMountTicker`, `pickTarget` when its pilot has no aim point) still trains on unseen hostiles (aim only; firing needs a lock). The off-screen fight dice: "Off-screen fights" below.

## Off-screen fights

Slice S7c (owner pick: a spot roll each round): a fight in a sleeping sector is dice with no positions (`src/server/livingworld/offscreenFight.ts`, from `rooms/coldSectorFights.ts`), so there is no eye or radar range to test. Instead, each round every ship still in the fight rolls once to be seen, with the live acquire odds `spotChance(signatureFor(kind))` (a fighter 1/2, a battleship all but certain). A ship not seen this round cannot be picked as a target that round (`pickTarget`); small ships hide some rounds, big ones almost never.

- **Capitals roll too.** The live AI rule (`aiSees`, S7a) has no capital exception; "capitals stay visible until M5" is the client fog's draw rule. A capital's odds are so high it is seen nearly every round.
- **Switch.** `OffscreenFightOptions.sensors`, set by `planColdFight` from `sensorsOnFor(sectorKey)`. Off: no roll and no extra rng draw, so every fight is the one rolled before S7c (golden test).
- **Dice.** From the fight's own `rng`, in ship order, before any target pick: replayable. The flag is the mutable `FightShip.spotted`; nothing allocated per round.
- **Not gated:** the morale triggers (outnumbered and the rest) still count every enemy in the fight, as the live flee and morale scan does (S7a gap).
- **Tests:** `offscreenFight.sensors.test.ts`, `rooms/coldSectorFights.sensors.test.ts`.

## Future

- Capitals join the fog at M5. Bolts, missiles and shells from a fogged shooter still draw from its muzzle (each carries `ownerId` client-side, so a later gate needs no wire change); a beam whose shooter is out of interest still draws at the wire end points; lock marks are S3a's.
- AI pilots read the picture for more than targets (where to search, what to flee); a FADING last-known spot to steer to.

## History

- S0: shared ranges (`sensorRanges.ts`).
- S1a: the server picture, the switch and the welcome flag.
- S1b: the per-player picture on the snapshot (`sns`) and the SEEN / FADING chips in the Contacts list.
- S2: client fog: GONE enemies hidden in the view, edge radar and Contacts; FADING ones drawn as ghosts; no hit numbers, sparks, taps, death blasts or beams give an unseen ship away.
- S3a: player locks need the side to see the target; a completed lock keeps it SEEN for the side; the client lock line and Lock action agree.
- S3b: AI pilots, wingmen and turrets lock only what their side sees; their completed locks feed the picture too.
- S4: "locked by" in a sensors room: only completed locks warn; seen lockers named, unseen ones a bearing tick (`lockedByB`); players count.
- S5: Fly view in a sensors room: zoom-out stops where your eye circle fits the screen (never past the zoom-in cap); the fog shows in Fly view too.
- S6: Command-view fog (eye clear, radar band light fog, the rest fogged), a layer of the tactical overlay; per-kind senses moved to `core/sensors/kindSenses.ts`.
- S7a: AI pilots see, chase and pick only what their side SEES (FADING excluded); the uncapped "known foe anywhere" fallback reaches only seen contacts.
- S7b: guided missiles and torpedoes pick and re-acquire only targets their side SEES; a missile on a lock keeps homing.
- S7c: off-screen fight dice roll each ship's spotting every round (live odds by size); an unseen ship is not a target that round. Switch off: unchanged fights.
