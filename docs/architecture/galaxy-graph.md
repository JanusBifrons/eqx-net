# Galaxy Graph

The persistent EQX Peri galaxy is a **~21-sector** graph defined at
[src/core/galaxy/galaxy.ts](../../src/core/galaxy/galaxy.ts): a home **core**
region (Sol Dominion) plus three **frontier regions** — _Verdant Reach_,
_Crimson Expanse_, _Azure Deep_ — each reachable from the core through a single
**chokepoint** gateway. This replaced the original 7-sector hexagonal sunflower
(Living Galaxy Phase 1). The chokepoint shape gives the wave/transit gameplay
real geography: a drone wave must funnel through a gateway, and each region is a
natural home for cosmetic faction territory now (and contested ownership later).

The sector/faction/entry data is **generated** — see
[Regenerating the galaxy](#regenerating-the-galaxy). The design vision and the
full phased roadmap live in
[docs/architecture/living-galaxy.md](living-galaxy.md).

## Topology

```
                       Verdant Reach
        greenfall ─ emerald-span ─ verdance
                                \      |
                          bloomgate ─ thornfield
                                \      /
                              orion-belt  (chokepoint)
                                   │
   Crimson Expanse                 │            Azure Deep
   ashfront                    vega-reach        kepler-spur (chokepoint)
      \                         /   │   \           │
   cinderpath ─ scoria-drift  /     │    \      tideglass ─ coralward
        \         |          /      │     \         │   \      │
   andromeda-rim ─ emberwake       │   lyra-fringe  deepcurrent ─ marrow-trench
            \                      │      /                          │
          cygnus-arm ───────── sol-prime                       abyssal-gate
          (chokepoint)         (core hub)
```

- **Core (Sol Dominion):** `sol-prime` (hub, `0,0`), `vega-reach`, `lyra-fringe`
  — a tight, mutually-adjacent triangle. Lowest drone presence, the safe harbour
  players spawn into.
- **Verdant Reach** (chokepoint `orion-belt` ↔ `vega-reach`): asteroid-rich
  growth country.
- **Crimson Expanse** (chokepoint `cygnus-arm` ↔ `sol-prime`): ember-lit open
  void.
- **Azure Deep** (chokepoint `kepler-spur` ↔ `lyra-fringe`): a cold trench
  plunging into the abyss.

Each frontier region connects to the core through **exactly one** edge (its
chokepoint) — enforced by `galaxy.test.ts`. There are no cross-region back-routes
in v1 (pure hub-and-spoke); the generator supports adding 1–2 later.

Hex coordinates are axial (`q` east, `r` south-east; `(0,0)` = Sol Prime) and are
used **only** for the map's visual layout (pixel projection via `axialToPixel`).
The gameplay graph is the explicit `neighbours` set, decoupled from hex distance.

### Faction territory (cosmetic v1)

Every sector carries a `region` field (== faction id) and `GALAXY_FACTIONS` maps
each id to a `displayName`. In v1 this is **cosmetic and static** — it drives the
map's territory tint and the contiguous-territory hover-shrink (Phase 4). The
data model is *capable* of real ownership; the expansion ladder (derived
ownership → named factions → conquest) is documented in
[living-galaxy.md](living-galaxy.md). Each region is **graph-contiguous by
construction** (a hard generator invariant), which is what makes the hover-shrink
BFS-over-same-faction-neighbours meaningful.

### Environmental features

Each sector carries a static `features` list (`asteroid | nebula | minerals |
blackhole | station | wrecks`, append-only) — the map glyph vocabulary that gives each sector
character. Static + cosmetic; baked into the graph, so no wire cost (Phase 4
renders them).

`wrecks` (wreck fields, macro-terrain.md F3) is not hand-authored: the
generator appends it to a SEEDED pick of `WRECK_SECTOR_COUNT` (4) sectors.
`thornfield` ("tangled debris fields") is always one; the rest are the
other sectors ranked by the FNV-1a hash of `WRECK_PICK_SEED` (`wrecks:v1`) +
key, so the set changes only if the seed, the count or the sector list does.
The generator prints the pick on stderr (`wreck fields: …`, `(+asteroid)`
marks a sector that also has a rock field). Today: `thornfield` (+asteroid),
`ashfront`, `tideglass` (+asteroid), `abyssal-gate`. The server resolves it
through `sectorWreckField` (`sectorSites.ts`) into the `wreckField` room
option (`resolveSectorConfig`). The map draws no glyph for it yet; the
tooltip's feature line lists it as `wrecks`.

## Entry (drone warp-in) sectors

`ENTRY_SECTOR_KEYS` is the **baked** set of frontier-edge sectors where Living
World drone squads warp in before hopping inward, and where a killed squad
respawns (drone-warp-in design — drones never appear in an interior sector out of
nowhere). v1 entries: `greenfall` (Verdant), `ashfront` (Crimson),
`abyssal-gate` (Azure) — one per region, the frontier-most sector of each.

This is baked, **not** max-hex-distance-derived: with a multi-region shape the
regions sit at different hex distances, so a max-distance rule would pick only
the single farthest region's edge. `getEntrySectors()` / `isEntrySector()` read
the baked set; their signatures are unchanged from the sunflower era, so
[population.ts](../../src/server/livingworld/population.ts) and the
`LivingWorldDirector` are untouched.

## What "persistent" means here

Each galaxy sector has a stable string identity (`sectorKey`) — `'sol-prime'`,
`'orion-belt'`, etc. — distinct from Colyseus's autogenerated `roomId`, which
rotates every restart. Persistence rows (`game_snapshots.sector_id`, roster
`last_sector_key`, kill rows) reference this stable key. **The expansion kept all
seven original keys** (`sol-prime`, `orion-belt`, `vega-reach`, `cygnus-arm`,
`kepler-spur`, `andromeda-rim`, `lyra-fringe`) so persisted snapshots and roster
rows keep their continuity; adjacency is re-derived at runtime (never persisted),
so re-wiring them into the new shape is safe. Engineering rooms (`sector`,
`test-sector`, `swarm-soak`, …) keep `sectorKey === null` and write ephemeral
`roomId`-scoped rows.

State that survives across server restarts is captured in
[persistence-and-migrations.md](persistence-and-migrations.md).

## How rooms are wired

[src/server/index.ts](../../src/server/index.ts) iterates `GALAXY_SECTORS` and:

```ts
gameServer.define(`galaxy-${sector.key}`, SectorRoom, resolveSectorConfig(sector.key));
// …then, after httpServer.listen resolves:
await matchMaker.createRoom(`galaxy-${sector.key}`, {});
```

This scales automatically off `GALAXY_SECTORS` — a clean boot now prints
`galaxy room created` ×21. Eager creation matters because (1) snapshots hydrate
at boot, not on first traveller; (2) `matchMaker.reserveSeatFor` during transit
always finds a live target room; (3) galaxy `SectorRoom.update()` keeps ticking
while empty (the broadcast loop short-circuits at 0 clients), so the world feels
alive. An empty galaxy room with `droneCount: 0` holds no entities until a squad
roams in, so its per-tick cost is near-zero — the real population cost is the
director, not the room count.

`resolveSectorConfig` lives in
[src/server/galaxy/GalaxyRegistry.ts](../../src/server/galaxy/GalaxyRegistry.ts);
it maps a sector key to the SectorRoom-ready options bag (asteroid layout key,
drone count, max clients).

## Regenerating the galaxy

The `GALAXY_SECTORS` / `GALAXY_FACTIONS` / `ENTRY_SECTOR_KEYS` literals in
`galaxy.ts` are **generated** by
[scripts/generate-galaxy.ts](../../scripts/generate-galaxy.ts). To grow or
reshape the galaxy:

1. Edit the spec in the generator — `SECTOR_SPECS` (per-sector key, name, region,
   hex, asteroid config, features, entry flag), `REGIONS`, `CHOKEPOINTS`, and
   `CROSS_LINKS`.
2. Re-run and bake:
   ```
   pnpm tsx scripts/generate-galaxy.ts --out src/core/galaxy/galaxy.ts
   ```
   Use `--out`, not a shell redirect: the generator imports `galaxy.ts`, and a
   redirect empties the file before it loads. The generator **validates every invariant** as it builds (unique keys/hexes,
   symmetric edges, connected graph, contiguous factions, exactly one chokepoint
   per frontier region, ≥1 entry per region, legacy keys preserved) and **fails
   loudly** if the spec is malformed — so a coordinate slip never reaches prod.
3. Run `pnpm vitest run src/core/galaxy/galaxy.test.ts` (the invariants are
   re-locked independently of the generator: edge symmetry, no dangling
   neighbours, a connected graph, each faction graph-contiguous (load-bearing
   for the hover-shrink), exactly one chokepoint edge per frontier region, at
   least one entry sector per region and never the core, all 7 legacy keys
   preserved as persistence identities). `galaxy.ts` stays pure: no I/O, no
   imports outside the TS stdlib.
4. **If the change alters the shape of persisted sector state**, bump
   `CURRENT_SCHEMA_VERSION` in
   [src/server/rooms/SectorSnapshot.ts](../../src/server/rooms/SectorSnapshot.ts).
   Adding/reshaping sectors does **not** change snapshot *shape* — a new sector
   simply has no prior row → fresh spawn — so no bump is needed for that alone.
5. `pnpm dev:server`; expect `galaxy room created` ×N for the new sector count.

Do **not** hand-edit the generated literals in `galaxy.ts`; the types + helper
functions (`getSector`, `getNeighbours`, `getFaction`, `axialToPixel`, …) are
hand-maintained and safe to edit.

### N copies for scale tests (`EQX_GALAXY_SECTORS=xN`)

A perf run can boot N copies of the baked galaxy (`core/galaxy/galaxyCopies.ts`,
cold-sectors plan C3): `EQX_GALAXY_SECTORS=x5` gives 105 sectors. Copy i of
`sol-prime` is `sol-prime-x<i>`; each copy is a closed island (its neighbours
point into the same copy), shifted 10 hex columns along the map, with its own
entry sectors and NPC bases. Only the server reads the env, so the client map
still shows the baked galaxy: it is for measuring, not playing. The generated
file builds `GALAXY_SECTORS` from the baked list through this helper, so an
unset env is exactly the baked galaxy.

### Cluster-and-neck generator (bigger map, step 1: pictures only)

`core/galaxy/clusterMapGen.ts` makes a seeded random map of about 250–290
sectors: chunky round **clusters** joined by **necks** 2–3 sectors wide. A neck
is a route path plus one ring of widened cells; routes inside a neck are a tree
(seeded with the path), so one route runs through and the neck stays a choke.
No one-sector-wide strings.

- **Start cluster, old keys as names only.** Cluster 0 is an ordinary
  generated cluster centred on hex (0, 0), at least as big as today's galaxy.
  Its cells nearest the centre take today's 21 keys and names
  (`legacyNamesFrom(GALAXY_SECTORS, DEFAULT_SECTOR_KEY)`: `sol-prime` at the
  centre, the rest by their old distance from it), so code naming those keys
  still resolves. Their hexes, routes, pockets and gates all come from the new
  map: nothing else of the old layout is kept.
- **The map switch wipes saves.** When the game moves to this map (a later
  step), persisted sector state is wiped and every sector starts fresh.
- **Keys.** `g-<cluster>-<n>` and `neck-<id>-<n>`, stable per seed, never ending
  in `-x<digits>` (reserved for copies). Names are placeholders.
- **Dials** (`APPROVED_CLUSTER_MAP_OPTIONS`, owner-approved prototype gen3):
  `target` 250, `clusters` 13 (start included), `minSize`/`maxSize` 10/30
  (relative cluster sizes), `spacing` 4.8 (centre gap), `loops` 0.35 (extra
  necks between near clusters), `inner` 1.2 (extra routes inside a cluster),
  `compact` 0.9 (rounder clusters), `neckWidth` 1 (rings round a neck path),
  `share` 0.78 (share of `target` in clusters), `branches` 3 (necks out of the
  start cluster).
  With the irregular home group the totals land ~5–15 % over `target`
  (seeds 1–10: 253–288).
- **Three gateways.** The start cluster has exactly `branches` (3) necks, one
  per frontier region. Each leads to a *gateway* cluster near the start,
  spread round it; every other cluster joins one branch by spanning trees
  grown from the gateways (lightest branch first), so each frontier region
  meets the core across one neck.
- **Stats:** count, clusters, necks, neck sectors, choke sectors
  (articulation points with ≥ 6 sectors on both sides), average routes, dead
  ends, widest (diameter in jumps), connected.
- **Validation:** `validateClusterMap` (in `clusterMapCheck.ts`) throws unless
  keys and hexes are unique, routes are two-way and hex-adjacent, every sector
  is reachable and no key ends in `-x<digits>`.
- **Picture:** `pnpm tsx scripts/galaxy-picture.ts --seed 42 > out.svg` (or
  `--out out.svg`): clusters by hue, necks grey, the start cluster pale gold, choke sectors
  outlined gold, routes white; stats on stderr. `--by region` tints by power
  region instead (faction colours, necks paler) and rings entry sectors red.
- **Per-sector game data** (`clusterMapSectors.ts`, `generateGalaxySectors`):
  the full `GalaxySector` list plus `entrySectorKeys`, same shapes as the baked
  galaxy.
  - *Regions:* the start cluster is `core`. The other clusters are adjacent
    when one neck (a connected run of neck sectors) touches both; the three
    gateway clusters (fallback: three far-apart seed clusters) grow, smallest
    group first, into the three frontier powers. A neck a group grew through
    is that group's; any other neck takes its lowest-id non-start cluster's
    region. Every region is contiguous and meets the core across exactly one
    neck, its chokepoint.
  - *Features:* kept keys keep their old features and asteroid config; other
    sectors draw a pair from the kept sectors' mix (not the start sector's
    own) by the shared seeded hash (`seededPick.ts`, the `wrecks:v1` hash);
    necks draw only non-dense, station-less pairs. Wreck fields: a seeded pick
    over all sectors at the baked share, 4 of 21.
  - *Entries:* per frontier region, up to 2 dead ends within 2 hexes of the
    region's farthest sector (fallback: its farthest, least-linked sector).
  - *Names:* kept keys keep their names; others come from a seeded syllable
    list (`clusterMapNames.ts`), unique, no digits. Descriptions are built
    from the features. `droneCount` and `defaultSpawn` take the baked defaults.
  - *Validation:* `validateGeneratedGalaxy` = `validateClusterMap` plus
    `validateGalaxy` (`galaxyValidate.ts`), the same check
    `generate-galaxy.ts` runs on the baked galaxy (which also demands its
    legacy keys and one chokepoint per region).

`generate-galaxy.ts` bakes this map (seed `GALAXY_SEED`, 42) into
`galaxy.ts`; at seed 42 it has 281 sectors (core 21, Verdant Reach 104,
Crimson Expanse 107, Azure Deep 49).

## Runtime APIs

- `GET /galaxy/sectors` — public route, the static graph.
- `GET /galaxy/snapshot` — public route, LIVE per-sector state (`SectorLiveState[]`:
  players / enemies / neutrals / structures + the static region faction as `owner`,
  cosmetic v1). Aggregated by the `LivingWorldDirector` on its ~1.5 s control tick and
  cached (O(1) per request) behind the injected `galaxyStatsProvider` singleton;
  null-guarded to the static graph + zero counts when the Living World is disabled
  (`EQX_DISABLE_LIVING_WORLD`). Client polls every 3–5 s (Phase 4). Shape + zod live in
  `src/shared-types/galaxySnapshot.ts`.
- `getSector(key)`, `getNeighbours(key)`, `isNeighbour(from, to)`,
  `getFaction(id)`, `getEntrySectors()`, `isEntrySector(key)` — pure lookups
  exported from `src/core/galaxy/galaxy.ts`. Server-side transit validation uses
  `isNeighbour` as defence-in-depth against malformed `engage_transit` requests
  (rejecting non-neighbour hops with `reason: 'not_neighbour'`).

## The galaxy map (single shared canvas)

There is exactly **one** Pixi galaxy renderer —
[`GalaxyMapLayer`](../../src/client/render/galaxy/GalaxyMapLayer.ts) — on the one
shared gameplay canvas (the former second `Application` / `GalaxyOverviewScreen`
"Map A" was deleted in the 2026-06-05 single-canvas refactor; do not
re-introduce a second `Application`). It has two modes (selectability decided by
the pure
[`galaxyLayerDecisions.ts`](../../src/client/render/galaxy/galaxyLayerDecisions.ts)):

- **`selector`** — the full-screen spawn/warp picker: every sector tappable,
  free pan/zoom.
- **`overlay`** — the in-game transparent HUD: only docked neighbours of the
  current sector are tappable; non-neighbours render as faint outlines.

The layer lives worker-side; state crosses via the
`SET_VISIBLE / SET_CURRENT_SECTOR / SET_TRANSIT_DOCKED / SET_OVERLAY_MODE /
SET_GALAXY_STATS / RESIZE` protocol. Phase 4 of the Living Galaxy roadmap
**shipped** the faction territory tint, the contiguous-territory hover-shrink
(per-territory sub-containers; pure `galaxyTerritories.ts`), static per-sector
feature glyphs, and the live count glyphs (polled off `/galaxy/snapshot` by
`app/useGalaxyStats.ts`). See `src/client/CLAUDE.md` + `living-galaxy.md`.

## Why generated TS, not a SQLite-backed graph

For a ~21-sector galaxy the trade-offs still favour a pure, generated TS module:

- **Zero schema churn** — no tables, no migrations, no admin route.
- **Design-time editable + reviewable** — the generator spec is a PR-reviewable
  diff, and the baked output is a deterministic artefact.
- **Pure module** — usable from `src/core` without breaking the boundary
  invariant (no `node:sqlite` in core).
- **Multi-VM-trivial** — every VM ships the same code, so the graph is
  consistent across a future cluster.

The cost is that reshaping the graph requires a deploy — fine for the foreseeable
design (no admin-tool requirement yet).

## Future plans

- **Live map intel.** `GET /galaxy/snapshot` shipped (Phase 3); the map's live
  count + feature icons (Phase 4) consume it — see [living-galaxy.md](living-galaxy.md).
- **Derived + named-faction ownership, then conquest** — the `region`/faction
  seam is built to carry it (the four-rung ladder in `living-galaxy.md`).
- **Cross-region back-routes.** The generator's `CROSS_LINKS` hook supports 1–2
  shared-chokepoint links between adjacent frontier regions; v1 ships none.
- **SQLite-backed runtime-mutable graph** — only if seasonal reshuffles / an
  admin tool become a goal; the `GalaxySector` shape is already the right
  contract for that swap.

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

### From the server Thresholds section

Moved verbatim from the old "Thresholds" section of `src/server/CLAUDE.md`. The rules stay there in short form; current values are in [server-thresholds](server-thresholds.md). Dates, plan names and "was" notes below are history.

- **Phase 8 (sub-phase A — shipped) — Persistent galaxy substrate**: 7-sector hexagonal sunflower defined in [src/core/galaxy/galaxy.ts](../../src/core/galaxy/galaxy.ts) (Sol Prime centre + 6 outers). Each galaxy sector is registered as `gameServer.define('galaxy-${key}', SectorRoom, { sectorKey, ... })` and **eagerly created** at boot via `matchMaker.createRoom` (see [src/server/index.ts](../../src/server/index.ts) `main()`), so they hydrate from snapshots before any traveller arrives and so future seat reservations always land on a live room. Engineering rooms (`sector`, `test-sector`, `swarm-soak`, `swarm-tidi`, `swarm-tidi-burn`) keep `sectorKey === null`, lazy-create on first join, and have no persistent identity. Galaxy `SectorRoom`s persist swarm health every 60 s (and on `onDispose`) via the dormant-since-Phase-7 `saveSnapshot` op now activated, keyed by `sectorKey` not `roomId`. Hydration on `onCreate` reads the most recent row from `game_snapshots`, validates `schemaVersion === CURRENT_SCHEMA_VERSION` (mismatch ⇒ silent fresh-spawn); a row never expires (cold sectors C6). Bumping `CURRENT_SCHEMA_VERSION` in [src/server/rooms/SectorSnapshot.ts](../../src/server/rooms/SectorSnapshot.ts) is the canonical "tear down all sectors and reseed" knob. Galaxy sectors run the simulation step regardless of player count (so the world feels alive when empty); the broadcast loop short-circuits when `clients.length === 0`. See [docs/architecture/galaxy-graph.md](galaxy-graph.md) and [docs/architecture/persistence-and-migrations.md](persistence-and-migrations.md). Sub-phase B layers Limbo (15 min disconnect TTL, 30 s transit-in-flight) and 15-second `setSeatReservationTime` for inter-sector hyperspace transit on top.
