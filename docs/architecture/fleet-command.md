# Fleet command (the RTS command layer): internals

The player-facing story is [docs/features/rts-command.md](../features/rts-command.md).
This page is how it is built: which pieces own what, and why each boundary is
where it is. The zone CLAUDE.md files carry the rules in short
(`src/server/CLAUDE.md` "Fleet command (RTS)", `src/client/CLAUDE.md`
"RTS command view", `src/core/CLAUDE.md` "AI pilots use a player's controls
only"); §7 keeps their full pre-diet text.

## 0. RTS Part B: the AI pilot brain flies owned hulls (in progress)

Part B replaces the wingman brain with the shared AI pilot brain, slice by
slice (plan `rts-one-ai-one-ship.md`, "Part B v2"). As of slice 2 an owned
hull is FLOWN by `HostileDroneBehaviour` (players side, [ai-pilots](ai-pilots.md)
"Player-owned ships"). Since slice 12 the old wingman brain
(`WingmanBehaviour`, its control-bit adapter and its 10 Hz re-plan loop) is
deleted: `FleetCommandSubsystem` is an owner-checked facade that keeps each
ship's orders as plain data (`fleet/fleetShipOrders.ts` `FleetShipOrders`:
mode, stance, order, guard post, retreat point, escort target, patrol
route) plus its squad, and the room hands every change to the AI pilot
brain. The fleet vocabulary (`FleetMode`, `FleetStance`, `FleetOrder`,
`FleetActivity`, `FLEET_ROUTE_MIN` / `MAX`) lives in
`shared-types/messages/fleetStatusMessages.ts`, beside the wire tables.

- **Attach / detach** (`WingmanPilots.attachWingman` / `detachWingman` in `src/server/rooms/features/wingmanPilots.ts`, under
  the same `EQX_DISABLE_WINGMEN` kill switch): the room registers the hull in
  `AiController` with `new HostileDroneBehaviour(pilotKindFor(kind,
  statAlloc), { side: 'players', ownerId, energyPool: <the ShipState> })`
  and the `{ hull: true }` registration flag, and unregisters it at every
  exit. `pilotKindFor` (`FleetCommandSubsystem.ts`) folds the ship's
  upgrades into the kind exactly as `applyShipInput` applies them (thrust,
  speed cap, turn) plus `effectiveShipEnergyMax`; it is the one scaling
  path.
- **Holds where it was parked:** attach sets the brain's move target and
  guard post at the hull's spot (`holdHullAt`); an idle brain with neither
  orbits the world origin (`modes/patrolMode.ts`).
- **Guard leash (slice 5):** Stop (`orderIssued`: guard where the hull is),
  Move (guard the destination) and `set_mode` Defend (the `modeSet` hook:
  the wingman store's resolved post, else the hull's spot) all go through
  `holdHullAt`, so the brain engages only inside its guard radius round the
  post and returns there when idle ([ai-pilots](ai-pilots.md) "Capital
  broadside and guard posts"). Lock:
  `tests/integration/sectorRoom/ownedShipsGuardLeash.test.ts`.
- **Hunt focus fire (owner 2026-11-29):** hunting owned ships gang up on one target at a time, then the next (claims are a bonus, not a penalty; [ai-dogfight](ai-dogfight.md) "Hunt focus fire").
- **Hunt and attitude (slice 6):** `modeSet` → `applyHullMode`: Hunt ⇒
  `setHunt(true)` (no leash; it searches the sector and engages what it
  finds, [ai-pilots](ai-pilots.md) "Player-owned ships"); Defend ⇒ guard
  the post; Patrol walks its route (slice 11, below); Escort and squads
  fly as a pack (slice 10, below). The new `stanceSet` hook (`setStance`, and `restoreShip` with
  `modeSet`) → `applyHullStance`: Aggressive ⇒ `setEngageOnSight(true)`,
  Defensive (the default) ⇒ off; hold fire (slice 7) ⇒ `setHoldFire(true)`:
  no target, no fire, no chase, the hull flies its job; every other stance
  sets it false, so leaving hold fire restores that stance's attitude.
  Retaliation marks keep landing (`ownedHullRetaliates`), so a switch to
  Defensive answers a recent attacker. Attach applies both,
  so a restored Hunt / Aggressive ship resumes. An Aggressive ship engages
  anything hostile to its owner (`AiController.hostileToPlayer`: a structure
  by `relationOf(owner, structure owner)`, anything else `npcHostileTo`). Enemy
  structures in range are on sight on EVERY stance but hold fire, Defensive
  included (`TargetPick.seesStructures`; the room lists them with
  `ownerFoeOnly` in `features/aiStructureTargets.ts`, drones skip those). Lock: `ownedShipsHunt.test.ts`, `wingmanFights.test.ts`
  "aggressive + hunt", `wingmanKillXp.test.ts`; hold fire: `wingmanFights.test.ts`
  "holdFire" (no target pick, never inside `spawnClearance` of the drone).
  The `rtsFleetScene` kill
  check stays skipped (first kill ~tick 1035 vs its 450-tick window; lock
  restarts on target switches are part of it). `wingmanFightsRobots` "five
  hunting" now kills all three cubes every run (32–49 s) and is live again:
  squadmate hits limit 5 = the AI pilots' own drone fighters' per-fight max in
  the same scene (owner decision 2026-11-15, "no worse than the AI pilots' own
  fighters"; 8 runs: AI fighters 1/2/2/0/5/2/2/2, mean 2.1; owned
  2/4/3/5/2/3/2/0, mean 2.6). Owned
  ships now keep out of AI-flown squadmates' fire lanes (pilot slot, aim on
  the board): 8 runs each, squadmate hits 0/8/3/4/2/5/2/6 (mean 3.8) before,
  6/2/3/5/2/4/1/0 (mean 2.9) after; 5 of 8 runs within the old limit of 3.
- **Self pose:** `swarmEntitySnapshot` falls back to `lingeringPoseCache`
  (`lingeringHullSnapshot`, same shared scratch), so `runEntity` ticks a hull.
- **Keys:** the AI input sink's ONE hull branch (`postInput(slot, bits,
  hullId)`, `hullId` set only for a hull registration) posts the keys as the
  hull's pilot `INPUT` (`postHullInput`), never `AI_INPUTS`: the flame flags
  show and a reclaim's INPUT replaces them (`aiInputHeld` is only cleared by
  `DESPAWN` / `AI_INTENT`, so `AI_INPUTS` on a hull would outlive a take-back).
  Posted only when the keys change; the worker holds the last INPUT.
- **Energy: one owner.** The brain regenerates the hull's pool and pays its
  boost every tick it is ticked; `tickShipEnergy` no longer regenerates parked
  hulls and a hull never joins `boostingPlayers`. Guns still pay from the same
  pool through `PlayerFireResolver.fireHull`.
- **Enemies:** `fillSwarmTargets` fills whenever an owned hull is attached
  (not only in a mixed-allegiance sector), so a hull sees on-sight foes
  (robots).
- **Fire:** `tickWingmanTargets` points a sub-cap hull's `wingmanLocks` at the
  brain's `getTargetId()` (under hold fire: only a live attack-order target).
  A capital's (turret-fire-control) groups instead run AUTO, as the owner's
  own would (`features/wingmanCapitalLocks.ts`, 2026-11-28): each idle group
  auto-picks by its heaviest gun's class (`mountPriority`), its own reach and
  arcs, hostile to the owner (`FireControlLocks.autoPickFor`, the pilot's one
  pick), preferring the brain's pick in that class (focus fire), and keeps it
  until the target dies or leaves its fire range; a brain re-pick never
  cancels a lock. Hold fire runs them MAN; attack and salvage orders still
  request their locks. Lock: `wingmanPilots.capitalLocks.test.ts`. The trigger is the brain's
  `intent.fire` (slice 3): for a `{ hull: true }` registration
  `AiController` hands it to the sink's ONE hull fire branch
  (`postHullFire(hullId, targetId)` → `hullTrigger`, never `handleAiFire` /
  `AiFireResolver`), and `tickWingmanFire` (same tick, after the AI tick)
  pulls `fireHull` on each locked group only while the trigger is held at the
  target the locks follow. So the hull fires only when its pilot would: aim
  tolerance (the hull cone for fixed guns), range and the charge wind-up room.
  A turret-fire-control hull (a capital) has no brain trigger (its brain never
  fires; the turrets do as each bears, as for an AI capital), so its trigger
  is its lock. Each barrel then passes the AI pilots' one `LineOfFireGate`
  (`hullLineBlocked`; [allegiances](allegiances.md) "Line of fire"): a
  player's ship, the owner's structures or a wreck piece on the line holds it,
  and the brain hears the blocker (`noteBlocked`). Charges: the player
  pipeline has no wind-up, so a hull never writes the one charge store
  (`WeaponMountTicker.charges`); `isCharging` reads false for it and nothing
  there needs re-keying in `shipKeyMoved`. Locks:
  `tests/integration/sectorRoom/ownedShipTrigger.test.ts`,
  `AiController.input.test.ts`, `LineOfFireGate.test.ts`.
- **Retaliation (slice 4):** `applyDamage` on an attached hull calls
  `ownedHullRetaliates` (BEFORE the hit, so a killing blow still turns its
  squad): `aiController.markHostile(hull, hostileActorOf(shooter))` for the
  hull and each AI-flown member of its squad with the same owner; the
  owner's own fire (their playerId or another of their hulls) is skipped.
  After the hit, `noteOwnedHullDamage` → `aiController.noteDamage` with the
  hull lost (shield-only hits note nothing; owned ships roll but always fight
  on). The fleet's `noteDamage` / `recentAttackerOf` ledger is gone.
  Lock: `ownedShipsRetaliate.test.ts`, `wingmanFights.test.ts` "defensive",
  `wingmanFightsRobots.test.ts` "shield hits alone".
- **Orders:** the facade's `orderIssued` hook forwards each ship's own order
  (after the group-move spread). Squads: slice 10, below.
- **Squads and Escort (slice 10):** squads fly as a loose pack, the AI
  pilots' own pack flying ([ai-pilots](ai-pilots.md) "Player-owned ships").
  The fleet keeps the roles (`refreshSquad`, event-driven: form, leader
  change, membership, squad mode) and hands each to the room through
  `modeSet`; `applyHullMode` reads them back. `squadFollowOf(id)` (a
  member: the squad leader, AI- or pilot-flown) ⇒ `setFlockFollow(leader,
  members)`, no guard post. The AI leader flies the squad mode: its hold
  point as the flock leader's course (`holdHullAt` `leads` ⇒
  `setFlockLeaderCourse`), a patrol on its legs (followers are never
  stepped). `escortTargetOf(id)` (the squad's Escort target for every
  member, the leader too, else the ship's own Escort) ⇒ a squad flies its
  formation shape on the escorted ship, which takes slot 0 and the members
  slots 1..n (`followEscorted`, the one `squadFollowSlot` generator; Keep
  shape and a lone escort stay a loose pack; locked by
  `squadFollowSlot.escort.test.ts`; a scene `fleet` step with `mode:
  'escort'` and `shape` builds one, trailer B1). An escort's slots are laid
  at `FLOCK_ESCORT_SPACING_FRAC` (0.5) of the group-Move spacing, its
  separation from wingmates scaled the same (`FlockSlotOffset.spacing`), and
  beside a leader near the follower's own cruise the sideways part of the
  slot correction is capped at `FLOCK_SLOT_ACROSS_TAN` (0.2) of the leader's
  speed within one separation of the slot, growing in proportion beyond
  (owner 2026-12-04: the trailer V was "too loose and jerky"; before, ~330 /
  ~700 u back and 36° off the course through a weave; after, ~350 u and
  12-15°; `escortVHoldsShape.test.ts`). The ship guards
  a zone that follows it (`setGuardPost(x, y, 0, escorted)`, the flagship
  escorts' anchored post). `resolveEntityInto` covers owned hulls and
  pilots' active ships (`entityPoseInto`). (Un)registering a hull clears
  posts anchored to it (`noteEntityGone`), so `attachWingman` /
  `detachWingman` re-apply its escorts (`reapplyEscortsOf`). An order on a
  member wins; when it ends the member rejoins the pack. Retaliation (owner
  2026-11-15): the guarded ship counts as a member of the squad escorting
  it, inside `ownedHullRetaliates`: a hit on it (an AI-flown hull, or the
  ship a pilot flies, by playerId) turns its escorts and its own squad; a
  hit on an escort turns the guarded ship when an AI pilot flies it.
  Members hold formation slots on the leader ("Formation slots for
  followers (F2b)", below); the old `formation.ts` is gone and an old
  save's squad `shape` is stripped on hydrate. Locks: `ownedShipsSquadPack.test.ts`,
  `pilotLedSquad.test.ts`, `FleetCommandSubsystem.squads.test.ts`,
  `FleetCommandSubsystem.persist.test.ts`, `HostileDroneBehaviour.flock.test.ts`.
  Follow-up: a squad leader on a long Move flies full cruise / boost (not
  the flock leader's pace), so the pack strings out until it arrives.
- **Move and Retreat (slice 9):** `move` → `setTravel(x, y)`: the ship flies
  there and does not stop to fight; it still picks a target (locks and
  trigger follow it) and fires only at one already in its sights, never
  turning toward it ([ai-pilots](ai-pilots.md) "Player-owned ships"). The
  Retreat mode is the same travel to its point (else the post), then the
  mode becomes Defend there (the old wingman rule). Decision: a retreating
  ship also shoots what is in front of it; it never turns to fight, so the
  retreat is not slowed. `stop` → `stopAt`: brake along the course and guard
  the halt spot. An attack never touches the Course: a moving ship keeps
  moving (ship intent S1).
  `applyHullMode` leaves a travelling Move alone (the mode applies when it
  completes) and re-issues it on attach.
  - **Completion** (`completeHullTravel`, in `tickWingmanTargets` next to the
    slice 8 attack half): a Move whose travel ended (arrived: inside
    `shipTuning.wingmanArrive` and below 3 % of max speed) is cleared; the
    store's post becomes the point and `applyHullMode` resumes the mode from
    there (Defend guards it, Hunt searches from it, Retreat carries on). A
    Stop completes at once into Defend at the halt spot (a squad member just
    clears it). A Retreat that arrived becomes Defend. Each sends the owner's
    status soon.
  - **Boost:** a leg longer than 3 guard radii (`guardRadiusMin`) asks for
    the top speed with boost allowed; the virtual pilot's own boost gate
    (nose on course, speed gap, the pool pays) presses it. Shorter legs fly
    the full cruise. No reserve is kept (as the old wingman).
  - **Group Move shapes (formations F2):** `spreadMoveSlots`
    (`fleet/fleetSpreadMove.ts`) is the ONE slot generator for a group Move;
    the shape is `wedge`, `lineAbreast`, `column` or `keepShape`
    (`FLEET_FORMATION_SHAPES`, shared with the client, #15), and
    `DEFAULT_GROUP_MOVE_SHAPE` (= the shared `DEFAULT_FLEET_FORMATION_SHAPE`,
    `wedge`) is what a group Move uses when the order names none (the
    picker, F4, below). Slots live in the TRAVEL frame: forward = from the
    group's centre to the goal (+x if the group already sits on it), left =
    forward turned 90°. The goal is the LEAD slot:
    - `wedge`: tip on the goal; slot k (k ≥ 1) is rank ⌈k/2⌉ on the left arm
      (odd k) or the right arm (even k), `rank × spacing / √2` back and the
      same out to the side (45° arms: one spacing per step, the rank-1 pair
      √2 spacings apart).
    - `lineAbreast`: centre on the goal, then alternately left / right at
      `rank × spacing` across travel (an even count has one more on the left).
    - `column`: head on the goal, slot k `k × spacing` behind it.
    - `keepShape`: the group's current layout translated so its largest hull
      (by `spacing`) lands on the goal: the fleet warp's arrival rule, reused
      by calling `fleetArrivalPoses` (its sector-bound clamp included).

    **Mixed sizes (live film 2026-11-28):** each slot is sized by the ship
    on it, never by the largest mover for everyone. Two neighbouring slots
    are the MEAN of their two ships' `flockSeparation` apart (#18),
    summed outward along the line, wedge arm or column, so a fighter beside
    a battleship sits just clear of its hull (≈ 1.1 R + half a fighter
    spacing), and fighters beside fighters a fighter spacing apart. The
    slot sizes are the movers' sizes sorted largest first (the largest takes
    the lead slot), and each mover may only take a slot of its own size, so
    a fighter never lands in a battleship-sized gap; the uncross pass only
    swaps two ships of the same size. One spacing for all (the old rule) set
    a battleship + 6 fighters out a battleship spacing per rank: ±7 km.
    Wedge, line and
    column are assigned as before (outermost ship first, each the free slot
    nearest its place in the group, measured from the formation's centre),
    then an uncross pass swaps any pair whose swapped slots are shorter in
    total until none is: a pair whose straight paths cross is always shorter
    swapped, so no two paths cross. `keepShape` keeps every offset, so its
    paths are parallel. All scratch is reused (`FleetSpreadScratch`, #14).
    The per-slot layout is `formationSlotOffset(k, sizes, shape)` (a single number = the old equal spacing), shared
    with squad followers (below). Lock:
    `fleetSpreadMove.test.ts` (every shape, n = 1..10, two travel
    directions), `FleetCommandSubsystem.test.ts` (a group Move flies a wedge).

    **Mixed groups: escorts screen the capitals (owner decision 3).** A
    Move of capitals AND sub-caps (`isCapitalKindId`; each `FleetEntry`
    carries its `kindId`, the spread scratch `s.kind`) lays only the
    CAPITALS in the picked shape, among themselves (sizes as above); the
    sub-caps take stations on one escort ring round the capitals' centre
    (one capital: the lead itself), spread evenly from dead ahead
    (`2πj/m` in the travel frame). The ring radius is the largest, over
    the capitals, of (that capital's distance from the centre +
    `escortRing(capital, escort)`, the flagship escorts' own hull-radius
    rule), so every station clears every capital's hull, whatever the shape.
    One function gives every slot, goal and follow alike:
    `groupSlotOffset(k, n, sizes, kinds, shape)` (unmixed: exactly
    `formationSlotOffset`), so the goal slots, the squad's follow slots
    (`squadFollowSlot`, through the same `setFlockFollow` slot seam) and
    the leader-wait agree. The wait (`formUpGap`) counts an escort's
    distance off the RING only (radial), within its own spacing: it slides
    round the ring on the way, so the capitals' shape plus a ring near
    enough is formed. A mover only takes a slot of its own size AND kind,
    and the uncross pass only swaps same-kind pairs. `keepShape`, mixed:
    the capitals keep their layout (`fleetArrivalPoses` over the capitals
    only), the sub-caps take ring stations round the capitals' arrival
    centre (outermost first, each the nearest free station), then the
    uncross pass over the sub-caps only; still no temporary squad. Only
    sub-caps, or only capitals: unchanged. A player-made squad with a
    capital lead and sub-cap members rings the same way. Lock:
    `FleetCommandSubsystem.formUpEscorts.test.ts` (battleship + heavy
    cruiser + 6 fighters, Line abreast: slots, goal slots, form-up, both
    unmixed cases), `squadFollowSlot.test.ts`,
    `ownedShipsBattleMixedFormation.test.ts` (integration: the fighters
    end ringed round the battleship, fore and aft of it).
  - **Formation slots for followers (F2b):** a squad member no longer herds
    into the cohesion blob round its leader: it holds its own slot of the
    default shape beside the MOVING leader. `followSquadLeader`
    (`fleet/squadFollowSlot.ts`, called from `applyHullMode`) gives each
    member `squadFollowSlot(...)`: the leader is slot 0, the other members
    take slots 1, 2, ... in squad order, each sized by its own ship (the
    mixed-size rule above, `fillSquadSlotSizes` from `shipTuning`), laid out by `formationSlotOffset` (the same generator
    as a group Move), as `{ along, across }` in the leader's travel frame.
    It rides the existing contract: `setFlockFollow(leader, members, slot?)`
    (absent = the old pack, byte-identical; Escort and the living-world
    squads still pass none). In the brain, the flock mode (`modes/flockMode.ts`)
    swaps cohesion + alignment for the slot when it has one: slot point =
    leader pose + offset turned into the leader's travel frame (heading =
    leader velocity, its facing while slower than
    `FLOCK_SLOT_HEADING_MIN_FRAC` of the follower's cruise;
    `flocking.ts` `formationSlotPoint`); wanted velocity = the leader's
    velocity (feed-forward) + an arrive-to-slot correction (≤ the flock pace,
    `brakingSpeed` to the slot) + the unchanged separation push, capped at
    top speed, no boost. Single file round rock still wins. The panel's
    "with its pack" gap is measured to the slot. `keepShape` has no fixed
    layout, so its followers keep the pack. Lock:
    `HostileDroneBehaviour.flockSlots.test.ts` (holds a slot through a 90°
    turn at the leader's speed; the slotless pack does not),
    `squadFollowSlot.test.ts`. Form up before the go: F3, below.
  - **Formation picker (formations F4):** the Move `fleet_order` carries an
    optional `shape` (`FleetFormationShapeSchema`, a `z.enum` over the
    shared list; refused on any other order kind; absent = Wedge, so an old
    client still parses). `fleetMessages.ts` builds the order with
    `moveOrderOf` and `applyOrder` hands the shape to `spreadMove` →
    `spreadMoveSlots`. Client: the pick is one discrete store field,
    `formationShape` (`state/formationUi.ts`, default Wedge, not saved);
    `sendMoveOrder` sends it with every Move of two or more ships (one ship
    flies to the point, no shape). The UI is the fleet builder's
    `formation` fly-out (`fleetStripItems.tsx`, two or more ships; icons
    `formationWedge` / `formationLine` / `formationColumn` /
    `formationKeep`). On touch it is a leftover behind the orders' More
    (`withFormationOpener`, `fleetDoHexes.tsx`): its hex shows the current
    shape and opens the `formation` sub-set IN the honeycomb (the four shapes
    plus Back, current lit, the Stance sub-set's pattern); a pick holds it and
    returns to the orders. On desktop the left strip draws the same fly-out.
    The picked shape rides the F3 TEMPORARY squad too: `formTemp` stores it
    on the squad (`FleetSquad.shape`), the followers' slots come from it
    (`followSquadLeader` → `squadFollowSlot`, `wingmanPilots.ts`) and so
    does the leader-wait's gap (`formUpGap`). `keepShape` makes no
    temporary squad (no fixed slots): each ship flies its own slot Move.
    A STANDING squad (F2b) has its own shape: `form_squad` carries the
    picker's `formationShape` (`sendFormSquad`) into `sq.shape`, and a Move
    with a shape to the WHOLE squad re-shapes it (dirty, roles re-apply). Its
    followers are kept in slot order so no two cross to reach their slots:
    on forming and on every whole-squad Move, `uncrossSquadOrder`
    (`fleetFormUp.ts`) runs the same `spreadMoveSlots` + `layOutTempSquad`
    as a temporary squad, with the leader forced (the first id stays the
    leader) and the frame the leader's facing (forming) or the Move goal;
    `keepShape`, or a member the owner is flying, keeps the order. The shape
    is saved with the squad (`FleetSavedSquad.shape`; absent or an unknown
    old value loads as the default). Lock:
    `FleetCommandSubsystem.squadShape.test.ts`; also:
    `FleetCommandSubsystem.shape.test.ts` (schema = shared list, every shape
    reaches `spreadMoveSlots`, absent = Wedge, a bad shape is dropped as
    malformed), `shipActionsClient.fleet.test.ts` (every shape passes the
    server schema), `fleetFormationHex.test.tsx`, `gameRafLoop.orders.test.ts`,
    `FleetCommandSubsystem.formUpShape.test.ts` (a Line abreast Move's followers
    hold line-abreast slots beside the leader).
  - **Group Move pace (formations F1):** one Move to ships of different
    speeds flies the group at its slowest ship's NO-BOOST top speed
    (`makePilotHandling(...).cruiseSpeed`, upgrades in): each ship's speed
    fraction is multiplied by pace / its own `maxSpeed`, so every cap meets
    at the pace (`fleetMovePace.ts`). The factor stays on the fleet entry, so
    the speed telegraph (`setMoveSpeed`) keeps the ratio; a single-ship Move
    or a group of one kind resets it to 1. Paced on thrust alone because a
    sub-cap's boosted top speed is about twice its thrust-only speed: a
    slowest ship left at fraction 1 would boost away from the rest. Every
    paced fraction is below 1, so no paced ship boosts on that Move.
  - **Form up, then go (formations F3):** a Move on 2+ LOOSE ships (none in
    a squad, at most `FLEET_SQUAD_MAX`) makes a TEMPORARY squad on the squad
    path, not a second grouping structure: a `SquadState` with
    `temporary: true` and a `formUp` record, pooled in
    `FleetCommandSubsystem.tempPool` (ids `tmp-<n>`), built by `formTemp`
    after the slots (`spreadMoveSlots`) and pace (F1) are set
    (`fleet/fleetFormUp.ts` `layOutTempSquad`), unless a follower could
    not turn into the formation on the way: its own trip to its slot is
    under `FORM_UP_TURN_LEG_MUL` (2) of its turning radii (`formUpFits`,
    `FleetPaced.turnRadius`; six destroyers on a 10 km Move have a 9 km
    turning radius), and then each flies straight to its slot as a plain
    group Move. The largest hull (`flockSeparation`; ties to the mover the
    spread gave the lead slot, else the first, so a line's end ship never
    leads its line) leads: it takes the lead
    slot (the goal) and the Move. The others drop their order and follow
    in their F2b slots, in the order of the slots the generator gave them,
    so each still holds its own slot Move (`moveOrder`, paced) for the
    arrival. Each tick `refreshSquads` → `stepTemp` measures the worst
    follower-to-slot gap (a follower AHEAD of its slot along the travel
    frame counts only its sideways error: the slot comes to it) beside the leader's live pose (`formUpGap`, the
    same `formationSlotOffset` + `formationSlotPoint` the follower flies)
    and runs the leader-wait (`core/ai/formUpWait.ts`): the leader holds
    (the hook gets its Move at speed 0, the stored order unchanged) until
    every follower is within `FORM_UP_SLOT_TOL_MUL` of ITS OWN spacings of
    its slot (`formUpGap` writes the worst gap in each follower's spacing,
    `gapSpacings`: a fighter is on its slot within a fighter spacing, not a
    battleship's), holds again past `FORM_UP_REGROUP_MUL` of them, and stops waiting for
    good after `FORM_UP_TIMEOUT_MUL` × the farthest follower's time at the
    pace (the game clock, the `now` option). It dissolves (`dissolveTemp`)
    when the leader's order is no longer its Move (arrived:
    `completeHullTravel`; or replaced), when any member gets a new order or
    mode (`applyOrder` / `setMode` / `formSquad`), or when a member leaves
    (detach, even `keepSquad`). Then every follower flies its own Move to
    its slot round the goal (the `spreadMoveSlots` layout) and arrival
    completion guards it there; every mode resumes as before. Never saved
    (`exportShip` / `exportSquads` skip it), never disbanded by the owner,
    and the status line shows no squad (`squadId` null) and the follower's
    slot Move as its order. `setMoveSpeed` re-paces the leader and the
    followers' slot Moves. A player-made squad is never touched: a Move
    that includes any squad member keeps the plain group Move (F2), and a
    player squad has no leader-wait. Single-ship Moves are unchanged.
    **Slot frame: the travel heading, fixed:** the leader's nose is not the
    way the group goes. `formTemp` stores the travel heading (leader → goal,
    `travelHeading`) on the squad (`FleetSquad.heading`); it rides
    `FlockSlotOffset.heading` to the followers (`followSquadLeader`) and
    `formUpGap` uses it as the slot frame for the whole Move (never the
    leader's velocity: a battleship creeping round its turn at ~28 u/s sat
    on the `FLOCK_SLOT_HEADING_MIN_FRAC` swap speed, so the slots swung ~45°
    to and fro and the hold flickered). Without a heading (a player squad)
    the velocity, or the facing while near-stopped, is the frame as before.
    **No hold while the leader turns:** `stepTempFormUp` passes `turning`
    to `stepFormUp` while the leader's facing is more than
    `FORM_UP_TURN_COS` (20°) off the heading: it does not hold and the
    budget is not spent, so a 1.2°/s battleship sets off at once, creeping
    round its turn; it holds only once round if the followers are still
    off their slots. **Round the leader's hull:** each slot carries
    `leaderClear` (the two radii + `FLOCK_LEADER_CLEAR_SEP_FRAC` of the
    follower's own separation, `squadFollowSlot`); a follower whose straight
    line to its slot passes inside that circle flies round it
    (`leaderDetour`, `core/ai/flocking.ts`, from `flockMode`). Before, only
    the follower's own 300 u separation pushed it off the leader's centre,
    so fighters bound for the battleship's far side flew into its hull and
    stuck there while the leader held for them.
    **Goal slots in the leader frame:** `spreadMoveSlots` lays the goal
    slots across the group centre → goal line (`FleetSpreadScratch.fwd`),
    but the squad flies them across the leader → goal line. With a slow
    capital far behind its fighters the two differ by tens of degrees, so
    after the dissolve each fighter had a long cross-over to a turned
    line. `formTemp` turns the goal slots about the goal into the leader
    frame (`turnSlotsToHeading`, `fleetFormUp.ts`) before the followers'
    slot Moves are written. Lock:
    `ownedShipsBattleMixedFormation.test.ts` (integration).
    **Followers form up at their own cruise:** a follower whose slot is far
    flies at `FLOCK_SLOT_CLOSE_CRUISE_FRAC` × its own no-boost cruise
    (`modes/flockMode.ts`), not the pack's calm 45 %, whatever the held
    leader's speed; the arrive ramp brakes it onto the slot. The group Move
    pace never clamps a follower: it reaches a ship only through
    `setTravel`, and following ends the travel.
    Lock: `formUpWait.test.ts`, `FleetCommandSubsystem.formUp.test.ts`,
    `FleetCommandSubsystem.formUpMixed.test.ts` (battleship + 6 fighters,
    Line abreast: the escort ring, travel-heading frame, own-spacing
    tolerance off the ring), `HostileDroneBehaviour.flockFormUp.test.ts`.
  - **Holding the point:** inside `wingmanArrive` of its post a holding ship
    only brakes (no taps onto the exact point: with the nose kept, a sideways
    offset of a few units was never closed and the ship tapped forward and
    back every second).
  - **Panel activity:** `FleetCommandHooks.activityOf` → the brain's
    `getActivity()`: travelling ⇒ moving (Retreat ⇒ retreating), a target ⇒
    attacking / chasing (beyond fire range), Hunt with nothing found ⇒
    searching (a new, appended activity), a post ⇒ guarding (moving while
    outside its radius), a course ⇒ moving, a warp-out run ⇒ retreating,
    else idle. It reports the job the brain flies (ai-pilots.md
    "pilotJob() precedence"). A Move
    or patrol leg that waits short of its goal (no way round rock fits,
    or stuck) ⇒ blocked, "Can't get closer" (appended; navigation slice 9). Hold fire
    picks no target, so it reports its job; the stance control shows Hold
    fire. The status `targetId` still comes from the wingman store (the
    order's target).
  - Lock: `ownedShipsMoveOrder.test.ts`, `wingmanStopSettles.test.ts`,
    `wingmanMovesParkedHull.test.ts`, `fleetCommandMessages.test.ts`,
    `wingmanBoost.test.ts`, `wingmanFlameIds.test.ts`,
    `fleetStatusAfterCommand.test.ts`, `HostileDroneBehaviour.travel.test.ts`.
- **Patrol (slice 11):** the route is the ship's fleet orders' (ONE route
  list, the one `set_mode` stores and the status streams). `applyHullMode`
  and the ~10 Hz `tickWingmanTargets` call `stepHullPatrol`: `stepFleetPatrol`
  steps the route with `core/ai/stepRoute.ts` `stepRoute` (the SAME stepper
  `PatrolSubsystem` flies the garrison patrols with), passing a waypoint
  inside the orders' `passRadius` (`patrolPassRadiusFor`: 2 × `wingmanArrive`, so always
  before the travel's own arrival) and looping last → first; a (re)set mode,
  a finished order or a left formation starts from the waypoint nearest the
  hull. Each new waypoint, or a brain no longer on its leg, gets
  `setPatrolLeg(from, to)` (from the last waypoint; from the hull on the
  first leg). Decision (attitude on a patrol): the leash is the guard
  radius (`guardRadiusMin`) round the nearest point of the LEG, which is the
  ship's own position while it is on the route. Aggressive engages what it
  sees there and turns to fight it; Defensive answers an attacker out to the
  radius plus its weapon reach; a fight that drags it a guard radius off
  the route is let go and the leg flies on; hold fire just flies. (A leash
  round the ship itself would chase forever: the centre moves with it.) A
  broadside capital keeps its route and lets its turrets fight. Panel
  activity `patrolling` (already on the wire), attacking / chasing while it
  fights. Locks: `ownedShipsPatrol.test.ts` (3 points visited in order,
  looping), `HostileDroneBehaviour.patrol.test.ts`, `stepRoute.test.ts`,
  e2e `fleet-command.spec.ts` "the server reports the ships patrolling".
- **Attack = the Target slot (slice 8, ship intent S1):** a ship holds a
  Course (`order`: move / stop / salvage) and a Target (`target`) side by
  side. `applyOrder` reroutes an `attack` to `FleetCommandSubsystem.setTarget`,
  which sets only `target` on every accepted ship (whole-squad members too,
  no squad dissolve) and leaves the Course alone. `stop` drops the Course
  only; the new `clear` kind (`fleet_order { kind: 'clear' }`, the strip /
  hex Clear button shown while a selected ship has a Target) drops the Target
  only. `syncHullTarget` hands `target` to the brain (`setOrderedTarget`, a
  swarm ship by its record id) on the order and again from
  `tickWingmanTargets` (~10 Hz), so a replaced target or a
  re-keyed target (`shipKeyMoved`) follows with no extra hook. The target
  gets PRIORITY inside the brain's usual pick, not an override
  ([ai-pilots](ai-pilots.md) "Player-owned ships"). The guard post is left
  as it was, so when the order ends the ship goes back to its post / mode.
  - **Completion:** in `tickWingmanTargets` a Target that no longer
    resolves (`entityPoseInto`: dead, despawned, left) is set to null and the
    owner's status is sent soon; the Course runs on untouched. The status
    wire's `targetId` is the Target, its order kind the Course.
  - **After the Target:** the stance picks what next (the brain's usual pick:
    Aggressive / Hunt take a hostile on sight, Defensive answers attackers or
    goes back to its post, Hold fire picks nothing). The Target is not saved
    across a restart, like the Course (an entity id does not survive one).
  - **Guns hold their bearing:** a fleet hull's gun with no target keeps its
    angle instead of slewing home (`tickWingmanFire` passes `holdBearing` to
    `WeaponMountTicker.tickHull`, the one aim path, #12). The client only reads
    the snapshot `mountAngles` for these hulls; a piloted hull (server
    `tickPlayer`, client `fcTickMountAngles`) still slews home. Lock:
    `tests/unit/fleetGunsHoldBearing.test.ts`.
  - **Hand-over gap:** while the ordered target's pilot is in the
    take-controls handshake it is not in the brain's candidates for a few
    ticks; the hull's locks stay on the ordered target (it still resolves)
    instead of restarting the lock.
  - **Stance vs order:** an order never changes the stance. An attack order
    is a direct command and is obeyed under hold fire: the ship chases,
    locks and fires on the ordered target ONLY. Hold fire still stops it
    choosing targets of its own (no on-sight, no retaliation, no chase of
    anyone else); when the order ends (target gone or order lifted) it holds
    fire again, flying its job. (Fix 2026-11-15: before, hold fire ignored
    the order until lifted, which was illogical.)
  - **Several ships, one target:** every ordered ship takes it, inside the
    spread-targets rule: with three on it the third still takes it; a fourth
    spreads to a free enemy at a comparable range.
  - Lock: `ownedShipsAttackOrder.test.ts`, `handOverKeepsFleetState.test.ts`,
    `lockAiFlownHull.test.ts`, `lockFollowsShipKey.test.ts`,
    `HostileDroneBehaviour.orderedTarget.test.ts`.
- **Cost:** a hull brain decides every tick (60 Hz) like any AI pilot; the
  wingman re-planned at 10 Hz. The `rts-fleet` scene's
  `wingmanReplansPerTick` now counts hull brain decisions.
- **The old brain deleted (slice 12):** `WingmanBehaviour.ts`,
  `wingman/intentToControlBits.ts`, `wingman/types.ts`, `reverseAccelFor`,
  `wingmanConfigFor`, morale `reportDamage`, `FleetCommandSubsystem.tick`
  (the 10 Hz re-plan and its boost gate) and the `postInput` / `canBoost` /
  `resolvePoseInto` / `nearestHostile` hooks. The room calls only
  `fleet.refreshSquads()` per tick. Order completion edits the record
  through the `fleetShipOrders` helpers (`clearFleetOrder`, `defendAt`,
  `stepFleetPatrol`); read access is `fleet.ordersOf(id)` / `ordersAt(i)`.
  The status line's activity is the AI pilot brain's (`activityOf`, else
  `idle`); its target is the attack order's. The owner's status is sent
  `FLEET_STATUS_SOON_TICKS` (7) after a command.
- Lock: `tests/integration/sectorRoom/ownedShipsAiPilot.test.ts`.

## 1. A parked ship is a lingering hull with an AI pilot

There is no new entity type. A ship you are not flying is the existing
**LINGERING** hull (the third liveness class of root invariant #17, beside
ACTIVE and DEAD): the body that Spectate / Command, a pilot swap, a fresh-ship
join, a snapshot restore or a cross-sector hand-off leaves in `lingeringSlots`.
Lingering hulls already collide, take damage, persist and render for everyone;
the RTS layer only gives each one a pilot.

That pilot is the shared AI pilot brain (`HostileDroneBehaviour`, players
side, §0). What the owner tells the ship is its fleet ORDERS
(`fleet/fleetShipOrders.ts`), plain data the room hands to that brain:

- **Mode** (`defend`, `patrol`, `escort`, `hunt`, `retreat`): what it does with
  no order.
- **Target** (`attack` sets it, `clear` drops it): who to fight, beside the
  Course; see Attack above.
- **Order / Course** (`move`, `stop`, salvage): a one-off on top of the mode; when it
  completes the mode resumes from where the ship is now. `stop` brakes to a
  halt and guards the spot; a `move`
  of several ships to one point gives each its own slot of a formation shape
  (default a wedge), `flockSeparation` apart (`FleetCommandSubsystem.spreadMove`,
  "Group Move shapes" in section 0), so they never pile onto one point and
  shove (RTS stop drift, 2026-11-14).
- **Salvage order** (`salvage { targetId }`): only a live wreck piece (kind 4) or scrap (kind 3, never a loot pod) by its `swarm-<n>` id; ships with a mining tool (`hasMiningTool`) take it, the rest of the command escort the first of them; no miner ⇒ nothing (`features/fleetSalvageOrder.ts`). Salvage groups lock and fire on the piece, guns never (`features/wingmanSalvage.ts`; Hold fire stops only the guns); the hull travels into reach, holds, retargets along the piece's split lineage and finishes when the wreck is gone, the hold is full or nothing left is workable (`features/wingmanSalvageOrder.ts`), sending fleet status on retarget and finish. What it cuts reaches the hold through `LootCollectors.forEachSalvager` / `LootSubsystem.collectTick`; no auto-unload. The panel reads the hull as "Salvaging" (`orderKind === 'salvage'` in `fleet/fleetView.ts` `describeActivity`; a retreat still says why).
- **Stance** (`aggressive`, `defensive`, `holdFire`): the brain's attitude
  (`applyHullStance`).
- **Squad role**: fly as a loose pack on the leader (§0 slice 10).

### The owner rule: player controls only

The AI pilot brain outputs **player keys** (`virtualPilot`), never an impulse,
so an AI-flown fighter has exactly the speed, turn rate and energy of the same
fighter flown by hand (upgrades included, `pilotKindFor`): it flies through
`applyShipInput`, the seam every pilot uses, and pays boost and weapons from
the hull's own pool.

## 2. FleetCommandSubsystem (server)

`src/server/fleet/FleetCommandSubsystem.ts` keeps the orders of every AI-flown
owned ship, keyed by `shipInstanceId`, over injected hooks (`ownerOf`,
`readPose`, `pilotShipOf`, and the room's `orderIssued` / `modeSet` /
`stanceSet` / `activityOf`). It never touches the room directly, which keeps
it unit-testable with hand-rolled hooks.

- **Attach / detach at every lingering entry and exit.** `SectorRoom` calls
  `attachWingman(id)` next to every `lingeringSlots.set` and `detachWingman(id)`
  next to every `.delete`. Detach posts neutral controls so a queued AI pilot
  input can't become the reclaimed hull's held input.
- **Owner-checked per id.** Every command names ship ids; each is checked
  through `ownerOf`, and foreign or unknown ids drop silently. A selection that
  includes the caller's own ACTIVE ship (named by playerId) drops that id: the
  pilot flies it.
- **Squads** are 2–24 ships. A command that covers every AI-flown member is
  squad-wide (an order goes to the leader, a mode becomes the squad's mode); a
  subset command peels those ships off. If the owner flies a member, that ship
  leads (pilot-led squad) and the others form up on it.

### Fire goes through PlayerFireResolver

A parked hull is a player's ship, so it has a pilot's powers and no more. It
does not use `AiFireResolver`. A separate `LockSubsystem` instance
(`wingmanLocks`, keyed by shipInstanceId, groups in MAN) gives it locks;
`WeaponMountTicker.tickHull` aims its mounts with the pilot's rule;
`PlayerFireResolver.fireHull` fires with the full lock-to-fire gate (#19),
mount bearing, cooldown, energy and damage upgrades. The target (~10 Hz,
`tickWingmanTargets`) is the AI pilot brain's own (`getTargetId()`, none under
hold fire; §0; the old stance picker `wingmanFireTarget.ts` is gone). A hit from
a hull counts as its owner's hostile act (standing, faction escalation, NPC
base reactions), so commanding a fleet is never a way to dodge consequences.

## 3. Messages

Client → server (strict zod schemas, `malformed.record` on failure,
rate-limited per session per tick by `fleetMsgAllowed`):

| Message | Use |
|---|---|
| `command` | Leave the ship you fly (alias of `spectate`: it parks and gets a wingman). |
| `pilot_ship { shipId }` | Take a parked ship's controls (same-sector instant swap). |
| `fleet_order { shipIds, kind, x?, y?, targetId?, speed? }` | `move` / `stop` / `attack` / `clear` / `speed`. `attack` sets the Target, `clear` drops it, `stop` drops the Course (each leaves the other slot). `speed` (`FleetSpeedSchema`, finite 0..1) is a fraction of each ship's own top speed; on a `move` it paces that order (absent = full, what old clients send); kind `speed` (speed required) re-paces the ships' RUNNING moves and keeps their points (`FleetCommandSubsystem.setMoveSpeed`). 0 brakes and holds in place with the point kept; a later speed sends the ship on. The AI pilot brain caps cruise at `speed × handling.maxSpeed` (per hull, `TravelMode.go`) and boosts only at full. The client maps the telegraph step through the shared `HELM_SPEED_FRACTION`; parity: `shipActionsClient.fleet.test.ts`. |
| `set_mode { shipIds, mode, x?, y?, route?, escortId? }` | Mode, with the picked route / escort / retreat point. |
| `set_stance`, `form_squad`, `disband_squad` | As named. |

A join can carry `startMode: 'command' | 'fly'` (galaxy rooms only; absent is
`fly`). `command` parks the hull at the arrival flip and sends
`control_mode { mode: 'command' }`, so the client lands in Command view through
the normal ship handshake.

### Why `fleet_status` is a message, not a snapshot field (invariant #16)

Root invariant #16 says client-visible state must be reconstructible from the
snapshot and join payload, and that a discrete event must never be the only
carrier. `fleet_status` looks like it breaks that, and it does not:

- The snapshot goes to **everyone** in interest. A wingman's mode, orders,
  patrol route, squad and morale are **private** to its owner; putting them on
  the snapshot would leak another player's plans.
- So `FleetStatusStream` (`src/server/fleet/FleetStatusStream.ts`) sends each
  session **only its own ships**, as compact tuples, every other fire of the
  selection-stats timer (~2.5 Hz), off the physics tick.
- Every send is the **whole** owned list and the client **replaces** its copy.
  It is a state stream, not an event: a dropped message is healed by the next
  one, and a late joiner converges within one period. Only a repeat empty send
  is skipped.

Everyone still sees the ships themselves (pose, hull, thrust, boost and mount
angles) on the normal snapshot and binary channels; only the orders are private.

## 4. Client

### Command view and the pointer router

Command view is `pilotMode === 'spectator'` (the stored field keeps its name;
the player-facing `ControlMode` is the selector `selectControlMode`, never
stored twice). While it is on, both pointer paths (main-thread
`PixiRenderer` and the worker) go through the pure `CommandPointerRouter`
(`render/input/commandPointerRouter.ts`):

- left tap → select (own ship) or inspect; left drag → selection box;
- right click → order (attack an attackable entity under the cursor, else move);
- middle button, wheel and hover → camera;
- touch: moving before `HOLD_THRESHOLD_MS` (500 ms) pans; holding still past it
  arms a box (FleetOverlay draws the growing ring); a tap follows the same tap
  rule as the mouse (below; `render/input/tapAction.ts`), never an order.

**The tap rule** (Command, Fly and Build; every pointer). A tap on one of my
ships selects it. A tap on a ship or structure that is NOT mine keeps my
selected ships selected and FOCUSES it (the left strip shows it). A tap on free
space deselects, like an RTS (shift keeps the ships). A tap is never a move or
attack order: orders are the mouse right-click, the strip's Lock (below) and
the strip's Move.

The three modes share ONE pick (tap rule T4): Command and Build (not placing)
go through the command router's `tapSelect` → `commandTap` →
`handleGameplayTap`; Fly goes through the camera's tap (its one tap threshold)
→ `handleGameplayTap`, on both pointer paths, with the same slop (a finger
gets `fingerSlopWorld`, a mouse `TAP_SLOP`). On a phone in Fly the two
FloatingStick zones cover most of the screen: a quick no-drag touch there
(`isTap`) is handed to the world canvas (`forwardTapToWorld`) and reaches the
same tap; a drag drives the stick. With no ships selected (Fly), the strip
shows the focus with the personal Lock (`fc-target`, the active weapon
group). While a structure is being placed, a tap only moves the ghost and
never focuses. Locks: `rendererInputController.stickTap.test.tsx`,
`rendererInputController.tapFocus.test.ts`,
`rendererInputController.buildSelect.test.ts`, `LeftStripHost.test.tsx`
("in Fly"), `FloatingStick.test.tsx`.

**Move on the strip** (tap rule T3). With my ships selected in Command, the
left strip's fleet section has a Move icon (`left-strip-move`, "Move: tap a
point"). It arms a one-point map pick on the fleet-pick path
(`setFleetPick('move')`; `move` is in `FleetPickKind`, `FleetPickKindWire`
and the Zustand `fleetPick` kind). The next map tap (any pointer; a mouse
right-click too) is `decidePickTap` → `moveHere`: the renderer drops its pick
and calls `publishOrder(x, y, null)`, the right-click move path (`orderSeq` →
`gameRafLoop` → `sendFleetOrder` at the Command speed), never a pick result or
`set_mode`. Whatever is under the tap, it is a move. `gameRafLoop` ends the
Zustand pick when that move order arrives. The old Move / Attack tap-order
toggle (`fleetOrderMode`) is gone, with its store field and worker message.
Locks: `rendererInputController.movePick.test.ts`, `fleetPick.test.ts`,
`fleetPickView.test.ts`, `fleetStripItems.test.tsx`, `gameRafLoop.orders.test.ts`.

**Lock with ships selected** (tap rule T2). With my ships selected and an
attackable focus that is not mine (a ship, structure or drone;
`fleetLockApplies` in `components/targetLock.ts`), the left strip shows the
fleet section, a separator, the focus identity (ringed by the focus's hull) and
ONE Lock in the personal Target's place. Lock orders the selected ships to
attack the focus: `lockFocus` → `IFleetView.attackFocus` (worker `ATTACK_FOCUS`)
→ the renderer re-checks its own focus and calls `publishOrder` at the focus's
position, the same `orderSeq` path as a right-click attack (`gameRafLoop` →
`sendFleetOrder`). The T key (`MouseLock`) makes the same choice. A rock or pod
focus keeps the personal Target; with no ships selected nothing changes.

### Selection, overlay and feedback sequence numbers

There is **one** selection (RTS Part A, owner decision 2026-11-14). The
renderer owns it, because only it can hit-test ships where they are drawn, and
it may be in a worker: the selected ships (`_selShips`, pure helpers in
`render/fleetSelection.ts`) and the focus (`_focusId/_focusKind`), the entity
whose details panel (`EntityStatsPanel`) shows, i.e. the one you clicked. With
ships selected the focus is one of them, something that is not mine, or none
(`focusSurvives`; focusing another of my ships or structures ends the ship
selection); with none it can be anything you tapped (a drone, a structure,
someone else's ship). A focus that leaves the mirror is dropped each frame
(`updateSelectionBrackets`); the ships stay. Every
selected ship and the focus get the same marker, `SelectionBracket`'s corner
brackets (screen space, one Graphics, drawn in the ticker after the camera
tick, never smaller than 14 px). Zustand holds it as one shape,
`selection: { ids, focusId, focusKind }`; the server `select_entity` stats
stream follows the focus. Before Part A there were two: an inspect selection
(bracket) and a fleet selection (green rings), which the owner found
confusing. Results reach the main thread through
`RendererFeedback`, as **monotonic sequence numbers** plus payload, never
one-shot booleans (a feedback frame can be read by several RAFs):

| Feedback | Main-thread consumer (`gameRafLoop`) |
|---|---|
| `fleetSelSeq` / `fleetSelIds` + `selectedPickId/Kind` | Mirror the ships and the focus into Zustand `selection` in one `setSelection` write (ids only, #2); a focus change starts / stops the `select_entity` stream. |
| `orderSeq` / `orderKind` / `orderX/Y` / `orderTargetId` | Send each new order once (`sendFleetOrder`). |
| `fleetPickSeq` / `fleetPickResult` / `fleetPickPoints` | Send the picked patrol / escort / retreat via `setMode` (a Move pick ends in `orderSeq` instead). |
| `takeControlsSeq` / `takeControlsId` | Double-click on an own parked ship → `takeControls`. |

The other direction goes through `IRenderer` methods, each a worker protocol
message: `setFleetPick` / `commitFleetPick`, `attackFocus`, and
`setFleetOverlayModel`. The overlay model is a compact per-ship list (squad,
order, destination, target, escort, route) built by
`fleet/fleetOverlayModel.ts` from the status, posted only when the status
version moves; the renderer can't read `fleet/fleetStatus.ts` because it may be
in another thread.

`render/FleetOverlay.ts` is **one** screen-space `Graphics` (it draws no ship
marker; that is `SelectionBracket`): drag box, order flash, hold cue, order lines (capped at `MAX_ORDER_SEGMENTS`),
patrol pick loop. One draw call, nothing per ship (the fleet-fight scene sits
near the draw-call budget).

### Status and the panel

`fleet/fleetStatus.ts` is a module singleton with a version counter, written
only by the `fleet_status` handler (`fleet/fleetStatusIngest.ts`: zod parse,
decode tuples, replace). The Orders panel (`panels/OrdersPanel.tsx`) and the left strip poll it
at ~3 Hz, like the selection stats; nothing about it is in Zustand.

Hull % is not in the status: every ship's room-state `ShipState.health` /
`maxHealth` is already synced to every client, so `syncMirror` copies them onto
the mirror ship entries (`net/shipSchemaHealth.ts`) and the panel reads hull
from there (polled at the same cadence, so a hull hit shows without a status
change). Morale is not reported (a "Retreating" row says hull % or "shields
down"). The `fleet_status` tuple is append-only, so its hull (5) and morale (6)
slots stay, sent as `null` / `-1` and ignored; they still accept an older
sender's numbers. Shield % stays in the status for now: there is no per-ship
shield carrier for parked hulls. Commands go
through `fleet/fleetCommands.ts`, whose network senders are plugged in at boot
by `fleet/installFleetCommandSenders.ts`.

### The intent readout (Command view, top centre)

Ship intent S4 (owner-approved plan 2026-11-30). With own ships selected in
Command, `components/IntentReadout.tsx` shows an `EqxPrompt` in the
`top-center-prompt` Slot. Its words are built by the pure
`fleet/intentReadout.ts`:

- **COURSE**: "MOVING · 9.4 km" with a move order, "CLOSING TO RANGE" while
  chasing its Target, "HOLDING RANGE" while attacking, else the activity.
- **GUNS**: a verb, the Target, and when the guns are not firing, why. The why
  is the server's fire-hold code for the group nearest to firing
  (`FIRE_HOLD_REASONS`, recorded where the real gate refused, #15); it is never
  worked out again on the client. Reload and lock timers are the sent seconds
  counted down on game time (`fleetGroupSecsNow`, against the clock the
  status handler hands `fleetStatus.ts` through `setFleetStatusClock`, #20).
- **Pips**: one per weapon group (the kind's slot name), only when a ship has
  two or more groups, coloured by that group's own state with its timer.

Several ships show a summary first ("3 SHIPS · 2 FIRING · 1 RELOADING 12 s ▸");
a tap steps through the ships one at a time and wraps. The readout re-reads
the status rows and the mirror at 4 Hz (`INTENT_READOUT_TICK_MS`), never per
frame. The hull you fly has no fleet row, so selecting only it shows nothing:
its own HUD reports it.

### Fleet locks and Target lines (Command view)

Fleet ships report their locks (owner decision 2026-11-28). Since ship
intent S3 (owner-approved plan 2026-11-30) the Command view draws them only
as each SELECTED own ship's **Target line**; the old white lock marks on
every fleet ship are gone. Fly view is unchanged (the ship you fly has its
own lock link, `AimFeedbackRenderer`).

- **Data: the existing `fleet_status` stream, slot 14** (no new message,
  no snapshot field). Lock state is owner-private like the rest of the
  status. `FleetStatusStream` reads each hull's groups from the AI pilots'
  `LockSubsystem` (`wireFor(shipInstanceId)`, via the `lockGroups` dep
  wired in `fleetRoomHooks.ts`) and `fleetLocksSlot`
  (`shared-types/messages/fleetStatusMessages.ts`) turns them into at most
  `FLEET_STATUS_MAX_LOCKS` (4) `[targetPickId, stageCode]` pairs: one per
  distinct target at its best stage, released (draining) locks skipped.
  The lock key becomes the pick id the client draws to with the shared
  `pickIdForLockKey` (`s:<n>` → `swarm-<n>`, `p:<id>` → `<id>`), then
  through `wireShipId` like every other id on the stream. Slot 13 (shield)
  may be `null` now, sent only to reach slot 14. State, not an event (#16):
  every send carries the whole lock list, so a late joiner converges in one
  period (~2.5 Hz; the send-soon flush after a command also carries it).
- **Client:** `fleetStatusIngest` → `fleetStatus.locks` (a lock change
  bumps the version) → `fleetOverlayModel` puts `locks` on every ship's
  `FleetOverlayShip`, plus `targetFiring` (any group's hold is `firing` or `reloading`: between shots the gate answers `reloading`, and the 2.5 Hz stream rarely samples the firing tick)
  and the gone-Target mark (`lostX`/`lostY`/`lostAgeSecs`, slot 16).
  `FleetOverlay` draws the Target lines with `render/fleetTargetLines.ts`
  on its one Graphics, for selected ships only, gated on the Command view
  (`commandView` = `CommandPointerRouter.enabled`):
  - The line goes to the Target slot; with none, to a LOCKED lock (a
    stance fight). An acquiring lock draws nothing.
  - Red (`TARGET_LINE_COLOUR`, 2 px), solid with an arrowhead while a group
    fires at it, dashed and fainter until then; trimmed
    `TARGET_END_TRIM_PX` at both ends.
  - One stroke per style, capped at `MAX_TARGET_SEGMENTS` (256), alloc-free.
  - The Course (green, `COURSE_LINE_WIDTH` 2 px) ends in a
    `DEST_RING_PX` ring drawn with `arcSubpath`. A Target is never an order
    line, and the dotted tap preview is skipped when the focus is already
    every selected ship's Target.
- Locks: `fleetStatusMessages.test.ts` "fleet_status lock slot (14)",
  `FleetStatusStream.test.ts` "fleet locks (index 14)",
  `fleetLockMarks.contract.test.ts` (server pick id ↔ client `lockKeyFor`,
  #15; wire → status → model), `FleetOverlay.targets.test.ts`,
  `tests/integration/sectorRoom/fleetStatusLocks.test.ts` (real room).

#### Target gone: slot 16 (ship intent S3)

When a ship's Target dies or leaves, the line fades out over
`FLEET_TARGET_LOST_FADE_SECS` (2 s) to an amber cross where it was last
seen, so the owner sees why the line ended.

- **Server:** the AI pilots note the Target's pose each tick
  (`noteTargetSeen`). When it no longer resolves, `noteTargetLost` drops it
  and keeps the last-seen point and server tick (`fleetShipOrders.ts`). A
  Clear or a new Target (`setFleetTarget`) leaves no mark; a Target never
  seen leaves none either.
- **Wire:** `FleetStatusStream` sends slot 16 `[x, y, ageSecs]` while the
  age is under the fade window (slots 13–15 go as `null` to reach it). It
  is state, sent every period for the window (#16). The `serverTick` dep is
  wired in `fleetRoomHooks.ts`; absent, no slot 16.
- **Client:** `sameLost` compares the point only (the age ticks each send).
  The overlay is UI, so the fade runs on real time: `FleetTargetMarks`
  stamps a mark the first frame it sees a new point (start = now − age) and
  keeps it for the whole fade, even after the server stops sending. A new
  Target ends it. The line fades `0.9·(1−t)`; the cross holds, then fades
  in its last half.
- **Held while still drawn:** the server notes the Target gone about the
  display delay (~1.2 s) before this client stops drawing it, so a stamped
  fade was mostly over while the foe still looked alive. `FleetTargetMarks`
  remembers each ship's last line target; if that Target still resolves (the
  drawn pose) when the mark arrives, the mark is HELD: the line stays to the
  Target, no cross. The full fade starts the frame it leaves the screen, or
  after `TARGET_LOST_HOLD_MAX_MS` (3 s) at the latest.
- Locks: `fleetStatusMessages.test.ts` "slot (16)", `FleetStatusStream.test.ts`
  "target-gone slot (16)", `fleetOverlayModel.test.ts` "gone-Target mark",
  `FleetOverlay.targets.test.ts`.

#### Per-group intent: slot 15 (ship intent S2b)

The Command readout says, per weapon group, how long until it locks, why it
is holding fire and how long until it is reloaded. That rides the same
stream, appended at **slot 15**: up to `FLEET_STATUS_MAX_GROUPS` (8)
`[groupId, lockSecsLeft|null, holdCode|null, readySecs|null]` tuples
(`fleet/fleetGroupsSlot.ts`; slots 13 and 14 go as `null` to reach it).

- **Lock time** is the group's soonest lock, `LockSubsystem.lockSecsLeft`,
  the `LockEntry.secsLeft` the shared `stepLock` keeps (failsafe time left
  plus the lock time, 0 once locked, Infinity while unlockable or draining).
  No second timer.
- **Hold** is the fire gate's own last answer from the `FireHoldLedger`
  (`FIRE_HOLD_REASONS`, `shared-types/fireHold.ts`), so the readout can
  never disagree with the gate (#15). An answer older than
  `FIRE_HOLD_STALE_TICKS` goes as `null`: nothing pulled the trigger.
- **Ready time** is sent only for `reloading`.
- Times are game-time seconds LEFT at send time, rounded to 0.1 s; the
  client stamps the arrival with `gameClock.now()` (`groupsAtMs`) and counts
  down with `fleetGroupSecsNow`. A countdown-only change refreshes the row in
  place without a version bump; a hold change, a lock completing or a reload
  starting bumps it.
- Locks: `fleetStatusMessages.test.ts` "slot 15", `fleetGroupsSlot.test.ts`,
  `lockState.test.ts` "secsLeft", `fleetStatus.test.ts` "ship intent S2b".

### Parked hulls on screen

A wingman-flown hull is a remote moving ship (root invariant #12): its
prediction body is reset from each snapshot WITH the snapshot's angular
velocity and forward-predicted with the wingman's last input bits
(`LingeringPredBodyManager`), and its exhaust and boost flame come from those
bits.

### Taking and letting go of the controls without a flicker

A ship's mirror key changes when someone takes its controls (its
shipInstanceId becomes the pilot's playerId) or lets go of them (back again).
The renderer keys every per-ship object by mirror key, so a dropped-and-recreated
entry used to rebuild the ship: a new sprite, art handle and turret cluster, a
fresh health bar, a shield "break" under the old key, reset engine ribbons.

Now a key change is one operation, `ColyseusClient.rekeyShip(from, to)`:

- the SAME entry object moves (pose, kind, turret angles, level, shield state);
- remote to remote: the body is respawned under the new key at its own state,
  with its render offset, inputs, lookahead and history;
- remote to local (take controls, at the welcome): the remote body goes first,
  then `tryInitPredWorld` spawns the local body at the entry's drawn pose;
- local to remote (Command / Spectate): the local body becomes a remote body at
  its own predicted state; `shipMirrorKey` keys the still-ACTIVE wire entry by
  shipInstanceId until the server parks it, so nothing evicts it;
- the pair is queued on `mirror.pendingShipRekeys` (a one-frame trigger cleared
  by `consumeOneFrameTriggers`, so it crosses the worker boundary with the
  mirror), and `PixiRenderer.rekeyShip` moves the sprite, art handle, turret
  cluster, health bar, label, exhaust (FxEngines), shield view (FxShields) and
  selection before the sprite pass. Far-zoom icons and the legacy particle /
  ring effects re-register by id on their own.

Another pilot's swap is found by the snapshot router and `syncMirror` through
`net/shipRekey.ts` `findRekeySource` (entries carry `shipInstanceId`). The
server keeps a reclaimed hull in every other player's snapshots while it joins
(`PendingJoinRecord.inWorld`); before, it vanished for the handshake and came
back as a new ship. The take-controls camera glide ends on the live follow
target, so follow takes over without a jump.

Still rebuilt: the radar icon (its category changes anyway). A reconnect onto a
hull already in the room (the `onJoin` rebind of a lingering pilot hull, and the
shipId restore that evicts a parked hull) is `inWorld` too, so a phone that
dropped and auto-rejoins keeps its ship in everyone's view (lock
`tests/integration/sectorRoom/shipStaysOnDrop.test.ts`).

## 4b. Fleet warp

In Command view, "Warp here" warps the SELECTED ships together and the
commander's view follows them (plan `rts-fleet-warp`). It is a branch of the
existing `TransitOrchestrator`, not a fleet order: `FleetCommandSubsystem` is
in-sector and never touches another room.

- **Wire.** `engage_transit` carries optional `shipIds` (1–64 ids, each 1–64
  chars), mutually exclusive with `shipId`. A group with no valid ship answers
  DOCKED `no_ships`. Client: `transitClient.engageTransit(room, key, arrival?,
  shipId?, shipIds?)`.
- **One record per group.** The in-flight map holds pilot warps under the
  playerId and fleet warps under `fleet:<commander>:<n>`, so several fleet
  warps run at once; a ship is in at most one (`hullToGroup`). Same
  `TransitStateMachine`, timer, `transit_state` (to the commander) and incoming
  banner ("N × ships", count rides `registerIncomingPlayer`).
- **No live hull needed.** The commander usually has no ship (Command view), so
  the branch skips `hasLiveHull` and the `playerToSlot` early stop. Each id is
  checked through `canFleetWarp` (a LINGERING hull in this room's
  `lingeringSlots`, alive, owned by the commander); others drop silently.
- **Hold.** Spooling ships get the existing fleet `stop` order and stay
  damageable; a cancel clears the order so each ship goes back to its mode.
  The commander's `cancel_transit` cancels their fleet warps too; a disconnect
  does not (the ships still go).
- **Drops.** `WingmanPilots.detachWingman` → `dropHull` is the only drop point
  (ignored while the group's own commit runs). An emptied group cancels
  (`destroyed`). A new order / mode / stance to a spooling ship takes it out
  (`fleetCommandIssued`; a mode or stance also lets go of its hold).
- **Taking the controls of a spooling ship** keeps it in the group: the reclaim
  calls `noteTakeControls` first, so its detach marks it `pilotedId` instead of
  dropping it. At the jump that ship travels by the PILOT path (the
  commander's own seat with `shipId`, roster `markStored`, `warp_out`), the
  others as hulls, in the same commit. A commander flying a ship OUTSIDE the
  group stays with it (only the hulls go).
- **Commit order.** Seat first, hulls second: `issueTransitIdentity` +
  `reserveByName` (pilot seat when they fly a member, else `spectator: true`
  with `spawnX/spawnY` = the arrival anchor: the picked point, clamped, else a
  hull's pose), then `handOffHulls(ids, dest, anchor)`. No client ⇒ no seat,
  the hulls still go. A failed seat aborts the jump (`destination_unavailable`)
  and releases the ships. Hulls the hand-off did not move are released.
- **The hull hand-off (S3).** `handOffHulls` and the teleporter's
  cross-sector branch (`dispatchRiders`) share ONE helper,
  `HullHandOff.handOffHullsTo(toRoom, moves, arrival)` (`rooms/features/hullHandOff.ts`,
  held as `hullHandOff` on the room). Per hull: the far room's
  `canReceiveHull(id)` (a free physics slot, id not already there) is asked
  BEFORE anything changes here, so a hull that can't fit stays put (and is
  released); then `fleet.exportShip(id)`, `removeLingeringHullQuietly`,
  roster `markStored` to the far sector, the far room's
  `receiveLingeringHull(row)` and a `sector_change` audit (`entityKind:
  'hull'`, teleporter included). Squads with a member that moved are re-formed
  there from the moved members (`receiveFleetSquads` → `restoreSquads`, squad
  mode dropped). The far room is found with `TeleportBroker.room()`. Each hull
  stays LINGERING at both ends (#17); in the destination it is built by the
  same restore path a hydrate uses, so it is hit and targeted like any other
  parked hull there.
- **Arrival poses.** The pure `fleetArrivalPoses(hulls, anchor, out)`
  (`transit/fleetArrivalPoses.ts`): the LARGEST hull (by `hullExtent`) lands
  on the anchor, the others keep their offsets from it, each clamped to the
  bounds. `fleetAnchor` returns the largest hull's pose; the showcase cue
  `test_fleet_warp` uses the same function. Velocity is zeroed, heading kept.
  The destination nudges each `warp` arrival clear with `landingPoint(…,
  onlySkipShipId)`: unlike a pilot's landing, the owner's own ships and hulls
  ARE obstacles (only the ship being placed is skipped), so a fleet never lands
  on its own parked hull; the roster pose follows the nudge. A `teleport`
  arrival keeps its exact place on the pad.
- **Brains (owner rule, teleporter too).** On arrival the AI pilot GUARDS WHERE
  IT LANDS (`defend` at the landing point); stance and squad carry; an old
  route / post / escort belonged to the old sector and is dropped.
- **Crash duplicates.** `SectorSnapshotRestore.restoreLingeringHulls` skips a row whose
  roster `lastSectorKey` is another sector (the hand-off re-homed it).
- **No destination capacity check** (owner: time dilation handles a crowd).
  The physics slot pool is a separate limit: see below.
- **Visuals (S4).** While a group spools, each parked hull's snapshot entry
  carries `warp: 1` (the existing `transitSpooling` dep, keyed by
  shipInstanceId); just after the hand-off the destination sends `warp: 3`
  from the room's `WarpTravelTracker` (`markArrived` in
  `HullHandOff.receiveHandedOffHull`). `PixiRenderer.drawWarpFx` feeds such a hull to the
  existing `WarpFx` (gate `render/warpFxGate.ts`): spool glow, departure and
  arrival flash.
- **The view follows (S7/S8).** `transit_ready` carries the moved `shipIds`
  for a spectator seat. The existing handler takes the same room change with
  one `if` (`net/fleetWarpFollow.ts` `isCommanderFleetFollow`): the local
  ship's trip (`beginTravel`, travel-out wait) is skipped and the load curtain
  covers the switch; `joinAsSpectator` seeds pose and interest at
  `spawnX/spawnY`. Once the ships are in the new mirror,
  `consumePendingFleetArrival` hands `gameRafLoop` their ids and centroid:
  `IRenderer.selectFleetShips` (the one selection) and a camera glide.
- **UI.** In Command view the drawer's Warp here sends `shipIds` = the
  selection (`app/fleetWarp.ts`); with nothing selected it is disabled and
  says "Select ships to warp". Fly mode is unchanged (the flown ship warps).
- **E2E.** `tests/e2e/rts-fleet-warp.spec.ts`: box-select two parked hulls,
  Map → Warp here, spool bar, land in the neighbour in Command view with both
  ships selected; abort keeps them; the empty-selection gate. It runs in real
  galaxy sectors no other spec joins (a warp needs a graph neighbour and the
  far room) and speeds the source sector with the `timeScale` join option
  (honoured there because the E2E server sets `EQX_ALLOW_DEV_OVERRIDES=1`).

### The physics slot pool (a hard limit today)

Each `SectorRoom` owns ONE fixed `SharedArrayBuffer` of `MAX_ENTITIES` = 5120
slots (`sabLayout.ts`, 36 B each, ~184 KB), shared by players, parked hulls and
every swarm entity (asteroids, drones, structures, scrap, wreck pieces). Slots
come from the room's `freeSlots` stack (filled once in `onCreate`). The worker
and other per-room tables are sized to it (`aiInputPending`, the swarm packet
cap), and the lag-comp `SnapshotRing` has its own smaller fixed capacity (a
full ring silently skips `registerEntity`). When the pool is empty:

- a fresh join is refused (`client.leave(1001)`);
- `SectorSnapshotRestore.restoreLingeringHulls` logs `no free slot for lingering-hull
  reconstruction` and skips the row;
- a cross-sector hull hand-off (teleporter or fleet warp) checks the far room's
  `canReceiveHull` first and leaves a hull that can't fit where it is (built,
  S3).

Making more room, smallest first: (1) let load-shedding free slots (it already
sheds out-of-view drones); (2) make the pool grow: a growable `SharedArrayBuffer`
(`maxByteLength`, length-tracking views) plus resizing every table sized to
`MAX_ENTITIES` in the worker and broadcaster, a bigger change touching the
physics worker.

## 5. Tests

- Brain: the AI pilot brain's own (`HostileDroneBehaviour.*.test.ts`, [ai-pilots](ai-pilots.md)).
- Subsystem: `FleetCommandSubsystem*.test.ts`, `FleetStatusStream.test.ts`.
- Room: `tests/integration/sectorRoom/` `ownedShipsAiPilot` (Part B), `fleetCommandMessages`,
  `wingmanMovesParkedHull`, `wingmanFights`, `wingmanBoost`, `pilotLedSquad`,
  `commandDefaultJoin`, `fleetWarp` (S3 hand-off), `teleporterAcross`.
- Client units: `commandPointerRouter`, `tapAction`, `fleetSelection*`,
  `FleetOverlay*` (`.targets`: Target lines), `fleetLockMarks.contract`, `fleetPick`, `OrdersPanel`, `fleetStatusIngest`,
  `gameRafLoop.orders`, `protocol`.
- E2E: `tests/e2e/fleet-command.spec.ts` drives the whole loop in a browser
  (two parked hulls via a `newShip=1` rejoin; box-select, right-click move,
  hold fire, squad, patrol pick, Stop, Fly). It projects hulls to the screen
  with the DEV hook `__eqxWorldToScreen` (main-thread renderer, `?worker=0`).
  `tests/e2e/spectator-mode.spec.ts` covers the command-view join and the
  middle-drag camera pan. `tests/e2e/rts-fleet-warp.spec.ts` covers fleet
  warp (§4b).

## 6. Not done yet

- A phone-viewport E2E of hold-then-drag (the router and tap logic are unit
  tested).
- Fleet persistence across restarts is a separate slice
  (`SectorPersistence` / `FleetCommandSubsystem`).
- Labels are configurable later (TODO). Today (RTS Part A): friendly ships
  (the one you fly and your fleet) carry none, another player's AI-flown ship
  gets the AI pilots' `AI XXX` callsign, a pilot keeps their name. The client
  has no alliance data, so "friendly" means yours for now.
- Shield % for parked hulls still rides `fleet_status` (no per-ship shield
  carrier); it can move once one exists.

## 7. Zone rules in full

The zone CLAUDE.md files keep the RTS rules in a few short lines (the 2026-11-14
CLAUDE.md diet: rules only there, detail in a guide). This is the full text
they carried before the AI-pilot stack merge, kept as written (history: the
wingman brain, its re-plan loop and boost gate were deleted in Part B
slice 12, §0).

### Core: the wingman brain (`src/core/CLAUDE.md`)

- **Wingman brain (RTS command layer, slices 2 + 8, 2026-11-14; not yet wired).** `ai/WingmanBehaviour.ts` flies a player-owned ship nobody is piloting: a MODE (`defend`; `patrol` = closed loop over 2–16 waypoints; `escort` = wedge slot 1 behind-starboard of another ship in its travel frame, velocity-matched, defends where it lost it; `hunt` = chase what `WingmanWorldView.nearestHostile` returns within `roleSensorRange(aiRole, fireRange)`, else defend; `retreat` = fly to a point, then become `defend`), an optional ORDER (`move` / `stop` / `attack`, movement only), a STANCE (in the brain its only effect is that a `holdFire` hunter does not chase; firing by stance is server-side, slice 5, see `src/server/CLAUDE.md` "Wingmen fight"). A finished order resumes the mode FROM WHERE THE SHIP IS (defend/hunt: the post becomes the current spot; patrol: the nearest waypoint; `stop` brakes in place, never steering for the predicted point, and holds the spot it halts on; the brake pushes down to `brakeBand(stats)` = half what one key held for `CONTROL_HOLD_S` (the 10 Hz re-plan) removes, not 2 % of max speed, so nothing crawls on: RTS stop drift 2026-11-14, lock `tests/integration/sectorRoom/wingmanStopSettles.test.ts`). Morale: `reportDamage` → `MoraleTracker` → seeded `rollMorale` (role weights, seed = the ship's numeric id); FallBack / Flee drop the order and run 2× / 5× the guard radius away from the threat, then resume; the owner's next order/mode cancels it. Target CHOICE for hunt lives behind the view hook, not in the brain (targeting slice). **Fighting faces the target (2026-11-14):** engaging within `max(2 × attackStandoff, fireRange)` and not `holdFire`, the brain sets `intent.face` + `faceAngle` (the target led by the primary gun's `muzzleSpeed`, shooter frame, as an NPC leads); `intentToControlBits` then turns the nose there and only thrusts / reverses along it. Before, the nose followed the stand-off velocity, so a fixed gun rarely bore and backing off from a closing target turned the tail to it. Lock: `WingmanBehaviour.modes.test.ts` "keeps its nose on a target that closes in". It implements the sibling `IWingmanBrain`, not `IAiBehaviour`, because it outputs PLAYER CONTROL BITS (`wingman/types.ts` `WingmanControls`), never impulses (owner rule: AI ships fly with player controls only, same stats). `wingman/intentToControlBits.ts` is the one desired-velocity → keys adapter. Callers pass size-dependent radii from `shipTuning` (#18) and `reverseAccelFor(kind, World.getBodyMass(id))`. Alloc-free per tick. **Formation role (slice 15b, squads; removed in Part B slice 10):** `setFormationSlot(leaderId, slot, shape, count, spacing)` / `clearFormation()` overlay the mode: with no order a member holds its `formation.ts` slot round the leader (travel frame = leader velocity; a parked leader's nose via the optional `WingmanPoseOut.angle`), velocity-matched with the escort station-keeping (`keepStation`), activity `formingUp` / `guarding`; `setLeaderTarget(id)` makes it engage the leader's target unless `holdFire`; an individual order wins and then the member REJOINS its slot (a `stop` brakes, then rejoins). Lock: `WingmanBehaviour.test.ts` + `WingmanBehaviour.modes.test.ts` + `WingmanBehaviour.formation.test.ts` (a real fighter body driven through `World.applyInput`), `wingman/intentToControlBits.test.ts`.

### Server (`src/server/CLAUDE.md`)

#### Fleet command / wingmen (RTS command layer, slices 3–4, 6b, 7, 9)

- `fleet/FleetCommandSubsystem.ts` holds one `WingmanBehaviour` per AI-flown owned ship (the lingering hulls, slice 4) over injected hooks (`ownerOf`, `readPose`, `postInput`, optional `canBoost` / `resolvePoseInto`).
- **Commands are owner-checked PER ID through `ownerOf`**; foreign / unknown ids drop silently; at most `FLEET_MAX_IDS_PER_COMMAND` (64) ids are read; squads are 2–24 ships (data only for now).
- **Re-plan at ~10 Hz** (`FLEET_REPLAN_EVERY_TICKS` = 6, staggered by attach order); between re-plans the worker holds the last INPUT (input-queue rule #3). Output is PLAYER control bits through the pilot's INPUT command, never an AI intent.
- **Boost goes through the pilot's energy gate** (`canBoost`), re-checked every tick while held.
- Size-dependent radii from `shipTuning` (`guardRadiusMin`, `wingmanArrive`, #18); stats via `wingmanConfigFor(kind, statAlloc, fireRange?)` (also carries `aiRole` for hunt sensor range and morale weights).
- **Modes (slice 8):** `setMode(caller, ids, mode, { x?, y?, route?, escortId? })` mirrors the `set_mode` wire message. An escort target may be ANY live ship (owner 2026-11-27): a fleet hull of any owner (`ownerOf` non-null), the one the caller flies (`pilotShipOf`), or a ship the optional `isLiveShip` hook vouches for (the room: a swarm DRONE record, i.e. an NPC ship, or a pilot's live active ship by shipInstanceId); never the ship itself, a rock, pod, structure, wreck or unknown id, which leave that ship defending where it is. Stance rules are unchanged: escorting a neutral starts no fight, and a hit on a foreign escorted ship turns no escorts (`ownedHullRetaliates` marks only the hit ship's owner's ships). `set_mode` maps the client's names into the fleet's id space (a pilot's playerId → their active shipInstanceId, `swarm-<n>` → the swarm record id) and the status stream maps them back (`wireShipId`). An escorted NPC's eviction (`SwarmEvictor` `escortGone`) re-applies its escorts (`reapplyEscortsOf`), so they hold where they are, like an escorted fleet hull leaving. Lock: `tests/integration/sectorRoom/escortAnyShip.test.ts`. Hunt asks the optional `nearestHostile(shipId, x, y, range, out)` hook (target choice belongs to the room / targeting slice).
- **Squads (slice 15b; flying since Part B slice 10, §0):** members follow the squad LEADER as a loose pack (`formSquad(caller, ids)`, roles re-applied on form / leader change / member removal / squad mode). A command whose ids cover every AI-flown member is SQUAD-WIDE: an order goes to the leader only (members' orders cleared), a mode becomes `squad.mode` (flown by the leader, re-applied to any new AI leader), stance goes to all. A subset: orders go to those ships, which rejoin their slots after; a MODE takes those ships out of the squad. Members follow the AI leader's `targetId` per stance. **Pilot-led:** if `pilotShipOf(owner)` is a squad member that is not attached, it becomes `leaderId` and the members form up on it (resolved through the room's `resolvePoseInto`; attached ships resolve through `readPose`); on release (re-`attach`) it leads as AI on the squad mode. The room must call `detach(id, { keepSquad: true })` when the owner takes a member's helm, and `forgetSquadMember(id)` when a pilot-flown member dies / is abandoned. `statusFor` rows carry `squadLeaderId`. Lock: `FleetCommandSubsystem.squads.test.ts` (real `PhysicsWorld`, input held between re-plans like the worker).
- **Group moves spread (RTS stop drift, 2026-11-14):** a `move` that sends 2+ ships (loose ships and whole squads' leaders) to one point gives each its own spot (`spreadMove`: the slots of a formation shape, default wedge, spaced by the largest mover's `shipTuning(kind).flockSeparation`, #18; outermost ship picks first, nearest its place in the group, then an uncross pass; "Group Move shapes" in section 0), through the entry's reused `moveOrder` (no allocation). Sent to one point they arrived hull to hull and shoved. Lock: `FleetCommandSubsystem.test.ts`, `tests/integration/sectorRoom/wingmanStopSettles.test.ts`.
- Kill switch `EQX_DISABLE_WINGMEN=1` (attach is a no-op). Lock: `FleetCommandSubsystem.test.ts`.
- **Fleet warp** (`engage_transit.shipIds`) is a `TransitOrchestrator` branch keyed per GROUP, never a fleet order: its only drop point is `detachWingman` → `dropHull`; every fleet order / mode / stance handler calls `fleetCommandIssued`, and `reclaimLingeringHull` calls `noteTakeControls` before its detach. Story: [fleet-command](../../src/server/fleet-command.md) "Fleet warp".
- **Wired into `SectorRoom` (slice 4; the AI-pilot half lives in `rooms/features/wingmanPilots.ts`):** every LINGERING hull is AI-flown. `attachWingman(id)` runs at every entry into `lingeringSlots` (spectate/pilot-swap displace, onJoin fresh-spawn displace, snapshot restore, cross-sector `receiveLingeringHull`, after the REKEY/SPAWN) and `detachWingman(id)` at every exit (reclaim BEFORE the REKEY back, quiet teleporter removal, abandon→scrap, lingering death via `onLingeringHullDeath`, `evictOwnerlessShip`). Adding a new `lingeringSlots.set` / `.delete`? Call the matching helper next to it. Detach posts neutral controls so a queued wingman INPUT can't become the reclaimed hull's held input.
- **The wingman's INPUT** goes to the hull's lingering slot at `inputTick = serverTick` (one reused command object); `fleet.tick(serverTick)` runs once per `update()`, beside `runAiTick`. Default brain = Defend at the parking spot, Defensive stance, so a parked hull stays put.
- **Boost (slice 4b):** `canBoost(id)` = `canAfford(hull.energy, BOOST_TICK_COST)` on the HULL's own pool (the pilot's `InputHandler` gate). `postWingmanInput` puts the hull in the ONE `boostingPlayers` set, keyed by shipInstanceId (pilots are keyed by playerId; the id spaces never collide, and a pilot shares one playerId with their parked hulls so hulls must never use it; cleared in `detachWingman`), and `tickShipEnergy` drains `BOOST_TICK_COST` a tick for each (a hull entry resolves via `lingeringSlots` + `isLingeringHull`, #17). **Flame carriers (RTS Part A S2):** the broadcaster's lingering loop pushes an alive hull's shipInstanceId into snapshot `thrustingIds` / `boostingIds` from its slot FLAGS input bits, the same carriers every ship uses (the `boostingPlayers` snapshot filter keeps playerIds only, so no duplicates). Lock: `tests/integration/sectorRoom/wingmanFlameIds.test.ts`. The lingering `lastInput` path stays until the client switches over. The boost bit reaches clients through the slot FLAGS word (slice 4c), and the renderer draws parked-hull boost exhaust from it. Since slice 5 an AI-flown hull's energy regenerates (`tickShipEnergy`, wingman hulls only) and its weapon fire spends it. Lock: `tests/integration/sectorRoom/wingmanBoost.test.ts`.
- **Pilot-led squads in the room (slice 4b):** `pilotShipOf(pid)` returns the flown ship's shipInstanceId (the fleet's id space); `resolvePoseInto` resolves an active ship by shipInstanceId as well as by playerId and sets `angle`. Reclaim (`reclaimLingeringHull`) calls `detachWingman(id, true)` → `fleet.detach(id, { keepSquad: true })`; the active-hull `SHIP_DESTROYED` handler and `abandonShipToScrap` call `fleet.forgetSquadMember`. The client names its own active ship by playerId: `set_mode` maps an escort of it to the shipInstanceId, and the status stream maps it back (`FleetStatusStream` `wireShipId`). Lock: `tests/integration/sectorRoom/pilotLedSquad.test.ts`. A live upgrade of a lingering hull pushes `SET_STAT_MUL` to its `linger-<id>` body and re-attaches the brain (the order is dropped); a restored hull's body gets its multipliers at restore. A teleporter swap moves the brain's guard post with the hull.
- **Wingman state persists across a restart (slice 9):** each `lingeringHulls[]` row carries the brain's OPTIONAL `mode` / `modeData` (guard post, patrol route, escort id, retreat point) / `stance` / `squadId` (`FleetCommandSubsystem.exportShip`), and the sector snapshot an optional `squads[]` (`exportSquads`: id, owner, leader, members, squad mode + data; an old save's `shape` is ignored). Direct orders are never saved. Additive optional fields, so **no `CURRENT_SCHEMA_VERSION` bump** (a bump discards every saved sector, players' structures included; an old v7 row hydrates with default brains). Hydrate order: `SectorSnapshotRestore.restoreLingeringHulls` attaches every brain, THEN re-applies each row's job (`restoreShip`, so an escort target restored later in the batch counts), then `SectorPersistence.hydrate` calls `restoreFleetSquads` → `restoreSquads`. Every entry is zod-checked (`fleet/fleetPersistence.ts`) and invalid parts drop; `restoreShip` / `restoreSquads` re-run the live checks (hull still owned by its owner, escort target a live fleet hull of any owner (swarm ids are not stable across a restart) and not itself / a member, members attached + owned + not already squadded, 2–24 left or the squad drops; a restored id never collides with a later `formSquad`). A cross-sector hand-off (teleporter, fleet warp) carries stance + squad; the job becomes defend where it lands. Hydrate skips a row whose roster `lastSectorKey` is another sector. Escorting the owner's ACTIVE ship can't survive (the pilot isn't there at hydrate) ⇒ defend in place. Locks: `FleetCommandSubsystem.persist.test.ts`, the lingering describe in `SectorPersistence.structures.test.ts`, `tests/integration/sectorRoom/wingmanPersist.test.ts` (two-boot).
- **Test hooks:** `_internals.fleet` (the owner-checked API), `_internals.sendFleetStatus()` (send the status stream now). Locks: `tests/integration/sectorRoom/wingmanMovesParkedHull.test.ts`, `fleetCommandMessages.test.ts`.
- **Network handlers (slice 6b, `src/server/rooms/features/fleetMessages.ts`):** `fleet_order` / `set_mode` / `set_stance` / `form_squad` / `disband_squad` parse with their strict schema (`malformed.record` on failure) and route to `this.fleet` with the caller's playerId, rate-limited by `fleetMsgAllowed` (`FleetRoomHooks`, `features/fleetRoomHooks.ts`). A selection id equal to the caller's playerId (their ACTIVE ship, which they fly) is never attached, so it drops silently. `command` is an alias of `spectate` (both call `FleetRoomHooks.enterSpectate`). **Command-view join (slice 10):** join option `startMode: 'command' | 'fly'` (absent = `fly`, so transit arrivals and every test room keep flying; galaxy rooms only). `command` puts the player in `pendingCommandStart`; `drainPendingJoin`'s (`join/joinHandshake.ts`) activation branch then calls `startInCommand` → `enterSpectate` (the hull parks as an AI-flown wingman) + a `control_mode { mode: 'command' }` message; cleared on leave and on reclaim. Lock: `tests/integration/sectorRoom/commandDefaultJoin.test.ts`. Hooks: `pilotShipOf(pid)` returns the flown ship's shipInstanceId while they fly a live ship (slice 4b; was the playerId); `resolvePoseInto` resolves lingering hulls, active ships (by playerId or shipInstanceId) and swarm entities. `resolvePoseInto` also takes the client's wire id (`swarm-<entityId>`, what an attack order names).
- **Wingmen fight (slice 5): the PLAYER fire pipeline, never `AiFireResolver`.** A parked hull is a player's ship, so it has a pilot's powers and no more (owner rule): `wingmanLocks` (a second `LockSubsystem`, keyed by shipInstanceId, groups in MAN, separate so `npcLocks` never iterates a wingman) → `WeaponMountTicker.tickHull` (the pilot's mount-aim rule) → `PlayerFireResolver.fireHull` (lock gate, mount bearing, cooldown, energy, damage upgrade; no `hit_ack`, no lag-comp rewind). The player side keeps ONE resolver; `locksFor(id)` / `lockOwner(id)` dispatch the gate, the aim and the bearing test for a hull id. Lock target hostility, failsafe commits and lock refreshes go through the hull's OWNER. Target choice (~10 Hz, `tickWingmanTargets`) is the pure `fleet/wingmanFireTarget.ts` `pickWingmanFireTarget`: holdFire never; defensive = explicit attack target, else (Part B slice 4: retaliation is the AI pilot brain's `markHostile` ledger, §0), else an owner-hostile inside `guardRadiusMin`; aggressive = its own target, then those, then any owner-hostile in weapon reach; a retreating ship only returns fire. Candidates come from `nearestOwnerHostile(owner, …)` (NPC ships via `npcHostileTo`, built structures via `relationOf`; never players; ONE swarm scan per owner per tick, cached), which is also the hunt brain's `nearestHostile` hook. Players are targeted only by an explicit order or retaliation (`p:` lock). **Owner mirror:** a hit from a hull counts for its owner (`hostileActorOf`: LeafDeps → `markHostile` / faction escalation; `applyDamage` → standing, economy, NPC-base hostile acts). **Morale:** `applyDamage` calls `aiController.noteDamage` for an owned hull (Part B slice 4, §0), with the HULL the hit took (hull before − after), never the raw damage: shield hits alone never roll a retreat (RTS take 2026-11-14: wingmen fell back at hull 100 %). **`fireHull` fires from the LIVE pose, never the lag-comp ring:** a scene / restored hull is `registerEntity`'d in the ring but never recorded, so its "rewound" pose read (0, 0, angle 0) and every bolt left the world origin heading north (same take: 2 hits on the robots, 29 on the wingmen). Lock: `tests/integration/sectorRoom/wingmanFightsRobots.test.ts` (5 hunting wingmen vs the `showcase-rts` cubes; NPC control: 5 drone fighters win in ~9 s, losing 1). A lingering hull's snapshot `mountAngles` are its own (keyed by shipInstanceId), not its owner's active ship's. Laser shooter ids are the shipInstanceId (the client falls back to the wire endpoints). Lock: `tests/integration/sectorRoom/wingmanFights.test.ts`, `wingmanFireTarget.test.ts`, `FleetCommandSubsystem.test.ts`.
- **`fleet_status` stream (slice 7):** `fleet/FleetStatusStream.ts` rides the selection-stats timer, every other fire (~2.5 Hz). Each session gets ONLY its own ships (`statusFor` + hull %, morale roll, move destination, patrol route, escort id, and shield % appended at index 13, optional on the wire) as compact tuples (`shared-types/messages/fleetStatusMessages.ts`; enum tables locked against core). A message, not a snapshot field (#16): the snapshot goes to everyone, a wingman's orders are private; every send is the WHOLE owned list (the client replaces), so a late joiner converges within one period. Only a repeat EMPTY send is skipped. Off the physics tick (tuple allocation tagged `TODO: alloc-debt`). **After a command (RTS review 2026-11-14):** every accepted fleet command handler calls `fleetStatusSoon.request(session, serverTick)` (`fleet/FleetStatusSoon.ts`); the room flushes it right after `fleet.tick`, sending that owner's status `FLEET_REPLAN_EVERY_TICKS + 1` ticks later (once every addressed brain has re-planned, so the ACTIVITY is already the new one; one send per burst). Before, the panel read "Guarding" for up to ~1 s after a move. Lock: `tests/integration/sectorRoom/fleetStatusAfterCommand.test.ts`, `FleetStatusSoon.test.ts`.
- **Wingman input on the wire (slice 4c):** a lingering hull's snapshot `lastInput` is read from its slot FLAGS word (the worker mirrors the wingman's last-applied INPUT bits there), exactly like an active ship's. Held bits ride every snapshot, idle bits are absent (the same stateless rule as every ship, see Phase 3 above). Lock: `SnapshotBroadcaster.lingeringInput.test.ts`.

### Client (`src/client/CLAUDE.md`)

#### One ship list groundwork (RTS Part A S0)

- **Which key a wire ship lives under** is `net/shipMirrorKey.ts`, the ONE rule both `snapshotShipRouter` and `syncMirror` use: active ⇒ playerId; the own welcome ship while pending-join ⇒ playerId; any other inactive hull ⇒ shipInstanceId; own ACTIVE entry while spectating ⇒ shipInstanceId (the hull it is becoming; never the playerId). With no welcome ship id (shipless spectator join, a rebind whose hull is gone) no own hull is ever claimed by playerId. Lock: `shipMirrorKey.test.ts`.
- **"The ship I'm flying" / "owned by me"** are `render/shipOwnership.ts` (`isShipIAmFlying`, `isOwnedByMe`, `shipOwner`), pure and mirror-only (worker-safe). Never compare `id === localPlayerId` or `ownerPlayerId === localPlayerId` inline again. Ship entries carry the wire's `isActive` and `ownerPlayerId` (`ShipRenderState`); liveness itself is the shared `src/core/entity/shipLiveness.ts` (#15, #17).
- **Remote ships' input bits and offsets (RTS Part A S1).** `preResetRemoteShips` keeps one reused `RemoteInput` per remote (`held` false when the snapshot carried no bits: absent = IDLE, the server's `shouldIncludeLastInput` rule; never "keep the previous bits", since the coalescer drops snapshots and a dropped release would stick on); `applyRemoteShipInputs` is the one forward-prediction step (held bits only, hysteresis guard, `remoteForwardTickCap(lead)`). The render offsets (`remoteLerpOffsets.ts`) spring x, y AND angle (`REMOTE_ANGLE_OFFSET_HALF_LIFE_MS` 40 ms, the same for parked hulls since S3), stepped per frame by `stepRemoteShipOffset`. The offset is continuous (netgap S2-1): a correction sets it to (physics before + offset still decaying) − physics after, so a correction landing mid-ease never steps the drawn ship; the prediction guard still gets the raw correction distance. A teleport snaps instead (netgap S2-3): a correction `isImplausibleJump` calls too far for its game-ms span (the larger of the server-tick span and the time predicted since the last snapshot), or one landing in warp phase 2 or 3, drops the offset so the drawn ship jumps in one frame (`remoteLerpOffsets.teleport.test.ts`). Locks: `remoteShipTurnSmoothing.test.ts` (steady turn ≤ 1.25 ticks of rotation per frame, angvel-0 contrast, lookahead cap), `tests/integration/sectorRoom/remoteInputBits.test.ts` (two-sided), `tests/e2e/remote-ship-held-thrust.spec.ts`.
- **Remote ship bodies** are spawned only by `ColyseusClient.ensureRemoteShipBody` and dropped only by `dropRemoteShip(key, 'gone' | 'outOfWorld')`, which also clears every per-ship prediction map (offsets, last inputs, lookahead counter, prediction guard, arrival snap). Add any new per-remote-ship map to `dropRemoteShip`.

#### RTS command view — fleet selection (slice 13a)

- Command view is `pilotMode === 'spectator'` for now (`setSpectator` → `CommandPointerRouter.setEnabled`). While on (and no galaxy overlay / placement), BOTH pointer paths go through the pure router (`render/input/commandPointerRouter.ts`); its `camera` actions run `PixiRenderer.cameraPointer` with the camera's `wasTap` IGNORED. Tap on an own ship selects it (shift toggles); any other tap goes to the inspect select under the tap rule (`handleGameplayTap`: a not-mine entity is focused with the ships kept, free space deselects); left-drag (touch: hold, then drag) draws a box; mouse right-click gives an order (attack a non-own, non-asteroid entity under the cursor, else move). Pointers are captured per gesture in command view (both paths) and the native context menu is suppressed (`decideContextMenuPlacement` 4th arg).
- **ONE selection (RTS Part A).** The renderer owns it: `_selShips` (own ships: the active ship by playerId + own parked hulls (`isParkedHull` + `isOwnedByMe`); pure helpers in `render/fleetSelection.ts`, pruned per frame) plus the FOCUS `_focusId/_focusKind` (the entity whose details panel shows: the one you clicked). Rule `focusSurvives`: with ships selected the focus is one of them or null; with none it can be anything tapped. Change it only through `PixiRenderer.setSelection` / `setFocus`. Every selected ship and the focus get the SAME `SelectionBracket` marker (screen space, one Graphics, drawn in the ticker); never add a second marker style. Zustand mirrors it as ONE shape `selection: { ids, focusId, focusKind }` (`setSelection`, ids only, #2); the server `select_entity` stats stream follows the focus. Published as `RendererFeedback.fleetSelSeq/fleetSelIds` (the ships; ids array replaced only on change), `selectedPickId/Kind` (the focus) and `orderSeq/orderKind/orderX/orderY/orderTargetId`; `gameRafLoop` writes the store in one `setSelection` call when either part moves, and sends each new order once via `sendFleetOrder` (skipped with an empty selection; still logs `fleet_order`). `H` in command view (`SpectatorPanInput` `onHold`, not from a text field) sends `stop` for the selection. E2E: `data-fleet-sel` (csv), `data-fleet-sel-count`, `data-fleet-order-seq`, `data-fleet-order-kind`; DEV hook `__eqxWorldToScreen(x, y)` (`?worker=0`) projects a game point to canvas px so a spec can click/box a ship where it is drawn. Whole-loop E2E: `tests/e2e/fleet-command.spec.ts`; in command view a LEFT drag is a box, so specs pan with a MIDDLE drag or WASD. Story: [docs/architecture/fleet-command.md](../../src/client/fleet-command.md).
- **Phone tap-orders (slice 12).** The router's `tapSelect` carries `pointerType`; `PixiRenderer.commandTap` asks the pure `render/input/tapAction.ts` `decideTapAction`: an own ship selects (any pointer); a touch/pen tap with a selection ORDERED per a Move / Attack toggle (`fleetOrderMode`). Superseded by the tap rule: a tap is never an order on any pointer, and tap rule T3 retired the toggle and its plumbing (moving on a phone is the strip's Move, then a tap). Orders reuse the feedback `orderSeq` path. **Hold cue:** `CommandPointerRouter.holdArmedAt(nowMs, out)` (no timer) gives a touch held still ≥ `HOLD_THRESHOLD_MS`; FleetOverlay draws an expanding ring there (pointer stamps are `Date.now()` on both paths, so the renderer polls with `Date.now()`). The panel's command seam is plugged at boot by `fleet/installFleetCommandSenders.ts`. Locks: `tapAction.test.ts`, `commandPointerRouter.test.ts`, `FleetOverlay.test.ts`, `installFleetCommandSenders.test.ts`, `protocol.test.ts`.
- `render/FleetOverlay.ts` is ONE screen-space `Graphics` (order lines, drag box, order flash, hold cue, pick previews; no ship marker: that is `SelectionBracket`) — keep it one draw call (fleet-fight sits near the draw-call budget); nothing per ship. Locks: `fleetSelection.test.ts`, `FleetOverlay.test.ts`, `SelectionBracket.test.ts`, `store.selection.test.ts`, `contextMenuPlacement.test.ts`, `protocol.test.ts`.
- **The selection markers and the overlay are drawn in the Pixi ticker, right after `camera.tick`** (`PixiRenderer.drawFleetOverlay`), never in `update()`: `update()` runs before the frame's camera tick, so a screen-space overlay projected there lags one frame of camera motion (markers ~20 px off their ships during a pan, then the ships "snap in"; RTS review 2026-11-14). Any new screen-space overlay that follows world objects must project at the same point. Lock: `tests/e2e/fleet-overlay-camera.spec.ts` (DEV hook `__eqxFleetRingProbe`, `?worker=0`: first selection marker's drawn centre vs its ship sprite's screen point, captured in the ticker).
- **Take controls answers the swap's join handshake.** The server reclaims a parked hull through `pendingJoin` (`isActive=false` until `client_ready`); `sendClientReady` is latched once per room join, so the pilot-swap branch of the `welcome` handler sends `client_ready` itself. Without it the flown hull stayed "joining" for the 30 s watchdog (no own-ship energy / fire-control / wallet slices, hidden from other players). Lock: `tests/e2e/rts-take-controls.spec.ts`. The server keeps a reclaimed hull in OTHERS' snapshots through the handshake (`PendingJoinRecord.inWorld`), so their clients re-key it instead of dropping it (lock `tests/integration/sectorRoom/pilotSwapVisibleToOthers.test.ts`). The camera glide ends on the LIVE follow target (`Camera.tick`), so follow takes over without a jump.

- **Squads + order lines (slice 15a).** The renderer cannot read `fleet/fleetStatus.ts` (it may be in a worker), so `gameRafLoop` posts a compact model via `IRenderer.setFleetOverlayModel` (worker `SET_FLEET_OVERLAY_MODEL`; built by `fleet/fleetOverlayModel.ts`, only when the status version moves). Per ship: `id, squadId, orderKind, destX/destY?, targetId?, escortId?, route?`, from the status fields `squadId`, `orderKind`, `orderX`, `orderY`, `targetId` (attack only), `escortId`, `route` (route/escort only while no direct order runs). Selection (`fleetSelection.ts`): a tap selects the WHOLE squad, a tap on a member of an exactly-selected squad narrows to that ship (`tapSelectOwn`), a box selects every squad it touches and shift adds a whole squad (`expandToSquads`); shift on a selected ship still removes just it. `FleetOverlay` draws, for SELECTED ships only, lines to the move destination, the attack target's current mirror pose (`resolveEntityPos`, alloc-free `swarm-<n>` parse), the escorted ship and the patrol loop: one stroke per colour on the same Graphics, capped at `MAX_ORDER_SEGMENTS` (256). Locks: `fleetSelection.squads.test.ts`, `FleetOverlay.orders.test.ts`, `fleetOverlayModel.test.ts`, `protocol.test.ts`.

#### RTS command view — the default; Command / Fly (slice 10)

- **Normal galaxy play starts in COMMAND view** (owner 2026-11-14): free camera over your fleet, every ship AI-flown. `buildJoinSpec` adds `startMode` via the pure `app/startMode.ts` (`resolveStartMode`: join-option override → `?startMode=` → room default; `command` only for real `galaxy-*` rooms, never `galaxy-test` / engineering rooms; none for a spectator join). "Pilot that ship" from the galaxy map (`useShipSwapDispatcher`) sends `fly`. The join itself runs the normal ship handshake (readiness unchanged); at the arrival flip the server parks the hull and sends `control_mode` → `ColyseusClient.enterCommandFromServer` (flip to `spectator`, then the same local drop as a toggle). Until the flip the camera follows the pre-arrival local ship, whose drawn pose can be far from the hull (a re-join seeds it from the pose-less schema at (0, 0) and it glides in), so the flip arms `commandArrivalWatch` (`net/fleetWarpFollow.ts`, the fleet-warp arrival watch, frame only, no re-select): after the settle window the camera glides to the hull unless it is already mid-view (`arrivalNeedsGlide`). Without it the hulls sat off screen and click / box select found nothing. E2E helpers `launchTestClient` / `launchGalaxyTestClient` pass `startMode=fly`.
- **Names:** the stored field stays `pilotMode` (readiness gate, `setSpectator`, e2e probes, ~70 sites); the player-facing `ControlMode` (`fly` | `command`) is the pure selector `selectControlMode`. Never store it twice. Before a join the store reads `fly`. A join that sends `startMode: 'command'` also sets the discrete `pendingCommandStart` (`app/gameSurfaceConnectFlow.ts`), so `selectControlMode` reads `command` from the start while `pilotMode` stays `pilot` for the readiness gate; any `setPilotMode` (the `control_mode` flip, a pilot swap, death, teardown) clears it. The toggle is hidden until the HUD is up (`useShouldRenderHud`), never over the loading screen (owner smoke: the Helm showed Fly over the loading screen, then the player arrived in Command).
- **Toggle** (`PilotSpectatorToggle`, test ids unchanged: `spectator-toggle` = Command, `pilot-toggle` = Fly): Command → `sendCommand` (`command` message); Fly with exactly one own parked ship selected takes it, else opens the own-ship menu. **Double tap / click** an own parked ship in command view (`render/input/doubleTap.ts` in `PixiRenderer.commandTap`) → `RendererFeedback.takeControlsSeq/takeControlsId` → `gameRafLoop` → `fleetCommands().takeControls`. Death still drops to command view. There is no separate mode label: the toggle shows the active mode (owner 2026-11-22). Locks: `startMode.test.ts`, `PilotSpectatorToggle.test.tsx`, `doubleTap.test.ts`, `ColyseusClient.commandJoin.test.ts`, `gameRafLoop.orders.test.ts`, `protocol.test.ts`, `tests/e2e/spectator-mode.spec.ts` (command-view join).
- **Fleet warp:** in Command view "Warp here" sends the ONE selection as `engage_transit.shipIds` (`app/fleetWarp.ts`; nothing selected ⇒ disabled + "Select ships to warp"; Fly mode unchanged). The commander follows through the existing `transit_ready` handler (an `if` skipping only the local-ship trip, `net/fleetWarpFollow.ts`) and the arrived ships are re-selected via `IRenderer.selectFleetShips`; never a second room-change path. Guide: [fleet-command §4b](../../src/client/fleet-command.md); E2E `rts-fleet-warp.spec.ts`.

#### RTS command view — AI-flown hulls are ordinary ships (RTS Part A S3)

- **ONE ship list.** A parked / AI-flown hull (wire `isActive=false`) is an ordinary `mirror.ships` entry under its shipInstanceId (`shipMirrorKey`); `RenderMirror.lingeringShips`, `LingeringPredBodyManager`, `lingeringSprites` / `updateLingeringShips` / `decideLingeringSpriteAction`, the 0.75 alpha and the `linger-` client body ids are DELETED. Never add a second hull map or a fallback lookup.
- **Prediction = the remote-ship path.** The router (`snapshotShipRouter`) re-keys `snap.states` (hull states ride under the sid), seeds a hull's entry (pose, owner, `isActive`) and drops a hull missing from a snapshot through `dropRemoteShip` (hull lifetime is the router's; `syncMirror`'s departed sweep skips parked hulls and never purges hostility for them). Bodies: `spawnRemoteShipBodies` (per snapshot, every remote ship) → `ensureRemoteShipBody`, then `preResetRemoteShips` / `applyRemoteInputs` / `computeRemoteLerpOffsets` / the `updateMirror` offset loop, exactly like another pilot's ship. With no reconciler (command view is the default) `handleSnapshot` still runs `preResetRemoteShips` + the offsets (it used to teleport remote bodies with frozen turrets).
- **B2 — one spawn rule:** a remote body (pilot or hull) spawns only from a real SNAPSHOT pose: `ensureRemoteShipBody` takes the snapshot ship-state type; `syncMirror` (schema: no pose) never spawns a body or writes pose onto an existing entry, and `tryInitPredWorld` no longer back-spawns remotes. Locks: `ColyseusClient.lingeringJitter.test.ts`, `spectateOwnHullDrawnPose.test.ts`.
- **Shared apply paths:** level (`applyShipLevels`), activated mounts (`applyActivatedMounts`), mount angles (`preResetRemoteShips`), flames (`thrustingIds` / `boostingIds`, S2), shield (`applyParkedHullShieldDown`, parked hulls only; an active ship's stays event-driven). Drawn by `shipSpriteUpdater` (kind change ⇒ rebuild via `decideShipSpriteAction`, fallback kind until the schema brings one).
- **Locking:** another player's ship is lockable whoever flies it: the lock line, `lockSelected`, `contactRows` and `useTargetLock` key every ship `p:<mirror key>` (a hull's shipInstanceId) and skip only `isOwnedByMe` (the ship you fly + your fleet); the server resolves both (#15, [fire-control](../../src/client/fire-control.md)).
- **Radar, far-zoom icons, labels (owner decisions):** a ship an AI pilot flies shows like any ship. Radar: every ship is a `player` contact (the retired `lingering` category is stripped from old saved prefs by `RadarPrefsSchema`), your own fleet in `OWN_SHIP_COLOUR` (the far icons' "you" white), others in the player colour. Far-zoom icons: every ship, yours (`isOwnedByMe`) as own. Labels: friendly ships (the ship you fly + your fleet; the client has no alliance carrier) carry none; another player's AI-flown ship (`isParkedHull`) gets the AI pilots' rule (`formatAiShipCallsign`, drone style, off with NPC callsigns); a pilot keeps their name. Labels configurable later (TODO). Locks: `HaloRadar.ships.test.ts`, `FarZoomIcons.test.ts`, `Labels.test.ts`.
- **Gates that keep pre-S3 behaviour** use `isParkedHull` (`render/shipOwnership.ts`, #17): `drawWarpFx`, `pickEntity` (kind `'lingering'`), `isOwnShipPresent`, `localCameraKey`, `PilotSpectatorToggle`, `EntityStatsPanel`, `data-ship-positions` vs `data-lingering-positions`. The ship counter counts every ship.
- **Seamless hand-over (take / let go of the controls, any pilot):** a key change is ONE op, `ColyseusClient.rekeyShip(from, to)`: it MOVES the same entry object, its body (remote state carried; to local: dropped before `tryInitPredWorld`; from local: becomes a remote body) and per-ship prediction maps, and queues the pair on `mirror.pendingShipRekeys` (one-frame trigger, `perFrameTriggers`). Callers: welcome (`rekeyOwnShipFromHull`), Command / Spectate (`dropLocalShipForCommand`; `shipMirrorKey` keys the own ACTIVE entry while spectating by shipInstanceId), and the router / `syncMirror` via `net/shipRekey.ts` `findRekeySource` (entries carry `shipInstanceId`). `PixiRenderer.rekeyShip` moves sprite, art handle, turret cluster, health bar, label, FxEngines, FxShields, selection (`render/shipRekey.ts` `moveKey`) before the sprite pass. Never drop + recreate a re-keyed ship. Locks: `ColyseusClient.seamlessRekey.test.ts`, `render/shipRekey.test.ts`, `tests/e2e/rts-take-controls.spec.ts` (DEV `__eqxShipVisualProbe`, `?worker=0`).
- **Collision ids:** the server worker keys a hull body `linger-<sid>`; `collision_resolved` maps it to the bare sid in ONE place (`shared-types/shipBodyIds.ts` `wireShipBodyId`). Two-sided lock: `tests/integration/sectorRoom/lingeringHullCollisionIds.test.ts`.
- Turn smoothing lock: `remoteShipTurnSmoothing.test.ts` (steady turn ≤ 1.25 ticks of rotation per frame; angvel-0 contrast; lookahead cap).

#### RTS command view — fleet panel (slice 14)

- **Status** lives in the module singleton `fleet/fleetStatus.ts` (`applyFleetStatus(rows, {replace?})`, `getFleetStatus(id)`, a version counter), polled by `useFleetStatusVersion` at ~3 Hz, like `selectionStats`. Never Zustand, no positions. Its only writer is the `fleet_status` handler (`fleet/fleetStatusIngest.ts`, registered in `ColyseusClient`): zod-parse, decode the tuples, `applyFleetStatus(rows, { replace: true })`. Rows also carry `orderX`/`orderY`, `route`, `escortId` and `shieldPct` (shield stays here: no per-ship shield carrier for parked hulls). Hull % is NOT a status field: `syncMirror` copies room-state `health`/`maxHealth` onto every ship entry (`net/shipSchemaHealth.ts`) and the panel reads it there (polled with the status); the tuple's hull and morale slots are retired, never filled. Locks: `fleetStatusIngest.test.ts`, `ColyseusClient.shipHealth.test.ts`, `fleetStatusMessages.test.ts`.
- **Commands** go through `fleet/fleetCommands.ts`: `setFleetCommands(partial)` plugs in the network senders (`setMode(ids, mode)`, `setStance(ids, stance)`, `stop(ids)`, `formSquad(ids)`, `disbandSquad(squadId)`, `takeControls(id)`); all are no-ops until then except `takeControls` (`sendPilotShip`).
- **Pick on the map (slice 14b).** Patrol / Escort / Retreat don't send at once: the button sets the discrete Zustand `fleetPick` (`{kind, points, doneSeq, undoSeq}`; starting one closes the right panel), the left strip swaps to its route doing-tools (`layout/routeStripItems.tsx`, UI plan U3-3: the pick icon with the plain hint as tooltip, ✓ / undo for a patrol, ✓ = back to post for a retreat, ✕; icons only; a Move pick keeps the fleet section with Move pressed), and an `App.tsx` effect pushes the kind via `IRenderer.setFleetPick` (worker `SET_FLEET_PICK`). The POINTS stay in the renderer (`render/input/fleetPick.ts`, pure, fixed `Float64Array`); while a kind is set, `PixiRenderer.applyPickRouterAction` routes every tap to `pickTap` (`decidePickTap`) and never changes the selection or draws a box. Patrol: each tap adds a waypoint (cap 16), FleetOverlay draws the closed loop + dots + line-drawn numbers on its one Graphics; Done (✓ → `doneSeq` → `commitFleetPick` / worker `COMMIT_FLEET_PICK`, Enter, or mouse right-click) needs 2+ points; undo (→ `undoSeq` → `undoFleetPickPoint` / worker `UNDO_FLEET_PICK_POINT`, `pickUndoPoint`) drops the last point. Escort: the next tap on an own ship NOT in the selection. Retreat: the next tap is the point; ✓ (back to post) sends retreat with no point (the server's default: the post). Escape / ✕ / an emptied selection / leaving command view end it. The renderer publishes `fleetPickPoints` (mirrored to Zustand on change) and `fleetPickSeq` + `fleetPickResult`; `gameRafLoop` sends each result once via `fleetCommands().setMode(ids, mode, {route | escortId | x,y})`. `set_mode` carries optional `x`/`y` (the retreat point; the server passes them only as a pair). Locks: `fleetPick.test.ts`, `fleetPickView.test.ts`, `FleetOverlay.pick.test.ts`, `FleetPanel.test.tsx` "fleet map picks", `routeStripItems.test.tsx`, `gameRafLoop.orders.test.ts`, `protocol.test.ts`, `fleetCommandMessages.test.ts` (retreat point).
- **UI:** quick orders are the left strip's fleet section (`layout/fleetStripItems.tsx`: Order / Stance `EqxStatusFlyout`s, Move (a one-point move pick, tap rule T3) and Stop; speed is in the ⚙ Orders panel), shown for own ships in Command; a pick goes through `resolveFleetCommands`, the panel's path (Patrol / Escort / Retreat start the map pick). The Orders panel (`panels/OrdersPanel.tsx`, `rightPanel = 'orders'`, opened by the strip's ⚙ or the rail's Fleet item) holds Order / Stance / Speed as `EqxSegmented`s: a pick is a draft (amber via `appliedValue`) until Apply, which sends only the changed fields (`panels/ordersDraft.ts`) and folds the panel; Stop, squad and Take controls send at once; plus the ship list; a running map pick shows its tools on the left strip (above). The touch sticks are mounted only while flying, so the strip never meets them. Rows show kind names and `describeActivity` text (`fleet/fleetView.ts`), never ids. Locks: `fleetStatus.test.ts`, `OrdersPanel.test.tsx`.

## History

- 2026-11-28: Formation picker (formations F4): Move carries an optional shared `shape`; Command's touch do-hexes get a Formation hex behind More that opens the four shapes (owner plan: Wedge default).

- 2026-11-28: Command view fleet lock marks: `fleet_status` slot 14 carries each AI-flown ship's locks (from the AI pilots' `LockSubsystem`); `FleetOverlay` draws a thin own-fleet line to each, dashed while acquiring, solid when locked (owner decision).
- 2026-11-30: Ship intent S3: the white lock marks give way to red Target lines for selected own ships (solid + arrowhead while firing, dashed before); `fleet_status` slot 16 carries a gone Target's last-seen point, drawn as a 2 s fade to an amber cross; the Course line ends in a ring (owner-approved plan).
