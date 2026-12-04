# Economy and trade deals (Living World P2)

Plan: `peppy-jumping-pinwheel`. Builds on holds and storage (P1a,
[docs/features/loot-and-cargo.md](../features/loot-and-cargo.md)) and the
allegiances (P0, [allegiances.md](allegiances.md)).

## The idea

There are **no trader stations**. A player accepts a deal from the offers
board; a trader **hauler** physically flies to the player's base, docks, and
leaves. Both sides sit in escrow while it is docked, and value changes hands
only when it departs safely. Anyone can shoot it down on the way: robots raid
haulers, and players can pirate them at a reputation cost.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Contract | `src/shared-types/economy.ts` | Prices, rep thresholds, deal/offer/view types, zod messages. Shared by client + server (#15). |
> **Economy v2 W1:** credits never sit in escrow holds now. The wallet is
> debited at dock (`run.paid`), credited at a safe sell departure, and refunded
> on any unwind, each op in the deal's atomic group. See
> [../features/economy-wallet.md](../features/economy-wallet.md).

| Market | `src/core/economy/market.ts` | One galaxy market. Supply index per good (credits of value); fills move prices; mean reversion + random walk. |
| Reputation | `src/core/economy/reputation.ts` | Per player, per side (drones / robots / traders). Gifts have diminishing returns. |
| Deal rules | `src/core/economy/deals.ts` | `planVisit` (skip reasons, partial fills, price band), `afterVisit` (recurrence + retries), proceeds/cost. |
| Store | `src/server/economy/EconomyStore.ts` | In-memory authority; absolute upserts to `player_economy`, `trade_deals`, `economy_state`. |
| Director | `src/server/economy/TradeDirector.ts` | Offers board, requests, the per-visit state machine, raids, boot reconcile. |
| Room hooks | `SectorRoom` (`TradeRoom`) | `tradeSnapshot`, `tradeTransfer`, `tradeBaseUnderAttack`, `tradeDropAt`, `tradeNotify`, plus the existing bot spawn/move hooks. |
| Storage | `StorageService.tradeSnapshot / tradeTransfer` | The network's tradable stock, and the ONE atomic escrow primitive. |

## A visit

```
scheduled ──planVisit──▶ inbound ──arrives──▶ docked ──dockMs──▶ departing ──departMs──▶ settled
     ▲                       │                   │                   │
     └── skipped (retry) ◀───┘ killed: RAIDED ◀──┴───────────────────┘
```

- **Plan** skips the visit when the base has no storage, is **under attack**
  (an active wave, or any of the owner's structures hit in the last 60 s),
  traders refuse the player (rep < −300), a recurring re-quote leaves the
  player's price band, or nothing can trade. One-off deals retry every 5 min
  (6 attempts); recurring deals simply wait for their next slot.
- **Inbound:** a `trader-hauler` spawns at the sector edge and flies to a dock
  point beside the network's storage. A BUY's goods ride in the hauler's hold
  from spawn.
- **Docked (escrow):** the player's side moves out of the network — a SELL's
  goods into the hauler's hold, a BUY's credits (cost + fee) or a GIFT into an
  `escrow-<run>` hold. A shortfall fills partially (small rep hit).
- **Settled (safe departure):** a SELL's goods leave with the hauler and the
  proceeds (minus the hauling fee) are minted into the network; a BUY's goods
  are released into the network (overflow spills as a pod at the storage) and
  the escrowed credits leave the economy; a GIFT's escrow leaves and buys
  standing with its recipient side.
- **Raided:** the room's kill path spills the hauler's hold where it died (any
  NPC carrying a hold spills it). The player's escrow is refunded — unless the
  owner damaged their own hauler during the run (forfeit, −500). Every player
  who damaged it loses 200 trader standing.

## Atomicity (the anti-duplication contract)

Every value move of a visit is one `StorageService.tradeTransfer` call, which is
one `HoldStore.commit` — one `GROUP` op applied in a SAVEPOINT. The deal's new
state (`TRADE_DEAL_PUT`) rides **inside the same group** (`HoldStore.commit`'s
`extraOps`), so escrow and deal state can never disagree after a crash.

**Restart:** haulers are not persisted. `TradeDirector.reconcile()` (boot,
before `start`) unwinds every in-flight run: escrow goes back to the network,
a docked SELL's goods come back out of the hauler hold, a BUY's trader goods are
discarded, and the visit is rescheduled 30 s later.

## Reputation effects

| Side | Effect |
|---|---|
| Traders | ±15 % on deal prices; below −300 they refuse new deals and visits. |
| Robots | At ≥ 500 robots stop attacking you on sight (`AiPlayerView.truce`, and the room's single `npcHostileTo` query for snapshot hostility / live counts / missile homing). Hitting a robot costs 100 (throttled 10 s), which ends a truce. Retaliation still applies. |
| Drones | Positive standing spaces waves out, up to 3× (`WaveDirector` dispatch spacing). |

Standing is earned by completed deals (+10) and by **gifts** (any side; value
/ 10, halved per 2,000 recently gifted, capped at 150 per gift).

## Limits and sinks

- 3 active deals per base network; offers cap per deal; 20,000 credits of goods
  traded per player per hour (wash-trading defence, alongside prices moving on
  every fill and the 10 % spread).
- Hauling fee of 5 credits per run; the spread; escrowed credits leaving on a buy.

## Client surface

- `GET /trade/offers?playerId=` — the board at the player's prices.
- `GET /trade/economy?playerId=` — standing, deals, history, `econVersion`.
  The Trade tab rebuilds from this (#16); `trade_notice` messages only
  accelerate it.
- Messages: `accept_offer`, `cancel_deal`, `send_gift` (signed-in accounts,
  galaxy sectors only).
- Never create a top-level `src/client/trade/` directory: it would collide with
  the `/trade` Vite proxy (locked by `clientDirProxyCollision.test.ts`).

## P2b additions

- Messages carry the storage **entityId** (`networkEntityId`); the room resolves
  it to the owned structure's uid, so the client never needs the uid.
- Any hit on a hauler reports to the director (NPC raiders included) and sends
  the owner a throttled `under_fire` notice — the escort prompt.
- Offline owner → Web Push (`PushNotifier.notifyTrade`) for settled / raided /
  under fire.
- testMode trade rooms register under `<sectorKey>#<roomId>` and register
  **lazily** on their first trade request (a room can be created before boot
  installs the director — the trade-tab E2E race). The director keeps its OWN
  copy of the room map so a test room never leaks into the galaxy map.
- Player-facing text never shows the `#roomId` key (`tradeSectorKey`).

## Tests

- `src/core/economy/economy.test.ts` — market, reputation, planVisit, afterVisit.
- `src/server/economy/TradeDirector.test.ts` — sell, buy, raid refund, self-raid
  forfeit, sell raided, under-attack skip, recurrence, restart reconcile, escrow
  + deal in one group, deal cap.
- `tests/integration/sectorRoom/tradeDeal.test.ts` — real room: sell settles and
  the hauler leaves; buy raided while docked spills cargo, refunds the buyer,
  and costs the pirate standing.
- `HostileDroneBehaviour.allegiance.test.ts` — robot truce + retaliation.
- `tests/integration/sectorRoom/tradeMessages.test.ts` — the client's message
  route through a real room; lazy registration; no `#roomId` in notices.
- `tests/e2e/trade-tab.spec.ts` — Trade tab → deal → a hauler enters.
- Player guide: [docs/features/trade-deals.md](../features/trade-deals.md).

## Freight contracting (plan soft-leaping-truffle v4, phase C)

Every NPC convoy now has a **carrier** as well as an owner (`core/economy/freight.ts`).

- **Who carries.**
  - A faction that runs its own freight carries its own goods: a region power, the Traders guild, or a freight company (`runsOwnFreight`).
  - Anyone else contracts the cheapest freight carrier working in the region: one of its freight companies, or the Traders (`chooseCarrier`). This covers mining companies, manufacturers, militias and players.
- **What it costs.** Each carrier has a fixed cut (`carrierCut`): the Traders take 10 %, and a freight company 5–15 %, set by its id. On delivery the carrier's treasury is paid its cut of the cargo's value at `BASE_PRICES`.
- **Raids.** The hauler flies for both factions. `ConvoyDirector` records them when it launches the convoy (`registerConvoyHauler`, `economy/convoyCarriers.ts`) and forgets them when the convoy ends. A pilot who hits a convoy hauler loses standing with the owner AND the carrier (`SectorRoom.noteStandingHit`, the same once-per-window hit as any other).

- **Convoys are sales (factions F5 C2).** A convoy between two NPC factions that keep treasuries is a sale (`economy/npcConvoySale.ts`): the buying base's faction pays the selling company on delivery, at the good's market price where it is delivered (`BASE_PRICES` × `regionalPriceFactor`). At planning the load is cut to what the buyer's treasury can pay (`ConvoyPayments.treasuryOf`); a buyer that cannot pay for one unit gets no convoy. At delivery the payment rides the unload's one atomic group as treasury ops (`factionOp`, undone if the unload fails); a buyer that went broke since sees the hauler leave with the goods (`convoy_unpaid`). In a sale the carrier's fee comes out of the seller's takings, never from nowhere. No money moves inside one faction, with a side that keeps no treasury (`npcPayer`), or without an economy. Lock: `npcConvoySale.test.ts`, `ConvoyDirector.test.ts` (F5 C2).
- **A company's route (factions F5 C3).** On its turn a company may pick its best customer (`economy/companyRoutes.ts`, the `route` move, `companiesOnly`, 30 game-minute cool-down): the other NPC faction whose base pays most per hop for a good the company has spare (`bestCustomer`: delivered price × load ÷ (1 + hops), buyers that can pay for a unit only), read from the convoy planner's last look at every base (`ConvoyDirector.views()`). The planner then sends that company's goods to that customer first whenever it needs them (`MatchOptions.prefer` → `companyRoutePrefers`; any reachable seller, before nearer ones); convoys stay need-driven under the one cap. Saved as the `economy_state` row `company_routes`; readout `routes` on `/dev/population?allegiance=treasuries`. Lock: `companyRoutes.test.ts`, `convoys.test.ts` (F5 C3).
- **A company's prices (factions F5 C4).** On its turn a company raises what pilots pay at its docks when its stock of what its bases make is under `PRICE_RAISE_BELOW` (0.5) of what they make in the convoy target time, and cuts it above `PRICE_CUT_ABOVE` (2): the `raise_prices` / `cut_prices` moves (`economy/companyPrices.ts`, `companiesOnly`, 15 game-minute cool-down), 5 % a step between −20 % and +20 %. The markup applies to what the company sells: a pilot's dock purchase (`dockBuyPrice` in `cargoMessages`: quote and charge; the money already goes to the owner's treasury) and its convoy sales (`priceNpcSale`). A dock's price for a pilot selling to it stays the market's (that money is not the company's). The rates live in a second instance of the trade-tax rate book (`NpcTradeTax` with `MARKUP_BOUNDS`), saved as the `economy_state` row `company_markup`; readout `markups`. Lock: `companyPrices.test.ts`.
- **Who raided a company (factions F5 C5).** The room's hauler hit report (`RoomHitStanding.noteEconomicHit`, beside `TradeSink.onHaulerDamaged`) also notes a pilot, or a pilot's structure, hitting a convoy hauler on the convoy record (`noteConvoyAttacker`, `economy/convoyCarriers.ts`), by the faction that owns the goods (the one that posts the bounty), with the game time of the last hit. It outlives the convoy; NPC attackers are not recorded. Memory only: a restart forgets old raids. Stamped in galaxy game time (`gameNow`), like the faction turns that read it. Lock: `convoyRaiders.test.ts`.
- **The bounty move (factions F5 C7).** A company whose convoys a pilot hit in the last `RAID_MEMORY_MS` (1 game hour) puts `bountyAmount` (a tenth of its treasury, 500–5 000, in hundreds) on them through `BountyBoard.placeForFaction`, paid from its treasury (`economy/bountyMove.ts`, the `bounty` move, `companiesOnly`, 20 game-minute cool-down; move order: after the empire moves, before prices and routes). Latest raider first; a pilot the board refuses is forgotten for that raid. Every loaded room hears the `bounty` notice. Lock: `bountyMove.test.ts`.

Locks: `src/core/economy/freight.test.ts` (who carries, cut range), `ConvoyDirector.test.ts` (a contracted carrier is recorded and paid its cut; the Traders carry their own for free), `tests/integration/sectorRoom/factionStanding.test.ts` (raiding a contracted convoy costs standing with both).

## Faction treasuries (factions plan F2)

Every NPC faction that owns things (the powers, the Traders, companies and raider bands) keeps money in a treasury (`economy/factionTreasury.ts`, held by `EconomyStore`). Drones, robots and the Ancients are wild and keep none.

- **In.** Teleporter tolls, convoy carrier cuts, and the station taxes of the faction's own bases (`payStationTaxes`, F2b), all via `TradeDirector.creditFaction`.
- **Empty sectors still earn (F2c).** A sector's unload note keeps each NPC owner's tax rate (`SectorColdNote.taxes`: built habitat and tower modules, at their upkeep recipe's credits per cycle). `ColdStationTaxes` (`economy/coldStationTaxes.ts`), on the Living World tick, pays it every `COLD_TAX_PERIOD_MS` of game time in whole credits, carrying the fraction; a newly cold sector starts its clock with no back pay. A player's modules are left out: they pay only while stocked, which the stand-in cannot see.
- **Dock sales pay the owner (F2d).** What a pilot pays for goods at an NPC Freight Dock goes to the base owner's treasury (`payNpcOwner` in `economy/stationTaxes.ts`, called from `dockMarket`); wild sides and the sandbox are paid nothing. Selling to the dock is unchanged: it pays the pilot from nowhere until the contract board (escrowed buy orders) replaces it. Lock: `dockMarket.test.ts`, `stationTaxes.test.ts`.
- **Raid parties (factions F6 R2).** A raider band's small fleet is owned by the flagship director, the one director for faction-owned fleets (`livingworld/raidParties.ts`, `FlagshipDirector.parties`): it ticks, saves and loses them with the power fleets. A party is a few of the band's ships (`factionId` = the band: attributed, tinted and engaging like any faction ship), launched where they stand (the hideout yard), flying gate to gate along `nextHopToward` to its goal (`out` → `hold`) and back when recalled (`home` → `docked`, then `disband`). Unlike a power fleet it has no capital and no elite tag, and its ships keep their ids across sectors (`RAID_PARTY_ID_PREFIX`, a flagship-director id: never a pilot, never shed), so their holds (the loot) ride along as a convoy hauler's do; a crossing is all or nothing (a full destination keeps the whole party where it was). Within a sector a ship warps to its gate when far (the fleets' bot warp, `PARTY_WARP_MIN`). Saved as `parties` in the flagship director's row (optional: older saves load); a restore puts each party back where it stood. Lock: `raidParties.test.ts`.
- **Raid ships from stock (factions F6 R3).** A raider hideout grows a raid Shipyard (`RAID_YARD`, `build_gunship`, Pack mode) beside its garrison yard. A party flies only crates the hideout has: `RaidParties.launchFromStock` takes `hull:gunship` crates from storage on the raid yard's network all or none (`takeRaidHulls`, a room hook a cold stand-in lacks, so only a loaded hideout launches) and the ships leave from the yard's bay; a ship that finds no slot, or is stood down at home, is packed back at its quality (`bankRaidHull`). Lock: `raidStock.test.ts`, `raidParties.test.ts`.
- **The raid move (factions F6 R4).** A band with no party out picks the sector within `RAID_REACH_HOPS` of its hideout (never its own) that a company convoy is in transit to (`ConvoyDirector.active()`; never its own cargo), a border sector (`isChokepoint`) first, else the nearest (border-only never fired: convoys jump straight to their stop, and few stops are border sectors) and sends `RAID_PARTY_SIZE` gunships there from stock (`economy/raidMove.ts`, the `raid` move, `raidersOnly`, `RAID_MOVE_COOLDOWN_MS`). Convoys cross on a timer (`hopMs` a hop), faster than a party flies, so the party lies in wait at that sector for the company haulers that come and go there (the hit is R5); after `RAID_HOLD_MS` in wait it is recalled, and home again it stands down into stock (the `raid-home` move). Lock: `raidMove.test.ts`.
- **The hit (factions F6 R5).** Lying in wait, each party ship runs the one loot run the robot harvesters use (`livingworld/lootRun.ts`, `lootRunPick`: full → home, a loot pod → scoop it, else the prey): its prey are the haulers of company convoys in that sector (`raidHunt`, wired at boot from `ConvoyDirector.active()`; never the band's own cargo or carriage, never the traders guild). Hunting marks the prey on the ship's brain through the existing `markHostile` channel (`markBotHostileToShip`, server-only, re-pulsed each step), so its own lock-to-fire takes the shot; the kill spills the hold as a pod and the Gunship scoops it (`collectsLoot`, whoever flies it). A ship at `RAID_RETURN_FRAC` of its hold, or a laden party with nothing left to scoop or hunt, takes the party home. Lock: `lootRun.test.ts`, `raidParties.test.ts`.
- **Who robbed whom, and hits nobody sees (factions F6 R5).** A company remembers the raider BAND whose ship hit its convoy (`noteConvoyBand` from the room's hauler hit report, via `shipFactionOf` = the ship's patrol attribution; `convoyRaidBandsOf`), in its own record apart from the pilots: the bounty move reads only `convoyRaidersOf`, so a band never goes on the bounty board. In an unloaded sector a party's parked ships fight the company convoy haulers parked with them with the off-screen dice (`coldSectorFights.ts` `raidPair`, the same prey rule as `raidHunt`; a hauler may flee, as the dice allow). Lock: `convoyRaiders.test.ts`, `coldSectorFights.test.ts`.
- **Home with the loot, and the fence (factions F6 R6–R7).** Home again, a party flies (far: warps) back to the yard bay it left from (`dockX`/`dockY`) and docks only there (`PARTY_DOCK_REACH`); a party saved before it knew its bay docks where it stands. Lying in wait, it also warps to prey or a pod across the sector (`goTo`, `PARTY_WARP_MIN`): at cruise speed a party could never reach a hauler on the far side of a 10x sector before it left. Docked at home, a party stands down (`RaidParties.standDown`, the `raid-home` move): every ship's hold goes into the storage network of the hideout's raid yard in ONE `tradeTransfer` `release` group (`unloadRaidHolds`; what doesn't fit drops as a pod at that storage, as a convoy's does), then its ships go back into stock. A hideout nobody has loaded has no storage hook: the party waits, docked, holds kept, until it is loaded. The loot is then spare stock like any base's: it leaves by a normal F5 convoy sale to a company that needs it, paid into the band's treasury (owner pick: any company that needs the goods); the goods the raid yard builds gunships from are kept (`spareOf` keeps its uses). Lock: `raidStock.test.ts`, `raidParties.test.ts`, `raidFence.test.ts`.
- **Lost fleets stay lost (F3 S4; replaced F2e's paid replacement).** No capital shipyard exists yet, so a power's flagship fleet lost in play (flagship destroyed or fled) is never replaced, and no credits are charged for fleets. The loss is saved (`FleetState.lost` in the `flagships` row, written at the loss), and the row is restored however old it is, so a restart does not bring a lost fleet back. A save from before S4 has no lost marker: a fleet lost before the upgrade spawns once more. Lock: `FlagshipDirector.test.ts`.
- **The faction turn (F3 T1).** Every NPC faction that keeps money (`earnsMoney`: powers, the traders guild, companies, raider bands) takes a turn every 3–5 game minutes (`economy/factionTurn.ts`, ticked on the Living World control tick in `livingWorldBoot`): it looks (its treasury), picks the first move in `FACTION_MOVES` it can really do, acts through the game's own systems, and is logged (`faction_turn` server event + audit event). In F3 the only move is Hold; later moves and the AI leaders plug into `FACTION_MOVES` ahead of it. F4: a move may refuse in `act` (nothing spent) and the next is tried; `cooldownMs` holds a move off after it is made (saved per faction as `cooldowns`); `powersOnly` limits the empire moves to the four region powers; F5: `companiesOnly` limits the company moves to the minor companies (`isCompanyFaction`: kind `minor`, never a raider band, never the traders guild; the look carries `isCompany`); F6: `raidersOnly` limits the raider moves to the raider bands (`isRaiderFaction`: kind `minor`, specialty `raider`; the look carries `isRaider`); `POST /dev/faction-move?faction=&move=` makes one move now (checks and cool-down apply); a `faction` world-notice kind announces a power's move. First turns are spread by a hash of the faction id; at most `FACTION_TURNS_PER_TICK` run per tick, so a long downtime drains over a few ticks. The schedule is saved as the `economy_state` row `faction_turns` (throttled, and on shutdown) and resumed after a restart of any length. Readout: `GET /dev/population?allegiance=treasuries` (`turns`: each faction's last move and next due time). Lock: `factionTurn.test.ts`.
- **A power's trade tax (F4 M2).** The cut an NPC faction takes of supply contracts in sectors it holds is `npcTradeTaxPct` (`economy/npcTradeTax.ts`): `NPC_CONTRACT_CUT_PCT` (5 %) unless a region power has set its own, 2–10 %. On its turn a power under 20 000 credits raises it one point and one over 150 000 cuts it one point (`raise_tax` / `cut_tax`, 15 game-minute cool-down). The toll on a pad an NPC faction owns scales with its rate (`npcTollPer1000`, read when the toll is offered). Rates are saved as the `economy_state` row `npc_trade_tax` on every change; the dev readout shows them as `tradeTax`. Lock: `npcTradeTax.test.ts`.
- **Border forts (F4 M3).** A region power may fort a border sector of its own region (`core/bases/fortSites.ts`: `isChokepoint`, the transit network's border test), only where the galaxy's own base rules leave room: fewer than `SECTOR_BASES_MAX` planned bases, none `BIG`, no garrison (`militarySites`), not the transit hub, inside `NPC_STRUCTURES_PER_SECTOR_MAX`. Today that is two sites for the Sol Dominion and one for each frontier power. A fort is a garrison (`garrisonProfile`, settlement, fenced, with its garrison Shipyard) with base id `fort`, priced at its generator budget (`fortPrice`, 40 000). Built forts are a saved list (`server/bases/fortList.ts`, `economy_state` row `faction_forts`), only ever added to, installed at boot BEFORE the galaxy rooms (`installFortList`) so a sector with a fort always grows it; `basePlansFor` appends the fort after the planned bases, so it is grown, saved, restored and falls like any other base, and the planned bases never change. A fresh fort is stocked with its materials but no patrol crates: its shipyard builds the patrol (no free ships). Lock: `fortSites.test.ts`, `fortList.test.ts`.
- **The fort move (F4 M4).** A power with at least the fort price in its treasury forts its next free border site (`server/economy/fortMove.ts`, second in priority after raising the tax; 30 game-minute cool-down, `FORT_MOVE_COOLDOWN_MS`). It pays all or nothing (`spendFaction`), records the fort (refunding if the list refuses), puts it up at once if the sector is loaded (`SectorRoom.seedFort` → `seedFortNow`, the same seeding as every galaxy base, never twice) and sends every loaded room a `faction` world notice; a cold sector grows it the next time it loads. A fallen fort stays on the list, so a ruin is never re-bought. Dev: `POST /dev/faction-move?faction=<power>&move=fort`; the treasuries readout lists `forts`. Lock: `fortMove.test.ts`, `tests/integration/sectorRoom/fortNow.test.ts`.
- **The meter in unloaded sectors (F4 M5).** An unloaded sector's control meter holds still, except while a power's capital fleet is parked there: then its stand-in (`ColdSectorRoom.liveCounts` → `rooms/coldLiveCounts.ts`) counts it as a loaded room would, every parked ship for its faction and every structure for its owner (the unload note's per-owner tally), so a fleet pushed into an unloaded neutral sector can take it and others' bases there still weigh against it. Territory Locks are not read there (a push targets neutral sectors, which no lock holds). Lock: `coldLiveCounts.test.ts`.
- **The push move (F4 M6).** A power whose own sectors are all quiet (none contested on the meter) sends its capital fleet into a neutral neighbour of the sector the fleet guards (`economy/pushMove.ts`, third in priority after the tax raise and the fort; 30 game-minute cool-down). The order is the fleet's own saved state (`livingworld/fleetPush.ts`, `FleetState.push`): the fleet must reach the target within 10 game minutes, then stays 10 game minutes (no re-home, no hop; pocket moves only) so its ships count on that sector's meter, loaded or not (M5). Then its usual rules take over: home if the sector did not flip. Neutral only (a sector nobody holds on the live meter); the fleet is the power's only one and stays lost if it dies. A flip to or from a power sends every player a `faction` notice (`powerFlipNotice.ts`, from the meter's flip in `RobotTerritory.tick`). Dev: `POST /dev/faction-move?faction=<power>&move=push`. Lock: `fleetPush.test.ts`.
- **Garrisons fly from stock (F3 S3; replaced F2f's pay-from-treasury).** An NPC faction's military base (in a sector that pays real credits, `npcPayer`) puts up a patrol fighter only from a packed interceptor in its storage: `garrisonStock.ts` hands the crate to a Shipyard on the network (`requestHull`: `pickUnpackYard` + `takePacked` + `rec.unpacking`, the player Unpack path), the yard readies it and launches it from its bay (`launchHull` → `PatrolSubsystem.launchFrom`, on the keel, out to its park spot). With no crate or no yard the patrol stays short. The base's own garrison Shipyard builds those crates in Pack mode from its minerals. When a room unloads (`onDispose`) or the server stops, the living garrison ships are packed back into storage (`bankLive` → `bankGarrisonHull`), never paid as money. Wild sides, the sandbox and test rooms keep free patrols at their waypoints. Lock: `garrisonStock.test.ts`.
- **Treasury steps (contracts C0).** A treasury can move inside an atomic save: `EconomyStore.treasuryOp(faction, delta)` (sink `factionOp`) moves the money in memory and returns the treasuries row as an op for the caller's `GROUP`, never enqueued on its own; a short treasury moves nothing. The 10 s timer flush still saves too. The Freight Dock buy pays the NPC owner this way (`npcOwnerCreditOp`, `stationTaxes.ts`), in the same group as the goods and the wallet, and takes it back (`undo`) if the goods do not move. Lock: `treasuryOps.test.ts`.
- **Supply contracts: post and cancel (contracts C1).** A Freight Dock order with a `price` is a supply contract: the owner buys `level` units of a good at `price` each from any pilot who delivers to that dock. It lives in the `SupplyBook` (`economy/SupplyBook.ts`), never in `freightOrders` (convoys fill those at regional prices). Posting debits `qty × price` from the poster's wallet (the escrow) in ONE group with the saved book (`economy_state` key `supply_contracts`), the bounty board's pattern; cancelling (the order left out of `set_freight_orders`, or its terms changed) or expiry (game-time `expiresAt`, checked on a 1 s timer, max `SUPPLY_MAX_HOURS`) returns what is left the same way. One contract per good per dock, keyed by the dock's stable `uid`. Only your own built dock; nothing posts in the sandbox. Diffing the owner's list: `rooms/features/supplyOrders.ts`. Lock: `SupplyBook.test.ts`.
- **Supply contracts: filling at the dock (contracts C2).** A player's Freight Dock with an open contract opens to every pilot but its owner and a hostile (allies included, contracts C6: `sellsUnderContract`) as a buy-only contract market (`cargoAccess` sets `market`; the router sends non-NPC docks to `rooms/features/contractMarket.ts`). Put sells up to the contract's qty, the ship's stock and the dock's free weight; each good is ONE `StorageService.marketSell` group carrying the goods, the seller's wallet credit (`n × price`, out of the escrow) and the saved book (`SupplyBook.fill`). If nothing moves, the fill and the pay are undone in memory. Take is refused (the owner's stock is not for sale); the window shows each contract's good at its wanted qty and price. Nothing trades in sealed sectors. Lock: `contractMarket.test.ts`.
- **Supply contracts: the sector owner's cut (contracts C4).** Whoever holds the sector (`sectorHeldBy` over `liveSectorHolder`, the Territory Lock rule) takes a cut of each delivery, out of the seller's pay; the poster pays exactly what they posted. A player sets theirs as `contractCut` in their faction policy (Factions tab; no cap); the NPC powers that keep a treasury take `NPC_CONTRACT_CUT_PCT` (5 %); wild sides, a neutral sector and delivering in your own sector take nothing (`economy/contractCut.ts`). The cut rides the delivery's ONE group: a player's as a wallet op, an NPC's as a treasury op (C0); a failed move takes it back. There is no base-owner cut: contracts sit only on the poster's own dock. Lock: `contractMarket.test.ts`, `EconomyStore.test.ts`.
- **Supply contracts: the dock window (contracts C5).** Your own Freight Dock's window lists convoy orders (`FreightOrders`) and supply contracts (`components/SupplyContracts.tsx`) apart; the server takes the whole list, so every save sends both halves. Post picks a good, amount, price each and hours and shows what it locks; one contract per good (cancel to re-post). `set_freight_orders` replies with the owner's window at once, carrying a refused post's reason as the panel notice. A resend never cancels on amount (the panel's copy goes stale as pilots deliver), only on a missing contract or a new price (`supplyOrders.ts`). Sellers at a contract dock get `market.contract.cutPct`: the dock column reads Wanted, selling uses it up, and a note names the sector holder's cut. Contracts and convoy orders share the dock's `MAX_FREIGHT_ORDERS`. Lock: `SupplyContracts.test.tsx`, `SupplyBook.test.ts`.
- **Supply contracts: a lost dock (contracts C7).** When a contract dock leaves the world (razed, taken down or packed), `StorageService.takeForSpill` calls `SupplyBook.closeDock`: every contract on it ends at once and its unused escrow goes back to the poster (`contract_closed`, why `dock_lost`), never waiting for expiry. Lock: `SupplyBook.test.ts`.
- **Contract deals (deals D1).** A supply contract can be open to everyone not hostile (the default), to the poster's allies, or to named pilots (`shared-types/dealAudience.ts`: `audienceKey`, `dealOpenTo`; up to `MAX_DEAL_PILOTS`). A dock holds one contract per good PER audience (`supplyId` adds the audience key; a public contract keeps the old key, so saved books load unchanged), and `set_freight_orders` / `applySupplyOrders` match by good and audience. Price may be 0: a 0¢ deal locks and refunds nothing. Lock: `SupplyBook.test.ts`, `dealAudience.test.ts`.
- **Selling into deals (deals D2).** A seller sees only the deals open to them (`SupplyBook.openOnDock`, best price first; `contractMarket` takes the seller's `relation` to the dock owner): per good the total wanted at the best price. A delivery fills the best deal first, then the next, each its own atomic group. A 0¢ delivery is a delivery (`Delivered N under contract.`). Cargo access gives the contract window only when a deal is open to that pilot (`hasDockFor`); otherwise an ally keeps normal cargo access. Lock: `contractMarket.test.ts`.
- **The deals picker (deals D3).** `SupplyContracts.tsx` posts with an Open to choice (Everyone / My allies / Chosen pilots) and accepts 0¢ ("Post (free)"). Chosen pilots come from the player rows of your Factions page (`fetchFactions`) plus, deals D3b, the named pilots on your sensors when the picker opens (`sensorPilots`, one low-cadence mirror read; NPC owners and you left out), up to `MAX_DEAL_PILOTS`; the panel never shows an id. Rows and cancel are keyed by good AND audience. Lock: `SupplyContracts.test.tsx`, `sensorPilots.test.ts`.
- **Supply contracts on the Contracts board (contracts C5).** `GET /galaxy/contracts` lists each open contract (`economy/supplyBoard.ts` → `ContractSources.supply`), so pilots can find them; see [bounties-and-events](../features/bounties-and-events.md).
- **Out.** `spendTreasury` / `TradeDirector.spendFaction` pays all or nothing: a faction that is short pays nothing and gets `false`.
- **Saving.** All treasuries are one `economy_state` row (`treasuries`). Credits and spends only mark it dirty; `TradeDirector.tick` saves it at most every `treasurySaveMs` (game time) and `stop()` saves it once more. Never one write per coin.
- **Opening funds.** A galaxy with no saved row gets `startingFunds()` once at boot (`seedStartingFunds`): each power enough for its fleet and garrisons, every other owning faction a small float. A saved row, even an empty one, is never re-seeded.
- **Readout.** `GET /dev/population?allegiance=treasuries` lists every faction's money.

Locks: `coldStationTaxes.test.ts` (cold rate and pay), `factionTreasury.test.ts` (refused when short, batched saves, seeded once, opening funds cover a fleet), `TradeDirector.test.ts` (timed save and save on stop).

## Client rules in detail

Moved verbatim from `src/client/CLAUDE.md`, which keeps the short form of each rule and points here.

### Trade UI (Living World P2b, plan peppy-jumping-pinwheel)

- The **Trade panel** (`panels/TradePanel.tsx`, a drill-down over the pages in `layout/Drawer/tabs/TradeTab.tsx`) rebuilds from `GET /trade/economy` + `/trade/offers` ONLY (#16). It polls only while the panel is open (`useTradeData`, the drawer-perf rule) and refetches at once when `tradeNoticeSeq` bumps.
- `trade_notice` (zod `TradeNoticeSchema`) is an ACCELERATOR. It pushes `tradeToasts` (`TradeToasts`, top-centre; red = under fire / raided = the escort prompt, tap opens the Trade tab) and bumps `tradeUnread` (the rail badge). Never derive deal state from it.
- The base picker reads own storage from the render mirror via `getGameClient()` at poll cadence (`net/tradeView.ts` `ownStorages`). The structure subtype comes from the swarm entry's `shipKind`. Messages send the storage **entityId**; the server resolves the owned uid.
- **No raw ids in trade text.** Storage labels are numbered ("Cargo Bay 2"), never `#entityId`. Sector names go through `sectorName`, and the server strips testMode `#roomId` keys (`tradeSectorKey`).
- `WhileAwayDialog` summarises history newer than the localStorage watermark (`eqxTradeLastSeenMs`).
- **Never add a top-level `src/client/trade/` dir:** it collides with the `/trade` Vite proxy. Trade client code lives in `net/trade*.ts`. The `clientDirProxyCollision.test.ts` guard locks this.
- Locks: `tradeView.test.ts`, `TradeToasts.test.tsx`, `tests/e2e/trade-tab.spec.ts` (feature tier).
- The sibling drawer tabs follow the same poll-while-shown rule. Locks: `FactionsTab.test.tsx` ([factions](factions.md)), `ContractsTab.test.tsx` ([bounties-and-events](../features/bounties-and-events.md)).

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

- **`ConvoyDirector` (`economy/`)** is process-global (built in `index.ts` from the galaxy rooms only) on a 1 s unref'd loop; never the 60 Hz tick. Planning is the pure `core/economy/convoys.ts`.
- **Room surface:** `npcBaseTrade()` (stock, rates, footprint box per NPC base), `clearPointNear`, plus the existing `tradeTransfer` / `spawnLivingWorldBot` / `setBotMoveTarget`.
- **Every value move** is ONE `tradeTransfer` (take into the hauler's hold at pickup, release into the importer at delivery). Convoy haulers use `CONVOY_HAULER_ID_PREFIX` (`hauler-convoy-`), so a kill spills the hold.
- **Haulers dock OUTSIDE a base's footprint** (fences block ships; gates open only for player ships) and enter and leave at the edge on the base's own side.
- **Crane bay (structure-restyle 3h).** A base with an operational Freight Dock whose bay is NOT inside the owner's fence (`npcBaseTrade().bay`; `bayBehindFence` = inside the box of the owner's shield emitters, and a grown fence always encloses the pads) is docked at that bay's centre instead (`convoyDockTarget`). Freight dock D7: the planner lists every reachable bay of every dock (`npcBaseTrade().bays`, a Freight Terminal's six), and each new hauler takes the bay the fewest active convoys are bound for (`pickConvoyBay`, first on a tie); with every bay claimed it still goes and waits for that bay's arm. Each arm runs on its own movement slot, so bays are served at once (`terminalBays.test.ts`). On arrival the director asks the room's crane (`craneServe`): the hauler runs the players' bay dwell (`CraneBays.dockDwell`, keyed by its bot id: settle, one ship per crane, reach, hold, retract) and the visit's one `tradeTransfer` runs at hold END (`CraneHaulJob.atHoldEnd`). A hauler off the bay or destroyed aborts (retract, no trade); a dock that can't serve (`'none'`) or a wait past the phase budget falls back to the atomic trade. Locks: `ConvoyDirector.test.ts`, `tests/integration/sectorRoom/convoyCrane.test.ts`.
- **Sleeping sectors (empty-sectors S5).** In a sector that is asleep (`ConvoyRoom.isSectorAsleep`) the hauler does not fly: the leg lasts its straight-line flying time at the hauler's top speed, then the atomic trade runs (no crane). Detail: [living-world](living-world.md).
- **Not persisted.** Crash leftovers (`hauler-convoy-*` holds) are discarded on `start()`. Kill switch `EQX_DISABLE_CONVOYS`; diagnostics `GET /dev/convoys`.
- **Regional prices (T3).** The planning pass also publishes per-region price factors (`economy/regionalPrices.ts`).
  - Every trade quote goes through `TradeDirector.quote(kind, good, rep, sectorKey)`, so the board, the accept and the re-quote agree. Never quote around it.
  - The offers route takes `?sector=`.

### From the server Thresholds section

Moved verbatim from the old "Thresholds" section of `src/server/CLAUDE.md`. The rules stay there in short form; current values are in [server-thresholds](server-thresholds.md). Dates, plan names and "was" notes below are history.

- **Economy + trade deals (plan peppy-jumping-pinwheel P2)**: no trader stations — a `trader-hauler` (npcOnly, shedImmune, `hauler-` ids) physically carries each deal visit; the process-global `TradeDirector` (`economy/`, ~1 s unref'd loop) owns it, `EconomyStore` is the in-memory authority (tables `player_economy` / `trade_deals` / `economy_state`). **Rules:** (1) every value move of a visit is ONE `StorageService.tradeTransfer` → one `HoldStore.commit` GROUP, with the deal's `TRADE_DEAL_PUT` riding the SAME group (`commit(..., extraOps)`) — never write escrow and deal state separately; (2) any NPC that carries a hold spills it on death (`NpcLootHolds.dropKillLoot`), so a hauler's loot table is empty — value is never minted by a kill; (3) value changes hands only on safe departure; a raid refunds the player's escrow unless the owner damaged their own hauler (forfeit); (4) the ONE NPC→player hostility query is `SectorRoom.npcHostileTo` (robot truce via the trade sink) — snapshot hostility, live counts and missile homing must all go through it (#15/#16); (5) haulers are not persisted — `TradeDirector.reconcile()` runs at boot BEFORE `start()` and unwinds in-flight runs; (6) **reputation is faction STANDING since v4 F1**: −100..100 in 0.1 steps (rows saved before F1 are divided by 10 once, `STANDING_SCALE_VERSION`), and `EconomyStore.standing(from, to)` / `adjustStanding` hold the whole directional web (NPC→player in `rep`, player→anyone in `views`, NPC→NPC in the `standings` economy_state record). Rooms read it via `TradeSink.standing`; see [docs/architecture/factions.md](factions.md). Room → director via the nullable `economy/tradeSink.ts` singleton. Reads: `GET /trade/offers`, `GET /trade/economy`. 🔴 netgate (haulers on the swarm wire, AI truce, the kill path). Story: [docs/architecture/economy-and-trade.md](economy-and-trade.md).

### Server rules in full (moved from src/server/CLAUDE.md)

The zone `CLAUDE.md` keeps a condensed form of these rules; this is the full wording with its lock tests.

**Economy** ([economy-and-trade](../../docs/architecture/economy-and-trade.md), [economy-wallet](../../docs/features/economy-wallet.md), [blueprints](../../docs/features/blueprints.md), [research-lab](../../docs/features/research-lab.md)):
- 🔴 Each trade visit's value moves are ONE `tradeTransfer` group, with its `TRADE_DEAL_PUT` in the same commit. Any NPC carrying a hold spills it on death, so a kill never mints value; value changes hands only on safe departure, and a raid refunds the escrow. The one NPC→player hostility query is `SectorRoom.npcHostileTo`.
- Haulers are not persisted; `TradeDirector.reconcile()` runs at boot before `start()`. Standing reads go through `EconomyStore.standing` / `TradeSink.standing`.
- Credits never live in a `Hold`; every source credits and every sink debits the `Wallet` (all-or-nothing). A credit move atomic with goods uses `creditDeferred` / `debitDeferred` in the same commit group. Guests are full players (no sign-in gate). Trade refunds wallet-paid credits on every unwind.
- Blueprint maths only through `applyBlueprint`; packed items move only via `addPacked` / `takePacked`; market prices only from `blueprintValue`; buy/sell commits storage + wallet as one group.
- A fresh galaxy spawn of a non-starter hull downgrades to `DEFAULT_SHIP_KIND`. `qualityHullFactor` is the one quality source, at every max-hull site.
- Unpacking a hull (F3 S2): take the crate out of storage and hand it to a Shipyard on the same network; the yard launches it when ready, and a launch that fails (roster cap, no slot) waits at the yard, never repacked. Packed-gate builds commit only after the structure registers; starter kinds and generated builds skip it. A prepaid structure reclaims no minerals: it repacks.
- The trade board keeps one FRESH Capital crate offer in its own slot (`capitalCrateTrade.ts`): priced with `quotePacked` on the 5,000 minerals inside at the base mineral price, so it always costs more than its minerals. Traders never buy a Capital crate back: a dock sell holding one is refused (`packedSellRefusal`).
- An NPC Freight Dock also sells a fresh Capital crate to a docked pilot (a pilot with no base has nowhere for a board hauler to deliver): it is listed in the dock's stock (`market.packed` carries its price), priced by `capitalCratePrice` (the board's same `quotePacked`), and lands in the ship's hold with the wallet debit as ONE atomic group (`dockCapitalCrate.ts`). Short credits, no hold room or the hourly volume limit refuse it with a notice. Lock: `dockCapitalCrate.test.ts`.
- A lab job holds its blueprints; start commits storage, job and fee as one group. Installed blueprints are a `fitted` hold, installed in one group (`installBlueprint`), dropped by `spillOrLoseShipHold`. Lab rules live only in `shared-types/research.ts`; its panel is rebuilt from `lab_state` only.

