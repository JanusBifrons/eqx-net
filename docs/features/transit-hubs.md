# NPC transit hubs

Plan `soft-leaping-truffle` v4, phase H. The alien gates (see [alien-gates.md](alien-gates.md)) only ever lead across one border. Transit hubs are the long jumps: NPC bases whose teleporters are already paired with teleporters at other bases, so a pilot can hop from a region's border to its capital, its trade bases, or the core.

## The network

The network is worked out once, deterministically, by pure shared code (`src/core/bases/transitNetwork.ts`, read through `transitNetwork()` in `galaxyBases.ts`):

- **One hub per region.** Each region (the core and the three frontier regions) has a hub: a `transit` base, settlement-sized and unfenced, in one of its chokepoint sectors (the first by key). A hub is run by the Traders in a power's heartland, and by the Traders or a freight company elsewhere.
- **Each hub links to:**
  - its region heart's main base;
  - up to two trade bases in its region, nearest first;
  - the core hub (frontier hubs only). This is the backbone.
- **Both ends of a link grow a Large Teleporter** tagged with the link's id (`GrownPlacement.link`). Links cross sectors, and a large pad is the one that links between sectors (teleporter roles R4: AI bases follow the players' rule). The pad fills a whole deck plate, so it lays a plate of its own at the edge of the base's deck (`DeckLayout.layAnchorPlate`), seam-linked to its neighbours (it is a connector kind, so it is on the base's grid), turned so a doorway faces away from the base where it can. The far ends are ordinary bases (a heart's citadel, a trade outpost); their pad is added on top of their normal build.
- **The two find each other at run time** by that id, through the teleport broker (`findLinkTwin`). Nothing is paired by position. The reach rule holds there too (`pairReachOk`): a twin whose kind does not fit the link (a small pad, or a small/large mix) is never linked.
- **Saved hubs (R4 migration).** A base saved before R4 still has a small link pad. On rebuild (`BASE_GROWTH_VERSION` 45), its link placement adopts that unmatched small row (`adoptPreR4LinkPads`, `savedBaseMatch.ts`): the Large Teleporter goes where the plan puts it, with the old pad's rules, charge, toll, pad hold and share of health. A link pad destroyed before the save left no row and stays gone; the rest of the base lines up as on any growth bump (pieces off the new layout are dropped).

A hub makes room in its sector by dropping extra bases if the sector would go over its NPC structure budget. Existing bases don't move: the `transit` role is never rolled (weight 0), so a base's role and layout are rolled exactly as before, and only its link teleporters are new (`BASE_GROWTH_VERSION` 8).

## Riding one

- **When it fires.** A link teleporter fires **when a ship boards** (the rule from [teleporters.md](teleporters.md)), once its capacitor is charged from its base's spare power. Jumps cost what any cross-sector jump costs: the charge depends on the hops.
- **The toll.** Its owner charges a small toll, 5 credits per 1000 charge (`NPC_LINK_TOLL`). You get the usual Pay / Don't pay / Always / Never prompt. Riding without paying costs standing with the owner; it doesn't make you hostile.
- **No pairing offer.** Selecting an NPC teleporter offers no pairing (it's already linked), and the server refuses such requests.

## Convoys ride the links (H2)

NPC convoys (see [docs/architecture/economy-and-trade.md](../architecture/economy-and-trade.md)) cross between sectors abstractly: a hauler leaves at the edge, spends `hopMs` per galaxy hop in transit, and enters the far sector. Their route now rides the hub links:

- **`routeHops`** (`transitNetwork.ts`) is the shortest route where each neighbour hop costs 1 and each transit link costs `LINK_HOP_COST` (half a hop: the ride is quick, but the hauler still docks, waits for the pad and pays). It is never longer than flying.
- **`transitRouteHops`** (`galaxyBases.ts`) memoises it per pair. The `ConvoyDirector` uses it for both choices:
  - planning: the nearest exporter, counting the links;
  - transit time: `routeHops × hopMs`, at least half a hop.
- **Linked bases trade sooner and more often.** A heart's citadel and its region's border hub, or two hubs on the backbone, are half a hop apart for trade.

The drone and robot directors still route by plain galaxy hops: their waves and roaming are a separate system.

## Testing

| Layer | File |
|---|---|
| Network (pure) | `src/core/bases/transitNetwork.test.ts`: one hub per region on its border, links valid and listed at both ends, both ends grow exactly one tagged Large Teleporter on a plate centre with nothing else on its plate, no sector over its structure budget |
| Twins | `src/server/structures/teleportTwins.test.ts` R4 case: large twins link across sectors; a mismatched twin is never linked |
| Saved hubs | `src/server/bases/savedBaseMatch.test.ts`: a pre-R4 small link pad is restored as the large one with its state; a destroyed one stays gone |
| Plans | `src/core/bases/galaxyBases.test.ts`: base 0 unchanged apart from its links; the Traders run transit hubs in held sectors |
| Routes (pure) | `transitNetwork.test.ts` H2 case: riding the links is never longer than flying, shortens some routes, a link is half a hop |
| Convoys | `src/server/economy/ConvoyDirector.test.ts` H2 case: transit lasts route hops × `hopMs` |
| Integration | `tests/integration/sectorRoom/transitHubs.test.ts` (the two real rooms at a hub link's ends, real NPC bases): the ends pair by link id, fire when a ship boards, charge the toll, and carry a paying pilot to the far sector |

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

- **The network is pure core** (`core/bases/transitNetwork.ts`, `transitNetwork()`): one `transit` hub per region at a chokepoint, linked to its heart's base, up to two trade bases and (frontier hubs) the core hub. `galaxyBasePlan` adds the hub base and each base's `profile.links`; `growBase` adds one Large Teleporter per link, tagged `GrownPlacement.link`, on a plate of its own (`layAnchorPlate`).
- **Seeding.** `NpcBaseSubsystem.seed` sets `rec.npcLink`, the "when a ship boards" rule and `NPC_LINK_TOLL`. The ends pair at run time in `TeleporterSubsystem.update` through `findLinkTwin` (the teleporter in the other end's room with the same `npcLink` and a kind the reach rule allows, `pairReachOk`), like the alien gates. Never pair them by position.
- **Saved hubs.** `seedSavedGalaxyBase` calls `adoptPreR4LinkPads` after `matchSavedBase`, so a pre-R4 save's small link pad comes back as the planned large one.
- **No pairing requests** to an NPC-owned teleporter (`teleport_pair_request` refuses them).
- **v4 C — freight contracting.** `ConvoyDirector.launch` picks the carrier (`chooseCarrier`, `core/economy/freight.ts`), records owner + carrier in `economy/convoyCarriers.ts` (forgotten on every convoy end), and pays a contracted carrier's treasury its cut on delivery. `noteStandingHit` charges a raider standing with both. See docs/architecture/economy-and-trade.md.
- **H2 — convoys ride the links.** `ConvoyDirector` routes by `transitRouteHops` (a link is `LINK_HOP_COST` = half a hop) for planning and transit time; the `routeHops` option injects another. Transit stays abstract (haulers don't physically ride a pad). The drone/robot directors still use plain `hopDistance`.
- Lock: `tests/integration/sectorRoom/transitHubs.test.ts`. Story: [docs/features/transit-hubs.md](../features/transit-hubs.md).
