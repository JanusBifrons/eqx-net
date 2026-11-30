# Off-screen indicators ("ring radar") — research, diagnosis, target design

> **Status (2026-11-08):** Wave 2 shipped the edge radar (`render/halo/edgeRadar.ts`, radar sandbox room) and account identity (PR 3a, #171). The plan's last two steps, settings saved per account/ship (PR 3b) and the radar settings window (PR 4), were **dropped** by the user; see `docs/SHELF.md` ("Radar settings saved per account") for the reasoning and how to revive them. The Wave 1 status below is kept for history.

> **Status (2026-10-31):** Wave 1 of plan `sparkling-wondering-rose` — the
> researched replacement for the 2026-06 "tuned from first principles" version
> of this doc (which listed a deeper research pass as its open follow-up).
> Sections 1–2 describe the code **as it is today**; sections 3–5 are the
> **target** design that Wave 2 implements. Code: `src/client/render/HaloRadar.ts`
> + `src/client/render/halo/*`.

## 0. Summary

Playtest verdict: icons draw **too close, too big, too opaque**, and they still
appear for things that are visible on screen. The root cause is one design
choice, not bad tuning: **distance is encoded as ring radius**, so the nearest
(most important) contacts are pulled into the middle of the play area, drawn at
the largest size, at constant full opacity. The research consensus is the
opposite: put proxies **at the screen periphery**, use position for
**direction only**, and carry distance on **size + opacity**. Defaults differ
**by device** (touch vs desktop), and every look/which-objects choice becomes a
per-player, per-device, database-persisted setting.

## 1. What the code does today (verified from source)

Pipeline (`HaloRadar.update`, per frame): gather drones/structures from the swarm
mirror + remote ships → drop anything whose **centre point** is inside the
viewport shrunk by a dead-zone → sort nearest-first, cap 64 → 15° wedge grouping
beyond a banded grouping distance → project → spring-smooth → fade-in.

| Constant | Value | Effect |
|---|---|---|
| `INNER_RADIUS_FRAC` / clamp | 0.24·screenMin, 70–240 px | where the NEAREST contacts sit — mid play area |
| `OUTER_RADIUS_FRAC` / clamp | 0.48·screenMin, 160–400 px | where far contacts sit |
| `DIST_MIN` / `DIST_MAX` | 1200 / 7500 u | distance band mapped onto the radius |
| `EXP_CURVE_K` | 12 | saturation: t≈0.78 @2 km, 0.92 @2.5 km, 0.97 @3 km |
| `ARROW_SCALE_NEAR/FAR` | 1.15 / 0.65 | biggest glyph = nearest = innermost |
| `GLYPH_RADIUS` (+grouped) | 7 (9) px; touch ×0.65 | |
| glyph alpha | fill 0.92, stroke 0.85, hostile glow 0.4 (r 11) | **constant** — no distance fade |
| `DEAD_ZONE_PX` | 48 desktop / 28 touch | viewport inset for the on-screen test |
| `RADAR_MAX_DISTANCE` | 10 000 u | hard cutoff (pop-out, no fade) |
| `HALO_APPEAR_FADE_MS` | 160 | only opacity animation |

### Defects

1. **Too close.** Anything nearer than 1200 u clamps to the inner ring at
   70–240 px from the ship — inside the focus region. The radii ignore zoom and
   have no relation to where the screen edge actually is in world units.
2. **Distance is unreadable beyond ~2.5–3 km.** The k=12 curve saturates, so
   everything farther is glued to the outer ring at the same size.
3. **Too big where it matters most.** Size peaks exactly at the innermost ring.
4. **Too opaque.** Opacity never varies with distance (the old doc's table said
   "fade" — only scale was ever implemented).
5. **Visible objects get icons.** The test uses the object's centre point
   against an *inset* rectangle, so an object visible near the edge — or
   partly on screen — keeps its icon.
6. **Worker-isolated store read (desktop).** `HaloRadar` reads `useUIStore`
   directly; on the desktop OffscreenCanvas worker that is a frozen copy
   (`DOCKED`/`pilot`), so the transit-clear and the spectator camera-centred
   ring never run there. (Touch uses the main-thread renderer, so phones never
   had this.) Separately, the main-thread path clears the ring for all of
   SPOOLING — the 30 s window in which drones can attack you.
7. **Not configurable** in any way.

## 2. Research and industry practice

| # | Finding | Source |
|---|---|---|
| R1 | Every studied off-screen technique places its proxy **at the display border**, keeping the focus region free: Halo (arcs reaching in from the border), Wedge (isosceles triangles at the border, more accurate than Halo, esp. in corners), EdgeRadar (compressed border band). The game-industry default is the same: an indicator clamped to the screen edge with a margin. | Baudisch & Rosenholtz, *Halo*, CHI 2003 ([ref](https://bibtex.github.io/CHI-2003-BaudischR.html)); Gustafson, Baudisch, Gutwin & Irani, *Wedge*, CHI 2008 ([ref](https://dx.doi.org/10.1145/1357054.1357179), [slides](https://cs.uwaterloo.ca/~lank/CS889/s20/slides/02.Wedge.pdf)); Gustafson & Irani, *Comparing visualizations for tracking off-screen moving targets*, CHI EA 2007 ([ref](https://hci.cs.umanitoba.ca/Publications/details/comparing-visualizations-for-tracking-off-screen-moving-targets)); [Tuts+ edge indicators](https://code.tutsplus.com/positioning-on-screen-indicators-to-point-to-off-screen-targets--gamedev-6644t) |
| R2 | **Position = direction; distance on a separate channel.** Arrow-style proxies with a distance cue let users order targets by distance faster and more accurately than Halo. | Burigat, Chittaro & Gabrielli, MobileHCI 2006 (summarised in the Wedge paper + the 2017 AR follow-up, [ref](https://unpaywall.org/10.1145%2F3098279.3122124)) |
| R3 | **Clutter is the dominant failure** once several targets are off-screen: overlap must be avoided (Wedge rotates proxies until they stop colliding) and similar-bearing contacts aggregated. | Wedge, CHI 2008 |
| R4 | **Selective display + anti-flicker:** show only relevant classes; when an object repeatedly enters/exits the frame, suppress the re-emphasis (hysteresis on re-entry). | Riot Games patent US12029980, *Selective indication of off-screen object presence* ([ref](https://patents.google.com/patent/US12029980)) |
| R5 | **Per-category, per-player display profiles** are the established pattern for space games with many object classes (EVE: separate bracket profiles from overview profiles, per tab). | EVE Online forums: [brackets](https://forums.eveonline.com/t/brackets/131024), [bracket filtering](https://forums.eveonline.com/t/enabling-icons-for-wrecks-probes-etc-on-screen-but-not-overview/142754) |
| R6 | **Distance perception is compressive (Weber–Fechner):** a log mapping keeps near-range differences legible without saturating far ones. **Perceived size tracks area** (Stevens: exponent ≈0.7) — but our size ramp is an *ordinal* cue (nearer = bigger), not a quantity to be read off, so no proportional-symbol (Flannery) correction is needed; a single shaping exponent suffices. | Stevens' power law ([ref](https://www.cis.rit.edu/people/faculty/montag/vandplite/pages/chap_6/ch6p10.html)); proportional-symbol scaling ([ref](https://en.wikipedia.org/wiki/Proportional_symbol_map)) |
| R7 | **Indicators must not hide under HUD.** On touch, the thumb zones (joystick, fire/boost cluster) and corner chips occlude the screen edge exactly where edge indicators live; the indicator track must avoid them. | Mobile HUD layout practice; this project's slot layout (`src/client/layout/anchors.ts`) |
| R8 | **Legibility + colour-blind safety:** shapes must stay distinguishable at their minimum size, and colour must not be the only cue (red vs amber is a poor pair). | Game accessibility guidance; the existing shape-coded visual language (`entityVisuals.ts`) |

## 3. Target design (objective rules)

1. **Track at the periphery.** Icons sit on a rounded-rectangle track inset from
   the screen edge, at the point where the ray from the **screen centre** to the
   object's projected screen position meets the track (camera-relative — works
   identically in pilot, spectator and during a camera glide).
2. **No icon for anything with any part visible.** Test the object's bounding
   circle against the viewport; hide on any overlap, re-show only once it is
   fully outside by a hysteresis margin.
3. **Distance → size + opacity, never position.**
   `d_off` = world distance from the object to the viewport rectangle
   (point-to-rect, minus its radius — bearing-independent, continuous at
   corners); `t = ln(1 + d_off/d0) / ln(1 + Rv/d0)` clamped to [0,1]; size and
   alpha interpolate near→far by `t^sizeGamma`. Just off-screen always reads as
   "just off-screen", at any zoom.
4. **Fade, don't pop.** Absolute range cutoff `R` from the reference point;
   alpha ramps to 0 over the last `fadeBand` of `R`. Stale entities (no update
   for ~500 ms) are dropped. The interest radius is **not** a cap (out-of-interest
   entities still stream at the decimated rate).
5. **De-overlap along the edge** (sort by perimeter position, push apart to a
   minimum spacing), keep 15° wedge aggregation for far clusters, cap the count,
   priority hostile > player > neutral > structure.
6. **Avoid HUD exclusion zones** measured live from the slot hosts (+ safe area,
   + orientation) and pushed to the renderer; icons slide along the track out of
   them.
7. **Device-aware defaults and settings** (§4) — touch is its own design, not a
   scaled-down desktop.
8. **Categories are radar-only** (hostile, neutral, player, structure, asteroid,
   scrap, loot, trader); the first four reuse the shared `ENTITY_VISUALS` shapes and
   colours. Off-by-default categories are range-filtered before the sort.
   RTS Part A: there is no category for a ship an AI pilot flies (the old
   `lingering`, retired; an old saved pref carrying it parses with the key
   dropped): every ship is a `player` contact, your own fleet in
   `OWN_SHIP_COLOUR` (white, the far icons' "you"), others in the player colour.
9. **Lock marks** (fire control). NPC locks start beyond the screen edge, so an
   off-screen contact locking the local ship (own-ship `lockedBy`, acquiring or
   locked) draws in threat red, and one of the pilot's own LOCKED targets
   (`groups[gi].l[].s === 2`) in that group's colour (`hud/groupColours.ts`);
   threat wins when both apply. Marked contacts sort first for the icon cap,
   get the hostile minimum size and are never folded into a wedge. The decision
   is the pure `halo/lockMarks.ts` `radarLockTint` over `mirror.localGroups` /
   `mirror.localLockedBy` (both on the structured-cloned mirror, so the worker
   path has them). On-screen lock visuals are unchanged (AimFeedbackRenderer).
10. **Edge-stuck world tag** (selection HUD S9). When the focus (or the
   selected group's centroid) is off screen, the DOM world tag
   (`hud/worldTag.ts`, `hud/worldTagEdge.ts`) sticks to the edge on the same
   track maths (`placeOnTrack` → `resolveBlocked` → `trackPoint`), its track
   inset by the tag's half size and the HUD rects grown by it; an arrow in the
   relation colour points at the anchor, with the distance from the camera
   centre (`formatContactKm`; the own ship in Fly, the camera follows it).
   It takes taps only then: a tap glides the camera there (`glideCameraTo`).
   While a single tag is edge-stuck, `RenderMirror.worldTagEdgeId` names the
   focus and the radar skips that entity (`halo/tagSkip.ts`): one arrow, not two.
11. **Compact world tag** (selection HUD S10). At far zoom the tag shrinks to
   one line, the type name (or "5 ships") + an owner-colour dot; no owner
   line, no hull bar; pointer, bob and the edge layout stay. The switch is the
   far-zoom icon rule `isIconOnly(diam, wasIconOnly)` with its hysteresis
   (`render/farIconRule.ts`, shared with `FarZoomIcons`) on `focusScreenDiam`.
   A group tag uses the focus's diameter when one of the group is focused,
   else its biggest hull radius × the zoom from `viewHalf`
   (`worldTagCompactDiam`). The writer flips the root's `data-compact` on
   change only; CSS picks the layout (no React render).

## 4. Defaults

Sizes are CSS px (the renderer's resolution handles device pixel ratio).

| Setting | Desktop | Touch | Rationale |
|---|---|---|---|
| Edge inset | 20 px | 14 px + live HUD exclusions | R1, R7 — a small margin from the edge |
| Icon diameter near → far | 12 → 7 px | 10 → 6 px | R2/R6 ordinal size cue; touch screens are physically small |
| Hostile minimum | 8 px | 7 px | R8 — star shape stays legible |
| Opacity near → far | 0.75 → 0.20 | 0.85 → 0.35 | distance cue; higher floor on touch for outdoor/sunlight readability |
| Glow | hostile only, faint | hostile only, faint | "too opaque" — no glow by default |
| `d0` / `Rv` (log curve) | 500 u / 4000 u | 500 u / 4000 u | R6 — legible near band, unsaturated far band |
| Range `R` / fade band | 10 000 u / 15 % | 10 000 u / 15 % | R3 — fade, don't pop |
| Visibility hysteresis | 16 px | 12 px | R4 |
| Min spacing (de-overlap) | 12 px | 10 px | R3 |
| Max icons | 24 | 12 | R3 — fewer on a small screen |
| Categories on | hostile, player, neutral, structure | hostile, player, structure, neutral | asteroids / scrap off by default |

These are starting values to be **validated in the `radar-sandbox` room**
(objects at graded distances and bearings incl. corners, drones flying in/out
and across the edge) on a desktop viewport and a touch-emulated phone viewport
(portrait + landscape), then locked in tests. The configuration UI exists for
*customising*, not for finding these.

## 5. Configuration & persistence (Wave 2)

- One zod schema + version + per-device defaults in `src/shared-types/settings/radar.ts`.
- Saved in the server database per **user / player / ship** level and per
  **device class** (`desktop` | `touch`), resolved
  `default[device] → user[device] → player[device] → ship[device]`. A new
  device class starts from its own tuned defaults (never inherits the other
  device's overrides); the modal offers "copy from desktop/mobile".
  Player-level settings rely on the account-bound playerId (PR 3a,
  [player-identity.md](player-identity.md)).
- Live-editing modal (MUI `Dialog`, `xs`): global sliders, per-category
  toggle/shape/colour/size/opacity, reset to this device's defaults, save for
  all ships / this ship.

## 6. Invariants that still apply

- `HaloRadar.update()` is per-RAF → invariant #14: all new helpers allocation-free
  (scalar math + caller-owned scratch; `Camera.toScreenInto` /
  `getVisibleBoundsInto` instead of the allocating variants).
- Decision logic stays pure + unit-locked; Pixi painting stays in
  `arrowGraphics.ts` / `HaloRadar.ts`. Size/alpha go through `scale`/`alpha`;
  a glyph is repainted only on a shape/colour change.
- Nothing under `src/client/render/**` may read the Zustand store — state
  crosses into the renderer via setters / worker messages (the §1 defect 6 class).
- `pixiY = -gameY` for every world→screen projection.

## 7. Incoming fire (naval shells)

At real-scale ranges a 16" shell flies up to ~30 s from a gun far off screen.
`render/incoming/IncomingFireWarning.ts` warns the ship it is falling on.

- **Source.** The naval shells (`naval_*`) already in `mirror.projectiles`
  (snapshot-derived, #16; no event). The server sends a far shell to any
  viewer whose view holds its path or fall point (PR #425).
- **Prediction** (`incomingFire.ts`, pure). Closest approach of the shell to
  the local ship, both on straight lines (relative motion), clipped to the
  shell's remaining flight. Remaining flight = the gun's `maxTicks` minus the
  time flown since the client first saw the shell. A shell that can land near
  you is sent from its first snapshot, so first-seen is close to fired; one
  first seen mid-flight only gets a longer segment past its real end, which
  is out of view and so never inside the danger radius.
- **Danger radius** = `shipTuning(kind).incomingFireRadius` (#18) + the gun's
  splash radius. `incomingFireRadius` = 2 × (hull radius + shield pad): the
  shield ball a shell must touch, plus one more ball-width for the ship's turn
  and the straight-line error. Fighter (2× B) 88 u; battleship ~5,790 u.
- **Grouping.** Passes whose fall points are within 2 × the radius and whose
  arrivals are within 2 s share a marker (one salvo, one marker per fall area),
  showing the soonest arrival.
- **In-world marker.** A red reticle ring (danger radius on screen, clamped to
  12–320 px) at the fall point, pulsing, with a 10 px countdown under it
  ("3.4s"). Screen-space layer on the stage, so it keeps its size at any zoom.
- **Off screen.** The fall point is beside the ship, so the ring is usually
  on screen; what is off screen is the GUN. `HaloRadar.setIncoming` draws one
  red chevron on the radar track, pointing at the soonest group's shells,
  with its countdown just inside it. Same track and HUD-blocked intervals as
  every other icon, so it never sits on a HUD widget (mobile or desktop).
- **Far shell size.** `projectileSpriteUpdater` draws every naval shell at
  least its calibre's floor wide at any zoom (`shellMinScreenPx`): 5" 3 px,
  8" 4 px, 12" 5 px, 16" and up 6 px; the `?fx=new` streak keeps its 10:1
  shape (a 16" shell is at least 6 × 60 px), the classic dot is that wide.
  The same rule for every shell, whoever fired it at whoever (owner play test
  2026-11-30: shells exchanged between other ships read as "not firing").
  The railgun slug keeps `SHELL_MIN_SCREEN_PX` (3 px). Lock:
  `projectileMinScreen.test.ts`.
- **Far bolt, tracer and beam size.** The same floor covers every other
  projectile: bolts and tracers (the `?fx=new` `FxProjectiles` views and the
  classic sprites) are drawn at least `PROJECTILE_MIN_SCREEN_PX` (2.5 px)
  long and `PROJECTILE_MIN_SCREEN_WIDTH_PX` (0.5 px) wide (`minStreakSizeMul`,
  one multiplier, so the bolt's trail scales with its head); the plain combat
  beams (`REMOTE_BEAM_STYLE`, `LIVE_BEAM_STYLE`) carry `minScreenPx`
  `BEAM_MIN_SCREEN_PX` (0.6 px). All kick in only below a fighter's spawn
  zoom (~0.35 px/u), so fighter-zoom fire is unchanged. Lock:
  `projectileMinScreen.test.ts`.
- Renderer state only (never Zustand, #2); pooled, generation-swept, no
  per-frame allocation (#14); lives in `PixiRenderer.update`, so both render
  paths (main thread and worker) draw it. Locks: `incomingFire.test.ts`,
  `IncomingFireWarning.test.ts`.

## 8. On-screen ships at far zoom (far-zoom ship icons)

The radar marks contacts OFF screen; this section is its on-screen partner.
A capital pilot can zoom out to ~0.03 (and lower in `?navalRange=real`), where
a fighter is under 2 px wide. The first answer (capital R&D round 3 E1, "LOD
dots") drew a 3 px square, which a filmed clip showed as barely visible yellow
specks and which vanished on a phone. Owner decision (2026-11-12): small ships
get a clear, constant-size icon at far zoom, like an RTS unit marker, so you
can always see the fighters around you. It applies to every player.

- **What.** `render/pixi/FarZoomIcons.ts`. Each player ship (`mirror.ships`)
  and drone (swarm kind 1) has a 10 px chevron (`FAR_ICON.sizePx`) pointing
  along its heading (the icon copies the sprite's rotation; nose = local −y,
  the ship's forward). Asteroids, structures and scrap keep their art.
- **When.** The decision is pure (`farIconAlpha`, `isIconOnly`) on the TRUE
  sprite's on-screen diameter `2 · radius · zoom` in CSS px:
  - above `fadeStartPx` (14): no icon, the sprite as normal;
  - from 14 down to `solidPx` (8): the icon fades in linearly over the
    still-drawn sprite, so nothing pops;
  - below 8: the icon is solid and the sprite stops rendering
    (`renderable = false`, its turrets with it); it comes back above
    8 × `hysteresis` (1.25) = 10 px.
  At the 2× ship scale a fighter or scout at the spawn zoom (~0.35) is 14–17 px:
  no icon, so normal play looks the same. At the ordinary 0.15 floor a fighter
  is ~7 px (icon solid); at a battleship's ~0.03 floor, ~1.4 px.
- **Colour** is the relationship the radar and contacts list use, read from
  the player's radar prefs (`setRadarPrefs` → `setColoursFromRadar`):
  hostile drones (`isHostileToLocal`) red, other pilots green, trade haulers
  teal, other drones amber; your own ship white.
- **Cost.** One sprite per entity, made on first sight and swept by a
  generation stamp; all icons share one canvas texture (`farIconTexture`, a
  32 px white chevron with a dark rim that survives any tint), so they batch
  into one draw call in one container above the ships. No per-frame
  allocation (#14). It runs in `PixiRenderer.update`, so the worker and the
  main-thread render paths both draw it. The display-object count is the same
  as the old dots (one per ship or drone, visible only in the fade band or
  below); the E2E counter is still `__eqxArtStats().lodDots` (icon-only count).
- **Locks.** `FarZoomIcons.test.ts` (fade curve, hysteresis, no-pop ordering,
  spawn zoom untouched, relationship colours, heading, constant screen size,
  one texture) and `tests/e2e/capital-helm.spec.ts` ("fighters draw as
  icons").

## Client rules in detail

Moved verbatim from `src/client/CLAUDE.md`, which keeps the short form of each rule and points here.

- **Off-screen ring indicator (halo radar) — clustering + on-screen suppression + dead-zone (Equinox Phase 3, WS-B).** `HaloRadar.update()` is per-RAF (invariant #14 — all helpers are alloc-free scalar math + caller-owned `out` scratch). Decision logic is PURE + unit-locked (Phase A3 rule); the Pixi painting stays in `arrowGraphics.ts` / `HaloRadar.ts`. Three behaviours + thresholds: (1) **on-screen entities are excluded at CANDIDATE-BUILD time** via the pure `isEntityOnScreen` (`halo/visibility.ts`), NOT a timer — this replaced the old `ON_SCREEN_HIDE_MS=500` timer that let a just-placed visible structure's ring icon pop in / zoom / vanish. (2) **Distance-banded wedge grouping** — `groupingDistanceForBand(closestDist)` (`halo/wedgeGrouping.ts`) bands the grouping distance from `RADAR_GROUPING_DISTANCE_MIN=250` u (close ⇒ tight grouping, close clusters collapse to one wedge rep) up to `RADAR_GROUPING_DISTANCE_MAX=2000` u (far ⇒ legacy flat distance, spread-out targets keep singleton arrows). (3) **Dead-zone hysteresis band** — `getVisibleBoundsWithDeadZone` insets the on-screen rect by `DEAD_ZONE_PX_DESKTOP=48` / `DEAD_ZONE_PX_MOBILE=28` px (× world-per-px) so an edge-grazing contact doesn't flicker on/off the ring. (4) **Mobile glyph scaling** — `HALO_GLYPH_TOUCH_SCALE=0.65` via `haloGlyphRadius(grouped, isTouch)` (`halo/arrowGraphics.ts`); `isTouch` threads from `PixiRenderer._isTouch` → `new HaloRadar(isTouch)` (constructed in the PixiRenderer constructor BODY, not a field initializer, so it sees the assigned `_isTouch`). Industry-standard rationale + the full constant table: [docs/architecture/off-screen-indicators.md](../../docs/architecture/off-screen-indicators.md). (5) **Lock marks** — an off-screen contact locking you tints threat red, your own LOCKED target tints its group colour; pure `halo/lockMarks.ts` `radarLockTint` over `mirror.localGroups`/`localLockedBy`, marked contacts are never wedge-grouped (`Candidate.marked`) and sort first. Locks: `halo/visibility.test.ts`, `halo/bandedGrouping.test.ts`, `halo/arrowGraphics.radiusScale.test.ts`, `halo/lockMarks.test.ts`; E2E `ring-indicator-*.spec.ts`.

- **Far-zoom ship icons (owner decision 2026-11-12; replaced the round-3 LOD dots).** [render/pixi/FarZoomIcons.ts](../../src/client/render/pixi/FarZoomIcons.ts): a player ship or drone whose TRUE on-screen diameter (`2 · radius · zoom`, CSS px) drops below `FAR_ICON.fadeStartPx` (14) gains a constant 10 px heading chevron that fades in linearly; below `solidPx` (8) it is solid and the sprite stops rendering (`renderable = false`, back above 8 × 1.25). Coloured by the radar relationship colours (hostile / pilot / neutral / trader; yours = white, your AI-flown fleet included; follows `setRadarPrefs`). One shared canvas texture, one container, generation-swept pool, no per-frame allocation. Keep `fadeStartPx` below a fighter/scout at the spawn zoom so normal play is untouched (locked at the 2× ship scale). Asteroids, structures and scrap are out of scope. Locks: `FarZoomIcons.test.ts`, `tests/e2e/capital-helm.spec.ts`. Story: [docs/architecture/off-screen-indicators.md](../../docs/architecture/off-screen-indicators.md) section 8.

### Incoming naval fire

- `render/incoming/IncomingFireWarning.ts` marks naval shells on course for the local ship (fall-point reticle + countdown) and hands its groups to `HaloRadar.setIncoming`, which points a red chevron at off-screen guns. Derived from `mirror.projectiles` only (#16), renderer state only (#2), alloc-free (#14).
- The danger radius is `shipTuning(kind).incomingFireRadius` (#18) plus the gun's splash; don't hard-code one. Far naval shells are drawn at least their calibre's `shellMinScreenPx` wide. Story: `docs/architecture/off-screen-indicators.md` §7.

## History

- 2026-11-28: bolts, tracers and plain beams get the far-shell minimum on-screen size (`PROJECTILE_MIN_SCREEN_PX` 2.5, `PROJECTILE_MIN_SCREEN_WIDTH_PX` 0.5, `BEAM_MIN_SCREEN_PX` 0.6). Owner play test in the battle rooms: AA bolts, autocannon tracers and fighter beams were sub-pixel at capital zoom and drew nothing, trails included.
