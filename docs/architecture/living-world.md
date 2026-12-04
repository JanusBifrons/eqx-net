# Living World — bot population, hunting & inter-sector warp

> Status: shipped 2026-05-16. Code: `src/server/livingworld/`,
> `SectorRoom` Living-World hooks, `ColyseusClient` `bot_aggro` handler,
> `galaxy.ts` `AMBIENT_DRONE_FLOOR`. Plan:
> `.claude/plans/i-d-like-you-to-transient-brooks.md`.

## The problem

The 7-sector galaxy ticked when empty (drones patrolled, asteroids
drifted) but the drones were **static per-sector furniture**: each
`SectorRoom` seeded 8–20 patrol drones that never left their sector,
never respawned after a combat kill, and only fought a player who shot
them first (`HostileDroneBehaviour` flips to `COMBAT` only on
`markHostile`). Nothing pursued you; nothing came from elsewhere; killing
everything in a sector left it permanently dead. The world was alive in
the way a diorama is.

## What shipped

A process-global **`LivingWorldDirector`** owns a fixed pool of **25
hunter bots** that:

- **warp between sectors toward players** — with players online, the
  whole population converges (proportional to per-sector player count,
  min-pack floored) on player-occupied sectors; with nobody online they
  spread evenly across all 7 so the empty galaxy stays uniformly alive;
- **proactively hunt on sight** — a bot in a sector with players is made
  hostile to them, so the *existing* `COMBAT` branch pursues + fires
  (no new AI behaviour);
- **respawn "from outside known space"** — a combat-killed bot warps back
  in after a ~12 s dramatic delay at a random sector's edge, heading
  inward; the total returns to 25;
- **cooperate with TiDi** — under load the `LoadShedder` may evict bots;
  the director pauses and only refills once sheds stop (it never fights
  the shedder).

Each galaxy sector also keeps a small **ambient patrol floor**
(`AMBIENT_DRONE_FLOOR = 2`, the legacy non-proactive `drone-*` drones) so
a not-yet-visited sector isn't lifeless before the hunters route in. The
hunters (`lwbot-*`) are additive to that floor.

## Architecture

```
index.ts main() ── after the eager matchMaker.createRoom(galaxy-*) loop
  └─ new LivingWorldDirector(roomsBySectorKey).start()
        │  unref'd ~1.5 s control loop  +  per-room bus subscriptions
        ├─ population.ts        pure: distribution / migration / rng / graph-hop
        ├─ BotTransitController  pure TransitStateMachine, per in-flight bot
        └─ SectorRoom hooks      spawn/despawn/markBotHostile/playerCount/hasFreeSlot
```

Single process, direct room references. The director is the **single
owner of bot lifecycle**; the bot record state machine
(`active → in-transit → active`, or `→ respawning → active`) is *guarded
and idempotent* so the overlapping signals (killed-while-in-transit,
shed-then-killed, emergency-respawn-vs-transit-outcome) converge instead
of racing — a lifecycle bus event always wins over a transit outcome.

### Four load-bearing design decisions (and why)

1. **Hybrid transit, server-internal hop.** Bots reuse the *pure*
   `TransitStateMachine` (same 30 s vulnerable spool, cancel-on-death,
   `TRANSIT_STATE_CHANGED` emits) and the *existing* `warp_out`/`warp_in`
   broadcasts players already see — but the cross-room move is a director
   callback, NOT the player path. `reserveSeatFor` / `onJoin` / Limbo are
   WebSocket-client-only; **bots are not Colyseus clients**, so they
   physically cannot thread that path. `TransitOrchestrator.ts` is
   *consumed-from* (the pure machine) but never modified — the in-flight
   Phase G transit work is untouched.

2. **Hunt via the existing `markHostile` channel — no new AI, no wire
   bump.** The client constructs and ticks its *own* `AiController` +
   `HostileDroneBehaviour` for in-interest drones (`ColyseusClient.ts`;
   `src/client/CLAUDE.md` "Drone prediction is reconciled"). A
   server-only "proactive" behaviour would diverge from that prediction
   and snap every snapshot — the exact chapter-2 dual-path failure
   `feel-test-lockstep.spec.ts` locks. A hunter is just *a drone hostile
   to a player it wasn't shot by*: the director calls the existing
   `SectorRoom`/`AiController` `markHostile` AND broadcasts one discrete
   `bot_aggro` the client feeds into its own `_aiController.markHostile`
   — the precise server→client twin of the proven `damage`→`markHostile`
   mirror. Zero `HostileDroneBehaviour` change, zero `SWARM_WIRE_VERSION`
   bump. Re-sent each control tick so the 30 s hostility decay never
   trips while a player is present; a dropped packet self-heals next
   tick.

3. **Atomic handoff with a self-heal.** `BotTransitController.commit`
   pre-checks the destination's free slot *before* despawning the source,
   so a transit can't lose a bot to slot exhaustion (it cleanly cancels
   the spool and the bot stays put for the director to retry). The one
   true race (slot taken between pre-check and spawn) is self-healed: the
   bot is scheduled for a no-origin respawn so the population always
   reconverges to 25.

4. **Quiet despawn ≠ kill.** Inter-sector despawn reuses the
   LoadShedder's proven `evictSwarmEntity{broadcast:false,
   emitDestroyed:false}` — critically NO `ENTITY_DESTROYED` (that bus
   event is the director's *respawn* trigger; a transit must not look
   like a death) and no `destroy` kill-feed.

### Distribution math (pure, `population.ts`)

`computeDesiredDistribution` — players present ⇒ largest-remainder
proportional to player count with a `MIN_PACK_PER_OCCUPIED` floor;
zero players ⇒ even split across all sectors. `planMigrations` — bounded
greedy surplus→deficit, one galaxy-graph hop per pass (`nextHopToward`
BFS), `|Δ|≥1` hysteresis, and a `frozen` set so arrival-cooldown bots
count toward occupancy but are never re-tasked (kills the over-migration
flap). RNG is an injected seam (`Math.random` in prod, seeded in tests).

**Occupancy hysteresis — the director damps the *input*, not the math.**
`computeDesiredDistribution` is stateless and correct per call, but its
players-present⇒funnel / zero-players⇒even-spread switch is a *cliff*:
one control tick reading `playerCount()===0` flips the whole desired map
and `planMigrations` immediately streams `maxMigrationsPerTick` bots out
of the (now "empty") player sector. A mobile client's connection flap
drops the count to 0 for several seconds (`onLeave` → lingering hull,
`isActive=false`), so the pack mass-evacuates then mass-re-funnels on
reconnect — each leg a periodic warp burst the player feels as
consistent "bumps" that worsen with bot count. The director therefore
records, per sector, the wall-clock it last saw a live player and feeds
`computeDesiredDistribution` a *sticky* count: occupied if a player is
there now **or** was within `playerStickyMs` (default 30 s). The pure
math is unchanged; only the signal into it is debounced — the same
anti-flap philosophy as `arrivalCooldownMs`/`shedRecoveryMs`, on the
occupancy axis. Hostility (`markBotHostile`) still keys off the **live**
count, so hunters stand down the moment a player genuinely leaves; only
placement is held. Diagnosed from `diag/captures/2026-05-16…q272do`
(clean network, rtt 0 — the churn was *not* the mobile link the first
capture implied; the population timeline showed the same bot IDs
cycling sol-prime↔neighbours on the rigid control cadence). Regression
lock: `livingWorldDirector.test.ts` → "does NOT evacuate the pack when
the player connection briefly flaps".

The occupancy distribution itself has since been retired; the dead
`HunterBotDistribution` module was removed and its `playerStickyMs` map
now lives in `SectorAttention` (below), same window, no new knob.

### Sector attention (empty-sectors plan, S2)

`SectorAttention` ([SectorAttention.ts](../../src/server/livingworld/SectorAttention.ts))
answers "does this sector need full attention?" per galaxy sector, built
**only** from trackers the game already has, strongest reason first:

1. `players`: `room.playerCount() > 0` (active, alive, non-lingering);
2. `recent-players`: a player was seen within `playerStickyMs` (covers a
   mobile reconnect flap);
3. `inbound`: a player transit in any director's `IncomingRegistry` is
   heading there (registered until the arrival's join handshake).

Only a player keeps a sector awake (owner, 2026-11-29; cold-sectors C10d).
An AI hop heading there does not (it lands on the cold stand-in as a parked
ship, C10c), and neither does a fight with no player present (it goes to the
dice, C10c-2).

Sleep is never visible to players and never materially changes gameplay
(owner, 2026-11-30): a sleeping sector does what a loaded one would, on the
same game time, and anything players elsewhere would hear (world notices,
bounties, kill notices) still reaches them. A stand-in that would behave
visibly differently from the live room is a bug.

No reason ⇒ the sector could sleep; an unknown sector is always awake.
It ticks first on the drone director's ~1.5 s control loop (never the
60 Hz loop), allocation-free after the first tick. It is named
"attention" because `sectorIdleEvaluator` already owns "idle" (snapshot
suppression). S2 only **logs**: a full-fidelity `sector_attention` event
reports sleepers at boot, then each awake↔asleep change with the awake
count. S3 acts on it (on by default since S8). Lock:
`SectorAttention.test.ts`.

### Sector sleep (empty-sectors plan, S3)

Sector sleep is on by default (S8; `EQX_SECTOR_SLEEP=0` is the kill switch).
It puts every galaxy sector that attention calls asleep to sleep
([SectorSleep.ts](../../src/server/rooms/SectorSleep.ts)). Sealed rooms
created at boot (the sandbox) are on the same driver and sleep whenever
they are empty; no director runs over them.
`SectorSleepDriver` re-applies the attention answer to each room on every
control tick, so a refused sleep is retried. Asleep means:

- the room leaves the shared tick pump (no `update()`, no snapshot encode,
  no hit-check history);
- its physics world stops stepping (worker `SET_PAUSED`; resume resets the
  worker's next-tick time, so there is no catch-up burst);
- the structure-grid and turret timers are cancelled, then re-armed on wake.

The room, its ships, structures and records stay as they are, so a wake is
instant. A room with any connected client refuses to sleep (a pending-join
hull is not in `playerCount()` yet and activates in `update()`); `onJoin`
wakes the room before the join handshake. The sector snapshot is saved on
the way down, because the tick-counted save does not run while asleep.
A teleporter jump between sectors holds both ends awake and warm for its whole cycle, from arming to the doors reopening (`TeleporterSubsystem.holdsSectorAwake` in `canSleep` and the cold check's `teleporting` dep; [teleporters](../features/teleporters.md#the-jump-cycle)).
A `sector_sleep` event (`/dev/events?tag=sector_sleep`) reports each switch
with the asleep count.

**Readings (S8, Windows dev host, idle galaxy, no players, % of one core,
process CPU over 30 s).** Before the stream: 156.7. Sleep off: 135.9. Sleep
on, all 22 rooms asleep: 3.1 (was 101 before the sandbox slept and the
pump's stuck-estimate fix). An awake room still costs most of a core on
Windows: a 1 ms timer sleeps ~15.5 ms there, so the room pump spins to
hold 60 Hz (Linux sleeps ~1 ms and barely spins).

**Catch-up on wake (S4a).** The room records the game time when it falls
asleep; on wake it owes `slept / pulseMs` grid pulses
([pulseCatchUp.ts](../../src/server/rooms/pulseCatchUp.ts)), with the
remainder carried to the next sleep. Every grid-pulse sub-step counts per
pulse (fuel timers, production cycles, mining and research amounts,
teleporter unloads), so running the missed pulses is exact: no formula of
its own. The grid tick runs up to 30 owed pulses before each normal pulse
(`StructuresSliceSync.simulatePulse`: grid, production, teleporters, labs;
no slice rebuild or broadcast per owed pulse), so a long debt spreads over
a few game minutes instead of one hitch. At most 1 h of game time is owed;
a longer sleep loses the rest. A sector with no structures owes nothing.
Locks: `pulseCatchUp.test.ts`, `structuresSlice.catchUp.test.ts`.

**Shields (S4b).** Shield regen counts server ticks, and the server tick
stands still while asleep. On wake `ShieldHullRouter.catchUpShieldRegen`
moves every last-damage tick back by the slept ticks (60 per game second),
so the regen delay counts the sleep, then runs one regen pass worth those
ticks: the same shield, restore event and collider reset as tick-by-tick
regen. Lock: `ShieldHullRouter.catchUp.test.ts` (catch-up equals live).

**Convoys (S5).** A convoy whose current sector is asleep does not fly:
the leg takes the hauler's flying time at its top speed from where it
stood, then the visit's one atomic `tradeTransfer` runs (no crane bay; a
crane job in progress is cancelled). If the sector wakes mid-leg the hauler
flies on from where it stood. Lock: `ConvoyDirector.test.ts`.

**Off-screen fights (S6a, resolver only; wired in S6c).** `livingworld/offscreenFight.ts`
resolves a clash in a sleeping sector in rounds, from the same tables as a
real fight: each mount's catalogue weapon (damage per cooldown + charge, at
60 ticks a second) with `weaponTargetFactor` per layer (shield, then hull);
tracking from the mount size (`MOUNT_SIZE_TUNING.radius`) against the target
radius, so big guns miss fighters; retreat from the real morale dice (a
`MoraleTracker` per ship, `rollMorale` with the kind's role weights: fall back
sits out a few rounds, flee leaves the fight). Each attacker picks a random
enemy each round; damage lands after everyone fired. Seeded, so a fight
replays exactly. Its own knobs (round length, dice spread, tracking size,
fall-back rounds, minimum fight length, duration multiplier, wreck and scrap
shares) are the one table `OffscreenFightOptions.ts`; S6b calibrates it
against real battle rooms. Shields do not regen inside a fight.
In a sector with the sensors switch on, each round every ship also rolls to be
seen and only seen ships can be picked ([sensors](sensors.md) "Off-screen fights", S7c).
Lock: `offscreenFight.test.ts`, `offscreenFight.sensors.test.ts`.

**Tuning the dice (S6b).** `tests/integration/sectorRoom/offscreenFightCalibration.test.ts`
runs cross-allegiance matchups (drones vs robots vs patrol; two same-side
lines never engage, even marked hostile) for real and through
`resolveFight` over 200 seeds, and prints win share, survivors and game
seconds side by side. Opt-in, never on CI: `EQX_CALIBRATE=1` (runs per
matchup: `EQX_CALIBRATE_RUNS`), through the heavy queue. Change a knob in
`OffscreenFightOptions.ts`, rerun, compare. First reading (2026-11-29, one
matchup): 2 robot-hexagon vs 4 patrol-fighter, real 44 s (patrol won 100 %),
resolver 11 s (patrol 97 %): winners match, the resolver kills about 4x too
fast; raising `trackingRadius` (hit share on small hulls) is the dial.
Not tuned yet: off-screen fights are rare today (owner 2026-11-29: perf first).

Known gaps: energy pools do not catch up (they refill in seconds), and a ship
spawned straight into a sleeping room (not through a transit, which
`inbound` wakes) sits frozen until something wakes the room.
Idle server CPU at boot (21 galaxy sectors, 20 asleep): 139.8 → 111.7 % of
a core. Locks: `SectorSleep.test.ts`, `tests/integration/sectorRoom/sectorSleep.test.ts`.

### The sector room list (cold-sectors plan C1)

Every `SectorRoom` with a sector key (the sandbox included) joins one live
list, `getSectorRooms()` ([sectorRooms.ts](../../src/server/rooms/sectorRooms.ts)),
at the end of `onCreate` and leaves it in `onDispose`. A late dispose never
drops a newer room under the same key. Nothing keeps its own copy of "the
rooms":

- The squad, elite, event, flagship and convoy directors, territory and sector
  sleep read live views (`view` / `viewOf`). The teleport broker reads every room
  outside the sandbox seal.
- The trade director keeps its own map, because testMode rooms join it by
  `registerRoom`. The boot re-registers a re-created galaxy room there.
- Each director's bus listeners live in a `RoomBusSubs`
  ([RoomBusSubs.ts](../../src/server/rooms/RoomBusSubs.ts)). The boot calls
  `roomChanged(key)` from `getSectorRooms().onAdd` and `onRemove`, so a room
  re-created under its key moves the subscription onto the new bus (the dev
  reset, a cold sector warming), and a room that leaves drops it: the
  listener closures would otherwise hold a cold sector's room alive.

A new director that listens to room buses uses `RoomBusSubs` and joins the
boot's `onAdd`/`onRemove` hooks. Locks: `SectorRoomList.test.ts`, `RoomBusSubs.test.ts`.

### AI ships in a cold sector (cold-sectors plan C4)

A dispose emits no death, so every director keeps its records for the ships
of a disposed room. The room parks those ships as data
([coldBotPark.ts](../../src/server/rooms/coldBotPark.ts)): in `onDispose`,
`LivingWorldBotHooks.parkBots` saves each director ship's id, kind, pose,
hull, elite tag and patrol faction. The next room of that key re-spawns them
with the same ids (`unparkBots`) before it joins the room list, so the
directors find their ships where they left them.

- Base patrols (`patrol-`) are not parked: their base re-spawns them.
- Convoy haulers are parked like any other director ship (C10a, below).
- testMode rooms do not park. The park is in memory only: a server restart
  re-spawns ships the way it always has. Angle is not kept.
- A ship that cannot re-spawn logs `cold_bot_lost`.
- Lazy sectors S4: a logged-off player's hull is an AI ship like any other
  (owner: players aren't special). It never keeps its sector loaded
  (`roomCanGoCold` asks about clients and reserved seats only). It parks
  tagged with its `owner` (`SectorSnapshotRestore.parkedHulls`), fights the
  dice on the PLAYERS side, and a death there spills its hold and deletes its
  roster row (`ColdSectorSummary.tradeWith`'s `hullLost`). The save keeps it
  too (`lingeringHulls` now includes a hull whose pilot logged off), so a
  rebuild restores it from the save as an AI-flown lingering hull and takes
  its pose and hull from the park (`settleParkedHull`); its owner returns
  through the one `onJoin` shipId-restore path. A stand-in settles its
  fights as soon as it is made, not only on the next arrival. Not counted as
  a drone on the galaxy map.
- Lazy sectors S4b: its running fleet Move order goes with it (`ParkedBot.moveTo`).
  The stand-in flies it as a leg at the order's speed, and every leg is
  flown up to the moment the rebuild starts (`ColdSectorRoom.retire`). The
  rebuilt room re-issues the Move; one that already arrived ends at once, so
  the hull takes up its job from where it is, as a finished Move does.
  A temporary squad's follower parks with its slot Move (`FleetCommandSubsystem.runningOrder`, the
  order its status line shows): the squad ends with the sector, so each member flies to its own slot
  round the goal, as when the squad dissolves. A hull on fleet Patrol with no Move parks with its
  route and waypoint (`ParkedBot.patrol`); the stand-in flies the loop at full speed, as a cold Move leg, carrying the time
  left at each waypoint on (a long time away laps it). The rebuilt room's Patrol comes from the save and
  resumes from the waypoint nearest the hull.

Locks: `coldBotPark.test.ts`, `coldPlayerHulls.test.ts`.

### Getting into a cold sector (cold-sectors plan C7)

A cold sector has no room. Server code that needs one (a warp now; teleports
and director spawns later) calls `liveRoomListing(roomName)`
([sectorWarmup.ts](../../src/server/rooms/sectorWarmup.ts)): it returns the
live room, or builds it with `matchMaker.createRoom`, which resolves once
`onCreate` has hydrated the sector. Calls for one room while it builds share
that build, so two arrivals never make two rooms. A failed build is not
remembered. `TransitOrchestrator` reserves its seat on that listing, so a
warp into a cold sector no longer fails with `destination_unavailable`. A
player joining from the client needs none of this: `joinOrCreate` builds the
room. Locks: `sectorWarmup.test.ts`.

**Teleporters.** A pair outlives a cold far side: the partner is stored on
the record, and the pad just stands down while the far room is gone (its
per-pulse `link()` never builds anything). When a room leaves
(`SectorRoomList.onRemove`), `TeleportBroker` keeps a small record of its
teleporters (uid, kind, owner, built), so the owner's pairing list still shows
them and a pair request can name one. Pressing Fire or a rule firing on a pad
whose partner is cold calls `TeleportBroker.warm`, which builds the far room in
the background (never for a sealed, non-galaxy or live key); the next fire
finds it. Accepting a pair, or pairing with a cold pad, warms through
`findOrWarm` first. Alien and NPC link twins (`findAlienTwin`,
`findLinkTwin`) need the far room live to find their partner. Every sector
has an alien gate on every neighbour edge, so a gate that warmed its twin on
its timetable would keep the whole galaxy warm: a pad, gate or link builds its
cold twin's sector only while a player's ship is aboard (C10d; an empty pad
firing on a rule builds nothing) (`warmColdTwin` in
[teleportTwins.ts](../../src/server/structures/teleportTwins.ts)); the next
timetable fire finds it. Locks: `coldTeleporters.test.ts`,
`teleportTwins.test.ts`.

**Cargo pads to an unloaded sector (D4).** A player's cargo pad fired by its
rules with nobody aboard still jumps when its partner's sector is unloaded,
without loading it. The far pad and the storage it unloads into are recorded
at unload (`StorageService.coldTrade`); the near pad's `link` falls back
to the stand-in's pad (`coldFind` → `ColdSectorRoom.coldPad`, a
`PartnerLink` with `cold` set) whose subsystem end does nothing, so the
cycle, charge (by hops) and near toll run on the near end alone. At the swap
(`swapAcross` → `StorageService.padSwapCold`) the load unloads at once into
the far storage (as the live arrival pulse would), what does not fit waits on
the far pad's row, and the far pad's old load comes back, in one hold group.
Ships on the near pad stay; with a player aboard the pad builds the far sector
instead and fires once it is live. Locks: `coldPadArrive.test.ts`,
`coldPadJump.test.ts`.

**Director spawns.** No director spawn builds a sector (C10d; C8's
`spawnRoom` warm-on-spawn is gone). A squad respawn lands through
`withColdRooms` (`HunterBotRespawner.spawnRooms`), so a respawn into an
unloaded entry sector parks there. Elites, flagship fleets and world events
(D1) read their rooms through `withColdRooms` too (the `SpecialsRoom` calls):
on an unloaded sector the stand-in parks the ship with its elite tag and side
(`markElite`, `factionId`), paces its roams as legs, puts a fleet's in-sector
warp straight at its drop point, and drops an event's loot as a pod row. A
rebuild gives the ships back tagged (`unparkBots`). D2: every parked ship
takes part in the dice (`ColdFights`), elites on their boosted hull; the
stand-in settles at the end of the spawning task (`settleSoon`), so a boss is
tagged and its escort parked before the first roll, and a retired stand-in
rolls nothing. D3: a fight takes its paced time (`pacedFightMs`, at least a
minute): it is rolled at the start, each loss lands (pod row, `ENTITY_DESTROYED`)
at its round's game time and the survivors' damage at the end; one fight at a
time per sector, and a fight with losses looks for the next when it ends. A
rebuild mid-fight keeps the losses so far and leaves the rest to the live room. Locks: `squadHopCold.test.ts`, `coldSpecials.test.ts`.

**Galaxy map and "my structures".** A galaxy room that leaves leaves a
summary ([coldSectorSummary.ts](../../src/server/livingworld/director/coldSectorSummary.ts)):
its structure count and how many each owner has. `GalaxyStatsView` adds every
cold sector to `/galaxy/snapshot` (no players, no recent combat, its parked
ships as drones, split by wave as usual) and to `/galaxy/presence`. A live room
wins over a stale record; the record goes when the room comes back. Locks:
`coldSectorSummary.test.ts`.

### Turning a sector cold (cold-sectors plan C8)

`SectorSleepDriver` takes an optional cold step
([sectorCold.ts](../../src/server/rooms/sectorCold.ts)). A room asleep for
`afterMs` of game time (`SECTOR_COLD_AFTER_MS`, 0: the owner wants a sector
unloaded as soon as it is empty, with the warp's loading time covering the
rebuild) goes cold through `room.disconnect()` once nothing needs it: a galaxy
key, never sealed; no ship in the room at all (pending-join or lingering
player hulls stay in their room, so their sector stays warm); no reserved
seat. Only a player keeps a sector loaded (owner, 2026-11-29, C10d): convoys
(C10a), player trade deals (C10b) and AI hops (C10c) all run on the cold
stand-in, so none of them keeps a room. A room sent cold is skipped
until it leaves the list, and a rebuilt one under the same key starts afresh.
The directors follow the list's add and remove events (`roomChanged`). Kill
switch: `EQX_SECTOR_COLD=0` (sleep stays on). Logged as `sector_cold`.
Locks: `sectorCold.test.ts`.

### Convoys in an unloaded sector (cold-sectors plan C10a)

Only a player keeps a sector loaded, so a convoy runs on while its sector
is unloaded. At unload the cold summary records the sector's trade view
(`StorageService.coldTrade`: copies of its storage, NPC base, fence and Freight
Dock records, and each storage network's member uids) and keeps a stand-in
over it ([coldSectorRoom.ts](../../src/server/rooms/coldSectorRoom.ts)). The
convoy director reads live rooms first, then the stand-ins
(`withColdRooms`), so it needs no cold branch:

- The stand-in is always asleep, so each leg takes its flying time (S5).
- Its hauler is a parked record (`coldBotPark`): a spawn parks, a despawn takes
  it out, the pose is the parked one. A rebuild brings it back with the rest.
- A dock trade is the same one-group function the live room runs
  (`tradeTransferOver` in [tradeNetwork.ts](../../src/server/cargo/tradeNetwork.ts)),
  over records rebuilt from the HoldStore rows. The rows stay the authority.
- Planning sees cold bases too (C10a-3): `collect` walks the merged map, and a
  stand-in's `npcBaseTrade` is the live view with stock read from the rows, so
  regional prices do not flatten when every sector is unloaded.
- An overflow drop is a pod row in the sector; the rebuilt room spawns it
  (`LootSubsystem.restore`).
- The stand-in retires when a rebuild starts (`sectorBuildStarting`), before the
  new room reads the rows, so a cold trade is never overwritten. A convoy whose
  sector is mid-rebuild waits out its leg budget.

A convoy's parked hauler keeps its pose between legs (the sleeping path paces
the leg itself and never orders a move). Locks: `coldSectorRoom.test.ts`.

### Trade deals in an unloaded sector (cold-sectors plan C10b)

A player's trade deal runs on the same stand-in. `followColdRooms`
([tradeRoomFollow.ts](../../src/server/economy/tradeRoomFollow.ts)) registers
each stand-in with the TradeDirector when it is made and unregisters it when it
retires; both calls compare the room itself, so the live room's leave and the
stand-in's join may come in either order. The TradeDirector is unchanged:

- Its hauler flies: a move order (`setBotMoveTarget`) makes the parked pose
  close on the dock at the hauler kind's top speed, read when the pose is read,
  so the hauler docks in its flying time.
- The dock trade, escrow and settlement go through `tradeTransfer` over the
  saved rows, exactly as with a live room.
- A cold base is never under attack, and a notice goes to the player's own room
  (`tradeNotify` is a no-op: nobody is in a cold sector).

Locks: `coldTradeDeal.test.ts`.

### AI hops through an unloaded sector (cold-sectors plan C10c)

The hunter and robot directors hop through the same stand-ins. Their warp
controller and squad traversal read `withColdRooms(live, stand-ins)` (built in
`LivingWorldDirector`); everything else in the director still reads the live
rooms only, except the death listener (below).

- A hop INTO an unloaded sector lands as a parked ship (`spawnLivingWorldBot`
  on the stand-in parks it with the hull it flew in with) and the bot record
  is active there. Before, the arrival found no room and respawned the bot at
  an entry sector.
- A hop OUT of one starts its spool on the stand-in and departs from the park
  (`despawnLivingWorldBot` takes it).
- No hop rebuilds a sector (C10d): only a player loads one.

Locks: `coldHop.test.ts`, `squadHopCold.test.ts`.

### Dice fights in an unloaded sector (cold-sectors plan C10c-2)

When a ship lands in a stand-in's park, ships parked there whose sides attack
each other on sight fight it out with the off-screen dice (`resolveFight`, the
empty-sectors resolver; owner pick: dice). `settleColdFights`
(`rooms/coldSectorFights.ts`) reads sides from the ship KIND
(`allegianceOfKind` → `isOnSightHostile`, the live rooms' rule) and starts each
ship at its parked hull.

- A destroyed ship leaves the park and the stand-in's OWN bus says
  `ENTITY_DESTROYED` once. The squad directors subscribe over
  `withColdRooms` (`busSubs.start(hopRooms)`, `roomChanged` from
  `onColdRoom` in `livingWorldBoot`); the convoy and trade directors already
  follow stand-ins. So a dice kill frees a pool record, ends a convoy or
  raids a deal exactly as a live kill does.
- Its hold spills where it died as one pod row: its HoldStore row plus its
  kind's loot roll (`rollHullLoot`), through the death coin flip
  (`rollDeathLoss`), in one group with the row's delete.
- A ship that flees or falls back keeps its hull and stays parked.
- Only squad hunters/robots (`isSquadBotId`) and haulers fight; elites,
  events, patrols and flagships sit out until their directors watch stand-ins.
- The fight resolves at the arrival; pacing it over game time
  (`pacedFightMs`) is a follow-up.

Lock: `coldSectorFights.test.ts`.

### AI pilots warp their long legs (bigger sectors Z3)

Owner, 2026-12-02: AI pilots must use the in-sector warp, as players do. One rule in `src/server/livingworld/aiWarpLegs.ts`: a leg longer than `aiWarpLegMin(kind)` (twice the ship's radar range, never under `WARP_MIN_DISTANCE`; values in [server-thresholds](server-thresholds.md)) asks for the SAME bot warp the flagship fleets use (`warpBot`: route check with its near-side stop, landing point, spool → run → drop, out of the world on its run). A shorter leg, a refused warp, or a room without the warp is flown. No second warp system: the helpers only decide when to call it.

- **Trade haulers** (`TradeDirector`): the gate → dock inbound leg warps (`aiTravelTo`); the docked and departing phases do not move. `inboundLegMs` is the warp-sized budget (`aiLegBudgetMs`), not `len / 200`.
- **Convoy haulers** (`ConvoyDirector`): every leg (pickup, outbound, delivery, leaving) warps when long; `legBudget` uses `aiLegBudgetMs`, and a sleeping sector paces a long leg at warp time (`aiLegTravelMs`). Both count the flight in from a rock field's near side (`aiWarpFieldShort`, the same `warpTargetFor` on the sector's field map): a warp never crosses rock, and in 10× sectors a base sits 90–275 km inside the field, so a flat 50 km allowance timed loaded-sector convoys out ~110 km from their base (they then traded from there).
- **Roaming hunter squads** (`SquadHerding.flockStep`): when a gathered squad's next flock course is long, the leader and every member warp together in the same control tick, each to its own spot round the destination (`aiWarpGroup`), as a flagship's escorts drop round it. While the leader's warp runs the course is left alone.
- **Not changed:** flagships and morale warp-outs already warp; elite roams, world-event mobs, robot harvesters, garrison patrols and chases are short or chase a moving target, so they fly. Wave squads' attack travel is driven by the drone brain in `src/core` and is not covered yet. A cold stand-in's `warpBot` drops the ship at once (D1), so a cold hauler's long leg is instant.
- **Trade-off:** a hauler on a long leg is now catchable mainly while it spools and where it drops, not along an open lane (the 2026-11-07 "long open-space lanes" idea is superseded by the owner's 2026-12-02 call).

## Instrumentation & observability

- `GET /dev/population` (NODE_ENV-gated, mirrors `/dev/limbo`): live
  `{ total, active, inTransit, respawning, perSector:{players,bots} }`.
- `serverLogEvent` tags routed to a new **`population`** diag bucket:
  `bot_spawn`, `bot_despawn`, `bot_transit_start|commit|cancel`,
  `bot_respawn`, and a per-tick `population_report` (the primary
  debugging stream). Discrete `BOT_SPAWNED`/`BOT_DESPAWNED`/
  `BOT_TRANSIT_STARTED` bus variants + the reused `TRANSIT_STATE_CHANGED`
  give telemetry/Pino subscribers the lifecycle for free.

## Testing layers

| Concern | Level | Lock |
|---|---|---|
| distribution / migration / hysteresis / respawn-sector / edge-pose | pure unit | `population.test.ts` (seeded RNG) |
| spool→commit→handoff, kill-mid-spool, commit-fail | pure unit | `BotTransitController.test.ts` (fake timers) |
| SectorRoom hooks across the real WS (spawn→warp_in, aggro→bot_aggro, quiet handoff) | integration | `livingWorldHooks.test.ts` |
| cross-sector converge / funnel-to-player / no-origin respawn / shed-pause-then-refill | integration (multi-room harness) | `livingWorldDirector.test.ts` |
| player-visible end-to-end convergence | E2E | `living-world.spec.ts` (outcome-gated) |
| drone AI lockstep not regressed by the new aggro path | E2E | `feel-test-lockstep.spec.ts` |

The deterministic lifecycle edge cases live at the integration level on
purpose — that's where those bugs live and where they run fast and
deterministic; the E2E covers only the player-facing essence and is
strictly outcome-gated so a slow env never flakes it.

## Drone warp-in (2026-06-11, plan `goofy-wobbling-brooks` / playtest Issue 12)

The complaint: drones spawned by default in Sol — *"they should never just
magically appear; they should enter at leaf sectors and take ~5 min of warping
to reach Sol."* The fix made the director a **roaming population that only ever
enters the galaxy from the edge**:

- **Entry-only ingress (the headline invariant).** Every *from-nowhere*
  materialisation — the initial seed AND every combat respawn (`respawnStep`) —
  happens ONLY at an **entry (edge) sector** (`getEntrySectors()` = the outermost
  hex ring; `pickEntrySector`/`liveEntrySectors` in `population.ts`, intersected
  with the director's live rooms + a single-interior fallback so a test harness
  can't deadlock). A combat respawn during an interior attack therefore warps in
  at the edge and *travels back* — it does NOT pop into the base. Hop *arrivals*
  (`bot_transit_commit`) may land anywhere; they're graph traversal, not ingress.
  The regression lock asserts **every `bot_spawn` sectorKey ∈ entry set / never
  `sol-prime`**.
- **Hop-by-hop traversal with emergent travel time.** The old "one warp = land
  on the target" is gone. `advanceMembersTowardGoal` warps each non-at-goal
  member ONE `nextHopToward(rec.sectorKey, goal)` hop, re-issued every control
  tick from BOTH the `warp` and `attack` branches (stragglers + edge-respawned
  reinforcements keep flowing in independently — the squad's position is just the
  multiset of member `rec.sectorKey`, no squad-level "current" field). Each hop
  costs an **invulnerable `hopTravelMs` flight** (default 120 s, env
  `EQX_BOT_HOP_MS`): `HunterBotWarpController.doHop` was split into `depart`
  (despawn source + stash carry + arm a per-bot arrival timer) and `arrive`
  (spawn at dest edge + slot-race self-heal + `markActive`). The bot is fully
  despawned mid-flight, so the window is invulnerable *by construction*; timers
  are cleared by `disposePending()` on `stop()`. Travel time is emergent — a base
  two hops in takes ~2× a one-hop base. (A goal that's a live room *outside* the
  graph — a synthetic test/engineering sector — gets a single direct hop, still a
  despawn→spawn pair.)
- **Roaming replaces the ambient floor.** Idle, unassigned squads slow-drift the
  graph: `roamStep` picks a random live neighbour (`pickRoamGoal`) every
  `roamIntervalMs` (default 45 s) once gathered, then advances members toward it.
  Roaming squads stay **NEUTRAL** — hostility is marked ONLY in the `attack`
  branch — so a pack drifting through a base-less player's sector does not hunt
  them. This is why `AMBIENT_DRONE_FLOOR` could retire to 0.
- **One squad per ~5 min per base.** `WaveDirector.plan(nowMs)` rate-caps
  assignment to ≤1 dispatch per `dispatchIntervalMs` (default 5 min) per ready
  faction (first immediate, then capped). The dispatched squad still traverses
  hop-by-hop from wherever it is, so its arrival is further delayed by travel;
  coincidental multi-squad convergence is accepted.
- **Boot-seeding + drone persistence retired.** `AMBIENT_DRONE_FLOOR = 0` →
  galaxy rooms boot `droneCount: 0`. `SectorPersistence` no longer persists drone
  (kind 1) rows (they're transient — re-seed at entry on boot); `CURRENT_SCHEMA_-
  VERSION` 1→2 reseeds cleanly. The persistence system is otherwise unchanged
  (asteroids/structures/roster/Limbo persist as before).
- The `warp_warning` banner now fires once per squad on the first FINAL approach
  (`squad.warned`), `countdownMs = spoolMs + hopTravelMs`. **(Superseded — see
  "Incoming-warp feed" below.)**

Locks: `population.test.ts` (entry + roam pickers), `WaveDirector.test.ts`
(dispatch cadence), `livingWorldDirector.test.ts` (entry-ingress invariant; idle
squad roams inward via a hop staying neutral; base-less player never triggers
`warping`/`attacking`). E2E `wave-attack.spec.ts` was updated for the entry route
(`EQX_BOT_HOP_MS=500`); the netgate still applies (population churn touches the
swarm broadcast).

## Incoming-warp feed (2026-06-13, Phase-4 P0)

The "sector incoming" HUD banner read **"Nothing incoming"** even while ships
warped into the player's sector (user's 3rd failed-fix report; diagnostic
`2026-06-13T15-48-18Z-84rbl1` captured 8 remote `warp_in` arrivals and zero
warnings). The cause was structural: the ONLY `warp_warning` broadcast lived in
the wave step's final-approach branch (`finalApproach > 0 && !squad.warned`), so a
roaming squad, a lone fighter, or a player never produced one.

The fix moves the trigger off the wave special case onto the **single universal
cross-sector hop choke point** — `startSquadMemberTransit` — which every hop
(wave, attack-straggler, and roam) already funnels through. At the decision
instant it registers the departing squad as inbound to its next-hop sector in the
new **`IncomingRegistry`** (`src/server/livingworld/IncomingRegistry.ts`, owned by
the director — the only object spanning every galaxy room). The registry:

- broadcasts `warp_warning` to the destination room (deduped: 8 members departing
  for the same sector in one tick → ONE banner; a re-tasked squad's old
  destination is cleared so the banner follows the ship);
- broadcasts `warp_warning_clear` on arrival (a `reconcileIncoming()` sweep at the
  `tick()` tail — squad gathered / no member still inbound) or on retreat;
- colours each inbound by `disposition`: a wave (`targetFactionId !== null`) is
  `enemy` (red), an idle/roaming pack is `neutral` (amber), a player is `friendly`
  (green). The wire field is optional (`WarpWarningSchema.disposition`); the client
  maps `enemy → 'hostile'`.

Inbound **players** feed the same registry through a cycle-safe singleton
(`incomingPlayerSink.ts`, `set/getIncomingPlayerSink` — the `getLimboStore`
pattern): `TransitOrchestrator.beginTransit` registers a friendly inbound,
`cancelTransit` and the destination room's `client_ready` (`JoinHandler.clientReady`, `join/joinHandshake.ts`)
clear it. A null sink (Living World disabled / test harness) simply means no
player banner.

Why it won't fail a 4th time: there is no second "did we remember to warn for this
departure kind?" surface left — the warning is co-located with the one
"I am leaving for another sector" event. Locks: `IncomingRegistry.test.ts`,
`tests/integration/sectorRoom/incomingWarp.test.ts` (the headline roamer
regression — must fail pre-fix), `wave-attack.spec.ts` (now asserts the red
`data-warning-relation="hostile"`). Netgate applies (the broadcast is live-loop).

## In-sector squad formation (Phase 5 WS-4)

Roaming squads no longer have each drone orbit the origin independently
(the "they just sort of sit there menacingly" complaint). A gathered, IDLE,
unassigned squad **flies in formation** toward arbitrary in-sector A→B
destinations:

- `LivingWorldDirector.formationStep()` (each control tick, after `roamStep`)
  designates a **leader** (first active member in `botIds` order), picks/refreshes
  a random in-sector destination, and assigns each follower a **wedge slot**
  rotated into the leader's live pose frame (so the wedge faces the travel
  direction).
- Targets reach the drones via two new `LivingWorldRoom` hooks —
  `getBotPose(botId)` (SAB pose, for the leader) and `setBotMoveTarget(botId,x,y)`
  (→ the drone's `HostileDroneBehaviour.setMoveTarget`).
- The drone's IDLE behaviour flies to its target with the pure `arrive`
  (`src/core/ai/steering.ts`): full thrust far out, ramping to 0 within
  `MOVE_ARRIVE_SLOW_RADIUS` so per-kind `linearDamping` brakes it to a STOP at the
  slot — the "slow down and come to a stop, don't float past" feel. The slot
  geometry is the pure `formation.ts` (wedge/line/column).
- The move target is the optional, **server-only** `IAiBehaviour.setMoveTarget`
  seam (the client never ticks the drone brain → no lockstep surface, no wire
  bump). COMBAT overrides it: a waved/hostile drone pursues normally.

Because a formation-flying squad stays clustered, it **gathers + spools + warps
between sectors as one unit** — the roam hop only fires once gathered, and
`advanceMembersTowardGoal` starts every member's transit in the same control
tick. The formation tunables (`FORMATION_DEST_RANGE/ARRIVE/SPACING`,
`MOVE_ARRIVE_SLOW_RADIUS`) are a FEEL knob — confirm on-device. Locks:
`steering.test.ts`, `formation.test.ts`, `HostileDroneBehaviour.moveTarget.test.ts`,
`tests/integration/sectorRoom/livingWorldFormation.test.ts`.

## Director-state persistence (Phase 5 — "restart from any state")

The user's directive was that the director should "pick up and restart from any
state" — when the server reboots, review the squads it has and resume, not start
the galaxy from a blank slate. Half of this shipped earlier (the `WaveDirector`
dispatches the NEAREST roaming squad to a ready base); this is the other half:
**the director survives a server restart.**

Because drones are director-owned (NOT in the per-sector snapshot — persisting
them there would orphan them from the director), the director persists its OWN
**abstract squad continuity** on its own lane (see
[persistence-and-migrations.md](persistence-and-migrations.md) "Director-state
lane"):

- per squad: `{squadId, kind, sectorKey, targetFactionId, state}`;
- the `WaveDirector`'s `waveCount` + `lastDispatchAtMs` bookkeeping.

`LivingWorldDirector.persistState()` writes it (graceful shutdown + a throttled
60 s control-loop heartbeat for crash defence — both off the 60 Hz live loop).
`restoreFromPersistence()` reads it once inside `start()`, AFTER the fresh seed:
`SquadPool.restoreStates` + `WaveDirector.restore` overlay the persisted state,
then the **existing** machinery does the rest — `respawnStep` re-spawns each
squad's bots at its restored `sectorKey` (entry sector → direct; interior →
edge-ingress + hop-traverse, so the entry-only-ingress invariant holds), and the
next `waveDirector.plan` RESUMES an in-progress wave or cleanly de-escalates per
LIVE readiness (a base that lost its miners during downtime stands the squad down
for free).

**What is deliberately abstract (and why):** individual bot poses and in-flight
`BotTransitController` warps are NOT serialized — a mid-flight hop simply resets to
the squad's sector on restart. Persisting exact bot poses was rejected as
director-orphaning and not trivially serializable for in-flight transits. The
fixed 24-bot pool is always re-seeded; only squad ASSIGNMENTS carry over. A
`DIRECTOR_STATE_VERSION` bump (or any unknown squad id) discards the row for a
clean reseed.

Locks: `DirectorPersistence.test.ts` (round-trip + version/staleness/corrupt →
fresh seed), `SquadPool`/`WaveDirector.test.ts` (serialize/restore, incl. the
rate-cap surviving a restart), and
`tests/integration/sectorRoom/livingWorldDirectorPersistence.test.ts` — a
two-boot *faithful* restart (boot #1 roams a squad into the interior + persists;
boot #2 brings up fresh rooms with roaming OFF and the squad resumes at the
interior, which only the restore can produce — verified against a no-row
fresh-seed control arm).

## WS-E Phase-3 fixes (2026-06-20, plan `magical-summit`)

Four playtest-reported AI/lifecycle bugs, each with a fail-first lock:

- **#15 hostile drones render neutral on arrival.** Disposition rides the
  discrete `bot_aggro` broadcast fired by `markBotHostileToFaction`, which
  early-returns `if (!rec)`. The dominant race is the warp `arrive` path:
  `HunterBotWarpController.arrive` spawns the member on a macrotask AFTER the
  control tick whose `executeWaveStep('attack')` already pulsed
  `markSquadHostileToFaction` — so the arriving record didn't exist yet, leaving
  it neutral until the next ~1.5 s pulse. **Fix:** `spawnBot` /
  `spawnLivingWorldBot` take an optional `hostileToFaction { playerId,
  structureIds }` and mark hostility INLINE post-spawn; the director resolves it
  from `squadPool.squadOf(botId)?.targetFactionId` + the destination room's new
  `factionHostility()` resolver (the same `FactionLedger.membersOf` source
  `markSquadHostileToFaction` uses), in BOTH spawn paths (`respawnStep` +
  `arrive`), ONLY when the member lands AT its squad's target (base) sector.
  Locks: `LivingWorldBotHooks.test.ts`, `HunterBotWarpController.test.ts`.

- **#13/#19 attackers stack at one edge.** `BotCarry` carried vx/vy/angle/angvel
  but NOT x/y, so `arrive` always snapped to one clustered edge anchor. **Fix:**
  add `x,y` to `BotCarry` (captured from the live SAB pose in `despawnBot`); a
  WAVE hop now arrives at the carry pose CLAMPED via `clampToSectorBounds` (the
  same defense-in-depth the player `TransitOrchestrator.commitTransit` uses), via
  an injected `arrivalPoseFor` resolver; a ROAM hop returns null ⇒ the EDGE spawn
  (preserving the 2026-06-19 "roamers enter from the edge, never pop in on top of
  a player at the centre" invariant). Lock: `HunterBotWarpController.test.ts`.

- **#8 waves too frequent — retreat-reason tagging.** The time-box → retreat
  (`waveMaxAttackMs`) already lands a wave back to a discrete phase, but a 12 h
  audit couldn't tell a healthy time-box phase-end from a perpetual grind because
  the retreat carried no reason. **Fix:** `WaveDirector.buildContext` computes the
  cause (`base-razed` > `de-escalation` > `timeout` precedence) and threads it
  onto the retreat `WaveStep`; `executeWaveStep` passes it into the
  `wave_repelled` audit event (new optional `reason` field) + the
  `wave_deescalated` serverLogEvent, surfaced by both audit formatters. The
  "don't reset `lastDispatchAtMs` on a re-tasked squad" rule is already satisfied
  (faction-keyed, set only on a fresh commit). Lock: `WaveDirector.test.ts`.

- **#22 roaming avoids active-combat sectors.** `pickRoamGoal` was combat-blind.
  **Fix:** it gains an optional `avoidCombat(sectorKey)` predicate that drops
  flagged live neighbours (HOLDS at `from` when every neighbour is in combat);
  `LivingWorldDirector.roamStep` builds it from each room's `recentCombat()`
  (non-null ⇒ combat within the ~5-min sliding window) and audit-logs a re-route
  (`roam_avoid_combat`). Locks: `population.test.ts`, `roamAvoidCombat.test.ts`.

- **#9 roaming squads don't scatter (regression lock).** The anti-scatter
  mechanism — leader-led flocking + spawn-clustering + the 6-min roam dwell — was
  already in place; `roamRegather.test.ts` adds the explicit lock that the
  director KEEPS assigning flock roles (leader course + followers) to a roaming
  squad post-hop, so a future regression that bypasses `flockStep` for roamers
  fails loudly.

## Future work

- Per-kind hunter loadouts / threat tiers (extend the director's kind
  pick + `MountTargetView`, not the call sites).
- Multi-VM (Phase 9): the single-process direct-reference model becomes a
  Redis-coordinated director; the pure `population.ts` is unaffected.
- Difficulty scaling: `LIVING_WORLD_BOT_COUNT` and the control timings
  are already constructor options — wire them to a server-side config.

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

### From the server Thresholds section

Moved verbatim from the old "Thresholds" section of `src/server/CLAUDE.md`. The rules stay there in short form; current values are in [server-thresholds](server-thresholds.md). Dates, plan names and "was" notes below are history.

- **Living World Director (2026-05-16)**: process-global `LivingWorldDirector` ([src/server/livingworld/](../../src/server/livingworld)) owns a fixed pool of `LIVING_WORLD_BOT_COUNT = 25` hunter bots (`lwbot-*`), constructed in [index.ts](../../src/server/index.ts) `main()` AFTER the eager `matchMaker.createRoom(galaxy-*)` loop (it captures those `SectorRoom` instances) and `stop()`'d in `shutdown()` alongside the Limbo prune timer. unref'd ~1.5 s control loop (population/routing is discrete low-frequency logic — NOT a physics-tick concern). Defaults: `controlIntervalMs 1500`, `respawnDelayMs 12_000`, `arrivalCooldownMs 5_000`, `maxMigrationsPerTick 4`, `shedRecoveryMs 10_000`, `initialStaggerMs 200`, `playerStickyMs 30_000`, `spoolMs = SPOOL_DURATION_MS` — all constructor options (tests inject tiny values + a seeded RNG). **Occupancy hysteresis (`playerStickyMs`, diag 2026-05-16 `q272do`):** a sector that had a live player within the window still counts as occupied when the director builds the `playerCounts` it feeds `computeDesiredDistribution`, so a mobile client's disconnect→reconnect flap (which drops `playerCount()` to 0 for a few seconds — lingering hull is `isActive=false`) can NOT whipsaw the desired distribution between "all bots to the player" and "even 7-way spread" and mass-churn the whole pack through the player's sector every ~1.5 s control tick (the periodic warp "bumps" the player felt). Mirrors the `arrivalCooldownMs`/`shedRecoveryMs` anti-flap philosophy on the occupancy axis. The step-3 hostility check still reads the **live** `playerCount()`, so bots stand down the instant a player truly leaves — only bot *placement* is damped. Single owner of bot lifecycle; the `BotRecord` state machine (`active`/`in-transit`/`respawning`) is guarded + idempotent so kill/shed/emergency/transit-outcome signals converge, never race (a lifecycle bus event wins over a transit outcome). Bots are server-internal swarm entities (NOT Colyseus clients) — the cross-room hop is a `BotTransitController` (the *pure* `TransitStateMachine`, NOT a `TransitOrchestrator` fork) + the thin `SectorRoom` hooks `spawnLivingWorldBot` / `despawnLivingWorldBot` / `markBotHostile` / `playerCount` / `hasFreeSlot` / `eventBus`. Quiet inter-sector despawn reuses the LoadShedder path `evictSwarmEntity{broadcast:false,emitDestroyed:false}` — it MUST NOT emit `ENTITY_DESTROYED` (that bus event is the director's respawn trigger). Hunting is the *existing* `markHostile` channel + one discrete `bot_aggro` broadcast (server→client twin of the `damage`→`markHostile` mirror) — **do NOT add a `proactive` `HostileDroneBehaviour` branch or a swarm-wire flag** (see `src/core/CLAUDE.md` AI-lockstep section + [docs/architecture/living-world.md](living-world.md)). Ambient patrol floor is `AMBIENT_DRONE_FLOOR = 2` per galaxy sector ([src/core/galaxy/galaxy.ts](../../src/core/galaxy/galaxy.ts)); the 25 hunters are additive. Observability: `GET /dev/population` (NODE_ENV-gated) + the new `population` diag bucket (`bot_spawn`/`bot_despawn`/`bot_transit_start|commit|cancel`/`bot_respawn`/`population_report`). Locks: `population.test.ts`, `BotTransitController.test.ts`, `tests/integration/sectorRoom/livingWorldHooks.test.ts` + `livingWorldDirector.test.ts` (multi-sector harness `bootLivingWorldTestServer`), `tests/e2e/living-world.spec.ts` (since retired, superseded by the wave model). **Ops kill-switch (`EQX_DISABLE_LIVING_WORLD`, 2026-06-07):** when set to `1`/`true`, `main()` skips constructing + starting the director entirely (`isLivingWorldDisabled()` in [LivingWorldDirector.ts](../../src/server/livingworld/LivingWorldDirector.ts)), so no hunter bots spawn, migrate, or aggro — building/playtest gameplay is peaceful. The `AMBIENT_DRONE_FLOOR = 2`/sector patrol drones STILL spawn (they're per-sector swarm, not director-owned) but stay NEUTRAL until shot (reactive `damage → markHostile` only). `livingWorldDirector` stays `null`; every reference is null-guarded (`/dev/population` ternary, `shutdown()` optional-chain). Read once at boot — unset + restart to re-arm. Locked by `LivingWorldDirector.killswitch.test.ts`.

- **Drone warp-in refactor (2026-06-11, plan `goofy-wobbling-brooks` / playtest Issue 12)**: drones no longer materialise in interior sectors out of nowhere. **(1) Entry-only ingress (the headline invariant):** every from-nowhere spawn — initial seed AND combat respawn (`respawnStep`) — happens ONLY at a galaxy ENTRY (edge) sector (`getEntrySectors()` in [core/galaxy/galaxy.ts](../../src/core/galaxy/galaxy.ts) = the outermost hex ring; `pickEntrySector`/`liveEntrySectors` in [livingworld/population.ts](../../src/server/livingworld/population.ts), intersected with the director's LIVE rooms + a single-interior fallback). Hop *arrivals* (`bot_transit_commit`) may land anywhere — they're graph traversal, despawn→spawn pairs, not ingress. Squads home at entry sectors (`start()`). **(2) Hop-by-hop traversal:** the instant one-warp-to-target is gone — `advanceMembersTowardGoal` warps each non-at-goal member ONE `nextHopToward(rec.sectorKey, goal)` hop, re-issued every control tick from BOTH the `warp` and `attack` branches (so stragglers + edge-respawned reinforcements keep flowing in). The per-hop flight is `hopTravelMs` (**default 0 since Equinox Phase 8 — see below**; env `EQX_BOT_HOP_MS`), implemented in [director/HunterBotWarpController.ts](../../src/server/livingworld/director/HunterBotWarpController.ts) by SPLITTING the hop into `depart` (despawn source + stash carry + arm a per-bot arrival timer) and `arrive` (spawn at dest edge + slot-race self-heal + `markActive`); with the default 0 the arrival fires one macrotask later (atomic hop, no invisible window — see the Phase 8 note); a non-zero value re-creates the despawned mid-flight window. Timers are cleared by `disposePending()` on `stop()`. A goal that's a LIVE room outside the galaxy graph (a synthetic test/engineering sector) gets a single DIRECT hop (still despawn→spawn, not ingress). **(3) Roaming:** idle+unassigned squads slow-drift the graph — `roamStep` picks a random LIVE neighbour (`pickRoamGoal`) every `roamIntervalMs` (default 45s) once gathered, staying NEUTRAL (hostility is marked ONLY in the `attack` branch); this replaces the retired ambient patrol floor. **(4) Dispatch cadence:** `WaveDirector.plan(nowMs)` rate-caps assignment to ≤1 squad per `dispatchIntervalMs` (default 5 min, `DEFAULT_DISPATCH_INTERVAL_MS`) per ready faction (first immediate, then capped; the squad still traverses hop-by-hop so arrival is further delayed by travel). **(5) Boot-seeding retired:** `AMBIENT_DRONE_FLOOR = 0` → galaxy rooms boot `droneCount: 0` (the roaming pool provides all ambient presence); `SectorPersistence` no longer persists drone (kind 1) rows (transient/roaming — re-seed at entry on boot); `CURRENT_SCHEMA_VERSION` bumped 1→2 (clean reseed; the persistence SYSTEM is otherwise unchanged — asteroids/structures/roster/Limbo persist as before). The `warp_warning` banner is now deduped to one per squad on first FINAL approach (`squad.warned`), `countdownMs = spoolMs + hopTravelMs`. New director options: `hopTravelMs`/`roamIntervalMs`/`dispatchIntervalMs`. Locks: `population.test.ts` (entry/roam pickers), `WaveDirector.test.ts` (cadence), the rewritten `livingWorldDirector.test.ts` (every `bot_spawn` ∈ entry set / never sol-prime; idle squad roams via hop staying neutral; no-base player never triggers `warping`/`attacking`). **Netgate** still required (population churn brushes the swarm broadcast — invariant #8). **Equinox Phase 8 (2026-06-16) — drones ALWAYS present + attack regardless of presence:** (a) `hopTravelMs` default → **0**. The invisible mid-flight window (was 120s) left a TRAVERSING squad invisible/unhittable for its whole journey — members re-hop on arrival, so they sat in the despawned limbo near-continuously (the user's "why are the drones in transit?! they should always be on the actual game world, not in some ethereal warp"; live `/dev/population` showed 48/56 perpetually `inTransit`). With `hopTravelMs = 0` the hop is an atomic despawn-source/spawn-dest (deferred one macrotask) → a drone is a LIVE entity in a real sector at all times; paced travel still emerges from the **visible** per-hop `spoolMs` dwell (a squad lingers in each sector for the spool, then jumps — farther bases still take proportionally longer, just visibly). (b) `WaveDirector.assignReadyFactions` no longer gates on `ownerPresent` — a ready base draws a wave whether or not the owner is in-sector ("they should attack if the player is there or not"); the base's turrets defend, and an undefended base de-escalates (no surviving miners + peaceful timeout). 🔴 netgate. Locks: `WaveDirector.test.ts` ("STILL assigns … OFFLINE owner"). Full story: [docs/architecture/living-world.md](living-world.md) "Drone warp-in".

- **WS-E Phase-3 AI/lifecycle fixes (2026-06-20, plan `magical-summit`)**: four playtest-reported bugs, each fail-first locked. **(#15 hostile renders neutral)** disposition rides the discrete `bot_aggro` from `markBotHostileToFaction` (`if(!rec)` early-return); the warp `arrive` path spawns the member on a macrotask AFTER the control tick that pulsed `markSquadHostileToFaction`, so it stayed neutral until the next ~1.5 s pulse. `spawnBot`/`spawnLivingWorldBot` now take an optional `hostileToFaction { playerId, structureIds }` and mark hostility INLINE post-spawn; the director resolves it from `squadPool.squadOf(botId)?.targetFactionId` + the new `LivingWorldRoom.factionHostility()` hook (== `FactionLedger.membersOf`) in BOTH `respawnStep` + `HunterBotWarpController.arrive`, ONLY when the member lands AT its squad's target sector. **(#13/#19 attackers stack at one edge)** `BotCarry` gained `x,y` (captured from SAB in `despawnBot`); a WAVE hop arrives at the carry pose CLAMPED via `clampToSectorBounds` through the injected `HunterBotWarpController.arrivalPoseFor` resolver, while a ROAM hop returns null ⇒ the EDGE spawn (preserving "roamers enter from the edge, never on top"). **(#8 retreat reason)** `WaveDirector` retreat steps now carry a `RetreatReason` (`timeout`/`de-escalation`/`base-razed`, that precedence) threaded into the `wave_repelled` audit event's new optional `reason` field + the `wave_deescalated` serverLogEvent (both audit formatters surface it) — so a cadence audit distinguishes a healthy time-box phase-end from a grind. **(#22 roam avoids combat)** `pickRoamGoal` gained an optional `avoidCombat(sectorKey)` predicate (HOLDS when every live neighbour is in combat); `roamStep` builds it from each room's `recentCombat()` (non-null ⇒ combat in the ~5-min window) + audit-logs `roam_avoid_combat`. **(#9 anti-scatter regression lock)** the flocking + spawn-clustering + 6-min dwell already prevent roaming-squad scatter; `roamRegather.test.ts` locks that `flockStep` KEEPS assigning leader/follower roles to a roaming squad post-hop. Server-only, no wire/`SWARM_WIRE_VERSION` change. Locks: `LivingWorldBotHooks.test.ts` (inline-mark-when-handed-a-spec + `despawnBot` reads the LIVE SAB x/y/vx/vy/angle/angvel into the carry — the fail-on-revert lock for the #13/#19 SAB capture), `HunterBotWarpController.test.ts` (the resolved spec/pose is threaded through `arrive`→`spawnLivingWorldBot`), **`LivingWorldDirector.arrivalResolvers.test.ts` (the REAL director `hostileSpecFor` + `arrivalPoseFor` bodies — `squadOf().targetFactionId` + `squad.sectorKey===arrival` + dest `factionHostility()` for #15, and `targetFactionId!=null ⇒ clampToSectorBounds(carry)` else null for #13/#19 — fail-on-revert; NOT injected fakes)**, `WaveDirector.test.ts`, `population.test.ts`, integration `waveHostileOnArrival`(unit-relocated)/`roamAvoidCombat`/`roamRegather`. **Adversarial-review note:** the first-round #15/#13 locks injected FAKE resolvers / hardcoded the carry, so reverting the REAL resolver bodies left them green; the director + despawnBot tests above close that gap (each verified RED on revert of its production hunk). **Netgate** still required for the spawn/broadcast-touching pieces (#15/#13). Full story: [docs/architecture/living-world.md](living-world.md) "WS-E Phase-3 fixes".

- **Incoming-warp HUD feed (2026-06-13, Phase-4 P0)**: **SUPERSEDES the `warp_warning` sourcing in the two bullets above.** The banner read "Nothing incoming" while ships warped in because the only `warp_warning` broadcast was the wave step's FINAL-approach branch (`finalApproach > 0 && !squad.warned`) — roaming squads, lone fighters, and players never reached it (3rd-attempt root cause; diag `2026-06-13T15-48-18Z-84rbl1` showed 8 remote arrivals, 0 warnings). The warning now rides the SINGLE universal cross-sector hop choke point: `startSquadMemberTransit` (called from the `warp`/`attack`/`roam` branches alike) registers the departing squad as inbound to its next-hop sector in the new **`IncomingRegistry`** ([livingworld/IncomingRegistry.ts](../../src/server/livingworld/IncomingRegistry.ts), owned by the director), which broadcasts `warp_warning` to that destination room and `warp_warning_clear` on arrival (`reconcileIncoming()` at the `tick()` tail) / retreat. So roamers (`disposition:'neutral'`/amber), waves (`'enemy'`/red), and inbound PLAYERS (`'friendly'`/green) all show up by construction. The wave-step `finalApproach`/`squad.warned` broadcast is **DELETED**; the per-leg countdown self-expires client-side and the dedup (8 members → one banner) lives in `register()`. Schema: `WarpWarningSchema` gained an optional `disposition: 'enemy'|'neutral'|'friendly'` (back-compat); the client (`ColyseusClient` warp_warning handler) maps `enemy→'hostile'`. **Player back-channel:** `TransitOrchestrator.beginTransit` registers a friendly inbound + `cancelTransit`/arrival (`JoinHandler.clientReady`) clear it, routed through the cycle-safe `incomingPlayerSink.ts` singleton (`set/getIncomingPlayerSink`, set in `index.ts` beside the director; null ⇒ no player banner, e.g. `EQX_DISABLE_LIVING_WORLD`). Locks: `IncomingRegistry.test.ts` (register/clear/dedup/dest-change), `tests/integration/sectorRoom/incomingWarp.test.ts` (roamer A→B → B occupant gets a neutral warning, cleared on arrival — **the regression that all 3 prior fixes missed**), `wave-attack.spec.ts` (now asserts `data-warning-relation="hostile"`). **Netgate** required (the `warp_warning` broadcast is a live-loop piece — invariant #8).

- **In-sector squad herding — leader + FLOCKING/boids (2026-06-18, supersedes the WS-4 wedge-slot scheme; boost REMOVED, spawn-clustering ADDED)**: an IDLE, unassigned squad gathered in one sector flies as a leader-led FLOCK. `LivingWorldDirector.flockStep()` (called from `tick()` after `roamStep`) designates a LEADER (first active member in `botIds` order) given a wandering in-sector COURSE (a point on the radius-`FORMATION_DEST_RANGE` ring roughly OPPOSITE the leader's current bearing ± `FORMATION_LEG_SPREAD`, so every leg is LONG and the leader genuinely CRUISES instead of milling near a randomly-close point), and marks every OTHER member a FOLLOWER via `LivingWorldRoom.setBotFlockFollow(botId, leaderId, memberIds)`. **The director only assigns ROLES at the ~1.5 s control cadence; the STEERING is per-tick (60 Hz) in the drone brain** — which is the whole point (the old wedge-slot scheme pushed a STATIC slot every 1.5 s and `arrive`d/STOPPED at it, so it read as a static blob, not a formation). `HostileDroneBehaviour.tickFlock` runs continuous standard boids against LIVE poses each tick: COHESION toward the leader with an ARRIVAL ramp (the pull fades to 0 as the follower nears `FLOCK_FOLLOW_DISTANCE` — "slow down once close", no overshoot), SEPARATION from squad neighbours (cluster AROUND the leader at a spacing, don't pile on), ALIGNMENT with the leader's heading (the herd flies the course as one). The follower reads its leader's + neighbours' live poses via the **server-only `AiWorldView.resolveEntityInto(id, out)` seam** (wired to `SectorRoom.swarmEntityPoseInto`, a SAB read into a caller-owned buffer — NOT the shared `swarmEntitySnapshot` scratch that `self` aliases).
  - **NO BOOST — leader-wait/throttle instead (the user's "they just need to slow down once close… you can also just make the leader wait").** The first cut had followers apply the REAL player-boost impulse (`thrustImpulse × boostMultiplier`) when far; it OVERSHOT and flung the herd apart (ping-pong, swarm culled to 4). Removed. Followers now move ONLY at the calm `ai.thrust` cruise (`thrustMag = ai.thrust × flock.thrustScale`, scale capped at 1); the per-kind damping settles them with no overshoot. The catch-up problem (a follower can't outrun a leader at the same max-speed) is solved on the LEADER: `setBotFlockLeaderCourse` (new `LivingWorldRoom` hook → `HostileDroneBehaviour.setFlockLeaderCourse`) THROTTLES the leader's cruise to `LEADER_CRUISE_THROTTLE` (0.55) so full-cruise followers tighten on it, and `flockStep` HOLDS the leader at its OWN pose (course = current position ⇒ arrive ramps thrust to 0) while the squad is spread beyond `FLOCK_GATHER_RADIUS` (500), so it waits for the flock.
  - **SPAWN-CLUSTERING — a squad warps in as a herd (the root cause of the loose-looking herd).** The real reason the live herd looked strung-out was NOT the boids: `sectorEdgePose(rng)` gave EACH bot an INDEPENDENT random edge bearing, so a squad's 8 members spawned scattered across the whole sector edge (max gap ≈ the ~9000 u sector diameter) AND re-scattered on every roam hop — flocking then had to gather them at the slow ~80 u/s cruise (≈110 s), losing the race to the 45 s roam re-warp. NEW `squadEdgePose(squadKey, sectorKey, botKey)` ([population.ts](../../src/server/livingworld/population.ts)) gives every member of a squad ONE shared anchor bearing (deterministic FNV-1a hash of `squadKey:sectorKey`) + a small per-bot jitter, so the squad lands as a ~±300 u cluster and flocking just MAINTAINS it. Used by BOTH spawn paths: `respawnStep` (seed + combat respawn; squadKey via `squadPool.squadOf(botId)`) and the roam-hop `HunterBotWarpController.arrive` (via the injected `squadKeyOf` resolver). Still an EDGE spawn (radius unchanged) ⇒ the entry-only-ingress invariant holds; only the BEARING is shared. Integration trace: clustered spawn `gap0 ≈ 449` → flocking tightens to **~130 (the separation floor) and HOLDS** (vs the pre-cluster `gap0 = 9066` gathering at 80 u/s).
  - **VISIBILITY — roamers hop RARELY + traverse the sector; arrival stays at the EDGE (2026-06-19, live-diagnosis + playtest fix).** The flock math + clustering were correct, but in live play the herd was never SEEN. Live `flock_debug` (the env-gated diag, below) proved it: a squad spawns at the ~4600 u EDGE, the leader course targets a radius-2000 ring centred on origin, and the OLD ~45 s roam dwell was SHORTER than the edge→centre cruise — so the herd perpetually orbited the OUTER ring (leaders pinned at radius ~3600–4100) at/beyond a central player's interest (~3072 u) + view (~±650 u @ zoom 1). **The kept fix is the dwell: `roamIntervalMs` 45 s → 6 min** — roamers LINGER in a sector and fly LONG A→B chords (`FORMATION_DEST_RANGE` 2000) that cross the centre over the dwell (encounterable), then drift; frequent hopping is for WAVES bearing down on a base, not roamers. **A central-ARRIVAL experiment was REVERTED:** landing roaming squads ~450 u from origin (`squadCentralPose`/`arrivalPoseFor`) made them POP IN on top of a player/base at the centre (the 2026-06-19 playtest "they just spawned on top of me") — drones must ENTER from the edge and fly in, never materialise on top. So `squadEdgePose` is the sole hop-arrival pose again (edge), `squadCentralPose`/`arrivalPoseFor` are deleted, and `FORMATION_DEST_RANGE`/`ARRIVE` are back at 2000/250. Env-gated `flock_debug` (`EQX_FLOCK_DEBUG=1`, one event per idle squad per control tick → `GET /dev/events`: skip reason or `leaderR`/`maxGap`/`gathered`/`dest`) is the herd diagnostic + tuning lever. **WARP-IN WARNING (2026-06-19 playtest "the attack came out of nowhere"):** a WAVE's FINAL approach hop into its target sector now spools `waveApproachSpoolMs` (default **30 s**, the player warp) via the pure `hopSpoolMs(isWave, isFinalApproach, …)` — so the target gets a real ~30 s "incoming wave" countdown + the squad visibly winds up in the adjacent sector, instead of the 2.5 s-per-hop (`DRONE_HOP_SPOOL_MS`) surprise; INTERMEDIATE wave hops + roam hops stay `spoolMs`-fast so a multi-hop wave still converges (a uniform long spool was the pre-2026-06-18 minutes-never-arriving bug). The IncomingRegistry warning `etaMs` reflects THIS hop's spool, so the HUD countdown matches the real arrival. Lock: `LivingWorldDirector.hopSpool.test.ts`; tests set `waveApproachSpoolMs` small (harness 40) so a wave still reaches its target in-window. 🔴 netgate. **PARTIALLY BUILT (campaign 4.2, 2026-07-17):** the WAVE half of the cohesive SYNC-hop landed as **rally-before-breach** (see the Wave-attack bullet above — staged members hold at the rally ring, breach together, `rallyMaxMs` time-box). The ROAM half (gather-until-cohesive before every roam hop) remains deferred.
  - All SERVER-ONLY (no client brain → no lockstep surface, no wire bump); pure boids math in [src/core/ai/flocking.ts](../../src/core/ai/flocking.ts) (alloc-free, accumulator + caller-owned out). COMBAT overrides it (a waved/hostile drone pursues). The wedge-slot helpers in `src/core/ai/formation.ts` are now unused (kept for a future rigid-formation mode). **Netgate** required (AI tick + population motion brush the swarm broadcast — invariant #8). Locks: `flocking.test.ts` (arrival ramp + separation + cohesion), `HostileDroneBehaviour.flock.test.ts` (no boost / thrust capped at cruise, leader throttle, leader-hold), `population.test.ts` (`squadEdgePose` clusters a squad ≪ a sector-wide scatter), `tests/integration/sectorRoom/livingWorldFormation.test.ts` (gathered squad clustered `gap0<1500` + tight `gap1 < flockFollow + flockSeparation/2` from `shipTuning` (#18; was a fixed 400, written at 1×, which failed at the 2× default) + alive; AND a ROAMING squad re-forms CLEAR of the centre — `minRadius>2000`, i.e. enters from the edge, never on top — on hop arrival). **Tuning (`FLOCK_*` weights/radii, `LEADER_CRUISE_THROTTLE`, `FLOCK_GATHER_RADIUS`, `SQUAD_SPAWN_*_JITTER`, `FORMATION_DEST_RANGE/ARRIVE/LEG_SPREAD`, `roamIntervalMs`) is a feel knob — confirm on-device.**

- **Director-state persistence (Phase 5, 2026-06-14 — "the director should pick up and restart from any state")**: the process-global `LivingWorldDirector` now SURVIVES a server restart instead of re-seeding from scratch. It shadows its ABSTRACT squad continuity — each squad's `{squadId, kind, sectorKey, targetFactionId, state}` + the `WaveDirector`'s `waveCount`/`lastDispatchAtMs` maps — via a new `DIRECTOR_STATE_PUT` CRITICAL op into a singleton `director_state` row ([DirectorPersistence](../../src/server/livingworld/DirectorPersistence.ts), mirroring `SectorPersistence`'s injected `saveRow`/`loadRow` + `DIRECTOR_STATE_VERSION` + 24 h staleness; `null` hydrate ⇒ today's fresh seed). Persist fires on graceful shutdown (`index.ts`, BEFORE the drain) AND throttled at the `tick()` tail (`DIRECTOR_PERSIST_INTERVAL_MS` 60 s) — a CRITICAL enqueue from the 1.5 s control loop, **never the 60 Hz `update()`, so NO netgate**. Hydrate runs inside `start()` AFTER the seed/`rec.kind` loop: `SquadPool.restoreStates` + `WaveDirector.restore` overlay the persisted continuity, then the existing `respawnStep` re-spawns bots at each squad's RESTORED `sectorKey` (entry → direct; interior → edge-ingress + hop-traverse, so the entry-only-ingress invariant is preserved) and `waveDirector.plan` resumes the wave OR cleanly de-escalates per LIVE readiness. **Deliberately NOT persisted**: individual bot poses + in-flight `BotTransitController` warps (a mid-flight hop resets to the squad's sector on restart); the fixed 24-bot pool is always re-seeded (only ASSIGNMENTS persist; unknown squad ids skipped; a `DIRECTOR_STATE_VERSION` bump discards the row for a clean reseed). Locks: `DirectorPersistence.test.ts` (round-trip/version/staleness/corrupt), `SquadPool`/`WaveDirector.test.ts` (serialize/restore), [tests/integration/sectorRoom/livingWorldDirectorPersistence.test.ts](../../tests/integration/sectorRoom/livingWorldDirectorPersistence.test.ts) (two-boot faithful restart — a squad roamed into the interior resumes there, vs a no-row fresh-seed control arm). Full story: [docs/architecture/living-world.md](living-world.md) + [docs/architecture/persistence-and-migrations.md](persistence-and-migrations.md).

### Server rules in full (moved from src/server/CLAUDE.md)

The zone `CLAUDE.md` keeps a condensed form of these rules; this is the full wording with its lock tests.

**Living world** ([living-world](../../docs/architecture/living-world.md), [wave-attacks](../../docs/features/wave-attacks.md), [living-galaxy](../../docs/architecture/living-galaxy.md)):
- The director owns bot lifecycle. A quiet despawn never emits `ENTITY_DESTROYED` (its respawn trigger). Hostility uses `markHostile` + `bot_aggro`; no proactive hostility branch or wire flag. Null-guard every director reference (`EQX_DISABLE_LIVING_WORLD`).
- Drones go hostile only through the `FactionLedger` (a wave against a ready base, or a member hitting a drone); a player with no base is not hunted. A ready base draws waves whether or not its owner is present; a wave is time-boxed. 🔴 Drones prefer structures via `pickTarget` `priorityBias` (server-only).
- 🔴 Entry-only ingress: a from-nowhere drone spawn happens only at a galaxy entry sector, at the edge, never on top of a player. Squads traverse hop by hop; with zero hop travel a hop is an atomic despawn/spawn.
- Wave members landing at their target are marked hostile inline; a wave hop lands at the clamped carry pose, a roam hop at the shared squad edge pose (`squadEdgePose`).
- 🔴 `warp_warning` comes only from the `IncomingRegistry` (the hop choke point `startSquadMemberTransit`, plus player transit); never add a second source.
- 🔴 Flock roles are assigned by the director; steering is per tick in the drone brain (`resolveEntityInto`); server-only, no wire bump. Flock and spool numbers are feel knobs: confirm on device. `livingWorldFormation.test.ts`.
- Director persistence and galaxy stats run on the control loop, never in `update()`. The drone director is the only `/galaxy/snapshot` provider and incoming-player sink.

## History

- 2026-12-02, bigger sectors Z3: AI haulers and roaming squads warp legs longer than twice their radar (`aiWarpLegs.ts`); trade and convoy leg budgets sized for a warp.
