# Production chains

Plan `soft-leaping-truffle` v3. Bases stop being power, storage and turrets in different sizes. Each base runs part of a chain from ore to machinery, and bases trade what they make. This page covers the chain's data (phase P1) and lists what each later phase adds.

Code:
- [src/shared-types/goods.ts](../../src/shared-types/goods.ts)
- [src/shared-types/economy.ts](../../src/shared-types/economy.ts) (`BASE_PRICES`)
- [src/shared-types/recipes.ts](../../src/shared-types/recipes.ts)
- [src/shared-types/asteroidResources.ts](../../src/shared-types/asteroidResources.ts)
- `structureUpgradeGoods` in [src/core/leveling/structureLevel.ts](../../src/core/leveling/structureLevel.ts)

## The chain

| Stage | Goods | Made from | Made at |
|---|---|---|---|
| 0 Raw | minerals, salvage, ice, gas, crystal | asteroids (rock / ice / crystal-veined), nebulae, wrecks | Miner, Gas Collector, Deep Core Rig |
| 1 Refined | alloy, fuel, polymer, silicon, provisions | minerals → alloy; ice → fuel; gas → fuel + polymer; crystal + minerals → silicon; ice → provisions | Smelter, Reclaimer, Refinery, Silicon Works, Hydroponics, Ore Processing Complex |
| 2 Components | components, electronics, munitions | alloy + polymer; silicon + alloy; alloy + fuel | Fabricator, Munitions Works |
| 3 End products | machinery, consumer goods | components + electronics; electronics + polymer | Assembly Plant |
| 4 Exotic | Robot Core | robot loot only | an input to the huge structures |

Every good has a use besides selling it:

| Good | Use |
|---|---|
| fuel | Reactors burn it for power |
| provisions, consumer goods | Habitat stations consume them |
| munitions | Ammo for missile turrets, autocannons and mine layers. Lasers only use power. Munitions are light (0.1 per unit) and one unit covers many shots |
| alloy, components, machinery | Upgrading a structure to level 3, 4 and 5 (`structureUpgradeGoods`) |
| components, electronics, machinery, Robot Cores | Making packed structures |

## Rules (locked by `src/shared-types/recipes.test.ts`)

- **The value ladder.** Every recipe returns 1.2–1.6× the value of its inputs at `BASE_PRICES`. Each step is worth running, and none prints money. The test is the authority over the prices, not the table in `economy.ts`.
- **Value per weight rises by stage.** The stage medians must not fall, and end products must be at least 4× raw goods. Hauling products pays more per trip than hauling ore.
- **No orphans.** Every good is made by a recipe or comes from extraction or loot (`GOOD_SOURCES`). Every good is used by a recipe or has another use (`GOOD_SINKS`).
- **Blueprints.** Recipes whose main output is stage 2 or later need a blueprint loaded in the processor; refining doesn't. Blueprints belong to the Living World plan (`peppy-jumping-pinwheel`). Its `applyBlueprint(recipe, bp)` scales inputs, outputs and cycle time.
- **Append-only.**
  - `GOOD_IDS` is persisted in hold JSON.
  - `RECIPE_IDS` will be a structure's `recipe` byte.
  - `ASTEROID_RESOURCE_IDS` will be an asteroid's wire byte.

  Append to these lists; never reorder or remove (the same contract as invariant #11).

## How production runs (P2b)

Code: [src/server/structures/ProductionSubsystem.ts](../../src/server/structures/ProductionSubsystem.ts), status bytes in [src/shared-types/production.ts](../../src/shared-types/production.ts).

1. **The network's storage is the warehouse.** A processor draws from the same-owner operational storage in its grid component: the Capital bank (minerals), Cargo Bays and Freight Docks.
2. **Start a cycle:** take the recipe's inputs, all or nothing. If one is missing, the processor is **starved**, and room state says which good it is waiting for.
3. **Run:** one step per powered pulse. With no power it pauses (**unpowered**); inputs it already holds stay held. An idle processor only starts (or resumes) when the grid can take its step up to full draw (`canTakeFullDraw`, batteries counted as in the battery pass); otherwise it holds a steady **unpowered** and its row reads unpowered (`structureReadsPowered`), so the card and the PWR line agree. The owner throttle lowers the full draw, so a throttled processor can run on a grid that can't carry it at 100 %.
4. **Finish:** put the outputs into storage, all or nothing (minerals fill the Capital bank first, other goods fill holds by weight). With no room it stays **blocked** until there is space.

Other rules:
- **Scarce inputs are shared round-robin.** The starting processor rotates each pulse in a fixed order, so results are deterministic.
- **Storage is updated in place,** like mining and construction, and `StorageService.flushDirty()` persists it on the same pulse.
- **The recipe choice and a cycle in progress survive a restart.**
- **Changing recipe mid-cycle** hands the loaded inputs back, or refuses the change if they no longer fit.
- **Blueprints:** a recipe with `blueprintRequired` runs only with a matching blueprint in the processor's slot (`recipe:<id>`, or `structure:<kind>` for a pack recipe).
  - **Load and unload:** the owner sends `load_blueprint`, which takes the best one from base storage (an original first, then the highest quality), or `unload_blueprint`. Each move is ONE hold group, and the slot persists as the `bpslot:<uid>` hold. Bound NPC blueprints can't be unloaded.
  - **Effects:** Living World's `applyBlueprint` trims the inputs. A copy spends one run per cycle and leaves the slot when used up. Output quality gives a chance of one extra unit per goods output, rolled deterministically per processor and cycle. A packed structure carries the quality.
  - **Destruction:** a destroyed processor spills its (unbound) blueprint.
- **Rock chunks** (owner 2026-11-17). A refinery set to **Break down rock chunks** (`refine_rock_chunk`, a recipe with `chunkInput`) takes ONE rock chunk (a packed `chunk:rock` item, moved like any other cargo) from the network storage by its `uid` instead of goods, and keeps it loaded (`rec.prodChunk`, persisted with the cycle). Each cycle (10 pulses) pays out up to `CHUNK_REFINE_BATCH` (5,000) units of the chunk's hidden ore (`OreDraw.chunkYield`), all or nothing, until it is empty; a huge chunk drains over many cycles instead of jamming a full store. With no chunk it is **starved** ("Waiting for a rock chunk: bring one to your Capital": the status says where to bring one; the Capital takes it by hover drop since structure-shapes S9); changing recipe hands the chunk back whole with the ore it has left. The recipe has no goods inputs or outputs, so the value-ladder and stage rules skip it (`recipes.test.ts`). Locks: `ProductionSubsystem.test.ts`, `production.test.ts`, `SectorPersistence.structures.test.ts`.
- **Default recipe.** A processor with no recipe picked runs `defaultRecipeFor(kind)`: its first recipe in catalogue order, unless the kind has an entry in `DEFAULT_RECIPE` (`shared-types/production.ts`; the catalogue is append-only wire format, so its order is never the way to change a default). A new **Refinery starts on Break down rock chunks** (owner 2026-11-21); ice and gas are one Change away. Lock: `ProductionSubsystem.test.ts` "a freshly built refinery starts on Break down rock chunks".
- **Cost:** 60 smelters with 20 storages take under 0.3 ms per pulse, locked by `ProductionSubsystem.test.ts`. Processors in one component share a single network lookup.
- **Wire:** room-state bytes `recipe`, `prodState` and `prodMissing`, sent only when not 0 (#16). Late joiners read them from the join payload. `prodFrac` (one byte, `encodeProdFrac` / `decodeProdFrac`, 0..255) carries the loaded cycle's progress, so the Shipyard's build clip poses at the real point on join; the client advances it with game ticks between updates. `prodBay` (`encodeProdBay` / `decodeProdBay`) carries the Shipyard's slipway bay (low 3 bits) and builds queued behind it (bits 3..5); the client decodes them onto the row (`prodBay`, `prodQueued`), prints the hull at `shipyardBayKeel(bay)` with the gantry over it, and outlines queued builds faintly in the next bays (`structureStyleC.shipyardBuild.ts`). The slip is baked with bay marks.

## Active power: full draw only while working

User ruling (2026-11-01): "not everything should drain full power all of the time. Only when actively processing material should it draw full power. If it's idle it won't… They should draw a small amount when idle, just not full."

- **The rule** lives in one shared function, `structureDraw(powerConsumption, drawFull)` in [src/shared-types/structurePower.ts](../../src/shared-types/structurePower.ts). A structure draws its full `powerConsumption` while ACTIVE and `IDLE_DRAW_FRAC` (0.2) of it otherwise. The server's grid view and the client's grid mirror both call it (#15).
- **What counts as active:**

  | Structure | Active while |
  |---|---|
  | Processor (Smelter, Fabricator, …) | its cycle is running (`prodState === running`) |
  | Drill (Miner, Deep Core Rig) | it has an asteroid to mine |
  | Gas Collector | it is gathering (nebula sector, powered) |
  | Turret (every kind) | it has a target |
  | Research Lab | its job is advancing |

  Everything else (connectors, storage, shield pylons and gates) never becomes active, so it always draws the idle trickle. Pylons hold their walls on it; a hit on a wall is paid from the grid surplus and then from batteries, so batteries remain a real strategy.
- **The server decides.** `StructureGridSubsystem.setActive(rec, active)` flips `rec.drawFull` and adjusts the structure's grid component by the difference with `Grid.adjustDraw`, an O(1) update with no topology rebuild. The flag rides room state as `STRUCTURE_FLAG_DRAW_FULL` (64), so the client's power readouts and the inspector match.
- **Brown-outs alternate.** A grid that only affords its structures idle powers up, a structure starts working and draws full, the grid goes negative, the structure drops back to idle on the next pulse, and so on. Batteries cover the gap: that is what they are for. Processors no longer do this: an idle one starts only when the grid can take its full draw (see "How production runs"); it used to flip a Shipyard on a starter base (Capital + Connector + Shipyard, +14 idle) between "No power" and "UNPOWERED · Running" every second (lock: `ProductionSubsystem.gridPower.test.ts`). Drills, Gas Collectors and Research Labs still alternate.
- **The generator sizes for expected use.** `growBase` prices power at `expectedDraw(kind) = cons × (u + (1 − u) × IDLE_DRAW_FRAC)`, with utilisation `u` from `EXPECTED_ACTIVE` (processors 0.6, drills 0.8, turrets 0.15), and adds two extra batteries to fenced bases. So NPC bases don't build power for every machine at 100 % at once (`BASE_GROWTH_VERSION` 3).
- **Locks:** `StructureGridSubsystem.test.ts` (brown-out alternation, battery recovery, overdrawn turret), `structureMining.test.ts` and `structureTurret.test.ts` (integration: alternating drill, a drilling miner overdraws a turret), `researchLab.test.ts` (a lab draws full only while its job runs), `growBase.test.ts` (power ≥ 0 at expected draw).

## NPC bases in the galaxy (T1)

Every galaxy sector grows its own NPC base when its room is created (`seedGalaxyBase` in `bases/NpcBaseSubsystem.ts`, enabled for every galaxy room by `resolveSectorConfig`):
- **Profile and growth.** `contextForSector` → `baseProfileFor` (tier, role, wealth, level cap, fence) → `growBase`. The seed is `hashString(sectorKey)`, so a sector's base is stable across restarts.
- **After the restore.** Seeding runs AFTER the sector snapshot restore, so saved player structures and parked hulls are already in place and always win the space.
- **Site.** The pure `chooseBaseSite` (`src/core/bases/baseSite.ts`) scans the sector on a 250 u grid for a Capital position where the whole base, plus a 250 u margin, fits inside the sector and touches no player structure or parked hull. It prefers the fewest asteroids, then the site farthest from the origin (where players spawn). Asteroids under the chosen footprint are cleared quietly (no destroy event). In a sector with a macro-terrain cut field the base must also lie inside its pocket's rock-free clearing (`within: pocketClearing(...)`): the square search alone reaches past the outer base pocket's 6500 u clearing at its corners (`baseClearingFit.test.ts`). In a deck room the extent is the base's plate extent (`deckExtent`) and only plate centres are tried (`deck` option), so the empty deck is reserved and cleared too.
- **Spawns.** A fresh spawn that would land inside any structure's box is moved to the nearest clear point (`nearestClearPoint`, 120 u clearance). A citadel (≈6,000 × 6,400 u) can't avoid the origin in a 10,000 u sector, so this matters.
- **Several bases per sector.** `galaxyBasePlan` (`src/core/bases/galaxyBases.ts`) gives a sector one to three bases:
  - **base 0** is the original (same seed and id `b0`), so no existing base moved;
  - **extra bases** have their own seed, a DIFFERENT role from the bases already there, and their own owner (`npc:<side>:b<i>`), so they have separate grids and trade by convoy;
  - a **stronghold or citadel** holds its sector alone (a citadel takes most of the sector), so extras are only outposts or settlements;
  - the **NPC total** stays within `NPC_STRUCTURES_PER_SECTOR_MAX` (400, counted by tier ceilings);
  - each later base keeps `NPC_BASE_GAP` (900 u) clear of the earlier ones, for bastions, minefields and traffic.
- **Not persisted.** A restart regrows the bases. **Kill switch:** `EQX_DISABLE_NPC_BASES=1`.

Today's galaxy (seeded): 21 original bases (13 outposts, 6 settlements, a stronghold at andromeda-rim, a citadel at bloomgate), plus extra bases in 9 sectors (deepcurrent holds three). All are trader bases.

Locks:
- `baseSite.test.ts`: site rules, and every real sector's base fits its sector;
- `galaxyBases.test.ts` (core): base 0 unchanged, deterministic, roles differ, budget kept, big bases alone;
- `tests/integration/sectorRoom/galaxyBases.test.ts`: deepcurrent's three bases are each placed in full, under their own owners, apart; the bloomgate citadel is placed in full in a real room with its asteroid field; a spawn on its Capital is nudged clear (fails without the nudge); the kill switch.

## Convoys between NPC bases (T2)

**Why no off-screen economy.** Every galaxy room is created at boot and simulates when empty, so every NPC base already runs its real production pulse. The plan's `advanceBaseEconomy` (with its 2 % equivalence test) isn't needed. Trade between bases is just convoys.

**Planning** (`src/core/economy/convoys.ts`, pure; every 15 s):
- **Rates.** Each room reports its NPC bases (`SectorRoom.npcBaseTrade`, built by `npcBaseTrade` in `bases/NpcBaseSubsystem.ts`): storage stock, free space, footprint box, and per-minute use/make rates read from the base's own structures (processor recipes, Reactor fuel, ammo turrets, drills, gas collectors).
- **Need and spare.** A base **needs** an input below half of `TARGET_MINUTES` (10) of use, and is refilled to the target. It **offers** anything beyond its own 10 minutes, when that is at least `MIN_LOAD_WEIGHT` (20).
- **Matching.** `matchConvoys` serves the most-starved importer first, from the nearest exporter by galaxy hops, capped at a hauler-load (400 weight). Goods promised to convoys still on their way to pick up are not spare.

**Flying** (`src/server/economy/ConvoyDirector.ts`, process-global, 1 s loop). One convoy is one `trader-hauler`; its id prefix `hauler-convoy-` starts with `hauler-`, so every hauler rule applies.
- **Pickup.** It enters at the sector edge on the base's own side, stepped back until clear of the footprint (haulers cruise at about 40 u/s, so a far-side entry made each leg minutes long). It docks just OUTSIDE the base's box, since a fence blocks every ship and only player ships open gates, then loads in one atomic `tradeTransfer` take.
- **Outbound / transit.** It leaves at the same edge. Transit is abstract, `hopMs` (20 s) per galaxy hop; a same-sector convoy skips straight to delivery.
- **Delivery.** It enters the importer's sector the same way, docks, and unloads in one atomic `tradeTransfer` release; overflow drops as a pod.
- **Raids.** A hauler destroyed anywhere spills its hold (existing hauler rule), and the convoy ends.

**Limits.** At most 12 convoys in flight, at most 4 convoy haulers per sector, and the room's free-slot check applies. Convoys aren't persisted (neither are NPC bases); `start()` discards any convoy hold a crash left behind.

**Budgets (measured).** A planning pass over every NPC base in today's galaxy, at its worst case (every base starved of every input, every output piled up; 30 bases), takes about 0.34 ms mean and 0.96 ms p99, against the plan's 2 ms. The director keeps at most `maxPerSector` (4) live convoys in a sector, against the plan's 6. Locks: `tests/unit/convoyBudget.test.ts` and the `benchmarks/convoys.bench.ts` bench.

**Kill switch:** `EQX_DISABLE_CONVOYS=1` (also off with `EQX_DISABLE_NPC_BASES`). **Diagnostics:** `GET /dev/convoys` (phase, hauler pose, target).

**Measured live** (21 seeded sectors, first 3 minutes after boot): 9 convoys launched, 7 loaded and 4 delivered across sectors.

Locks:
- `convoys.test.ts` (needs, spare, matching);
- `ConvoyDirector.test.ts` (fake rooms): same-sector and cross-sector delivery with goods conserved and no hold left, a raid ends the convoy, crash holds discarded, entry outside the footprint, no double promise (fails without the fix);
- `tests/integration/sectorRoom/convoys.test.ts`: a real seeded base reports itself, loads a convoy hold, and a killed convoy hauler spills it.

## Regional prices (T3)

Prices depend on where you trade:
- **The factor** (`src/core/economy/regionalPrices.ts`, pure). For each galaxy region and good, the factor is `clamp(((stock + 50) / (target + 50)) ^ -0.35, 0.75, 1.5)`. `stock` is the region's NPC base stock; `target` is its 10 minutes of use (the convoy rates).
- **What moves it.** A shortage (a refinery razed, convoys raided) makes a good dearer, and a producing region's glut makes it cheaper. Moving goods from a cheap region to a dear one pays.
- **Publishing.** The ConvoyDirector recomputes the factors on its planning pass (~15 s) and publishes them (`server/economy/regionalPrices.ts`). Before the first pass, every factor is 1.
- **Applying.** `TradeDirector.quote` scales the mid price by the deal's sector: the offers board (`GET /trade/offers?sector=`, which the Trade tab sends from `currentSectorKey`), accepting a deal, and a recurring deal's re-quote all quote the same way, so the price you see is the price you get. A sector outside the galaxy (test rooms) gets factor 1.

Locks:
- `regionalPrices.test.ts`: shortage dearer, glut cheaper, balance 1, clamps, a raided region gets dearer;
- `TradeDirector.test.ts`: the board is quoted with the region's factor; an unknown sector is unchanged;
- `ConvoyDirector.test.ts`: the planning pass publishes factors from real base stock.

## Standing orders at a player's Freight Dock (T4b)

The owner of a built Freight Dock sets up to 6 standing orders (`set_freight_orders`, owner-gated; shown and edited in the cargo panel). NPC convoys fill them from real NPC stock:
- **Import** good X **up to** level N: a convoy delivers when the base's network falls below half of N, refilling it to N. The player pays the board's regional buy price on delivery.
- **Export** good X **above** level N: anything above N is offered to NPC importers; a convoy collects it, and the player is paid the board's sell price at pickup.

How it works:
- **Planning.** `SectorRoom.npcBaseTrade` also reports each player Freight Dock with orders, flagged `player`. Its "use" is shaped by its orders (`level / TARGET_MINUTES`), and its stock is limited to the ordered goods; import goods are capped at their level, so they're never offered.
- **NPC partners only.** `matchConvoys` takes an `allowPair` hook, and the director never pairs two players.
- **Clamps at planning.** A player import is clamped to what the wallet can afford and to the hourly volume; an export is clamped to the volume.
- **Atomic payment.** An export's credit is built by `tradeTransfer`'s new `extraOpsFor(taken)`, so it pays for exactly what was taken, in the same group. An import's debit rides the delivery's release group. A player who can no longer pay at delivery doesn't receive the goods.
- **Same market.** Each fill moves the galaxy market and volume (`recordDockFill`). Audit: `freight_orders_set`, `freight_order_filled`.
- **Persisted.** Orders are saved with the structure (`freightOrders` in the sector snapshot).

Locks:
- `ConvoyDirector.test.ts`: an import clamped to credits and paid on delivery (the wallet op rides the group); an export paid for exactly what was taken; never player to player; unpaid at delivery means no goods.
- `tests/integration/sectorRoom/freightOrders.test.ts`: set over the real message, shown in `cargo_state`, joins planning with shaped rates, a stranger can't set them.
- `SectorPersistence.structures.test.ts` (round-trip), `CargoPanel.test.tsx` (the editor), `tradeClientWireParity` (the sender).

## The Shipyard (Living World W5b)

The Shipyard (960 × 600 hub, 4 links, 220 power) is the hull end of the chain. Two kinds of recipe touch it:
- **`build_<hull>`** (`build_interceptor`, `build_gunship`, `build_heavy`, `build_missile_frigate`) runs on the Shipyard and needs the hull's blueprint (`blueprintProductFor` → `hull:<kind>`). Its output (`{ hull }`) launches as a real ship: the `launchHull` dep calls `HullHandOff.launchNewHull`, which makes one roster row (hull scaled by `qualityHullFactor`) and puts it in the world through the hand-off arrival path (`receiveHandedOffHull` → `restoreLingeringHulls`): a lingering hull owned by the yard's owner, parked clear of structures and ships (`landingPoint`), guarding where it parks (defensive), in their fleet whether or not they are online. If it cannot (NPC owner, full roster, no free slot, placement refused) the packed crate goes into storage as before, so planning still reserves the crate's room and a yard with full storage blocks. Locks: `ProductionSubsystem.test.ts`, `hullLaunch.test.ts`, `tests/integration/sectorRoom/shipyard.test.ts`.
  - PLAYTEST (owner 2026-11-20): `build_interceptor` costs 400 minerals only (no alloy, components or electronics), so a base with a refinery and a Shipyard can build it. Minerals come from network holds or a Capital bank. The other hull bills are unchanged.
- **`pack_shipyard`** runs on the Assembly Plant and packs the Shipyard itself.

It's a processor like any other, so active power applies: full draw only while building. The balance test (`recipes.test.ts`) skips hull and pack recipes. Their value is the bill (`hullBillValue`, `packBillValue`), not the 1.2–1.6× ladder. Full story: [docs/features/blueprints.md](../features/blueprints.md).

## Packed structures

User rulings (2026-11-01):
- **Every non-starter structure is placed from a packed item.** Placing it costs only time.
- **NPC factions make packed structures, and players mostly buy them.** Traders sell them (Living World W4, priced from `packBillValue` plus a markup).
- **They can also be looted from ships:** raided haulers and convoys, and NPC loot.

How it works:
- **Pack recipes:** `pack_<kind>` recipes, one per non-starter kind, run on a Fabricator, or an Assembly Plant for the huge kinds. They need the structure's blueprint and pay its goods bill.
- **Placement seam:** `StructurePlacementSubsystem`'s `packedGateForBuild` hook.
  - **Who it checks:** only a player's `place_structure` of a non-starter kind (`requirePacked`).
  - **Order:** it runs after the overlap rules. The packed item is consumed only after the structure is registered, so a failed spawn spends nothing.
  - **Until it's on:** the hook is injected only when packed structures can be bought (W4). Until then, every kind still builds from minerals.

## Asteroids

A sector's asteroid field mixes three kinds, weighted by the sector's galaxy `features`:

| Kind | A Miner gets (per 10 units) | More common in |
|---|---|---|
| Rock | 10 minerals | everywhere |
| Ice | 10 ice | nebula sectors |
| Crystal-veined | 8 minerals + 2 crystal | mineral sectors, black holes |

`rollAsteroidResource(u, features)` picks a kind from an injected uniform roll; the room seeds it with an FNV hash of the asteroid's id, so a restart rolls the same kinds.
- **Room options:** the galaxy sector's `features` drive the mix. A testMode room can override them with the `sectorFeatures` room option (e.g. `['nebula']` to make Gas Collectors work); integration tests also use `_internals.spawnTestAsteroid(id, x, y, r, resource)`.
- **Full storage loses the extra:** ice and crystal that don't fit in network storage are lost (the drill keeps drilling). A later pass may pause the drill instead.

## What each phase adds

| Phase | Adds |
|---|---|
| P1 | This data and its tests. No live behaviour changes. |
| P2e | Minerals at the goods scale, and goods for upgrades. The Miner makes 20 minerals a pulse (was 1000), the Capital bank holds 50,000 (was 2,000,000) and the Deep Core Rig drills 120, so what a base can afford finally limits it. The structure catalogue version went 9 → 10, so saved structures reset once (user: "Resets are fine at this stage"). Upgrades to level 3, 4 and 5 also take `structureUpgradeGoods` (alloy, then components, then machinery) from base storage when they start, all or nothing; the Upgrade tooltip names them. The bank stays the Capital's minerals: production, deposits and trade already treat it as part of the network's mineral stock, so it is one pool. |
| P2d | Ammo. Physical ordnance spends munitions; lasers only spend power (user ruling). The new **Autocannon Turret** (kinetic `autocannon` shells) and the **Missile Turret** reload a magazine of `AMMO_SHOTS_PER_UNIT` shots (8 missiles / 40 bursts, `src/shared-types/ammo.ts`) from ONE unit of munitions in base storage when empty. With none, the turret doesn't fire, and the `STRUCTURE_FLAG_NO_AMMO` room-state bit shows "NO MUNITIONS" in the inspector. The Mine Layer comes next (it needs a mine entity). |
| P2c | Extraction by resource. Each asteroid gets a kind, rolled from its sector's features and seeded by its id; it rides the swarm wire's shared subtype byte (rock = 0, so existing rocks are unchanged), and the client tints ice and crystal. Miners (and the Deep Core Rig: any kind with a `miningRate`) yield by kind: minerals to the drill's buffer as before, ice and crystal straight into network storage. Gas Collectors gather `gasRate` gas per pulse in nebula sectors. |
| P2b | Production runs. `ProductionSubsystem` steps every built processor once per 1 Hz grid pulse (see "How production runs" below). The inspector shows "MAKES <recipe> · <status>", and owners change a multi-recipe processor with `set_recipe`. |
| P2a | The 12 production kinds join the structure catalogue (appended, no version bump), with footprints, drawings, build icons and a new Industry build category. The Deep Core Rig, Ore Processing Complex and Assembly Plant are hubs with 4 links. They can be placed but don't produce yet. |
| P2 | The production structures, a processing step in the 1 Hz grid pulse, Miner yields by asteroid kind, ammo, the upgrade goods bill, one mineral pool. Packed structures arrive once Living World's packed items land. |
| D1–D2 | The base generator grows a chain for each base's role (mining outpost, refinery, workshop, manufactory, assembly works, trade hub). |
| T | Trade between bases: convoys, regional prices, Freight Dock orders. Payments go through the Living World wallet. |
| D3 | Habitat stations: the main consumers of provisions and consumer goods. |

## Base roles and the growth generator (D1)

Code: [src/core/bases/baseProfile.ts](../../src/core/bases/baseProfile.ts) and [src/core/bases/growBase.ts](../../src/core/bases/growBase.ts). Both are pure and seeded.

**`contextForSector(key)`** derives where a sector sits in its region:
- **Heart:** the sector nearest the region's hex centre.
- **Hops from the heart:** counted within the region.
- **Entry and chokepoint:** whether it is an entry (edge) sector, and whether it borders another region (a chokepoint).
- **Features:** the sector's own.

**`baseProfileFor(context, seed)`** picks:

| Choice | Rule |
|---|---|
| Tier | Outposts are the majority; citadels appear only at a region heart; edge sectors are almost always outposts |
| Role | Mining, refinery, workshop, manufactory, assembly (hearts only) or trade, weighted by features: extraction sectors mine, stations and chokepoints trade, central sectors manufacture |
| Wealth | Rises toward the heart |
| Level cap | 1–2 for outposts up to 4–5 for citadels |
| Fenced | ≥ 80 % of bases overall |

**`growBase(profile, seed, features)`** builds the base as a builder would:
1. **Buy:** the role's units, a Freight Dock, storage and turrets, within wealth and per-tier caps.
   - **Price:** each purchase costs its construction cost, its pack bill (for packed kinds), and the Solars that power it.
   - **Huge kinds:** at most one per base.
2. **Lay out:** connector rows around the Capital, with leaves above and below each row connector.
   - **Spine:** it stays bare, with relay connectors where a row gap exceeds range.
   - **Spacing:** each row gap fits the tallest leaves that can face into it: those already on the inner row's side, and the tallest still to place (leaves go biggest first, so the 600-tall Reactor and Battery Bank set only the gaps they sit in). Rows added after the leaves (bastion rows) fit the bastion guns that hang above and below a hub.
   - **Wide leaves:** on a fenced base with more than two columns a side, a leaf wider than a column (a Solar) stays off the end columns, which would push the fence out.
   - **The huge kind:** it sits on its own outer row.
3. **Power:** lay out, measure the real draw (the fence depends on the layout), and add Solars until net power ≥ 0.
4. **Fence:** a rectangle of Shield Pylons around the extent, with a Shield Gate in the middle of each side, tapped from the row ends.
5. **Bastions (fenced bases):** a fence blocks its owner's own fire, so a fenced base's turrets are NOT in the rows. From a row's end connector (never the gate row), a relay just inside the fence links, between two pylons, to a hub just outside, and up to three turrets hang off the hub. They stay on the grid and their fire never crosses their own wall. A turret with no bastion spot is left out rather than placed inside. The builder also refuses any placement on an existing link line. `BASE_GROWTH_VERSION` 6.
5. **Budget:** a base over its tier's budget spends 15 % less and regrows.
6. **On a deck (base platforms, growth option `deck`, set from the room's `deck` flag; default off):** the same build list is laid on hex plates instead of rows (`growDeck.ts`). A connector on the origin plate's centre anchors the first plate; the Capital, then each building biggest first, takes the first free slot of a laid plate (outer hexes only: a hex kind the hex centre, a small kind one of its rhombi), at exactly the point and turn the player's snap gives (`snapPlacementToDeck`), linked to its plate's anchor. When no plate has room, a connector lays the nearest bordering plate, seam-linked to its laid neighbours. Every piece passes the player's deck placement rule and the deck `canConnect`; the seeder puts the origin plate on the nearest plate centre. No deck fence yet (guns stand on the deck). `BASE_GROWTH_VERSION` 24 (row output unchanged; `growDeck.test.ts`).
   **Mostly empty (space is cheap):** a plate holds buildings on at most `DECK_HEXES_PER_PLATE` (3) of its 6 outer hexes, filled every other hex first (`RING_ORDER`; small kinds share a hex), so at least half of each plate is open floor (a citadel workshop: 57 buildings on 16 plates, 48 of 96 outer hexes; packed full it was 8 plates). **Dense in asteroid fields (slice 25):** a base whose pocket sits in a cut field's clearing (the seeder's `galaxyBaseClearing` is non-null) grows with the option `dense`, which only lifts that cap to `DECK_HEXES_PER_PLATE_DENSE` (all 6): the same layout on about half the plates, so a smaller deck to clear of rock (outpost mining 2 → 1 plates, settlement refinery 6 → 3, settlement trade 3 → 2, stronghold military 6 → 3, citadel workshop 16 → 8; same buildings). Open-space deck bases keep 3; `dense` without `deck` changes nothing. `BASE_GROWTH_VERSION` 26 (`growDeck.test.ts`, `baseSiteDeck.test.ts`, `npcDeckBase.test.ts`). **Siting:** the seeder sites a deck base by its plate extent (`deckExtent`: every plate's 7 whole hexes) with `chooseBaseSite(…, { deck: true })`, which tries only plate centres, so the rock under the whole deck is cleared and the base needs no shift onto the lattice after siting. `BASE_GROWTH_VERSION` 25 (rows unchanged; `growDeck.test.ts`, `baseSiteDeck.test.ts`).

**Locks:**
- **`growBase.test.ts`** re-checks every base against the real `placementRejection` and `canConnect`, and checks that each one is:
  - connected to the Capital and powered;
  - within its tier's budget;
  - in fewer than 4 chain stages (an outpost in at most 2);
  - deterministic;
  - true to its role (mining bases are mostly extractors, trade hubs mostly storage).

  It runs a sweep over every galaxy sector.
- **`baseProfile.test.ts`** covers the profiles.

**Consolidated kinds (D1).** Each is priced above the standard units it replaces, so only wealthy bases have many.

| Kind | Replaces | Footprint |
|---|---|---|
| **Reactor** | ~8 Solars of power (240). It burns one unit of fuel from base storage every 10 pulses, and only produces while fuelled; out of fuel, it shows "NO FUEL" | 400 × 400 |
| **Battery Bank** | 10 Batteries | 360 × 360 |
| **Storage Vault** | 8 Cargo Bays | 480 × 320 |

The generator powers bases with Reactors first, then Solars, and uses a Battery Bank where it would otherwise need five or more Batteries. Fences used to dominate small bases (a Shield Pylon draws 20 power, a Solar makes 30).

| Tier | Before the Reactor | After |
|---|---|---|
| Fenced outpost | 78 | 43 |
| Settlement | 99 | 60 |
| Stronghold | 198 | 116 |
| Citadel | 236 | 123 |

`TIER_MAX_STRUCTURES` is now 50 / 80 / 160 / 260. NPC bases need fuel stock for their Reactors, so D2 seeds it and trade (T) keeps them supplied.

## Habitat stations: the chain's consumers (D3)

Everything upstream ends somewhere. Habitat stations are where provisions and consumer goods go. (Bases are space stations; the connector spines are their roads.)

- **Two habitation modules** (build category **Habitation**), appended to the catalogue and buildable by players from packed items (a Fabricator makes them):

  | Kind | Size | Uses per cycle | Pays |
  |---|---|---|---|
  | Habitat Module | 360 × 240 | 4 provisions, 1 consumer goods (about a minute) | 300 credits |
  | Residential Spire | 240 × 240 | 2 provisions, 3 consumer goods (90 s) | 800 credits |

- **They run on the normal production pass.** A module is a processor whose recipe (`habitat_upkeep`, `tower_upkeep`) takes goods from the base's network storage like any other. The output is `{ credits: n }`, which is paid to the OWNER'S WALLET when the cycle ends (`ProductionDeps.payCredits` → `getWallet().credit(owner, n, 'city_taxes')`). Credits never land in a hold.
- **A habitat station with no goods starves.** It reports what it's missing and pays nothing, the same `starved` state as any processor; that is how a starving city "shrinks its wealth". Its power draw drops to the idle trickle too.
- **Balance.** Taxes are valued at 1 per credit in the value-ladder test, so a habitat station returns 1.29–1.30× the goods it uses, inside the 1.2–1.6× band every other step obeys.
- **NPC habitat stations.** `colony` is the base role (internal id). It is never an outpost and favours the wealthier middle and heart of a region. A colony grows habitats (plus towers and a Hydroponics Bay from settlement size up). Its provisions and consumer goods show up as `uses` in `npcBaseTrade`, so convoys bring them in. An NPC base has no wallet, so its city simply consumes; that consumption is the sink that pulls end products through the chain. `BASE_GROWTH_VERSION` 4.
- **Locks:**
  - `recipes.test.ts`: the habitation recipes, taxes in the value ladder;
  - `ProductionSubsystem.test.ts`: pays per cycle, starving pays nothing;
  - `growBase.test.ts` / `baseProfile.test.ts`: colony character, never an outpost;
  - `tests/integration/sectorRoom/stationTaxes.test.ts`: a fed habitat pays the owner's wallet; a starving one shows `starved` in room state.

## NPC bases in the game (D2)

Code: [src/server/bases/NpcBaseSubsystem.ts](../../src/server/bases/NpcBaseSubsystem.ts). The `npcBases` room option takes specs like `{ baseId, role, tier, seed, x, y, features }`.

`seed(spec)` grows the base with `growBase`, then:
- **Place:** each structure goes through the real `StructurePlacementSubsystem` (`skipAutoConnect`), owned by `npc:<side>:<baseId>`.
- **Link:** the generator's edges are applied with `connectExplicit`, which re-checks the real `canConnect`.
- **Build:** every structure is built at its level, with its HP at the leveled maximum.
- **Set up processors:** their recipes, plus a BOUND faction blueprint (an original that can't be unloaded) where the recipe needs one.
- **Gates:** they open for anyone not hostile.
- **Stock:** an hour of Reactor fuel, munitions for ammo turrets, and 20 cycles of each processor's inputs.

Then the real systems run: power, batteries, fence, turrets, production. NPC structures aren't persisted; a restart regenerates them from the seed.

**Test rooms:** `npc-base-outpost` (mining), `npc-base-settlement` (refinery), `npc-base-stronghold` (manufactory, with a Mine Layer), `npc-base-citadel` (assembly works) and `npc-base-colony` (a habitat station, D3). Each has `filterBy(testId)` and spawns the pilot south of the fence.

**Lock:** `tests/integration/sectorRoom/npcBases.test.ts`.
- Every structure is placed, NPC-owned, built and reachable from the Capital through the live grid, with zero rejected placements or edges.
- After pulses, Reactors are fuelled and processors run.
- Gates are open, and manufactory blueprints are bound originals.

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

- **`ProductionSubsystem` (`structures/`) runs on the 1 Hz grid pulse,** after the grid pulse and BEFORE `storage.flushDirty()`. It mutates storage holds and Capital banks in place; the flush persists them.
- **Inputs are taken when a cycle starts (all or nothing), outputs are put when it ends (all or nothing).** A processor never makes value from nothing, and a partial put changes nothing.
- **Status rides room state:** `recipe` / `prodState` / `prodMissing` bytes, assigned only on change (A2 rules). `set_recipe` is owner-gated.
- **Build count UI:** the building Settings section's Build page (page id `production`) (`StructureSettings`, in the Details panel; kinds from `makesThings` in `structureSettingsProduction.ts`: processors with a non-credits output) shows the recipe and `prodCount` as "N left" / "Done" / "Forever". Minus / plus / ∞ re-send `set_recipe` (same recipe) with `count` = left ∓ 1 (min 1, max `MAX_BUILD_COUNT`) or no count (forever). The wire carries only outputs left, not the total asked for. For a hull yard (any processor with a recipe whose product is `hull:<kind>`, i.e. the Shipyard) the tab is pictures instead (`structureSettingsBuild.tsx`): a queue strip read from the row (the head as a `HullTile` with its `prodFrac` fill and a ×N / ∞ / Done badge, then each `prodQueue` entry), a ∞ toggle, and a grid of `HullTile`s with `CostChips` (the recipe bill as cargo icons). Hulls mix freely through `edit_recipe_queue` (`sendEditRecipeQueue`): tap a tile = `add`, hold 500 ms = five adds (capped so head + queue stay within `MAX_RECIPE_QUEUE`); tap a strip item = `remove` at its index (0 = head); ∞ = `repeat` on / off. Two `set_recipe` fallbacks remain for a yard not yet in queue mode: a lone head with a plain count taps one fewer (stops at 1), and a plain forever count turns off as one build. A tile is locked when its blueprint is neither in the slot (`bpProduct`) nor in network storage (`bpAvailable`); a loaded head is building and never shows the lock. `HullTile` is the one hull tile, shared with the Hangar. Lock: `StructureSettings.test.tsx`, `HullTile.test.tsx`, `recipeQueueClientWireParity.test.ts`.
- **Recipe queue (mixed lists, e.g. a Shipyard building interceptor, gunship, interceptor):** `rec.recipe` stays the head; `rec.prodQueue` holds the entries after it, each ONE build, at most `MAX_RECIPE_QUEUE` counting the head. It rides the build count: in queue mode the head has `prodCount = 1`, and once a completed cycle's output is stored `advanceRecipeQueue` (`structures/productionQueue.ts`) pops the next entry into the head (repeat, `rec.prodQueueRepeat`: the finished head goes to the back first). The head never changes mid-cycle; removing the head goes through `setRecipe` (a loaded cycle hands its inputs back, refused if they don't fit). `edit_recipe_queue` (`add` / `remove` / `repeat`) is owner-gated like `set_recipe`, which clears the queue. **Wire:** two uint32 row fields, `prodQ0` (queued entries 0..3) and `prodQ1` (entries 4..6 in its low three bytes, the repeat flag in bit 31), each byte an `encodeRecipe` value (0 = empty); scalars, so the row-skip dirty hook needs nothing new. The client decodes them in place onto `prodQueue` / `prodQueueRepeat` (`encodeProdQ0` / `encodeProdQ1` / `decodeProdQueue`, `shared-types/production.ts`). A Shipyard's `prodBay` queued count is the queue's length (capped at `PROD_QUEUE_MAX` outlines). **Save:** optional `prodQueue` / `prodQueueRepeat` on the structure row (the head stays `recipe`); `restoreRecipeQueue` keeps only known ids the kind can run, capped; an old save restores with no queue. No SQL migration. Lock: `productionQueue.test.ts`, `structureSettingMessages.test.ts`, `production.queueWire.test.ts`, `structureStateDecode.test.ts`, `SectorPersistence.structures.test.ts`, `SectorSnapshotRestore.recipeQueue.test.ts`.
- **Blueprint swap (one routine):** `swapBlueprintFor` (`structures/blueprintSwap.ts`) makes the slot fit a recipe: load the best match via `StorageService.loadBlueprint` (the old copy goes back in the same group), else `unloadBlueprint` the non-fitting one. `set_recipe` calls it when the slot holds a blueprint (searching the owner's ship hold too); a queue head that needs a blueprint the slot lacks calls it from `ProductionSubsystem.step` through the `swapBlueprint` dep (network storage only), retried each pulse while it holds in `needsBlueprint`, never mid-cycle. A bound blueprint never leaves the slot, so the queue holds. Lock: `blueprintSwap.test.ts`.
- **Blueprint stock on the row (what a Build tab can unlock):** a recipe is buildable when its blueprint is in the slot OR in network storage (a queue swaps it in). Both ride the processor row, indexed by the kind's own recipe list (`kindRecipes`, catalogue order; every kind runs ≤ 32 recipes): the slot blueprint's product as position + 1 in `prodQ1` bits 24..30 (`encodeBpProduct` / `decodeBpProduct`; 0 = none or a product the kind can't make), and a uint32 `bpAvail` bitmask of recipes with a usable blueprint in the same network `loadBlueprint` searches (`decodeBpAvail`, `shared-types/production.ts`). The server recomputes `rec.bpAvail` on the 1 Hz production pulse, only for kinds with a blueprint recipe, over the network `ProductionSubsystem` already collects: one cached product lookup per stored blueprint, no allocation (`structures/blueprintStock.ts`). The client decodes onto `bpProduct` / `bpAvailable` in place (one array per row). Lock: `production.bpAvailWire.test.ts`, `blueprintStock.test.ts`, `structureStateDecode.test.ts`.
- **One place for building settings:** the recipe Change button (cycles `nextRecipe`, `set_recipe` with no count), the blueprint slot (Load/Swap, Unload) and a gate's Access (cycles `nextGateAccess`, `set_gate_access`) live on the Settings section's Build / Manage pages (ids `production` / `access`; `structureSettingsGate.tsx`); the section sits in the Details right panel (Build mode only, no Open step), with no backdrop and the map live behind it. The card's owner row keeps only the pilot services (repair ship, refine); upgrade, reconnect, clear and deconstruct live on the Manage page. Player guide: [building-panels](../features/building-panels.md). Lock: `structureSettingsMovedControls.test.tsx`.
- **Manage tab layout:** a gate's access control first, then the Upgrade card (next level, its minerals and the goods as `BillChips`, the button), a compact Reconnect / Clear row, and Deconstruct last as the danger action: hold ~1 s to confirm (`DECONSTRUCT_HOLD_MS`, a fill shows the hold, an early release cancels; a running deconstruction cancels with a tap). The hold is the shared `useHoldPress` hook, also behind the Build tab's tap +1 / hold +5 tiles. Lock: `StructureManageActions.test.tsx`.
- **Allocation-free steady state:** reused processor/network arrays, and one network lookup per component per pulse. Keep it that way: the budget is 0.3 ms per pulse at 60 processors.
- **Blueprints:** a processor's slot is `rec.blueprint`, persisted as the hold `bpslot:<structure uid>` (holder type `fitted`).
  - **Moves:** `StorageService.loadBlueprint` / `unloadBlueprint` / `takeSlotForSpill` each make ONE hold group. Never move a blueprint between a storage hold and a slot any other way.
  - **Runs:** spent runs persist through `onBlueprintSpent` → `persistSlot`.
- **Packed placement:** `StructurePlacementSubsystem.place(…, { requirePacked: true })` is passed ONLY by the player's `place_structure`.
  - **Generated builds never pass it:** scenario seeding, restore, lattices and NPC bases.
  - **The hook:** `packedGateForBuild` is optional; Living World injects it when packed structures can be bought.
- **Extraction (P2c):**
  - Drilling is data-driven: any built kind with a `miningRate` mines (Miner, Deep Core Rig).
  - The asteroid's `asteroidResource` (swarm record + wire byte) splits the yield via `ASTEROID_YIELD`. Minerals go to the drill buffer; other goods go to network storage through `ProductionSubsystem.deposit`.
  - Gas Collectors work only when `sectorFeatures` include `nebula`.
  - **A drill never mines into a full network.** Before drawing from a non-rock asteroid it asks `canDepositGoods` (`ProductionSubsystem.canDeposit`, the whole yield together); if it would not fit, the drill idles and the rock keeps its finite ore.
  - Lock: `tests/integration/sectorRoom/extraction.test.ts`.
- **Ammo (P2d):**
  - `tickTurrets` calls `spendAmmo` before every projectile / missile shot. An empty magazine reloads `AMMO_SHOTS_PER_UNIT[kind]` shots from one munition, through the `takeMunition` hook (`ProductionSubsystem.takeGoods`).
  - With none, `rec.noAmmo` is set (the room-state flag bit) and the turret holds fire.
  - Beam turrets never reach it: lasers are power-only.
  - No hook ⇒ unlimited (unit harnesses).
  - Test rooms with ammo turrets stock munitions via `prebuiltStorageGoods`.
- **Active power (2026-11-01):** a structure draws its full consumption only while working, else `IDLE_DRAW_FRAC` (0.2) of it (`shared-types/structurePower.ts`, used by both sides).
  - **The one switch** is `StructureGridSubsystem.setActive(rec, active)`, which adjusts the component's net power in O(1) via `Grid.adjustDraw`. Never write `rec.drawFull` directly, or the component's power goes stale until the next rebuild.
  - **Callers:** drills and gas (StructureGridSubsystem), turrets (target or not), processors (`ProductionSubsystem` dep, running or not), Research Labs (`ResearchLabSubsystem` dep, job advancing or not). A new power consumer that "works" must call it too, or it draws idle forever.
  - **Wire:** `STRUCTURE_FLAG_DRAW_FULL` (64) in the room-state flags byte.
- **A fence blocks its owner's own fire (user ruling 2026-11-02).** Every structure weapon asks the walls: beam turrets via `blockBeamAtWall` (the hit lands on the wall and the beam ends there); bolts and missiles are refused at the launcher when a wall lies between the turret and its muzzle; missiles in flight check `wallBlocksMissile` each step (detonate cause `'wall'`, no splash). Lock: `tests/integration/sectorRoom/turretVsOwnFence.test.ts`.
- **Mine Layers:** `MineFieldSubsystem` (`structures/`) is ticked with the 10 Hz structure tick, after the turrets, and reuses their target grids, magazine (`rec.ammo`) and `setActive`. Mines are static and live in ROOM STATE (`SectorState.mines`, #16); `mine_detonated` is only an accelerator. Mines whose layer is gone are swept even when the sector has no structures left. Not persisted. Story: [docs/features/mine-layer.md](../features/mine-layer.md).
- **Station taxes (D3):** a recipe output `{ credits: n }` takes no storage space. When the cycle ends, `payCredits` pays it to a PLAYER owner's wallet (`station_taxes`); an NPC owner gets nothing. Never put credits in a hold.
- Locks: `ProductionSubsystem.test.ts` and `tests/integration/sectorRoom/production.test.ts`. Story: [docs/architecture/production-chains.md](../architecture/production-chains.md).

### Server rules in full (moved from src/server/CLAUDE.md)

The zone `CLAUDE.md` keeps a condensed form of these rules; this is the full wording with its lock tests.

#### Production

- **Production:** `ProductionSubsystem` runs on the 1 Hz pulse before `storage.flushDirty()`; inputs are taken all-or-nothing at cycle start, outputs put all-or-nothing at the end (a chunk recipe: one chunk in by `uid`, one all-or-nothing ore batch per cycle); it stays allocation-free (0.3 ms per pulse at 60 processors). `set_recipe` is owner-gated.
- **Blueprint slots:** move a blueprint only via `StorageService.loadBlueprint` / `unloadBlueprint` / `takeSlotForSpill` (one hold group each). Only the player's `place_structure` passes `requirePacked: true`.
- **Drills and ammo:** a drill never mines into a full network (`canDepositGoods`); a turret calls `spendAmmo` before every shot and holds fire with none (`rec.noAmmo`). Locks: `extraction.test.ts`, `ProductionSubsystem.test.ts`, `production.test.ts`.
- **Active power:** `StructureGridSubsystem.setActive(rec, active)` is the one switch; never write `rec.drawFull`. A new power consumer that works must call it.
- **A fence blocks its owner's own fire.** Lock: `turretVsOwnFence.test.ts`. Mines live in room state (#16); `mine_detonated` is only an accelerator ([mine-layer](../../docs/features/mine-layer.md)).
- **Credits outputs** pay a PLAYER owner's wallet via `payCredits`; never put credits in a hold.
- Detail: [production-chains.md](../../docs/architecture/production-chains.md#server-implementation-notes).

