# Solar-system sectors

**Status:** on by default since 2026-11-08 (wrap-up plan W1c). `EQX_SOLAR_SECTORS=0` on the server or `?solar=0` in the page turns them off and gives the old ±5,000 u sectors.

## Why

The capital-ship work needed room: "dramatically increase sector sizes and everything now needs spreading out to allow room for capitals to operate" (user, 2026-11-05). Scaling the old sector up spread everything thin. A solar-system sector is instead mostly empty space with a few busy **pockets**, and a way to cross between them (warp-to). Most of the sector is never streamed, so the cost stays close to the old small sector (see "Cost" below).

## Layout

A sector spans ±2,000,000 u (`SOLAR_SECTOR_HALF_EXTENT`: ±200,000 u × the solar space scale, 10 by default; see below). `sectorSites(sectorKey)` (`src/core/galaxy/sectorSites.ts`) lays out its pockets. The layout is deterministic per sector key: server and client derive the same one, and nothing is saved.

| Pocket | Where | What happens there |
|---|---|---|
| `home` | the origin, r 5 km | Today's whole sector: bases, belts, spawns. Saved structures keep their coordinates. |
| `gate:<neighbour>` | 170 km out, on the bearing toward that system on the galaxy map, r 3 km | That neighbour's Ancients' gate. Arrivals from that system (bots, haulers, convoys) come in here. |
| `belt:<n>` | 60–140 km out, r 4 km | Mining fields: two rings of rocks (`beltPocketAsteroids`). Sectors with asteroid or mineral features get two belts. |
| `base:0` | 60–140 km out, r 4 km | The outer NPC base, when the sector has two or more. |
| `combat:0` | 60–140 km out, r 3 km | World events and elites (`pocketCentre(…, 'combat')`). |

Rules the generator keeps: pockets are at least 50 km apart, every pocket has another within 150 km (no isolated outpost), and belt, base and battle pockets stay off the gate bearings.

So in Sol Prime the Vega Reach gate is due east of Home, and warping there flies straight right.

## Moving around

- **Warp-to** crosses the sector: spool 3 s, run at 20,000 u/s, drop at the pocket's rim facing the ship. A warp never crosses the asteroid field's rock body or a structure: when one is on the line, the destination is the near side of it, and a near side closer than `WARP_MIN_DISTANCE` can't be warped to (`warpTargetFor`). The server accepts only a pocket rim with a clear line, or that near-side point (`isWarpTarget`, `server/rooms/warpRouteCheck.ts`). See [travel-state.md](travel-state.md). Player-facing story: [docs/features/warp-to.md](../features/warp-to.md).
- **The destination picker** (speed dial, Warp ▸) lists the pockets by name and distance; a blocked one offers its near side, and an unreachable one is greyed with the reason.
- **Transit pads** link Home to one other pocket in about a third of systems: instant, free and safe. The rarity was the user's call (2026-11-08). See `pocketPadPair` and [docs/features/warp-to.md](../features/warp-to.md).
- **A warp run is out of the world**, and so is a sector-to-sector trip: the ship is hidden, can't be targeted and collides with nothing ([travel-state.md](travel-state.md)).
- **Sector-to-sector** arrivals land at the gate pocket facing the system they came from.

## Who uses the pockets

- **Hunter squads and respawns:** `squadEdgePose` / `sectorEdgePose` arrive on a gate pocket's rim.
- **Trade haulers:** arrive through a gate pocket and fly to the dock. The inbound leg allows 200 u/s, so a 170 km leg doesn't time out.
- **NPC convoys:** fly the lane between the gate pocket facing their other base and the base (`solarLanePoint`), so they cross open space and can be intercepted.
- **Elites and world events:** use the battle-zone pocket.
- **The client sky:** shows the system's own few distant bodies, drifting as you cross it (`Backdrop`).

**A sector with no pockets** (switch off, or a test room whose key is not a galaxy sector) uses the classic edge (`SECTOR_BASE_HALF_EXTENT`, 5 km; not `HOME_POCKET_HALF_EXTENT`, which in solar mode is the 12.5 km deck-base pocket), never the sector extent. Before W1c, test-room haulers spawned 190 km out and never docked.

## Cost

Measured on the same machine in the same session (2026-11-08):

- **Synthetic, 500 ships spread over the whole sector** (`sectorSpace.measure.test.ts`, `diag/sector-space/`):
  - classic: tick median 1.33 ms, p95 2.54 ms, 305 KB/s to the pilot, 281 entities in view;
  - solar: tick median 1.26 ms, p95 3.26 ms, 141 KB/s, 0 in view.
- **The live galaxy** (`scripts/soak-galaxy.ts`): boots the real server with all 21 sectors and the directors, parks a pilot in Sol Prime, and samples for 8 minutes per mode. Memory is read after a forced collection (`/dev/memory?gc=1`). Results are in `diag/soak/`.

  | | Solar on | Solar off |
  |---|---|---|
  | Avg tick, p50 | 0.16 ms | 0.15 ms |
  | Worst tick per second, p99 | 3.2 ms | 3.2 ms |
  | Ticks over budget (of ~600k) | 3 | 1 |
  | Bytes/s to the pilot | 14.6 KB | 21.2 KB |
  | Physics worker live heap, start → end | 146 → 183 MB | 145 → 165 MB |
  | Process memory, start → end | 824 → 1,006 MB | 861 → 987 MB |

  Live heap is flat apart from warm-up, so there is no leak. An earlier run without the forced collection showed the worker heap "climbing" from 190 to 374 MB; that was uncollected garbage, because V8 collects lazily. Read memory trends only after a collection.

## Tests

- `src/core/galaxy/sectorSites.test.ts`: the layout rules, the pads' rarity, and the gate search at solar extents.
- `tests/integration/sectorRoom/warpTo.test.ts`: the warp lands on the rim it asked for, in any direction; a non-rim point is refused; an onlooker sees the run.
- `src/server/rooms/warpRouteCheck.test.ts`: the server accepts a clear rim or the near side, refuses a point through a structure, and keeps a warp already accepted when a structure is placed mid-spool.
- `tests/integration/sectorRoom/pocketPads.test.ts`: pads are seeded, paired, and carry a pilot.
- `src/server/livingworld/population.solar.test.ts`: arrivals land on gate pockets.

## Turning it off

- **Server:** `EQX_SOLAR_SECTORS=0`.
- **Page:** `?solar=0`. The renderer worker gets `;solar=0` in its name so it agrees with the page.
- **A single test room:** the room option `solarSectors: false`. This sets the room's own rules (warp drop points, the placement clamp); process-wide placement (arrivals, convoys) follows the env switch.

## Solar space scale (bigger sectors)

One factor, `SOLAR_SPACE_SCALE` (`src/shared-types/sectorBounds.ts`), makes a solar-system sector N times wider with "the same things, just more space between". It sets `SOLAR_SECTOR_HALF_EXTENT` (200,000 u × N) and the pocket spacing in `sectorSites` (`solarPocketSpacing(N)`: minimum gap 50 km, maximum gap 150 km, gate pockets 170 km out, other pockets 60–140 km out, all × N). Nothing else changes: ship sizes and speeds, weapon ranges, spotting, bases, each pocket's own radius and the cut asteroid field (`SLICED`) keep their sizes.

- **Default:** 10 (±2,000 km). Why: at ±200 km a base was spotted from across the whole sector, so every pocket was in view of every other. Ten times the room puts the pockets out of each other's sight with the same ships, ranges and spotting numbers. `EQX_SOLAR_SCALE=1` (and `?solarScale=1`) still gives the old ±200 km sectors.
- **Saves:** the switch wipes saves (owner decision); see "Wiping saves" below.
- **Server:** env `EQX_SOLAR_SCALE=10`.
- **Page:** `?solarScale=N` (sets `window.__EQX_SOLAR_SCALE__`). It must match the server. The welcome has a `solarScale` field (`stampSolarScale`) and the client logs `solar_scale_mismatch` when it differs (`solarScaleMismatch`; a welcome without it makes no claim). The server stamps it in `withShipScale`; the reader landed on main first because `WelcomeSchema` is strict (LESSONS 2026-11-14). Locked by `joinConstants.solarScale.test.ts`.
- **Workers:** the page appends `;solarScale=10` to the renderer worker's name (`solarWorkerNameSuffix`).
- Accepted values are 1–20; anything else reads as 1.
- **Not `SECTOR_SPACE_SCALE`:** that older knob (`EQX_SECTOR_SCALE`, `?sectorScale=`) spreads things *inside* pockets (asteroid configs, base gaps, elite and event radii) and leaves the sector extent alone.
- Already follow the extent, no work needed: `SECTOR_PLAYABLE_HALF_EXTENT`, `clampToSectorBounds`, `SECTOR_SPAN_REACH`, `DRONE_MAX_BOUNDS`, `nebulaField`, `ALIEN_GATE_EDGE_RADIUS` (= `GATE_POCKET_RADIUS`).
- **Rocks at scale 10:** the cut field stays 150 km round home. In a sector with a cut field (`hasCutField`: the map marks it `asteroid`) the BELT pockets keep the 1× spacing (60–140 km out, `FIELD_BELT_SPACING`), so they stay inside the field as clearings among the rocks; asteroid sectors skip the belt rings (`GalaxyRegistry`), so the field is their mining. Every other pocket (gates, the outer base, the battle zone) spreads ×10 and lies outside the field with no clearing. Sectors without a cut field spread their belts too and keep their belt rings.
- **Sky:** `SOLAR_SKY_SCALE` (`render/art/fx/depth.ts`) is a fixed 0.04 drift factor, not derived from the extent, so it is unchanged: the landmarks drift per km as before, so crossing a 10× wider sector sweeps 10× more sky.

### Wiping saves

The switch to 10 wipes saves (owner decision): saved pockets' structures and parked hulls sat at ±200 km positions. The wipe is the galaxy epoch wipe of the cluster-map switch (`GALAXY_EPOCH` in `core/galaxy/legacySectors.ts`, `server/db/galaxyEpochWipe.ts`, persistence-and-migrations "Galaxy epoch wipe"), never a second mechanism. If the scale ships in the same release as the epoch-2 map switch, that one wipe covers both; if it ships later, it bumps `GALAXY_EPOCH` by one.

Locks: `src/core/galaxy/sectorSites.scale.test.ts` (today's layout at 1, ×10 spacing at 10 with field belts kept inside the field, the env read, the welcome stamp).

## History

- 2026-11-21, warp route check (#1210–#1223): warps stop at the near side of an asteroid field or structure instead of passing through.
- 2026-12-02, bigger sectors Z1: `SOLAR_SPACE_SCALE` added, default 1 (no change in play).
- 2026-12-02, bigger sectors Z6: default 10 (±2,000 km); belts of a cut-field sector stay inside the field; the welcome learns the solar scale field (sent once the reader is on main).

## Server implementation notes

> Moved from `src/server/CLAUDE.md`. The short rules stay there; this is the detail.

### Solar-system sectors are on by default (wrap-up W1c, 2026-11-08)

- `SECTOR_PLAYABLE_HALF_EXTENT` is ±2,000,000 u (±200,000 u × `SOLAR_SPACE_SCALE`) unless `EQX_SOLAR_SECTORS=0`. Arrivals, convoys, elites and events place themselves by POCKET (`sectorSites`, `pocketCentre`, the gate-pocket rims), never by "the edge of the playable area".
- A sector with no pockets (a test room whose key isn't a galaxy sector) falls back to the classic edge, `SECTOR_BASE_HALF_EXTENT` (not the deck-base pocket `HOME_POCKET_HALF_EXTENT`). Never fall back to `SECTOR_PLAYABLE_HALF_EXTENT`: in solar mode that is 190 km away (test-room trade haulers never docked).
