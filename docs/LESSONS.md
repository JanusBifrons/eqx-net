# Lessons Learned — EQX Peri

Chronological log of non-obvious findings discovered while implementing the phased plan. Append-only; each entry dated, referencing phase and commit.

Use this file for findings that would cost a future Claude (or human) time to re-derive: gotchas, benchmark surprises, failure modes the blueprint didn't anticipate. Do **not** use this file for general architecture — that belongs in CLAUDE.md.

Entry format:

```
## YYYY-MM-DD — <Phase N> — <short title>
Commit: <sha or PR>
What we hit, how we diagnosed it, how we resolved it, and what downstream phases need to know.
```

---

## 2026-12-01 — sensors S6 — a dark tinted wash in NORMAL blend lightens space: the fog looked absent
Commit: PR #1558
The Command-view fog (`TacticalFogLayer`) drew on a phone, but nobody could see it, even with every eye gone. The washes rendered and the inverse stencil worked: removing the mask greyed the screen, and a non-inverse mask darkened it. The bug was the colour maths. The fog colour `0x0b1220` is BRIGHTER than the near-black sky. A normal blend (`src·a + dst·(1 − a)`) pulls every pixel toward the colour, so it lifted the sky outside the eyes and left the clear eye circles the darkest thing on screen: the fog read as absent, or inverted. Fix: `blendMode = 'multiply'` on the washes (`dst × (1 − a + a·src)`, which can only darken). Rule: any dim, shade or fog overlay drawn over space must use multiply (or pure black); a "dark" tint in normal blend brightens anything darker than itself. The unit test models the GPU blend per `blendMode` and fails if the wash lifts any backdrop (`sensorFog.test.ts`, "only ever darkens the sky").

## 2026-11-29 — empty-sectors S8 — a self-measuring sleep loop can lock itself into a spin; per-thread CPU finds it
Commit: perf/idle-pump PR
With every galaxy sector asleep the server still burned 100 % of one core. Per-thread CPU (PowerShell `(Get-Process).Threads`) showed ONE thread at 100 %; the main-thread cpuprofile read 67 % "(idle)" because a `setImmediate` spin shows as idle in a V8 profile while the OS thread is pegged, so do not trust "(idle)" to mean "not burning CPU". Two causes: (1) the sandbox room is created at boot but was not on the sleep driver, so one room kept the pump running; (2) one 43 ms sleep at boot (the event loop was busy) lifted `tickPump`'s measured sleep above the 16.7 ms period, so it never slept again and never re-measured (≈700 k passes/s). Fix: probe sleeps after 1 s without one (on time when the shortest measured sleep lands on time; forced every 10 s otherwise), and a faster fall of the estimate. On Windows every timer API (`setTimeout`, `timers/promises`, `Atomics.wait`) sleeps ≥ ~15.5 ms, so a 60 Hz loop must spin; only sleeping rooms escape it.

## 2026-06-21 — Phase 4 (leveling) — the WebRTC DataChannel decodes absent optional fields as `null` (WS gives `undefined`); the E2E suite never tested the transport real users run
Commit: fix/snapshot-activated-mounts-null (PR TBD)

Two crash-on-join showstoppers on `main` (Phase 4 merge PR #126), back to back, on a fresh play test. (1) `Uncaught TypeError: Cannot read properties of null (reading 'length')` at `applyActivatedMounts` (capture `…-ypqf1a`). (2) After fixing that: `Cannot convert undefined or null to object` at `statAllocKey → Object.keys(null)` (capture `…-z0838y`). Each broke the **entire inbound snapshot loop** inside `handleSnapshot` and disconnected the client ~40 s later. The flow that hit it is the most basic one there is: **load → login → select sector → spawn.**

**Root cause — a transport asymmetry that's invisible to every E2E.** EQX has TWO snapshot transports:
- **WebSocket** (Colyseus `room.send`, encoder = notepack): **SKIPS** `undefined` object values → the client reads an absent optional field as `undefined`.
- **WebRTC DataChannel** (`@colyseus/msgpackr`, `WebRtcChannelManager`): was constructed `new Packr({ encodeUndefinedAsNil: true })`, which encodes every `undefined` field as msgpack **nil** → the client decodes it as **`null`**.

So an un-upgraded ship's `mounts`/`statAlloc`/`energy`/… (server-side `undefined`) arrive as `undefined` on WS but `null` on the DataChannel. Any reader guarded with `!== undefined` (then `Object.keys` / `.length` / `.map`) crashes on the DataChannel and **never** on WebSocket. **The DataChannel is DEFAULT-ON for real users but OFF under `navigator.webdriver`, so every Playwright E2E runs WebSocket.** That's the whole reason a massive, trivially-reachable P0 sailed through a full-green CI — *the E2E suite has been exercising a code path real players never hit.* (This is also why my first round — probes in `test-sector`, the live `eqx.db`, the broadcaster's `array|undefined` emit — all showed `undefined` and I wrongly concluded the null source was "unpinned": I was looking at the WS path the whole time.)

**Fix (three layers):**
1. **Root cause** — server `webrtcChannel.ts` + client `dataChannelTransport.ts` now `new Packr({ encodeUndefinedAsNil: false })`. msgpackr's default round-trips `undefined → undefined` via its undefined-extension, so the DataChannel now matches WS. One option flip kills the whole class.
2. **Defensive readers** — `applyActivatedMounts` (`mounts && …`) and `statAllocKey` (`alloc != null && …`) are null-safe regardless of transport. A reader of network data must never crash on `null`.
3. **The missing test** — `sector-join-no-snapshot-crash.spec.ts` gained a `?webrtc=1` test that drives the real galaxy spawn flow over the **DataChannel** (waits for `webrtc_connected` + a `snapshot_received via='dc'` so it can't silently fall back to WS) and asserts no uncaught error. It FAILS on the pre-fix code and passes after. The encoder fix itself is locked deterministically in `webrtcChannel.test.ts` (pack through the real manager Packr → decode with the client Unpackr → assert absent fields are `undefined`, not `null`) — the E2E alone can't catch an encoder regression because the null-safe readers mask it.

**The standing lesson: any test that exercises the netcode MUST cover BOTH transports — at minimum one `?webrtc=1` E2E through the real spawn flow.** WS-only E2Es are testing a transport most users don't use. When you add a new optional snapshot field + reader, the `?webrtc=1` path is where a `null`-vs-`undefined` mismatch shows up.

---

## 2026-06-17 — Equinox Phase 9 (item 2 drawer) — a z-1200 Paper can't beat a z-15 HUD: persistent-Drawer no-z-index + body-level slot hosts → Portal
Commit: feat/galaxy-phase9 (PR TBD)
The new docked `SectorInfoDrawer` rendered visually ON TOP of the gameplay HUD (its action bar painted over the bottom-right `AUTO`/`FIRE` cluster), yet Playwright reported the HUD buttons **intercepting** the drawer's ✕/Warp clicks — `elementFromPoint` returned the HUD, not the drawer. Two compounding CSS facts:
1. **MUI's `persistent`/`docked` Drawer sets NO z-index on its Paper** (only the `temporary`/Modal variant does). So `PaperProps={{ sx:{ zIndex } }}` is the only lever, and without it the Paper is `z-auto`.
2. **`z-index` only ranks within the SAME stacking context.** The HUD slot hosts are body-level `position:fixed; z-index:Z.mobileControls(15)`. The drawer is nested inside `GalaxyPickerChrome`'s `position:fixed; z-auto` root (a stacking context). A z-1200 Paper *inside* a z-auto context can NEVER beat a body-level z-15 sibling — the whole chrome subtree ranks at the root's z-auto. Raising the Paper's z, or even the chrome root's z, doesn't help while the chrome itself is trapped under GameSurface.

Why it was confusing: it paints fine (later DOM + higher local z wins paint), so screenshots looked correct; only the hit-test (which walks the real stacking order) exposed it. Landing-screen siblings (`single-player`, z3, INSIDE the same chrome context) DID lose to the drawer — masking the body-level case.

Fix: **`<Portal>` the drawer to `document.body`** so its Paper z (Z.drawer=1200) lives at the body level, above the z-15 HUD hosts — works in both landing + in-game-warp contexts. (Also: re-enable `pointerEvents:auto` on the Paper, since the chrome root is `pointer-events:none`; and hide the landing chrome while a sector is selected, which is also better UX.) **Rule: a docked/persistent overlay that must sit above slot-anchored HUD must be Portaled to body (or rendered at body level) — a nested z-index will silently lose the hit-test even when it wins the paint.**

## 2026-06-17 — PWA + Web Push — three non-obvious traps wiring vite-plugin-pwa into this repo
Commit: feat/pwa-push-notifications

Adding an installable PWA + Web Push ("your base is under attack"). Four things
that would cost a future contributor time:

**0. (the one that broke CI) A `src/client/<dir>` that matches a Vite proxy prefix → 404 → blank app — AGAIN.**
This is the *exact* recurrence of the 2026-06-14 `src/client/galaxy/` lesson below.
I added `src/client/push/pushClient.ts` AND added `/push` to the `server.proxy` in
vite.config.ts. Vite's web root is `src/client`, so the module is served at
`/push/pushClient.ts` — which the new `/push` proxy hijacks and forwards to the
game server → 404 → the import chain breaks → React never mounts → no `ship-count`
→ the **netgate (and every E2E) times out** on the HEAD arm. Production `vite build`
did NOT catch it (different module-serving path, no proxy); only `vite dev` (what
the netgate + E2E run) reproduces it. Diagnostic: HEAD WS connects but no pred-stats
+ a lone 404 → read the 404 URL (`/push/pushClient.ts`). Fix: renamed the **client**
dir `push/` → `notifications/` (the server `src/server/push/` is fine; the `/push`
proxy still carries the API fetches). Note `src/client/auth/` coexists with the
`/auth` proxy ONLY because that proxy has a source-file `bypass` — the no-bypass
proxies (`/push`, `/galaxy`, `/diag`, `/dev`, …) hijack source modules. New durable
lock: `tests/unit/clientDirProxyCollision.test.ts` fails if any top-level client dir
collides with a no-bypass proxy prefix (would have caught both galaxy and push).
**I had READ the galaxy lesson earlier this same session and still walked into it —
hence the structural guard, not just another note.**

**1. `registerType: 'autoUpdate'` is the wrong default for a code-split game.**
`autoUpdate` injects `skipWaiting` + `clientsClaim` + an auto-reload helper. For a
real-time game that's doubly bad: it forces a mid-session reload, AND a new SW
claiming the running page can serve freshly-hashed lazy chunks (notably the Pixi
render worker) that mismatch the already-loaded app → runtime crash. We use
`registerType: 'prompt'` with **no prompt UI** and `registerSW({ immediate: true })`
gated on `import.meta.env.PROD`: the new SW installs and WAITS, activating on the
next full launch. That is exactly "auto-update, apply on next launch" with zero
mid-combat disruption. Don't "simplify" it back to `autoUpdate`.

**2. The SW must be production-only or it poisons the test/netgate harness.**
`devOptions.enabled: false` (the default, set explicitly) means no SW under
`vite dev`. Playwright + the netgate both run against `vite dev`, so they never see
a service worker — no precache interfering with fresh code, no cache-vs-wire-format
desync during tests. A dev-enabled SW would be a silent, maddening source of "stale
client" flakes. The custom push handlers ride in via `workbox.importScripts(
['push-sw.js'])` (a hand-written `public/push-sw.js`) — leaner than an
`injectManifest` setup, and it keeps the push logic independent of the precache.

**3. Two TS/Node-version gotchas that only surface at compile/test, not runtime.**
(a) `pushManager.subscribe({ applicationServerKey })` wants a `BufferSource` that is
`ArrayBuffer`-backed; under TS 5.7 a plain `new Uint8Array(n)` is
`Uint8Array<ArrayBufferLike>` (could be `SharedArrayBuffer`) and is REJECTED. Back
the array with an explicit `new ArrayBuffer(n)` and annotate the return
`Uint8Array<ArrayBuffer>`. (b) This repo's SQLite is **`node:sqlite` (`DatabaseSync`),
not `better-sqlite3`** despite the package.json dep; `.all()` returns
`Record<string, SQLOutputValue>[]` which needs `as unknown as T[]`, and an in-memory
`:memory:` test DB **enforces foreign keys** (the `push_subscriptions.user_id → users`
FK fails unless you seed the user first). Also: importing a module whose singleton
transitively pulls `node:sqlite` makes a Vitest suite fail to LOAD ("Failed to load
url sqlite") — mock the DB-touching dep modules (as `authRouter.test.ts` does) so
only the pure class loads.

## 2026-06-14 — Living Galaxy P4b — a top-level `src/client/<name>/` dir whose name matches a Vite proxy prefix → module 404 → blank app
Commit: feat/living-galaxy-map (P4b)
Added the `useGalaxyStats` poll hook at `src/client/galaxy/useGalaxyStats.ts`. The app booted to a BLANK page — no `pageerror`, just one console `Failed to load resource: 404`. The 404 URL was the tell: `http://localhost:5173/galaxy/useGalaxyStats.ts`. Vite's web root is `src/client`, so a NEW top-level `src/client/galaxy/` dir is served at `/galaxy/…` — which COLLIDES with the `/galaxy` HTTP proxy in `vite.config.ts` (→ game server :2567). The proxy hijacked the ESM module request, forwarded it to the server, got 404, the module never loaded, and `App` never mounted. Silent, because **a 404 on an ESM import is a console error, NOT a `pageerror`** — a `page.on('pageerror')` guard misses it entirely; assert on a 404 `response` or the rendered body instead. Fix: move the file out of the proxy-named dir (`galaxy/` → `app/`) — same relative-import depth, zero other changes. **Rule: never name a top-level `src/client/<dir>` after a route prefix `vite.config.ts` proxies** (`/matchmake`, `/auth`, `/healthz`, `/diag`, `/dev`, `/galaxy`). Galaxy client code lives under `src/client/render/galaxy/` (served at `/render/galaxy/…`, no collision) or `src/client/app/`. Diagnostic shortcut: blank body + a lone 404 + no pageerror ⇒ a hijacked/missing ESM module → read the 404 URL.

## 2026-06-14 — Equinox laser issue — a 256× texture-scale bug that headless tests could NOT see (4 failed "fixes")
Commit: plan `i-d-like-you-to-typed-cray`

The "laser beam renders infinitely / flies off the screen / never tapers" report
survived **four rounds** of the Equinox-Bugs doc — each time "fixed" and "verified
with screenshots", each time still broken on-device. The reasons are the lesson:

**1. The real bug was a texture-width scale error, invisible to headless tests.**
`BeamSpritePool` stretches a `Sprite` to draw each beam: a Pixi sprite renders
`worldLen = scale.x × texture.width`, so the length must be `scale.x = worldLen /
texture.width`. The solid core uses the 1×1 `Texture.WHITE` (÷1, correct), but the
**gradient + fade textures are 256 px wide** (they encode the horizontal fade).
`scale.x = worldLen` on those rendered the fade tail **256× too long** — a 75 u
tail became ~19 200 u, so the "fade" stretched off ANY screen at ANY zoom and the
beam looked solid to infinity. The unit tests (`BeamSpritePool.solidTaper.test.ts`)
construct the pool **headless**, where the canvas textures fall back to
`Texture.WHITE` (1×1) → `texture.width === 1` → the bug is mathematically absent.
So every deterministic test passed while the production browser render was broken.
This is Invariant #13 in the negative: **the bug lived at the browser render with
a real 256-px texture; a test that can't instantiate that texture can't catch it.**
The lock now injects a genuine 256-px `Texture` (`new Texture({ source: new
TextureSource({ width: 256, height: 1 }) })`) and asserts the DRAWN world length.

**2. Stop reasoning about render output — MEASURE it.** Three iterations were
burned inferring beam length from eyeballed screenshot pixels, fooled by a second
confound: the **spawn camera-zoom ease**. Captures taken mid-ease landed at
different scales (0.5 → ~1.1×), so a before/after "difference" was zoom, not code,
and a too-timid `maxRangeMul` 1.5→1.3 tweak (13 %) read as "zero difference". The
breakthrough was reading the actual numbers at runtime: `worldScaleX=0.5, dpr=1,
beam dist=325` ⇒ the beam MUST be 162 px but rendered ~370 px ⇒ a 2× render error,
not a data error. Then logging the sprite's `texture.width` (256) named the cause.
For deterministic captures, force `?zoom=` (the spec does) so the camera can't ease
the comparison out from under you.

**3. The two requested changes were trivial; the hidden render bug was the whole
problem.** Damage falloff reverse-square → LINEAR was a one-line change in
`hitscanFalloffFrac` + a test. The visual taper amount is a one-constant client
knob (`VISUAL_BEAM_SOLID_FRAC`, purely visual — `solidDist` never feeds damage).
Neither would have helped until the 256× texture bug was found. When a "simple"
fix fails repeatedly, the bug is almost certainly somewhere other than where the
request points — go get a measurement at the layer the user actually sees.

---

## 2026-06-13 — composite-ships + scrap-on-death — three non-obvious traps
Commit: composite-ships-havok Phases 0–2c

**1. The "wreck" is an ABANDONMENT remnant, not a DEATH remnant.** The plan
assumed combat death left a wreck we could re-skin into scrap. It doesn't:
`ShipEntity` death (`shipEntity.ts`) just broadcasts `destroy` + `SHIP_DESTROYED`
and the hull DESPAWNS; the wreck is created only by the 30-tick abandon poll for
still-ALIVE abandoned ships, and `convertShipToWreck` explicitly no-ops on dead
ships. So scrap-on-death had to be a genuinely new spawn path (the per-part
pipeline), hooked into the player `SHIP_DESTROYED` handler + the drone
`createSwarmDeath` policy — NOT the wreck system. Check the actual death flow
before assuming an existing remnant exists.

**2. Equinox components are CENTROID-centred (`adjustCenter`), not
origin-anchored.** Porting Havok by placing each component's `(0,0)` at its
offset spread the ship out (pads drifted forward, wings too far apart, parts
looked small in a sparse hull — the user spotted it instantly from a preview).
Equinox's `Component.adjustCenter` re-centres each scaled component on its
CENTROID and places THAT at the offset. Reproducing it in `equinoxPartPoints`
fixed the assembly. Also: the visible styling (highlight strips, wing portholes,
cockpit dome) lives in each component's `draw()`, NOT its `createPoints()`
collision hull — porting only `createPoints` gave a flat, detail-less silhouette.

**3. Damageable scrap recurses unless guarded.** Routing scrap (kind 3) to the
drone leaf in `EntityResolver` (so it's shootable) means a dying scrap piece runs
`createSwarmDeath` → `spawnScrapFromDrone`; since a scrap rec's `shipKind` is the
PARENT composite kind (which HAS scrap groups), it would shatter into more scrap
forever. Guard: `SectorRoom.spawnScrapFromDrone` returns early for kind 3. Locked
by `scrapOnDeath.test.ts` "destroyed scrap removed, no recursion".

## 2026-06-11 — collision (playtest Issue 4) — `convexHull` hull colliders silently broke the T-ship E2E + ram telemetry; cleaned the crossguard to a true T
Commit: B3 of the playtest-2026-06-10 plan
**Symptom (smoke).** "The collision boxes are just completely broken… the
existing E2E for the T-shape ship doesn't work." Plus, on inspecting the
rendered crossguard, a "weird sloped elbow" where the crossbar meets the stem.

**Diagnosis (empirical, screenshot-grounded — NOT the plan's hypothesis).** The
plan guessed a game-Y-up vs Pixi-Y-down transform sign error. A
`tship-collision-probe.html` screenshot + the full rotation math BOTH showed the
render and collider transforms are consistent at every angle (the 2026-05-28
`shipShapeToPolygon` Y-flip is correct) — the T's spawn in the RIGHT orientation.
The real defect: commit `c3624b1` (2026-05-28, "investigate: convex-hull ship
colliders") swapped `World.setHullExposed` from per-`triangle` colliders to one
`convexHull` per convex part. **In Rapier 2D only `triangle` shapes emit
`CONTACT_FORCE_EVENTS` for two bodies overlapping at zero closing velocity —
`convexHull`/`cuboid` emit ZERO** (the bare-Rapier diagnostic in
`hullCollisionNoTouch.test.ts` prints `triangles: 90 events / convexHull: 0 /
cuboid: 0`). So the `t-ship-no-self-collision` E2E POSITIVE control
(`collision_resolved > 0` on two fully-overlapping T-ships) had been RED since
2026-05-28, which made the negative control's "0 contacts at the interlock"
prove nothing. The ram-damage / `collision_resolved` telemetry was likewise dead
for static/slow contacts. `c3624b1`'s `convexHull` was an exploratory "BISECT
ARM A"; the deep-penetration ramming fix it was chasing was actually delivered
by the STIFF SOLVER (`PhysicsWorld.create` numSolverIterations 16 +
small-steps PGS), not the collider shape — so `convexHull` fixed nothing and
regressed the events. The src/core CLAUDE.md never stopped documenting
`triangle` as required and literally predicted this failure mode.

**Resolution.**
1. Reverted `setHullExposed` to TRIANGLE colliders via a restored
   `shipCollisionTriangles(kindId)` (fan-triangulate each convex part from
   vertex 0) in `shipHullDecomp.ts`. Positive control → 120 events; negative
   control → 0 (now meaningful); ramming-probe penetration stayed 0
   (the solver, not the shape, bounds it).
2. Cleaned the crossguard polygon to a TRUE right-angle T — moved the reflex
   vertices y=-8 → -10 so the crossbar underside is one flat line and the stem
   drops perpendicularly. The slope had been a workaround for the OLD in-house
   ear-clipping triangulator (replaced by `poly-decomp` in the same `c3624b1`),
   so it was obsolete dead weight that rendered as the "weird elbow."
3. The clean T's flat crossbar bottom introduces collinear boundary points
   `(±14,-10)`+`(±4,-10)`; `poly-decomp` leaves them in a part, which a strict
   convexity check rejects AND which makes a degenerate fan triangle. Added a
   shape-preserving `stripCollinear` pass in `decomposeForKind` (drop any vertex
   whose neighbours are collinear). Runs once at module load.
4. Bumped `SHIP_KIND_CATALOGUE_VERSION` 8 → 9 (polygon edit).

**Downstream note.** `/dev/events` is a GLOBAL server-wide ring buffer — galaxy
rooms (with `drone-N` + `lwbot-N` entities) write into the same buffer a test
room reads. Per-test collision assertions MUST filter by the test entity ids
(`pose-drone-0/1`); a raw `resolved.length` only works for the same-point
positive control where the test entities dominate. If you ever re-try
`convexHull` for hull colliders, the positive control + the bare-Rapier
diagnostic will fail loudly again — that's by design.

## 2026-06-07 — structures — turret/miner had no barrel because the mount-visual branch was `kind===1`-only
Commit: Item A of the structures follow-ups (plan `majestic-pie` handoff)
**Symptom (smoke).** A Turret rendered as *only a triangle* (no barrel, no
aiming visual); a Miner read as a bare/unrecognisable polygon ("invisible").

**Root cause.** `render/pixi/swarmSpriteUpdater.ts` gated the entire
mount-visual block behind `if (entry.kind === 1 && entry.shipKind)` — drones
only. Structures are `kind===2`, so `ensureForShip`/`applyMountAngles` were never
called for them even though TURRET (`barrel`) and MINER (`drill`) carry mounts in
`structureKinds.ts`. The fix adds a `kind===2` branch that routes structures
through a new `MountVisualManager.ensureForMounts(id, kindId, mounts, color,
parent)` (the single construction path; `ensureForShip` became a thin wrapper).

**Load-bearing detail #1 — structures have NO `mountAngles` on the wire.** The
snapshot structures slice ships only `turretTargetId` / `miningTargetId`, so the
barrel angle must be **derived client-side** from the target entity's resolved
mirror pose. Reuse the canonical convention VERBATIM (server `WeaponMountTicker` /
client `localMountAim`): `worldBearing = atan2(-dx, dy)`, arc-local =
`clampToArc(wrapPi(worldBearing − bodyAngle − baseAngle))`, then `applyMountAngles`
applies the single `-(baseAngle + current)` Pixi Y-flip. A sign slip anywhere in
that chain points the barrel 180° off — so the unit test uses an **off-axis**
target (correct angle ≠ 0) and asserts both `toBeCloseTo(expected)` AND
`abs(rotation) > 0.1`; a dead-ahead target (angle 0) can't distinguish "aimed"
from "never rotated."

**Load-bearing detail #2 — the `?? []` fallback is a hot-loop alloc (invariant
#14).** `sk.mounts ?? []` runs every frame in `updateSwarmSprites`; for the
common mountless structures (capital/connector/solar) `.mounts` is undefined, so
it allocated a fresh `[]` *per frame per structure*. Caught by the adversarial
verifier, not the implementer's own alloc-notes. Fix: a shared module-scope
`const EMPTY_MOUNTS: readonly WeaponMount[] = []` used as the fallback (applied to
the sibling drone line + the `ensureForShip` wrapper too).

**Visual-verification note.** `worker=0` scenario-room screenshots
(`structure-scenario-test` + `spawnX/spawnY` to put the camera on a structure)
confirmed the turret renders + actively aims/fires its beam at its drone and the
miner is a clearly-visible mining structure. The in-game pixi-viewport **clamps
max zoom**, so the literal barrel-rect is below screenshot resolution — the unit
test (mount created + correct rotation) + the fact it reuses the *already-visible*
drone-mount mechanism are the load-bearing proof there; the screenshot proves
"renders + aims at target," not the sub-sprite detail. On-device smoke (esp. a
miner built *on* its asteroid — a z-order case the scenario's 350u-apart layout
doesn't reproduce) remains the real verdict.

## 2026-06-07 — engine-fx — the exhaust-mirror bug lived at the renderer↔emitter SEAM, not in the emitter
Commit: feat/engine-particle-fx (plan `majestic-pie`)
**Symptom (smoke).** Engine exhaust particles appeared on the WRONG side (right
instead of left), detached from the nozzle "on a circle", and were dull + didn't
respond to speed.

**The seam bug (the reusable lesson).** The mirror was a one-character
convention error in `PixiRenderer.init`'s `getEntityPose` closure: it returned
`angle: sp.rotation`. The sprite is drawn with `sprite.rotation = -ship.angle`
(Pixi Y-down), so `sp.rotation` is the NEGATED game angle — but the closure's
own contract (and the `EngineEmitter` math it feeds) is game-space. Because the
emitter does `sin(angle)` for the stern X and ejection X, and `sin` is ODD, the
negated angle flipped ONLY the X (cos is even → Y was fine) — a clean left/right
mirror. **Invariant #13 "test at the level where the bug LIVES" was decisive
here:** a unit test on `EngineEmitter` alone PASSES on the buggy build (its math
is correct for whatever angle it's handed) — the classic wrong-level trap. The
failing-first lock had to be at the SEAM (`entityPoseFromSprite.test.ts` asserts
`angle === -rotation`, RED before the one-line fix), paired with an emitter
math-lock for the spawn side. Greppable rule: when an effect "glued" to an
entity renders mirrored/rotated wrong, suspect the POSE-CONVERSION seam (Y-flip
/ angle-negate) before the effect's own math.

**The "circle when fast" was deposit, not geometry.** Particles ejected at
60–100 u/s while the ship cruises at 750+ → the ship outruns its slow exhaust
and the dots get deposited in world space along the flight path (an arc when
turning). Fix = inherit a fraction (`streamFactor`) of the ship's velocity so
the plume trails, + scale emit density/eject speed by speed. The emitter
couldn't even SEE velocity (the sprite carries only x/y/rotation) — had to stash
the frame's mirror (`_lastMirror`) and fill `vx/vy` from `mirror.ships` into the
reused pose scratch.

**Follow-up (same day): the "coherent streaming" was the SECOND wrong-side bug
— trust the measurement over the proof.** The Step-3 velocity-inheritance fix
for "circle when fast" (particle world velocity = `shipVel × streamFactor +
asternEjection`) rendered the exhaust on the FORWARD side at high ship speed
(confirmed in-game at 472 u/s AND in the probe). The maddening part: the
analytic argument is AIRTIGHT that the relative velocity is always astern
(`(streamFactor−1)·shipVel + ejection`, both terms astern for `streamFactor<1`)
— I re-derived it five times and it always said astern. The RENDER said forward.
The resolution was to STOP theorising and instrument: a `__debugEngine` hook
that reads the particles' actual WORLD positions (camera-independent) showed
`forward: 5/5` at `streamFactor 0.6` and `astern: 5/5` at `streamFactor 0` —
conclusive. Removed the inheritance entirely; the plume trails naturally because
the ship races forward while exhaust shoots astern (pure ejection can never be
forward). Reusable lesson: when a from-first-principles proof disagrees with a
screenshot, the screenshot wins — add a camera-independent world-coordinate
readout and bisect the suspect term, don't keep re-deriving. Also: I had
dismissed the probe's moving-ship plume as a "camera artifact" — it was THIS
real bug the whole time; the user catching it in a screenshot I shouldn't have
sent is what forced the proper investigation.

**Visual-first probe gotcha.** The screenshot probe MUST construct a MAIN-THREAD
`PixiRenderer` directly — `WorkerRendererClient` (OffscreenCanvas) screenshots
BLACK *and* bypasses the real `getEntityPose` where the bug lived. A diagonal
ship angle is required to expose the X-mirror (at angle 0, `sin 0 = 0` hides it —
which is why the pre-existing sandbox never revealed it). The probe's
moving-ship case was confounded by its hand-rolled dual-RAF camera follow
(particles appeared on the travel side); the REAL `galaxy-test` flight spec was
the authority on moving behaviour and showed correct astern trailing. At real
game zoom the exhaust must be sized for visibility — dull 2px dots vanish; bigger
additive hot-core particles + longer life were needed once the legacy flame
(which had carried the visual) was removed.

## 2026-06-06 — on-device "combat lag" was a Zustand whole-store subscription, NOT the netcode
Commit: fix/hud-rerender-storm-combat-lag
**Symptom.** After the big merge to `main`, on-device play lagged: the world froze
for ~0.5 s every few seconds and the frame rate visibly dropped on a 90 Hz phone.

**The false trail (corrected).** The first capture (`…-qihmkf`) showed recurring
~560 ms `recv_gap_long` events on the WebSocket with the server-send cadence a
clean 50 ms — read naively as "the WiFi radio is holding snapshot frames." That
diagnosis was WRONG, and the tell was a question worth remembering: *if it were
the network, why would the RENDER Hz drop?* RAF is driven by vsync, independent
of the socket. A render-Hz drop means the main thread is involved.

**How we actually localised it (the reusable method).** Drove the phone via
ADB/CDP into a deterministic 35-hostile-drone room (`phone-stall-test`,
`startHostile=1`, `worker=0`) from a clean force-stop→relaunch each run
(`diag/adb-shots/phone-stall-capture.mjs`), then measured three things on ONE
timeline: `Network.webSocketFrameReceived` (true network arrival, *independent of
JS*), an injected rAF interval tracker, and `Performance.getMetrics` busy%. Result:
**WS frames arrived steadily** (p90 18 ms, ~1 gap in 40 s) while the **main thread
sat at 66–83 % busy every second** and RAF hitched to 20–33 Hz. So the original
"560 ms network gaps" were a **measurement artifact** — when the main thread
blocks, the JS handler that timestamps `recvGapMs` fires late and manufactures a
fake gap. Then a CPU sampling profile (`phone-cpu-profile.mjs`) named the cost:
**~44 % React+MUI+Emotion re-rendering vs only ~9 % Pixi** (the actual game).
Thermal was ruled out directly: `scaling_max_freq == cpuinfo_max_freq` on every
cluster (no DVFS cap), cores freely boosting, Thermal Status NONE.

**Root cause.** `GameSurface` (the component that renders the entire HUD subtree)
had `const {...} = useUIStore()` — a **no-argument store subscription**, which
subscribes to the WHOLE store. Every write during combat (per-hit shield/hull from
35 drones, energy, swarm count) re-rendered `GameSurface` → the whole MUI HUD →
Emotion re-serialized every component's `sx` (string hashing via `murmur2`,
`serializeStyles`). That Emotion/React storm pegged the main thread and starved
the render loop.

**Fix.** Select each (stable) setter individually: `useUIStore((s) => s.setX)`.
Setters never change identity, so the component stops re-rendering on unrelated
writes. Same clean capture after the fix: **busy% 75 % → ~45 %, RAF max 40 ms →
~18 ms** (render back to ~45–70 Hz). One line.

**Lock.** ESLint `no-restricted-syntax` bans no-arg `useUIStore()` in
`src/client/**` (forces a selector). Fits the existing lint-enforced Zustand
discipline (invariant #2).

**Lessons for downstream.**
1. A render-Hz drop is a *main-thread/GPU* signal, never pure network. Don't
   diagnose "lag" from `recvGapMs` measured in JS — it's contaminated by
   main-thread blocking. Measure network arrival at the transport layer
   (`Network.webSocketFrameReceived`) and busy% separately.
2. `useUIStore()` with no selector is a whole-store subscription — in any
   component that renders MUI, it cascades an Emotion re-render storm. Always
   pass a selector.
3. Measure on a **production build** when sizing React/Emotion cost — the Vite
   dev build (`jsxDEV`, unbundled deps) inflates it; the residual re-render bug is
   real either way, but the absolute numbers above are dev-inflated.

## 2026-06-05 — single-canvas galaxy + a latent mount-index bug — a documented contract the code quietly violated
Commit: single-canvas-galaxy steps + the localMountAim fix (this branch)
Two findings from the galaxy-map-canvas-laser-fix branch.

**1. Single-canvas unify.** Retired the galaxy map's SECOND Pixi `Application`
(`GalaxyOverviewRenderer`). There is now one `GalaxyMapLayer` on the shared
gameplay canvas, with an `overlay`/`selector` mode. The lifecycle key: the
post-auth picker renders before any room is joined, so `GameSurface` got a
`surfaceMode: 'idle' | 'connect'` — in `idle` the renderer inits + the
selector layer installs but NO room is joined and NO sim loop runs; the layer
still paints because Pixi's `app.ticker` auto-renders the stage (no
`MIRROR_UPDATE` needed). Full story: `docs/architecture/single-canvas-galaxy.md`.

**2. The latent mount-index bug (the "laser" half).** `ShipRenderState.mountAngles`
is **read** catalogue-indexed by BOTH the live-beam renderer and the turret
sprites, and `src/client/CLAUDE.md` documented it as "indexed by catalogue
mount-order." But the local-player WRITER (`tickLocalMountAim`) sized + indexed
the array by the **active SLOT's** mounts (`resolveSlotMounts`, slot-local
order). Those two index spaces COINCIDE only while a slot is the full catalogue
in catalogue order — which is true for every ship shipping today, so the bug
never manifested. It was a real defect waiting on the first subset/reorder slot:
the local player's beams + turrets would read the wrong mount's angle (or
`undefined` → base). Remote players were always correct (server writes
catalogue-indexed). **Lesson: a contract being *documented* (and *read*
correctly everywhere) does not mean the *writer* honours it — a single
divergent write site can sit latent for months behind data that happens to make
the two index spaces equal.** Fix: a pure `combat/localMountAim.ts`
`tickLocalMountAngles(out, catalogueMounts, activeMountIds, …)` that writes
catalogue-indexed (active-slot mounts aim, the rest slew to base), locked by a
subset/reorder-slot unit test that fails on slot-local indexing. The general
sniff test: when an array is **written** by one index space (`resolveSlotMounts`)
and **read** by another (`kind.mounts.findIndex`), they must be proven equal —
or made equal — not assumed.

## 2026-06-04 — GEP B4 (EntitySyncRouter) — wrap a tuned hot loop, don't rewrite it; make an inert descriptor field load-bearing at boot
Commit: the B4 server-router commit (this commit)

The directive was "everything routes through one entity system" — including the server send. The naive reading is "build a router that iterates the entity set and routes each entity by its `SyncProfile.transport`." That would have rewritten the two proven, byte-perfect, pool-optimised sends (the fixed-stride binary swarm record + the tuned ~271-LOC 20 Hz json-slice loop) for **zero functional gain** — pure netcode risk. The synthesis that satisfies the directive WITHOUT moving a wire byte:

- **The router owns the routing DECISION + ORDERING, not the encoding.** `EntitySyncRouter.route()` calls pose-core (`SwarmBroadcaster`) then json-slice (`SnapshotBroadcaster`) — every entity still routes *through* the router, but each broadcaster's byte output is untouched. "Everything routes through" is satisfied by the router being the single per-tick entry point + owning the order, not by it re-encoding anything.
- **HC#4 ordering moves INTO the router.** Pose-core must run before json-slice (it builds the per-(client,tick) `interestScratch` the drone slice reuses — no second `query9`). Pre-B4 that ordering was an implicit property of two adjacent `update()` lines; now the router *guarantees* it. The lock (`EntitySyncRouter.test.ts`) asserts call order `swarm → idle → snapshot` with fakes.
- **Don't reorder a side-effecting computation to fit a cleaner signature.** Sector-idle is evaluated BETWEEN the two sends because `swarm.broadcast()` can apply backpressure (`client.leave`) before idle reads `clients.length`. The router preserves that exact order via an `evaluateSectorIdle` closure built ONCE at construction (zero per-tick closure alloc, #14) and invoked between the two `broadcast()` calls — NOT moved before the first send.

**Making `SyncProfile.transport` load-bearing — at boot, not in the hot path.** `transport` was declared on every kind's descriptor since P1 but *consumed by nothing* (the "missing extraction layer"). The temptation is to read it per-entity in the send loop to "prove" it's used — that adds a per-entity branch to the hot path (megamorphism/alloc risk, the same class of mistake HC#5 guards). Instead, the router's constructor runs `assertTransportGovernance()`: it validates every registry kind's transport is well-formed (pose-core ⇒ has a `poseCoreKind`; json-slice ⇒ has a `jsonSliceTag`) and that the pose-core bytes match the wire constants. A registry/wire drift now fails loudly at room boot. The field governs a boot-time invariant — load-bearing, zero hot-path cost. The boot smoke (`timeout pnpm dev:server` → 7 `SectorRoom created` + `server ready`, 0 errors) exercises it for free.

Downstream: B5 re-proves the kind=2 structure rides this generic router (`transportFor(structure) === 'pose-core'`) with zero new dispatch branches. If a future change ever needs the router to own per-entity *iteration* and that moves a wire byte: STOP and keep this shape — the netgate is the verdict.

## 2026-06-04 — GEP B1/B2 (OOP entity pipeline) — leaf classes + the OOP-vs-megamorphism synthesis
Commits: `a806cdc` (B1 leaves) + the B2 resolver/applyInteraction re-route (this commit)

The Generic Entity Pipeline was first shipped *data-driven* (`Entity` = a bare interface; `DamageRouter` = a `resolve→strategies[kind]` table). That was NOT the planned OOP model and was rebuilt. The non-obvious lesson:

**HC#5 ("no megamorphism") does NOT mean "no entity classes."** The earlier agent read "keep the damage call site monomorphic" as "therefore build no entity objects, collapse everything to data tables" — and shipped that silently. That over-correction is the trap. The actual synthesis:
- Leaf classes EXIST (`ShipEntity` / `WreckEntity` / `DroneEntity` / `StructureEntity`, `src/server/entity/leaves/`) — real objects that OWN identity + pose and COMPOSE (hold as data fields) their `HealthBinding` / `PerHitEffect` / `DeathPolicy` / sync + render descriptors. OOP for identity/sync/render, where polymorphism is cheap and clarifying ("point at `ShipEntity` and see the whole ship story").
- The damage CALL SITE stays monomorphic: `EntityResolver.resolve(targetId) → leaf`, then ONE `DamageRouter.applyInteraction(leaf, …)` reading `leaf.health` / `perHit` / `death` DATA. There is NO per-class virtual `leaf.receiveInteraction()` across the N classes — that is what megamorphic-deopts under ramming/projectile load, and what the guard comment in `DamageRouter` forbids.

So: objects for the parts where dispatch is rare (lifecycle / sync / render); one concrete function reading composed data for the per-hit hot path. `benchmarks/damageDispatch.bench.ts` makes it observable — mixed-kind apply (3 leaf classes/iter) is ~1.17× single-kind per `apply`, NOT a 5–10× megamorphic cliff.

**Asteroid is non-damageable (no HealthBinding).** The old swarm branch resolved an asteroid to the 'swarm' strategy and short-circuited on `applied:false` (no `swarmHealth` entry). The OOP resolver instead returns `null` for kind 0 — byte-identical observable (no event either way, since asteroids never carry `swarmHealth`) but cleaner: the leaf simply isn't a damage target. Drone (1) / structure (2) are the damageable swarm leaves.

**Byte-identity is the safety net for re-routing dispatch.** B2 changed HOW damage dispatches (table → OOP) but not WHAT it does. The `DamageRouter.dispatch.test.ts` golden-master (12 cases, written before the first collapse) plus a leaf-parity test (each leaf reproduces the golden-master sequences through the same monomorphic path) lock every observable: broadcast/bus order, worker `DESPAWN linger-<id>`, slot freelist, `evictSwarmEntity`, the swarm `damage_applied` diag, `markHostile`. Netgate PASS=true (HEAD ≥ baseline on every gated metric) confirms net-feel is unchanged.

Downstream (B3/B4/B5): weapon hierarchy, then the server `EntitySyncRouter` + client `entityFactory` extraction layer (the "makes the swarm stuff work" layer) + `resolveDroneDisplayPose → resolveEntityDisplayPose`, then re-prove the kind=2 structure flows decode→factory→predWorld→render→damage with ZERO new dispatch branches. **Process lesson:** build the plan's SHAPE, not just its outcome; if a real reason to deviate appears, STOP and flag the trade-off — never swap architecture silently (the trust breach that triggered this rebuild).

## 2026-06-03 — lingering-hull / wreck / ship-pool review + E2E (plan: splendid-wigderson)
Commits: `b030360` `73a5068` `a987b8c` (+ E2E specs)

Reviewed the lingering-hull + wreck + ship-pool flows, fixed one spec
divergence, and built the first browser-level E2E coverage for them. Non-obvious
findings:

- **Abandoning a LINGERING hull produced no wreck — a real spec divergence.**
  `findAbandonedPlayers` skipped `!ship.isActive`, and `convertShipToWreck` is
  playerId-keyed (can't target a specific lingering hull — the owner may pilot a
  different active hull). So an abandoned lingering hull silently lingered out
  its 15-min TTL instead of becoming a wreck, contradicting "a wreck if it's
  still in the game world." Fix: `findAbandonedShips` returns active AND
  lingering abandoned ships with a `lingering` flag; a new shipInstanceId-keyed
  `convertLingeringHullToWreck` (reads `lingeringSlots`/`lingeringPoseCache`,
  rekeys `linger-${id}`→`wreck-${id}`, cancels the evict timer, never touches
  playerId-keyed state). Test-first per Invariant #13.

- **The integration lingering/wreck suite was PRE-EXISTING RED on main.** The
  bare `colyseus.js` harness client never sends `client_ready`, so the join
  handshake never completes and `ship.isActive` stays `false` until the 30-s
  watchdog — every `expect(ship.isActive).toBe(true)` (and the active-abandon
  cases) failed. The browser doesn't have this problem (it sends `client_ready`
  after bootstrap). Fix: `harness.connectActive()` sends `client_ready` + polls
  until active. Applied the same `connectActive`/`client_ready` repair to the
  whole lingering + wreck + pool suite (`abandonToWreck`, `wreckDamage`,
  `lingering`, `lingeringPosePreserved`, `lingeringNearOrigin`) — all green.
  Separately, the documented `SectorRoom._internals` test-getter had been
  dropped by the v3 subsystem extraction (erroring `hitAckContract`,
  `droneTargetActiveOnly`, `ramming`, `lingering` with `_internals` undefined);
  **restored** it (exposes serverTick / ownerlessShips / aiPlayerScratch /
  postToWorker / applyDamage). The three combat/AI files still need
  `connectActive` for their active-ship spawns — a mechanical follow-up outside
  this scope. New tests assert against public `room.state.*` where possible.

- **Lingering is galaxy-only; the E2E helper only reached engineering rooms.**
  `LeaveHandler` only lingers when `sectorKey !== null`; `test-sector` rooms are
  `sectorKey===null` and fully despawn. Real galaxy rooms have living-world
  hunter bots that would *attack and destroy* the lingering hull mid-test. So a
  bespoke isolated `galaxy-test` room was required (real sectorKey, droneCount 0,
  excluded from the director, `filterBy(['testId'])`).

- **Owners never see their OWN displaced lingering hull.** Both snapshot routing
  sites exempt own-ship and the welcome handler *rescues* own ship out of
  `mirror.lingeringShips` into `mirror.ships`. Every "lingering hull visible"
  assertion therefore needs a 2nd observer client — the single biggest E2E
  design constraint here.

- **Screenshots need `?worker=0`.** The default OffscreenCanvas-in-worker
  renderer composites to a transferred canvas that Playwright captures as BLACK;
  forcing the main-thread Pixi renderer (`?worker=0`) yields real pixels. The
  committed observer screenshots (`diag/e2e-screenshots/linger-wreck/`) show the
  lingering hull / wreck where the position data-attrs assert it is.

- **The despawn→return-to-pool path was never tested** (15-min wall-clock
  `setTimeout`, not tick-based, so `testTimeScale` can't shorten it). Added the
  `lingerMs` testMode JoinOption (threads into both the Limbo window and the
  evict timer) so the eviction + `markStored` return-to-pool runs in ~2 s.

## 2026-06-02 — weapons-energy-ai-overhaul — per-ship loadouts, energy pool, weapon-aware drones
Commits: `cac0dbb` `53b924a` `56fd3ce` `e4f8a3c` `3e6ae1b` `3341f93` `3f0500f`

Shipped per-ship weapon loadouts (bind weapon→mount; server ignores the
client's claimed `weapon`), slot-gated firing, a shared-brain energy pool,
weapon-aware drone engagement ranges, a top-center energy bar, and an MUI slot
selector replacing the weapon picker. Non-obvious findings:

- **"Drains once per slot, not per mount" needs a MAX, not a SUM.**
  `resolveSlotEnergyCost` takes the max `energyCost` over the slot's mounts
  (or the per-slot override) so the interceptor's twin beams / frigate's twin
  racks cost ONE trigger, not 2×. Same shape as the slot COOLDOWN gate.
- **Energy is a SHARED brain, ShieldHull is server-only.** Both live in
  `src/core/combat`, but energy is driven by the player's own input ⇒
  predictable like position (client `predEnergy` calls the same `Energy.ts`
  helpers + hard-reconciles from the own-ship snapshot slice). Shield's
  0-cross flaps the collider if predicted, so it stays authority-only.
- **`resolveSlotMounts` allocates; the energy-cost path must not.**
  `resolveSlotEnergyCost` runs on the server fire path AND the client
  per-frame fire gate, so it inlines `mount.find` instead of building an
  array (Invariant #14).
- **Changing `HITSCAN_RANGE`/`damage` ripples into the drone unit test across
  steps.** `DRONE_FIRE_RANGE` derived from `HITSCAN_RANGE`; Step 1 (range
  500→250) and Step 6 (per-weapon `fireRange`, bolt ≈560) both moved the
  hardcoded distances. Expressing them relative to a `getFireRange()`
  accessor (added in Step 6) is the durable fix.
- **Sandbox caveat:** the physics-worker integration harness crashes
  ("physics worker exited unexpectedly") in this CI sandbox — verified
  identical on the pre-change tree, affects unrelated specs
  (`ramming`/`shieldHull`) — and the production `vite build` is pre-broken by
  a `worker.format "iife"` Rollup error in `WorkerRendererClient.ts`. The
  deterministic inner loop (typecheck + lint + 1738 unit + 8 s boot) plus the
  passing `weaponBoundToMount` integration test were the green signal.

---

## 2026-05-30 — swift-otter Phase 4 iteration 3 — DC + WS coalescer + the wire-time intervalMs rule
Commits: `7f9a9cb` `f38ccc4` `34c86a4` `a6bf982` `88d3792` `2f9b647` `77e20a7` `71ab8c4` `3b2ed1f` and reverts in between.

Five hard-won findings from a day of localising a phone-felt "got laggy" report:

1. **Pattern B + LongAnimationFrame `topScripts` attribution is the canonical workflow for localising heavy main-thread code.** Original signal was "DC enable causes WS-handler loaf spike on phone, 10–25× rate." Three hypotheses (Playwright drops, CPU throttle, schema diff burst) each refuted by data. The breakthrough was extending [`webrtc-vs-ws-recv-gap-comparison.spec.ts`](../tests/e2e/webrtc-vs-ws-recv-gap-comparison.spec.ts) to dump the top-5 longest `loaf` events with their `topScripts[]` (function name + source URL per script invocation). That immediately attributed a 235 ms loaf to `net/dataChannelTransport.ts` — the per-message msgpackr decode in the `dc.onmessage` listener. Future heavy-frame investigations should reach for this dump first.

2. **The WS path's snapshot coalescer was load-bearing in a way I didn't see.** Pre-iteration-3, the DC path decoded EVERY incoming snapshot synchronously on receipt — N msgpackr decodes per Pattern B burst recovery. The WS path didn't have this problem because Colyseus's frame dispatch + our [`snapshotCoalescer`](../src/client/net/SnapshotCoalescer.ts) makes the apply latest-wins; intermediate snapshots discard before decode-and-apply. Fix: byte-level coalescer in `DataChannelSnapshotReceiver` (`enqueueBinary` stores latest buffer, `drain()` decodes once per RAF). The pattern is "coalesce as early as possible — at bytes, not after decode."

3. **`intervalMs` for RTT estimation MUST be WIRE-arrival time, not RAF apply time.** Long-standing latent bug. `applySnapshotPerfStats` used `now - lastSnapshotAt` where both are RAF-tick timestamps. The snapshot coalescer (alone, even without any deferred-syncMirror) makes apply cadence RAF-bound (~16–33 ms). The downstream [`rttLookaheadUpdater.ts`](../src/client/net/rttLookaheadUpdater.ts) REJECTS RTT samples outside the 35–75 ms `STEADY_STATE_INTERVAL_*` band — so most apply-bound samples were rejected, Welford starved, `leadTicks` inflated, `ticksAhead` regressed (74 vs baseline 30 when deferred-syncMirror also shipped, but the bug was latent before that). Fix: take a separate `wireArrivalAtMs` param (the snapshot's wire-recv time from `_lastSnapshotRecvAtMs`, set inside `logSnapshotRecvTelemetry`), use that for the interval computation. Locked by [`tests/unit/snapshotPerfStats.intervalMs.test.ts`](../tests/unit/snapshotPerfStats.intervalMs.test.ts). **Anywhere else we use timing of an APPLY to estimate a NETWORK characteristic, the same rule applies — use the wire-arrival timestamp.**

4. **The netgate latency proxy injects per-byte TCP-level jitter that CDP CANNOT reproduce.** Full-defer syncMirror (defer every `onStateChange` to RAF) showed a `maxDriftUnits` regression in 5-rep netgate median (12 → 36). Investigation with [`maxdrift-investigation.spec.ts`](../tests/e2e/maxdrift-investigation.spec.ts) under:
   - Clean network: maxDrift 1.42
   - CDP `Network.emulateNetworkConditions` 120 ms fixed: maxDrift 0.00
   - CDP oscillating 60↔180 ms + same gameplay as netgate: maxDrift 0.351
   - Netgate (via per-byte TCP jitter proxy): maxDrift 36
   
   The mechanism is specific to the proxy's per-byte delay pattern. Without proxy-level instrumentation we can't localise it. **Heuristic for future "regression only reproducible under netgate proxy" investigations:** instrument the proxy itself (`tests/netgate/eqxLatencyProxy.ts`) before assuming it's a deep client bug. The CDP/proxy difference is real.

5. **Hybrid inline-first + defer-rest is the safer pattern for backpressure-tolerant work inside Colyseus's onStateChange.** Full-defer broke the proxy-specific maxDrift; full-inline causes the loaf spike under burst recovery. Hybrid (first per RAF inline, rest deferred) preserves the reconciler's drift baseline AND collapses burst overhead. The MAX-2-syncMirror-per-RAF guarantee is the load-bearing property. **General pattern for similar deferral choices**: keep the first call per frame synchronous so existing assumptions about callback ordering hold; defer only the redundant work the burst would otherwise duplicate.

Side findings from the day:

6. **The colyseus.js client `Room` exposes `roomId`, NOT `id`.** Server-side Room has `roomId` too but TypeScript reading `client.room.id` (which is undefined at runtime) returned `undefined`-via-optional-chaining and silently broke the Phase 4 server-counter fetch for 4 hours of investigation. Lesson: when TypeScript field access via `as unknown as { ... }` cast returns `undefined`, log the value before trusting the cast.

7. **`channel: 'chromium'` (full Chrome) is the right Playwright config for mobile emulation specs.** The bundled `chromium-headless-shell` falls back to SwiftShader software WebGL under mobile device emulation, throttling render to ~10 Hz and starving the snapshot pipeline. Three iterations of `webrtc-mobile-emulation-*.spec.ts` produced 0 snapshots before this fix; the v4 with `channel: 'chromium'` worked. Lesson for any future mobile-emulator spec: start with full Chrome.

8. **Long phone captures (≥ 4 min) surface heap-leak cascade thresholds that shorter captures hide.** The user's `wb1al4` capture went 4 min and showed heap monotonically growing 50 → 95 MB; around 65 MB, RAF Hz collapsed 90 → 58 Hz and raf_stutter exploded from <10/30s to 100–278/30s. Earlier 70–90s captures showed early growth but never crossed the threshold. **For "felt laggy as time went on" reports, ASK for a captures ≥ 3 min** — sub-2-min captures cannot reproduce threshold-cascade behaviour.

---

## 2026-05-26 — god-file refactor v3 (continued) — SectorRoom 4322 → 3437 LOC (−20.5%)

Continuation of the same-day session. The earlier checkpoint (below) reported
SectorRoom UNTOUCHED. After the user's direct push-back ("you've actually made
one of them longer"), the session attacked SectorRoom head-on with 8 substantial
extractions:

| Commit | Module | SectorRoom LOC after | Δ |
|---|---|---:|---:|
| ce93ada | WeaponMountTicker (tickPlayer/tickDrone + per-mount state) | 4181 | −141 |
| 811cdba | PhysicsWorkerProxy (bundleWorker + worker lifecycle + WorkerCmd union) | 4120 | −61 |
| 951b5c6 | WreckLifecycleCoordinator (convertShipToWreck 8-collab atomic transaction) | 4061 | −59 |
| 93ba832 | ProjectilePipeline (liveProjectiles + 4-pass sweep + lifetime) | 3989 | −72 |
| 69b6cdd | ShieldHullRouter (damageShipLayered + damageSwarmLayered + tickShieldRegen) | 3906 | −83 |
| b3deffa | AiFireResolver (per-drone fire pipeline) | 3851 | −55 |
| dc0c5df | PlayerFireResolver (handleFire — 327 LOC inline → 3-line delegation) | 3563 | −288 |
| e7c49d4 | DamageRouter (applyDamage 4-branch dispatch) | 3437 | −126 |

**Combined session totals across all primary god files:**

| File | Pre-session | Post-session | Δ | % |
|---|---:|---:|---:|---:|
| src/server/rooms/SectorRoom.ts | 4322 | **3437** | −885 | −20.5% |
| src/client/net/ColyseusClient.ts | 4138 | **3997** | −141 | −3.4% |
| src/client/render/PixiRenderer.ts | 1931 | 1931 | 0 | 0% |
| src/client/App.tsx | 1264 | 1264 | 0 | 0% |

PixiRenderer + App.tsx remain untouched — next-session targets. The 8 SectorRoom
collaborators (+ the 3 ColyseusClient ones from the earlier checkpoint:
LingeringPredBodyManager, SnapshotCoalescer, HudDispatcher) are all behind the
file-size + thin-wrapper audit gates, so re-growth is blocked.

**Construction-order trap (commit e7c49d4)**: 8 integration tests broke when
DamageRouter was first wired because the deps capture `this.shieldHullRouter` at
construction time, and the router was being instantiated BEFORE the
shieldHullRouter. The Map-getter alias pattern (used by WeaponMountTicker /
WreckLifecycleCoordinator / ShieldHullRouter for state-store identity
preservation) doesn't help when the DEP itself is undefined — it's not a deferred
lookup. Rule for future extractions: a collaborator that depends on another
collaborator must be constructed AFTER it, and the dep-resolution order in
onCreate is now: mountTicker → wreckCoordinator → playerFireResolver →
aiFireResolver → shieldHullRouter → damageRouter → projectiles.

**Test layer choice paid off**: 58 integration tests (the 19 sectorRoom files
in tests/integration/sectorRoom/) caught the DamageRouter ordering bug
immediately on the first run; the unit suite (1311 tests, all pass) couldn't —
its mocks don't exercise the real `room.constructor` path. The hostile review
correctly flagged "smoke-test bug reports require a failing test BEFORE the fix"
as Invariant #13; this session's mechanical refactors are riding on the
integration suite that was already there as the regression lock.

---

## 2026-05-26 — god-file refactor v3 (hardened) — initial checkpoint (now superseded by the continuation above)

Commits: branch `claude/god-file-refactor-review-2Wh7H`, 12 commits past `8ab9946` HEAD + the 16 prep commits merged in from `claude/refactor-god-files-plan-Hcoap`.

**Context.** The v2 plan at `docs/plans/refactor-god-files.md` was hostile-reviewed; the audit found several falsifiable claims (notably the `testTimeScale` "missing JoinOption" hallucination — the agent grepped `JoinOptionsSchema` only and missed the existing room-option implementation at `SectorRoom.ts:600` + the `test-sector-fast` room registration at `index.ts:197`), 3 missed god files (`worker/protocol.ts` 496, `worker/Camera.ts` 470, `livingworld/LivingWorldDirector.ts` 416), and the "single mega-PR" premise was already broken in practice (the prep branch shipped only 16 of 27 promised commits; the LESSONS ledger of `71ce3ad` admits commits 15-23 — the actual class decompositions — were deferred).

**v3 plan**: `docs/plans/refactor-god-files-v3-hardened.md`. Adds Inv #13 (file-size budget) + Inv #14 (no thin-wrapper debt). Plugs the testTimeScale leak (turned out unnecessary — already implemented); adds the 3 missed god files (8b, 8c, 23b); groups live-loop commits into 3 netgate epochs (4 runs vs 8+); adds wrapper-cleanup commit 21b; adds CI gate scripts (26b).

**Landed this session** (in dependency order):

| Commit | What | LOC delta |
|---|---|---|
| docs(refactor): hardened v3 plan | v3 plan file | +152 plan |
| chore(refactor): clean up unused imports | post-prep cleanup (3 files) | −10 |
| **8b** refactor: split protocol.ts into protocol/ | 496 → 65 barrel + 4 family files | +53 net (test+doc weight) |
| **8c** refactor: split Camera.ts into camera/ | 470 → 411 + 5 controller modules | +180 net (with 2 new unit-test files) |
| **23b** refactor: split LivingWorldDirector.ts | 431 → 251 + 3 collaborators + LivingWorldRoom.ts | +188 net |
| **26b** ci: file-size + thin-wrapper audit scripts | scripts/audit-god-files.mjs + audit-thin-wrappers.mjs + pnpm scripts | +278 |
| **5** refactor: extract applyShipInput + castHitscan | 533 → 477 World.ts + 2 pure helpers | +72 net |
| refactor: extract LingeringPredBodyManager | 4138 → 4041 ColyseusClient + manager (167 LOC) | +70 net |
| **16** refactor: extract SnapshotCoalescer | 4041 → 4026 + coalescer (76 LOC) | +14 net + re-pointed test |
| **16** refactor: extract HudDispatcher | 4026 → 3997 + dispatcher (76 LOC) | +47 net |

**Numbers**: ColyseusClient 4138 → 3997 (−141 LOC, −3.4%). SectorRoom 4321 (untouched). PixiRenderer 1930 (untouched). App.tsx 1263 (untouched). Total god-file LOC across the 4 primary targets: 11652 → 11511 (−141).

**Audit gate**: `pnpm audit:god-files` passes today (4 allowlisted entries with caps tightened twice this session). `pnpm audit:thin-wrappers` passes (0 violations). Both wired into `pnpm` scripts; CI workflow integration deferred (commit 26).

**Inner loop**: typecheck green; lint green (0 errors, 53 pre-existing warnings); 1311/1313 unit tests pass (same 2 pre-existing spiral-replay failures from baseline `8ab9946`); 58/58 integration tests pass.

**Deferred to follow-up sessions** (per v3 plan §"Revised commit sequence"):

- Full PredictionStateManager extraction (commit 17) — `_rttWelford`, `_lookaheadCtrl`, `_dropDetector`, `leadTicks`, `_anchorInitialised`, clock anchor, `predWorld`, `reconciler`, `_localPoseResolvedLogged`, `lastSnapshotPos`. The `resetPredictionState()` method (56 LOC) is the canonical entry point. Highly entangled with diagnostics (`_recentIntervals`, `_recentCorrFlags`) which per FIELD_OWNERSHIP belong to ColyseusClientDiagnostics, NOT this manager — the bisection must be exact.
- Full SnapshotApplier + MirrorUpdater extractions (commit 16 completion). `handleSnapshot` at line 1695 is ~610 LOC; `updateMirror` at line 2692 is ~440 LOC. Both are too big for single-pass extraction without a state-passing shim.
- Combat feedback bridge (commit 18) — `_damageReconcileScratch`, `_scheduledDamageSpawns`, `_reconcileSink`, the smooth-beam visual-split scheduler. Entangled with `_hitLedger` (`HitPredictionLedger`).
- Remote prediction bridge (commit 19) — `_remoteShipOffsets`, `_collisionGuard`, `_remoteLastInputs`, `_remoteForwardTicks`, `_predGuard`. Touched at 15+ sites.
- All PixiRenderer splits (commits 10-14): SpriteFactory + SpriteRegistry + ShipSpriteUpdater + DroneSpriteUpdater + AsteroidWreckSpriteUpdater + ThrustVfxController + DamageFlashController + ExplosionVfxController + WarpFilterChain + BeamRenderer + BackgroundLayerStack + CameraController + PixiAppLifecycle + CombatFeedbackBus. The 650-LOC `update()` method at line 541 + the 300-LOC warp filter tick at line 1597 are the biggest blocks.
- All SectorRoom splits (commits 15, 20-23): WreckLifecycleCoordinator (atomic 8-collaborator transaction), PhysicsWorkerProxy, PlayerSlotMap, SwarmRegistry, OwnerlessShipTimers, CombatResolver, LagCompRing, WeaponMountTicker, BroadcastScheduler, ShieldHullStateTracker, WreckTracker, AiSectorController, SectorTransitAdapter, LivingWorldBridge, SectorDiagnostics. Commit 21b deletes the wrapper-debt the prep commits (04f2aa7 mountGeometry, d29b5a9 droneKindHelpers) left in SectorRoom.
- App.tsx split (commit 24) — AppProviders + AppBootstrap + AppHydration + OverlayComposer.
- Per-commit perf-baseline (25), CI workflow (26), docs (27).

**Non-obvious findings from this session**:

1. **The hostile-review-found `testTimeScale` "hallucination" was itself a false-positive.** The hostile-review Explore agent grep'd `SectorRoom.JoinOptionsSchema` and concluded `testTimeScale` doesn't exist; in reality it's a **room option** at `SectorRoom.ts:600` set at `gameServer.define()` time (with the `test-sector-fast` room hardcoded to `testTimeScale: 10`). E2Es needing 10× compression use `?room=test-sector-fast`, not a per-client `testTimeScale=N`. Lesson: hostile-review agent grep scope is critical — `JoinOptionsSchema`-only misses room-define-time options.
2. **The ESLint `no-restricted-imports` patterns array uses minimatch which globs across path segments.** The v3 plan called for `src/client/net/colyseus/` subdirectory; ESLint rejected ALL relative imports there because pattern `'colyseus'` matched `./colyseus/X`. Workaround: flat layout under `src/client/net/`. Long-term: refine the lint rule to use `paths` (exact match) for `colyseus`/`colyseus.js` and keep `patterns` for the more general groups, OR rename the subdir prefix.
3. **`SnapshotCoalescer` test extraction is the canonical "re-point existing lock" pattern.** Tests originally poked private `_pendingSnapshot` / `_coalescedSinceLastProcess` fields on `ColyseusGameClient`. Extraction had to (a) introduce a `getCoalescer(c)` accessor that mirrors the field-poking pattern, AND (b) re-pencil the test body to call `enqueue(snap)` instead of direct field writes. The seam IS the test surface — same 8 cases lock, same load-bearing assertions, refactor-stable.
4. **TS Bundler resolution prefers `protocol.ts` over `protocol/index.ts` when both exist.** For the protocol.ts split: deleted the .ts file and created a `protocol/` directory; the existing `./protocol` / `./protocol.js` imports resolve to `./protocol/index.ts` cleanly. **Caveat**: don't keep both a sibling `protocol.ts` AND a `protocol/index.ts` — resolution becomes ambiguous and the .ts wins.
5. **The prep commits left wrapper-method debt in SectorRoom.** `mountGeometry.ts` extracted but `SectorRoom.resolveSlotMounts`/`mountWorldOrigin` still exist as thin delegating wrappers (commit d29b5a9's LESSONS entry admits this). Inv #14 (added in v3) forbids new wrapper debt; commit 21b will delete the prep-commit wrappers when their new owner `WeaponMountTicker` lands. Until then, `scripts/audit-thin-wrappers.mjs` reports 0 violations because the wrappers don't yet match the strict `private name(args) { return module.name(args); }` pattern — they have multi-line bodies that wrap the delegate call.
---

## 2026-05-25 — hazy-pillow — SectorRoom decomposition: storage-relocation pattern + `_internals` accessor

Commits: `_internals + test rewrites (Step 1)` → `PlayerSessionManager (Step 14)` on branch `claude/colyseus-refactor-plan-XEAuw`.

The `hazy-pillow` plan aimed to decompose `src/server/rooms/SectorRoom.ts` (4365 LOC, ~100 fields, ~30 helpers, 9-phase `update()`) into ~14 subsystems. After a hostile-review pass that found ~10 plan defects (the most damning: a "multi-subscriber bus fan-out" claim that didn't exist in the code), the plan was rewritten and execution proceeded.

What worked:
- **Step 1 (`_internals` accessor + test rewrites) is the load-bearing first step.** Before any subsystem extraction, ship a stable `room._internals` getter that returns subsystem references / bound methods. Then rewrite every integration test that pierces private state to route through it. After that, every subsequent extraction either updates an `_internals` getter line OR doesn't touch it — test bodies stay stable across the refactor. We had 4 piercing tests (`droneTargetActiveOnly`, `ramming`, `hitAckContract`, `lingering`) and routing them through `_internals` made the next 10 commits boringly mechanical.
- **Storage-relocation pattern.** For each subsystem extraction commit: (1) create a `<Subsystem>.ts` file with the 3-7 storage fields as `public readonly` maps + getter/setter pairs for any non-Map fields; (2) replace the SectorRoom field declarations with `private readonly <name> = new <Subsystem>()`; (3) global `replace_all` on `this.<field>` → `this.<name>.<field>`. Each commit is small (one new file + ~50 line diff in SectorRoom), inner-loop green, and inherits the previous extraction's `_internals` updates.
- **Identity preservation.** Subsystems expose Map/Set fields as `public readonly` because external code (`TransitOrchestrator`, `SwarmSpawner`, `LoadShedder`) caches references at construction time. Returning a fresh wrapper from a getter would break those caches. The encapsulation cost (subsystems expose internals via `public readonly`) is the right tradeoff at this scope.

What didn't:
- **The plan's R1 promised method-body extractions per step.** Reality: most subsystem method bodies span 3-8 collaborators (`convertShipToWreck` touches 8; `tickPlayerMounts` touches 4; the per-client snapshot loop touches 6). Extracting them requires every collaborator to have a stable interface, which means method-body extractions are a DIFFERENT, later refactor pass after storage ownership is in place. Steps 8-14 ship STATE ownership; the methods stay on SectorRoom for now. Documenting this honestly in each commit message and in `docs/architecture/sector-room-anatomy.md` "Deferred work" section.
- **The `update()` collapse (Step 17) cannot land until method bodies extract.** A 700-line `update()` body cannot become a 55-line subsystem-tick sequence when every phase body still calls into inline SectorRoom helpers. Deferred explicitly.
- **PhysicsBridge was the hardest single step.** Its ideal scope (SAB buffers + drainSab + worker onmessage dispatcher + spawnWorker) is too tangled with collaborators to extract in one commit. Step 6 shipped a minimal seam: worker handle + `post(cmd)` + `sabAppliedTicks`. The rest stays inline until the worker-onmessage handler can be replaced with a registered dispatcher (which depends on Combat extracting its damage path).
- **Lint's `@typescript-eslint/no-this-alias` rule trips the `_internals` getter pattern.** Inside `get _internals()` you need `const room = this;` because object-literal getters don't see the outer `this`. Inline `eslint-disable-next-line` with a justification comment is the right fix; the rule is correct in general but wrong here.

Hostile-review payoff:
- The original plan claimed "ENTITY_WOKE has 2 bus subscribers" — grep showed 1 bus subscriber total (`SHIP_DESTROYED`). The plan was inventing a coupling. Revised plan documents the real shape: one inline worker dispatcher, no fan-out.
- Claimed `update()` "byte-for-byte phase order preserved" was false: actual `phaseTime` keys are 9, R1's target had 13 with new keys that would break `tick_budget` log consumers. Fixed in R2.
- `onJoin` was "4 branches" — actual is 5 + 1 fall-through. The engineering-room synthetic-UUID branch was missing.
- Integration test count was 18 — actual is 19.
- 5 tests pierce private fields (R1 named none); `_internals` accessor in Step 1 made all of them safe.

Output: 10 new files under `src/server/rooms/` + 2 new test files; SectorRoom 4365 → 4236 LOC; 14 commits; inner loop (typecheck + lint + 58 integration tests + boot smoke) green at each commit. Full PR not yet opened — the user controls that.

See: [`docs/architecture/sector-room-anatomy.md`](architecture/sector-room-anatomy.md) for the post-refactor map.

---

## 2026-05-22 — smooth-beam — server-side retune REGRESSED touch-device lag; reverted, smoothing moved client-side via visual splitting

Commits: `feat(combat): retune hitscan to 30 Hz continuous-feel beam (4 HP × 33 ms, same DPS) (plan: smooth-beam, Phase 2)` *(reverted)*; `feat(client): smooth-beam via predicted-damage splitting (server cadence unchanged)`.

The first retune (4 HP × 33 ms cooldown, DPS preserved) FELT smoother to the player but re-triggered the 110 ms below-JS compositor stalls on touch devices — capture `o4n4pw` 2026-05-22 vs `iph9cv` baseline:

| Metric | iph9cv (pre-retune, 105 s) | o4n4pw (retune, 157 s) |
|---|---|---|
| `raf_gap > 100 ms` events | 3 | **14** |
| Stall rate | 0.029 / s | **0.089 / s (~3× worse)** |
| Heap growth during combat | (steady) | **50 → 130 MB in 22 s** (then GC drops to 46 MB, cycle repeats) |
| Damage worked | yes | yes (the feel improvement was real) |

The mechanism: `WeaponCatalogue.ts` is shared between player and drone fire (`handleAiFire` reads `WEAPON_COOLDOWN_TICKS` for drones too), so the 5× retune scaled DRONE fire rate identically. In a 25-drone sector, total drone-fire events went from ~150/s to ~750/s. Each fire = `laser_fired` + `damage` broadcast to ALL clients in the room. The 5× wire-event amplification → 3.6 MB/sec allocation rate on the client (Map / Graphics / event objects) → V8 thrashes the heap → Android scheduler reacts to allocation pressure → compositor scheduler throttles the RAF rate → ~110 ms stalls return.

User pushback was decisive: *"Drones and players should play the same"* + *"Can't the player simulate the damage on hit so it looks smooth?"* The first rejected the asymmetric "drones at 10-tick / players at 2-tick" fix; the second pointed at the right shape — the smooth feel lives in the **client visual layer**, not the server cadence.

The new approach: **server-side cadence unchanged (6 Hz, 20 HP)**, smoothness produced client-side. In `ColyseusClient.sendFire`'s predicted-feedback sink, hitscan hits split the 20 HP into N small visual ticks (currently 5 × 4 HP) spread across the cooldown window. The first tick spawns immediately (so first-shot feel is preserved); the rest are scheduled in `_scheduledDamageSpawns` and drained per-frame in `updateMirror`. All splits share one `clientShotId` so the existing `reconcileDamageToFeedback` / `cancelByTag` paths handle confirmation / rollback unchanged — no new prediction state, no wire-format change, no server change. Drones + players use the same code path (same server catalogue, same client splitter applies to the local player's view of being hit).

Net:
- Wire load: **baseline** (no drone-fire amplification, no broadcast spike)
- Visual feel: **~30 Hz damage stream** (5 ticks × 6 fires/sec)
- Drones + players: **identical code path** (server-side symmetric)
- Compositor stalls: **stay at iph9cv baseline** (3 / 105 s, "playable")

**Process lesson — wire amplification is invisible to the local feel test.** The first retune passed the held-fire E2E lock (74 fires in 1.2 s, well above ≥25 threshold) because the spec measured the LOCAL CLIENT's fire dispatch rate, which is exactly what the retune scaled. It did NOT measure: (a) total wire events broadcast to all clients per sector, (b) allocation rate on receiving clients, (c) compositor stall recurrence under combat load. The next iteration of this E2E lock needs a 2-client setup where one client is the SHOOTER and the other measures inbound event rate + heap growth — only an observer can see the wire amplification. Single-client locks miss this class of regression. The unit-test side (`WeaponCatalogue.test.ts` locking the catalogue values + `LocalBeam.test.ts` locking persistence-window ≥ cooldown) caught the catalogue revert correctly; only the END-TO-END wire-cadence regression was unmeasured.

Cross-links: plan `i-d-like-you-to-quirky-hartmanis.md`; captures `iph9cv` baseline + `o4n4pw` retune-regression; LESSONS.md 2026-05-22 worker-IPC entry (the 110 ms stall pattern we eliminated by going main-thread on touch, now confirmed re-triggerable by allocation pressure even WITH the main-thread renderer).

---

## 2026-05-22 — smooth-beam (initial, reverted) — "tick" feel was the 167 ms cooldown gap, not first-shot latency

Commit: `feat(combat): retune hitscan to 30 Hz continuous-feel beam (4 HP × 33 ms, same DPS) (plan: smooth-beam, Phase 2)` *(reverted by the entry above)*.

The user reported the "Beam" weapon (hitscan mode) felt and played badly — appeared to tick damage and took a long time to start hitting. First reaction was to suspect first-shot latency: server-validated input, network round-trip, prediction reconciliation. But the diagnosis pointed elsewhere.

**The first-shot latency is already low.** `predictShotOutcome` (`src/client/net/ColyseusClient.ts:3580`) spawns a predicted damage number synchronously in `sendFire`, so the player sees their first damage within ~22 ms (one physics tick after `keydown`). The cooldown gate at the very first fire — `tick - lastFiredAtTick >= cooldownTicks` with `lastFiredAtTick = -999` — always passes. The first shot is instant.

**What's slow is the GAP between shots.** `HITSCAN_DEF.cooldownTicks = 10` meant a shot every 167 ms (6 Hz). At that cadence the health bar drops in 20-HP chunks ~6× per second; the perceptual gap dominates because 167 ms is well above the ~70 ms threshold where discrete events stop feeling like a continuous beam. The phrase "takes a long time to start hitting" is the player's gloss on "the next chunk of damage takes 167 ms after the first one."

**OS keydown auto-repeat is a red herring here.** Holding a key on desktop fires `keydown` once, then auto-repeats after ~500 ms — but the `Keyboard` class (`src/client/input/Keyboard.ts:42`) sets `spaceDown = true` on the first event and the input loop polls held-state every physics tick, so auto-repeat is irrelevant. The user's "doesn't trigger for 1-2 seconds" observation about keydown applies generally to event-driven fire systems, not ours. Our system is held-state-polled and was already firing every 167 ms throughout the held window (confirmed by `tests/e2e/held-fire-continuous-damage.spec.ts` showing 18 fire events in 1.2 s on baseline).

**The retune.** Drop `cooldownTicks` 10 → 2 (33 ms cadence, ~30 fires/sec), drop `damage` 20 → 4. DPS preserved at ~120 HP/sec — same balance, same TTK, smoother feel. No new wire shape, no new server state, no new prediction model — the existing per-fire hitscan + lag-comp + DamageEvent broadcast pipeline absorbs the 5× higher rate trivially (each fire is sub-ms server-side; each DamageEvent is ~150 bytes). `DamageNumbers.LIFETIME_FRAMES` also drops 60 → 25 to prevent visual stacking at the new spawn rate (steady-state concurrent ≈ 12 within the pool cap of 20). `LIVE_BEAM_PERSIST_MS` drops 220 → 80 since the inter-shot gap is now 33 ms (single-tap visuals stay snappy).

**Architectural rewrite deliberately deferred.** A "true continuous beam" — server-side beam state, `beam_start` / `beam_stop` messages, server-tick damage accumulator, coalesced damage events — would be cleaner but is a multi-day refactor with new wire shapes and new prediction state. The retune ships in a single commit and may be sufficient; the rewrite is gated on the phone-smoke verdict per the smooth-beam plan's Phase 5.

**Process lesson.** Re-mining the existing diagnostic stream against the hypothesis (held-fire spec showing 18 fires/s on baseline, fireHeldCount=198 of 283 input_intents) was decisive — the data was already in hand. The architectural reflex ("rewrite to true continuous beam") would have been more code, more risk, and not necessarily a better feel. Tune the cheapest knob first; escalate only if it falls short.

Cross-links: plan `i-d-like-you-to-quirky-hartmanis.md`; capture pair (pending Phase 5 smoke); `src/core/combat/WeaponCatalogue.ts` HITSCAN_DEF; `tests/e2e/held-fire-continuous-damage.spec.ts` (the cadence lock).

---

## 2026-05-22 — render-jitter-chain-trigger follow-up — the 110 ms below-JS stalls were the OffscreenCanvas worker IPC; touch devices now default to main-thread `PixiRenderer`

Commit: `feat(client): default touch devices to main-thread renderer (worker IPC was the 110 ms stall cause)`.

The 2026-05-22 cap (commit `9e23436`) reduced overall stall frequency by 3× but did not make the game playable. The first post-cap phone smoke (`721mwk`) showed:
- 91 % of RAFs at the expected 22 ms cap-cadence (the cap was working).
- 38 `raf_gap > 100 ms` events over 67 s, **clustered**, with nearly every stall at exactly 110.7-110.8 ms.
- Boot-window stalls of 642 + 745 ms at renderer init / first-frame upload.
- **Crucially: `longtaskCount30s = 0` while `rafGapCount30s = 5-22` post-boot** — the stalls were not blocking JS, so neither GC nor any other main-thread mechanism could explain them.

The "below-JS" finding falsified two hypotheses in succession:
1. **Chain-trigger** (the cap fix) — partially right but downstream of the real cause.
2. **V8 major GC** (the architectural rethink we almost shipped) — would have rebuilt the per-frame allocation hot path for nothing; longtasks=0 says GC is not on the critical path.

The third probe (commit `604ad67` — `?worker=0` diagnostic flag) forced the main-thread `PixiRenderer` on the same device and the same network. Result (capture `iph9cv` vs `721mwk`):

| Metric | worker on (`721mwk`) | `?worker=0` (`iph9cv`) | delta |
|---|---|---|---|
| Session length | 67 s | 105 s | — |
| `raf_gap > 100 ms` | 38 | **3** | **19× fewer** |
| Stall rate | 0.57 / s | 0.029 / s | -95 % |
| Continuous zero-stall window | — | 85 s (t=10–95 s) | "playable" |
| Boot-window worst stall | 745 ms | 133 ms | -82 % |

The OffscreenCanvas / worker→main compositor-commit path was the dominant source of 110 ms tail-latency stalls on this user's phone. The render cost saved by off-loading Pixi (~1.5 ms / frame) was dwarfed by the ~110 ms IPC commit penalty *every time the compositor drained*. Boot was hurt too: the worker init + first-frame upload + texture binding crossed the boundary several times before the first painted frame.

The fix is a one-liner: `App.tsx`'s renderer-path selection now defaults to the main-thread `PixiRenderer` on touch devices. `?worker=1` opts back into the worker for A/B; `?worker=0` is a non-touch override for diagnosis. Desktop is unchanged (no IPC pain there — yet; revisit if a desktop user reports similar stalls). The `humble-strolling-coral` migration's assumption that the worker is a mobile perf win was falsified by direct on-device measurement.

**Process lesson — far more important than the technical fix.** The investigation took *three* hypothesis fixes before landing on the right layer:
1. Filter-disable + dead-reckon (commits up to `a7a4f1c`) — addressed real but separate issues.
2. Internal 60 Hz cap (`9e23436`) — addressed a real downstream symptom (`snapshot_applied` +70 % at 90 Hz native), but the root cause was elsewhere.
3. **Diagnostic flag** (`604ad67`) — the *only* probe that produced a counterfactual capture that decisively localised the layer.

The user's repeated "evidence-first, not fix-first" pushback over several sessions was the only reason we didn't ship the architectural rethink (a multi-day rebuild of the per-frame allocation hot path that would have been wasted). The smoking gun was the cross-reference of `longtaskCount30s` against `rafGapCount30s` in the *cap-engaged* smoke — a piece of evidence we already had in the diagnostic stream from prior phases but hadn't read against the hypothesis until forced to. Process: **before any architectural commit, re-mine existing captures against the current hypothesis with the freshest data, and look for counterfactual signals — not just confirming ones.** "RAF gaps without long tasks" was the falsifying signal sitting in plain view.

Cross-links: plan `i-d-like-you-to-quirky-hartmanis.md` (Phase 1 cap); commits `9e23436`, `604ad67`; capture pair `diag/captures/2026-05-22T17-39-24Z-721mwk/` + `diag/captures/2026-05-22T17-56-43Z-iph9cv/`; `src/client/CLAUDE.md` under "Renderer worker boundary".

---

## 2026-05-22 — render-jitter-chain-trigger — 90 Hz native RAF was the spiral chain trigger; an internal 60 Hz work-loop cap removes it

Commit: `fix(client): cap internal work loop to ~60 Hz to remove 90 Hz spiral trigger (plan: render-jitter-chain-trigger, Phase 1)`.

After dead-reckon (`9b8d77c`), filter-disable (`a7a4f1c`), and the spiral cap (`2790b0d`) shipped on `feat/perf-floor`, the phone smoke `d3cprl` was the first session that felt smooth — but only because the phone was already in 60 Hz battery-saver mode. Every other capture on the same branch (`q4wtht`, `wivf9n`, `ecat41`, `af742v`) was a fresh 90 Hz session that ran into the spiral within 7-90 s. The chain was understood (`90 Hz → occasional >100 ms stall → thermal → 30 Hz → reconciler can't keep up → spiral`) but the trigger of the first stall was not localised.

This session re-mined the 6 existing captures rather than collect a new one. The decisive numbers, same device, identical code (`a7a4f1c`):

| Metric | `d3cprl` (60 Hz native) | `q4wtht` (90 Hz native) |
|---|---|---|
| RAFs over ~110 s | 6588 | 5203 |
| RAFs at ≤12 ms (90 Hz period) | 0 | 4626 (88.9 %) |
| RAFs at 13-18 ms (60 Hz period) | 6550 (99.4 %) | 0 |
| `raf_gap` events (>100 ms) | **2** | **172** (86× more) |
| `snapshot_applied` mean | 1.46 ms | **2.48 ms (+70 %)** |
| `snapshot_applied` p95 | 2.2 ms | **5.6 ms (×2.5)** |
| `renderer_update` p99 | 3.0 ms | 4.0 ms (≈) |

Reading: per-render renderer cost is similar; the cost difference lives in `snapshot_applied` (reconciler replay / GC pressure) and `raf_gap`. At 90 Hz native we do 50 % more `updateMirror` + `worker.postMessage(MIRROR_UPDATE)` + reconciler `advanceLerp` + `consumeOneFrameTriggers` per second, all while physics is fixed 60 Hz and the worker render is `every-2nd-RAF`-throttled — so the extra RAFs deliver **zero** physics or render fidelity and burn the heap on Maps + JSON.stringify + Pixi sprite-update plumbing. The accumulated per-RAF allocation pressure produces the first big stall (288 ms at t=7.7 s in `q4wtht`), and the chain runs from there.

**Fix:** one early-return in the `App.tsx` RAF loop. Skip work when `deltaMs < 15 ms` (just below the 16.67 ms 60 Hz period), critically **without** updating `lastFrameTime` on skip — otherwise the cap never engages. The pure decision lives in `src/client/perf/frameRateCap.ts` (mirrors the `spriteUpdateDecisions.ts` extraction pattern); the cadence table is in `tests/unit/frameRateCap.test.ts`. By refresh rate:

- 60 Hz native → 60 Hz processed (unchanged).
- 90 Hz native → ~45 Hz processed (alternating skip/process).
- 120 Hz native → ~60 Hz processed (alternating skip/process).
- 30 Hz post-thermal → 30 Hz processed (unchanged; we already can't keep up).

The 90 Hz device ends up doing **strictly less main-thread work per second than the 60 Hz reference baseline** the user already accepted as smooth.

**Counterfactual already collected before the fix landed.** `d3cprl` is the same code running at 60 Hz natively and was the smooth reference — no hypothesis here, the user already lived through the cap behaviour by virtue of phone battery-saver mode. The risk class the previous session called out ("don't ship hypothesis-fixes for phone bugs without evidence") doesn't bind because the evidence is the 86× stall delta + the user-accepted 60 Hz reference.

**Why a phone smoke is still required.** The replay harness drives `tickPhysics` deterministically via `MockClock` — it cannot reproduce **thermal escalation** (the step 4 → step 5 link in the chain, which lives in the OS scheduler / GPU pipeline, not in deterministic logic). The harness verifies the cap doesn't break replay determinism or any regression lock; only a phone smoke verifies the chain trigger is removed in the wild. One cold smoke (fresh phone, `?autocapture=1`) is the minimum signal.

Cross-links: plan `i-d-like-you-to-quirky-hartmanis.md`; CLAUDE.md rule under "Renderer Rules" → "Internal 60 Hz work-loop cap"; capture dirs `diag/captures/2026-05-21T21-46-15Z-d3cprl/` + `diag/captures/2026-05-21T21-35-11Z-q4wtht/`.

---

## 2026-05-20 — perf-floor Phase 0 — `beforeAll` does NOT run in vitest 2.1.x bench mode; module-level or inline `setup` is the only working pattern

Commit: `chore(bench): restore numeric timings + baseline.json + bench:check (Phase 0, plan: perf-floor)`.

The 2026-05-05 "pnpm bench reports NaN/0 for all benchmarks under vitest 2.1 + Node 24" entry was almost right but not fully diagnosed. The correction:

- The NaN/0 affects bench files that use `beforeAll` / `afterAll` — **NOT all benches**. `benchmarks/spring.bench.ts` and `benchmarks/weapon-hittest.bench.ts` (which create state inline in the bench function) have worked the whole time.
- `benchmarks/physics-tick.bench.ts`, `persistence-worker.bench.ts`, and `swarm-broadcast.bench.ts` used `beforeAll` for shared state; vitest 2.1.x's bench mode discovers their bench functions but never runs the `beforeAll`, so the closure-captured state is `undefined` and the bench either throws (caught silently by tinybench → `samples: 0`) or runs against `undefined` → meaningless.

**Fix:** two patterns, both confirmed working on vitest 2.1.9 + Node 22.16:

1. **Module-level setup** — declare state with `const` / `let` at module scope, populate eagerly (top-level await is OK for ESM). Cleanest for shared infrastructure that survives the whole bench file. Use this when teardown is fine via process exit.
2. **Inline `setup` / `teardown` on each `bench()`** — `bench(name, fn, { setup, teardown })`. Each is async-friendly. Vitest 2.1.x DOES run these per-bench. Use this when state must be rebuilt per bench OR when you need a controlled teardown that runs even if the test fails.

**Caveat with `setup` / `teardown` and shared infrastructure** (e.g. a persistent Worker): the teardown of bench-A runs before the setup of bench-B in the same describe, so if both benches share infrastructure that needs to survive both runs, use module-level setup instead. The `persistence-worker.bench.ts` file hit this — first attempt with per-bench setup deleted the temp DB between the two benches, causing "unable to open database file" + cascade of "FOREIGN KEY constraint failed" warnings. Module-level eager setup with no explicit teardown (process exit cleans up) was the fix.

**Deliverables shipped:**
- All 5 bench files emit real numeric timings via `pnpm bench`.
- `benchmarks/baseline.json` (slim, ~210 lines) — committed for diff-vs-future comparison; schema `{ v:1, capturedAt, samples: [{ file, group, name, hz, mean, p99, sampleCount }] }`.
- `benchmarks/benchBudget.ts` — pure decision core mirroring `tests/netgate/netHealthBudget.ts` (relative∧absolute AND-gate per metric, precondition failures distinct from regressions). Unit-locked by `benchmarks/benchBudget.test.ts` (15 cases).
- `pnpm bench:check` — runs the bench, normalises vitest output, diffs against baseline, prints verdict, exits 0/1. Flags: `--update` overwrites baseline; `--print` prints current run + verdict and exits 0.

**Downstream:** the perf-floor plan's Phase 5 `perfBudget.ts` follows the exact same shape; Phase 0 is the prototype.

## 2026-05-11 — Multi-mount refactor — six lessons in one session

Commits: `47ff0be`..`a73a2a9` (multi-mount/turret refactor Phases 0–4c).

Six gotchas surfaced while shipping ~20 commits on this branch. Future
sessions extending the combat surface will hit these unless they're
documented here.

### 1. Physics-worker `setImmediate(loop)` busy-poll pegs one core per worker

The 60 Hz tick loop in [src/core/physics/worker.ts](../src/core/physics/worker.ts)
originally re-scheduled via unconditional `setImmediate(loop)`. That
fires the callback as soon as the event loop is idle — between the
actual 16.67 ms physics steps it spins **millions of times per second**
checking `now >= nextTickAt`. **One core per worker × 7 galaxy sectors
= ~700 % parent-process CPU** at idle, which starves the main-thread
Colyseus event loop and inflates WebSocket send latency.

The pre-existing comment warned about `setInterval(16.67)` quantising to
~15.6 ms on Windows. That made the original author choose `setImmediate`
for precision — but the same author didn't realise `setTimeout(loop, 1)`
on Node-Windows doesn't have the quantisation problem: Node's libuv
calls `timeBeginPeriod(1)` whenever timers are pending, so the
multimedia clock runs at 1 ms resolution and `setTimeout(1)` fires
within ~1 ms.

**Fix:** `setImmediate(loop)` ONLY after stepping (so a post-GC backlog
drains in one event-loop turn); when `nextTickAt` is still in the
future, `setTimeout(loop, 1)`. Empirically: 700 % → 122 % parent
CPU, per-sector tick rate 60.08 Hz (target 60, measured via
`/dev/events?tag=tick_budget` cadence over 71 s, 500-event window).

Forbidden alternatives: `setInterval(16.67)` (quantises);
`setImmediate(loop)` unconditional (busy-poll). See the block comment
above `TICK_MS_HR` in worker.ts for the full incident write-up.

### 2. Stale browser tabs masquerade as server lag

Mid-session, the phone's mobile-Chrome tab had been through hours of
Vite HMR cycles + multiple WebSocket reconnects (the server got
rebooted ~8 times). The TAB itself was degraded — zombie listeners,
leaked Pixi state, queued frames. Symptoms looked like server lag:

- `rttMs: 3717` (sustained for minutes)
- `snapshotIntervalMs: 105.9 ≈ snapshotJitterMs: 105.8` — the matching
  numbers mean snapshots aren't arriving at a steady cadence but in
  **bursts** with the largest gap = whole interval. Receiver-side
  stalls, not sender-side cadence problems.
- `client/raf_gap: 23 events in a 3.6 s capture window` — the
  smoking gun. The browser's `requestAnimationFrame` is repeatedly
  stalling. Server can be perfect; if the tab can't process frames,
  RTT goes through the roof.
- Server-side `tick_budget`: ~0.1 ms total per tick, zero hitches,
  zero GC pauses. The server was healthy throughout.

**Force-closing the tab + reopening on the SAME server code dropped
RTT instantly from 3717 ms → 190 ms.** It was never a server bug.

**The misdiagnosis cost:** I'd committed a CPU fix mid-window, watched
RTT climb (798 → 934 ms), reverted the fix — but the tab kept
degrading and RTT continued climbing to 3717 ms on the reverted code.
I'd attributed worsening lag to my fix; in fact the fix was correct
and the tab was the variable.

**Rule:** before attributing lag to a recent commit, rule out
client-side state. Check for `raf_gap` events in the diag's
`raf.ndjson`. If present + tick_budget healthy, force a fresh tab.

### 3. Don't attribute lag to your recent commit without isolating the variable

Corollary of #2. I reverted commit `1d5fa7d` (CPU fix) at `088cd2b`
based on diag readings that correlated with the fix's timeline. They
didn't actually correlate causally — the tab was degrading
monotonically. The revert just put 700 % CPU back, which was an
orthogonal regression on top of the still-degrading tab.

When debugging a moving baseline, the only valid signal is
**A→B→A→B alternation**: apply, measure, revert, measure, apply,
measure. A single A→B → "broke" → revert is unfalsifiable.

### 4. Per-frame `mirror.ships.set()` rebuild wipes preserved fields silently

`ColyseusClient.updateMirror()` runs every render frame and **rebuilds
each ship's `mirror.ships` entry from scratch** from `predWorld` +
reconciler lerp offset. Non-spatial fields (`kind`, `displayName`,
`mountAngles`) have to be explicitly preserved via
`...(prev?.X ? { X: prev.X } : {})` or they get wiped.

**Symptom:** the local player's interceptor had two correctly-rotated
wing beams from the ghost projectiles (which carry their own pre-
computed endpoints) but the continuous `liveBeam` rendered straight
forward — because the renderer re-derives beam direction from
`mirror.ships.get(localId).mountAngles` each frame, and that field
was being wiped between `tickLocalMountAim`'s write and the
renderer's read.

**Fix:** the per-frame rebuild now spreads `prev?.mountAngles`
alongside `prev?.kind` and `prev?.displayName`. **Future Claudes
adding any new non-spatial field to `ShipRenderState` must add it to
both rebuild sites** (`updateMirror` local-ship path AND remote-ship
path) or it'll silently disappear at 60 Hz.

### 5. AI fire gate must widen to cover turret arc

`HostileDroneBehaviour.tickCombat`'s body-aim fire gate was a flat
14 ° / 26 ° point-blank, regardless of how far the turrets could
swing. For multi-mount drones this suppressed fires the turret AI
would have resolved as hits — surfaced as the user-reported "AI
doesn't shoot sometimes when I'm in range" symptom on Phase 4c.

The gate now widens by the kind's widest rotating mount's half-arc:

- Interceptor wings ± π/6 → tolerance 14 ° + 30 ° = 44 °.
- Gunship rear ± π/2 → tolerance 14 ° + 90 ° = **104 °** (drone fires
  even when target is almost directly behind it — its rear turret
  can swing that far around).
- Legacy single-mount kinds (zero arc) → unchanged.

Computed once at behaviour construction (from `kind.mounts`), so the
tick path stays allocation-free.

### 6. Sector boundary clamp + accumulated state = visible drone thrash

The pre-existing position-clamp backstop (commit `6953984`) teleports
any drone that drifts past `±10 000 u` back inside the playable bound.
With drone density accumulated across many sessions, ~20 drones per
sector ended up clustered against the wall, each clamping at ~5 Hz —
visible to the client as a 1737-unit median snap-per-frame on every
drone.

**Diagnostic signature:** `swarmSnapP50` in the tens of thousands of
units (vs ~5–20 in steady state) + `636 "drone position clamped to
bounds" warnings` in 4 s of server log.

**Cheap recovery:** `node scripts/reset-sectors.mjs` — wipes
`game_snapshots` so each sector re-seeds at its sunflower-spiral
defaults on next room creation. Keeps auth intact.

**Proper fix (deferred):** soften the clamp to reflect velocity
inward instead of pure teleport, OR harden the AI's patrol inward-
bias to be more aggressive near the bound. Either is a contained
edit to `HostileDroneBehaviour.tickPatrol` / the clamp invocation
site, but both can wait — the reset script unblocks testing.

### Bonus: Windows `Get-Process.CPU` aggregates across all threads

PowerShell's `.CPU` property is total CPU-seconds across **every
thread in the process**, including Node `worker_threads`. With the
physics worker spawned per sector × 7 sectors, a single PID can
show >700 % CPU on a multi-core machine without doing anything
genuinely wrong. Per-thread breakdown isn't available from
PowerShell — must instrument inside Node (`process.cpuUsage()`)
or use Windows perf counters.

---

## 2026-05-10 — Galaxy Map refactor — two Pixi maps, not one

Refactored both galaxy maps from SVG to Pixi. Two non-obvious findings:

1. **Pixi 8 `Container` has a public `destroyed: boolean` field.** Subclassing
   it and adding `private destroyed = false` for your own dispose-guard is a
   TypeScript visibility error (private member shadows a public base member).
   Use a different name (`disposed`) for the guard. Same trap will catch any
   future Container subclass.

2. **Two distinct maps, one transparent, one full-screen.** A single hex
   renderer was tempting but the modes pull in opposite directions: the
   in-game overlay (Map B) needs to be a screen-space layer on the **same**
   canvas as gameplay so non-hex pixels pass through to the viewport via
   Pixi's hit-testing (avoiding the DOM-canvas hit-test trap where a
   transparent canvas still blocks taps on its bounding rect); the standalone
   overview (Map A) wants its own `Application` + `pixi-viewport` for full
   drag/pinch/wheel pan & zoom on a 7-sector graph the player can roam.
   Trying to share a renderer between these two roles fights both. Two
   files, both consume `src/core/galaxy/galaxy.ts`, no inheritance.

The DI seam is `IRenderer.addOverlayContainer(unknown)` — typed as `unknown`
to keep `src/core` Pixi-free; `PixiRenderer` narrows to `Container` and
parents to `app.stage` **above** the viewport so the overlay doesn't pan/zoom
with the world camera.

Commit: pending — galaxy-map refactor branch.

---

## 2026-05-09 — Network-Feel — the paradigm gap: drone AI was server-only; client must run identical AI for collisions to align

After ~15 hours and 8 commits chasing per-symptom fixes (welford reset, tick-gate, lead-subtract, drone-unlock, display-delay), the user reported the felt experience hadn't materially improved. The honest answer was that every fix was treating a symptom of one underlying paradigm gap: **the client predicts the player ship's physics 1:1 with the server, but for drones it only had a velocity vector + dead-reckoning between snapshots**. Server applies AI thrust/torque every tick; client never did. So drone position diverged from server between every snapshot, collision happened at slightly different geometry on each side, and reconciler corrections perpetually re-opened.

The standard rollback-prediction paradigm is "everything you can interact with is simulated and rendered 1:1 client-side, and then if it goes out of step it corrects." For drones, only the *snap* part was happening; the *simulate* part was missing.

The fix (commit 31af74c) was structural, not parametric:
  - Moved `AiController` from `src/server/ai/` to `src/core/ai/` (it had no server-only dependencies — `AiIntentSink` was already abstracted)
  - The client constructs an `AiController` with a sink that calls `predWorld.applyImpulse('swarm-${id}', fx, fy, torque)`
  - On every binary-swarm packet, drones (kind=1) are registered with `HostileDroneBehaviour`; asteroids stay locked
  - The client's AI ticks once per input-loop iteration AND once per reconciler-replay tick, mirroring the server's per-step pattern
  - Critical determinism contract: the AI's player view must come from `predWorld.getShipState`, not `mirror.ships` — `mirror.ships` includes the reconciler's render-only lerp offset, which the server never sees. Using `predWorld` gives both sides the same authoritative-physics positions.

Verified by `tests/scenarios/clientAiDeterminism.test.ts`: two `AiController`s ticked through identical synthetic timelines produce **bit-identical** (fx, fy, torque) outputs. Locks the contract that any future drift in client-vs-server AI sync fails the test before merge.

User-reported result: "Best it's ever felt. Minor lag." After 15 hours of single-axis fixes, the structural fix was the one that actually delivered.

**Action item for any future client-prediction work**: when adding a new entity type that the local ship can interact with, default to **simulating it client-side with the same module the server runs**. Predicting only "kinematic from velocity + position" is what brought us here; the player can interact with it physically, so it has to be in `predWorld` and driven by the same intent generator.

**Distinguishing future occurrences of this anti-pattern**: any feature that
  - has authoritative server logic (combat AI, NPC pathing, environment events)
  - and produces forces or impulses applied to bodies the player can collide with
  - and runs at server tick rate
... must run client-side too, behind a contract / sink the client implements as "apply to predWorld."

Test coverage:
  - `src/core/ai/AiController.test.ts` — controller invariants (now in core)
  - `tests/scenarios/clientAiDeterminism.test.ts` — bit-identical output across two controllers
  - `tests/e2e/network-feel-combat.spec.ts` — end-to-end combat-feel regression lock

---

## 2026-05-09 — Network-Feel — server input queue drained inputs claiming future ticks, producing ~10 u correction bursts under network jitter

After the sector-handoff Welford reset shipped, the `srvTick − ackedTick = −37` saturation was gone but mobile cap `2026-05-09T08-34-31-317Z-66038n` still showed felt-jitter bursts: three episodes of 3–4 consecutive corrections each at ~10 u position drift, lerping smoothing them but the user reporting "warping, jitter, and issues at times." The data was suspicious — drift values within each burst were essentially identical (10.69 / 10.73 / 10.71 in burst 1; same shape elsewhere), zero angle drift, and `srvTick − ackedTick` would shift from the steady −2 to −6/−7 during the bursts. None of that is random noise; it pointed at a systematic mechanism.

**Root cause** in `src/core/physics/inputQueue.ts`. The pre-fix contract drained the queue greedily on every physics step:

```ts
if (queue.length > 0) {
  const entry = queue.shift()!;        // <-- no tick gate
  // apply, advance ack to entry.tick
}
```

When the client sent an input claiming clientTick X (with the natural prediction lookahead, so X > current serverTick), the worker dequeued and applied that input *at the current sim tick*, then reported `ackedTick = X`. The client then received a snapshot saying `serverTick = simTick, ackedTick = X` and locally interpreted that as "my input from clientTick X has been processed" — when in fact it had been processed at simTick `X − leadTicks` or so. The two diverged by exactly one input application, which is a thrust impulse worth of velocity ≈ ~3.3 u/tick × 3 ticks = ~10 u of position drift, sustained until network jitter cleared and the queue settled into 1-input-per-tick rhythm.

The signature: `ackedTick > serverTick` in the snapshot, drift values quantised to ~one-thrust-impulse worth, zero angle drift (symmetric since turn impulse is per-tick angular), bursts that resolve as the queue empties.

**Fix shipped**: tick-gated dequeue. `tickInputQueue` now takes a `currentTick` parameter and only drains when `queue[0].tick ≤ currentTick`. Future-claim inputs stay queued until sim tick reaches their claimed tick; the worker treats the slot as queue-empty in the meantime (re-applies held, ack += 1). Stale claims (claim < currentTick, e.g. a delayed retransmit) are still drained immediately — the input is better applied late than dropped, and out-of-order ack regression is already prevented by the existing `max(message.tick, prior ack)` rule.

**Why the held-ack-advance contract still works**: when the gate holds a future-claim input, semantically nothing has changed for the slot's physics (it's running on the held input). The synthesised ack increment by 1 is exactly the same signal the client expected from the held-empty case. When the gate finally opens and drains the future-claim, `entry.tick > prior ack` so the ack jumps to the message's claim — but at that point `currentTick = entry.tick`, so `serverTick == ackedTick` and there's no anomaly.

**Steady-state behaviour change**: under healthy network with 1 input per tick at claim = currentTick, ack now equals serverTick exactly. The pre-fix `serverTick − ackedTick = −2` (typical desktop steady state in cap `07-51-26`) becomes 0 after this fix. Reconciler replay-from-`ackedTick+1` then aligns precisely with what the client locally applied.

**Distinguishing future occurrences**: position-only correction bursts whose drift values are quantised in tight clusters (not random magnitudes), ack > serverTick in snapshots, drift values matching ~one input application's worth of velocity. If the bursts come back, the gate may have regressed or some other path applies inputs out-of-tick (e.g., an immediate-apply on first arrival, or a rollback-replay using wrong tick alignment).

Test coverage: `src/core/physics/inputQueue.test.ts` adds a `tick-gated dequeue` describe block covering the hold case, the steady-state ack-tracks-currentTick case, the stale-claim-drain case, and a multi-step batch-arrival scenario. The pre-existing held-ack-advance and out-of-order tests are updated to pass `currentTick` and continue to lock the 2026-05-06 contract.

---

## 2026-05-09 — Network-Feel — sector-handoff inherits polluted Welford / leadTicks state, saturates lookahead at the cap

After warping between sectors, every snapshot for the rest of the session reported `srvTick − ackedTick = −37` (rock steady), 60–70 % of snapshots produced a significant correction, and the local ship rendered ~600 ms ahead of the authoritative server state. The user described the symptoms as "ships miles off centre, going in circles, lost control." All of that is a single bug: the Stage 4 prediction-loop state survived the sector handoff.

**Pathology**: `_rttWelford`, `_lookaheadCtrl`, `_dropDetector`, `_anchorInitialised`, `lastSnapshotAt`, `_recentIntervals`, and `_recentCorrFlags` were all `readonly` fields on `ColyseusGameClient`, initialised once at construction. The `transit_ready` handler hot-swaps the room's WebSocket via `consumeSeatReservation` but reuses the same client instance, so those fields persisted unchanged across the 5+ s warp gap. The first wave of post-arrival snapshots had `intervalMs` back in the steady-state band [35, 75] ms — bypassing Stage 4 hotfix #3's gap-detection guard — but their `lastRtt` was contaminated by the handoff (clamped to 250 ms by Stage 4 hotfix #1, but still pushed). The surviving welford mean drifted up to ~250 ms, `mean + 2σ` saturated `CEILING_TICKS = 30` in `lookaheadController`, and `leadTicks` stayed pinned at the cap for tens of seconds while the welford slowly accumulated clean samples.

`leadTicks ≈ 30` + 6 ticks of natural in-flight = **client predicts ~36 ticks ahead** ≈ exactly the −37 offset every snapshot reported. With a 30-tick prediction window, the rendered ship is wherever it *will be* in 600 ms — for a turning ship that's "going in circles" (predicted position several rotations ahead) and "miles off centre" (predicted overshoot on thrust).

**Diagnostic captures**:
- `2026-05-09T07-49-57-470Z-81numi/` — 105 snapshots, `srvTick − ackedTick` distribution `{−37: 104, −38: 1}` (locked), 67 % correction rate. Captured immediately after a warp.
- `2026-05-09T07-50-26-478Z-krns0x/` — bimodal `{−37: 52, −18: 107}`. Welford slowly settling.
- `2026-05-09T07-51-26-622Z-wc5fm0/` — long after the same session, `{−15: 104, −16: 62, ...}`. Clean steady state.

The decay from −37 → −18 → −15 over ~30 s is the welford's natural mean drift back toward live RTT. Without a reset there's no fast-path back to clean.

**Fix shipped**: `ColyseusGameClient.resetPredictionState()` re-creates the welford, lookahead controller, drop detector, and rolling buffers; clears `_anchorInitialised` so the next snapshot seeds the clock anchor afresh; zeros `reconciler.lastRtt` (read by the welford push *one snapshot later* than it's computed, so a pre-transit value would otherwise re-poison the just-reset welford). Called from the `transit_ready` handler after `room.leave(true)` and before `consumeSeatReservation`. The fields had to lose `readonly` to be reassignable.

**Why Stage 4 hotfixes #1 and #3 didn't cover this**: hotfix #1 clamps individual sample magnitude (caps each `lastRtt` push at 250 ms). Hotfix #3 filters whole snapshots whose `intervalMs` is outside [35, 75] ms. Both work *during* a gap. Neither resets state *across* a gap. Once the wire returns to steady cadence, the clamped/filtered samples are gone but the polluted mean isn't — and a 250 ms-clamped sample still pulls the mean up if pushed.

**Action item**: any future state that contributes to the prediction window (welford, EWMA, spring controllers) MUST be either (a) explicitly reset in `resetPredictionState()` or (b) have a `// reason: this state is OK to survive a sector handoff because …` comment justifying the omission. The default for prediction state is "transient to the room."

**Distinguishing future occurrences**: `predStats.ticksAhead` stuck at the saturation point (~30 + leadTicks-floor of 6 = ~36) for many seconds, large `srvTick − ackedTick` mismatch, AND no actual network jitter (intervalMs around 50 ms median, no broadcast gaps). The signature is "the client predicts hard but the wire is fine."

Test coverage: `src/client/net/ColyseusClient.resetPredictionState.test.ts` locks the reset semantics. An E2E warp regression test (warp between sectors, assert `ticksAhead` settles ≤ 10 within ~1 s) is the proper invariant #9 satisfier and should be added when the warp path is wired into the e2e harness.

---

## 2026-05-08 — Network-Feel Stage 5 hotfix #4 — union-of-cadences breaks recipient-side intervalMs distribution

Stage 5's initial design tried to deliver "30 Hz close-tier ships, 20 Hz far-tier" by gating sends on `closeFires || farFires` where `closeFires = (broadcastCounter + closeOffset) % 2 === 0` and `farFires = (broadcastCounter + farOffset) % 3 === 0`. Each predicate alone produces a clean cadence (every 2nd or every 3rd tick). The union does **not**.

For any per-client offset combination, the union firing pattern over a 6-tick LCM window is `{0, 2, 3, 4, 6, 8, 9, 10, ...}` (or a phase-shifted version). The intervals between fires are `2, 1, 1, 2, 2, 1, 1, 2` ticks — i.e. **17 ms, 17 ms, 33 ms, 33 ms, 33 ms, 17 ms, 17 ms, 33 ms** at 60 Hz physics. The recipient receives bursts of two snapshots 33 ms apart, then back-to-back 17 ms intervals, then a 33 ms gap. Median = 21 ms, jitter = 40 ms.

This breaks downstream code in two ways:

1. **Reconciler lerp instability**. The reconciler's `lerpHalfLifeMs` is tuned around a steady ~50 ms cadence. Sub-frame intervals (17 ms) queue a new lerp before the previous one finishes, producing visible overshoot. Diagnostic capture `2026-05-08T19-30-14-034Z-zw6exn.json` showed a correction at t=12100 where the client predicted y=559, server pose was y=553, and the lerp landed at y=536 — overshot the target by 17 u in the **wrong direction**.

2. **Snapshot-interval EWMA pollution**. `snapshotJitterMs` jumped from 6.7 ms (steady-state Stage 4) to 39.6 ms (Stage 5 broken cadence). The Stage 4 Welford on RTT and the swarm-interp delay EWMA both feed off intervalMs assumptions; chronic jitter pushes their outputs into degenerate ranges.

**Why the unit tests didn't catch it**: 27 tests in `snapshotScheduler.test.ts` covered each predicate (`shouldBroadcastClose`, `shouldBroadcastFar`) in isolation. They all passed. The bug lives in **the union of two correctly-cadenced predicates seen at the recipient**, which no unit test asserted. The plan called for a `cadence-fairness.spec.ts` E2E test that would have measured recipient-side intervalMs distribution; I deferred it via Decision Log on the grounds that "the underlying math is unit-tested." The math was unit-tested; the union behaviour wasn't. The deferral was the bug.

**Fix shipped (hotfix #4)**: collapse to a single 20 Hz cadence — only `shouldBroadcastFar` gates sends, every alive ship is in every fired snapshot. Phase staggering (per-recipient farOffset), idle suppression, and lastInput omission stay. The 30 Hz close-tier idea is shelved until a single-cadence design (e.g. 30 Hz global with selective tier inclusion controlling which ships are in each snapshot) can be tested end-to-end.

**Action item**: any future "two cadences for different priority tiers" design MUST land with an E2E test asserting **recipient-side intervalMs distribution** before being merged. Unit tests on the predicates are insufficient — they prove the math, not the wire behaviour. Tracked as Stage 5b.

**Distinguishing future occurrences**: the symptom is `predStats.snapshotJitterMs` 5×+ higher than steady-state baseline AND `snapshotIntervalMs` median pulled below the broadcast cadence (21 ms in this case, pre-fix 50 ms). If those two hold, suspect a multi-cadence union bug.

---

## 2026-05-08 — Network-Feel Stage 4 hotfix #3 — Welford mean inflates under repeated Pattern A spikes despite the σ-clamp

Hotfix #1 capped each RTT outlier at 250 ms before pushing into Welford. That bounds `σ` (uniform-bound: σ ≤ ½ × range = 125 ms) but does **not** bound the *mean*. Each clamped sample still adds 250 ms into Welford's running sum. After a session with several Pattern A spikes, the mean has drifted upward — even though every sample was individually clamped.

In the user's third diagnostic (`diag/captures/2026-05-08T17-51-56-297Z-71krw1.json`):
- Live `rttMs = 83` (instantaneous, healthy)
- `rttMeanMs = 177` (Welford, drifted)
- `mean + 2σ ≈ 343 ms = 21 ticks` (`leadTicks` saturated near 22)
- After a collision: 50+ u position drift before the next snapshot corrected it (drift ≈ Δv × leadTicks × dt)

**Mechanism**: a Pattern A snapshot gap delivers one big-interval snapshot followed by 5–15 burst-recovery snapshots in rapid succession. The first snapshot's `lastRtt` = real-RTT + gap-duration (clamped to 250 ms by hotfix #1). Each burst-recovery snapshot's `lastRtt` is *also* contaminated — the input being acked was sent before the gap, so its `now - sentAt` reads as several hundred ms even though wall-clock RTT is now healthy again. Over 5 gaps in a 10 s session, that's ~50 contaminated samples × 250 ms each, dragging the running mean into the 150–200 ms range while live RTT was steady at 83 ms.

**Why hotfix #1's drop-count gate (initial attempt) wasn't enough**: the `dropDetector` uses a 10-snapshot sliding window. An 800 ms gap queues ~16 burst snapshots; the first 10 are filtered out, but snapshots 11–16 fall outside the window and get pushed. Six samples per gap × five gaps = 30 inflators that hotfix #1's clamp was happy to accept at 250 ms each.

**Fix shipped**: gate the Welford push on the snapshot's `intervalMs` being inside the steady-state cadence band `[35, 75]` ms (`STEADY_STATE_INTERVAL_MIN_MS` / `STEADY_STATE_INTERVAL_MAX_MS` in [src/client/net/ColyseusClient.ts](../src/client/net/ColyseusClient.ts)). Server broadcasts every 3 server ticks (50 ms nominal); real wall-clock jitter spreads this to roughly [35, 75] ms. Outside that range, the snapshot is part of a gap (huge interval) or burst-recovery cluster (tiny interval — burst snapshots arrive in rapid succession). Both classes have contaminated `lastRtt`. Skipping them keeps Welford tracking only clean steady-state samples.

**Why intervalMs and not drop-count**: intervalMs catches *both* sides of the spike (the gap-delivery interval AND each burst-recovery's tiny interval) without any sliding-window assumption. Burst snapshots arrive at ~12.5 ms intervals — the `< 35` ms guard rejects each one individually. No need to size a window to the worst-case gap length.

**Why this wasn't caught by hotfixes #1 + #2**: Stage 4.5's scenario harness only had a single-gap fixture. Hotfix #3's regression test (`tests/scenarios/regressions.test.ts → 'Hotfix #3...'`) uses an aggressive 5-gap × 800 ms scenario over 11.5 s — closer to a real combat-spanning Pattern A session. The pattern doesn't show up unless you inject several gaps and let burst-recovery samples accumulate.

**Distinguishing future occurrences**: the symptom is `predStats.rttMeanMs >> live rttMs` (e.g. 2× or more) WHILE `predStats.rttStdDevMs` is bounded (≤ 125 ms — the σ-clamp is doing its job). The combination of bounded σ but inflated mean is the signature; an uncontrolled σ would mean hotfix #1 has regressed. Cross-check the snapshot intervals over the affected window — if you see clusters of `intervalMs > 200` followed by `intervalMs < 30`, hotfix #3's filter is the right tool.

---

## 2026-05-08 — Network-Feel Stage 4 hotfix #2 — `inputTick` starvation under server burst-recovery on slow-rafTick devices

A second-order failure mode revealed by the same combat-test diagnostic that motivated hotfix #1 (`diag/captures/2026-05-08T16-12-02-930Z-z4ixt3.json`).

**Setup**: mobile device, rafTick at 10–15 Hz under load (vs. 60 Hz desktop baseline). 552 ms Pattern A inbound network gap. Server burst-sends recovery snapshots at ~30 Hz to catch the client up.

**The mismatch**: the client's input loop advances `inputTick` once per rafTick frame, capped at `MAX_CATCH_UP_TICKS = 4` per rafTick. Max sustained advance rate = `rafTickHz × MAX_CATCH_UP_TICKS`. The server's `inputQueue.ts` held-ack-advance contract (necessary for the Phase-3 reconciler to converge under client throttling — see 2026-05-06 entry below) advances `ackedTick` at the full server tick rate (60 Hz) regardless of how fast the client sends. On a 10 Hz rafTick × 4 catch-up = 40 Hz device, the client cannot keep up with the server during burst recovery — `ackedTick` outpaces `inputTick`.

**Symptom**: `ticksAhead = inputTick - ackedTick` crosses zero and goes negative. Captured numbers: `min=-26, max=34`. The reconciler's replay range becomes empty (`replayStart = ackedTick + 1 > currentTick = inputTick`), so reconcile resets predWorld to serverState (which is "in the future" of where the client thinks the ship is) without any compensating replay. Drift = pre-reset position − server position = many units, every snapshot, for the duration of the storm. Observed: 13 corrections per 500 ms, max drift 30 u.

**Fix shipped**: `recoverInputTickFromStarvation(inputTick, ackedTick, leadTicks)` in [src/client/net/inputTickRecovery.ts](../src/client/net/inputTickRecovery.ts). Called in `handleSnapshot` before reconcile. When `inputTick ≤ ackedTick`, snap forward to `ackedTick + leadTicks` (analogous to clockAnchor's > 200 ms hard-snap path). Re-anchor the wall-clock too so subsequent rafTicks don't try to catch up the gap we just skipped.

**Trade-off**: the snap loses replay-buffer entries between old and new `inputTick`. The server already synthesized acks for those ticks via held-ack-advance, so the inputs were never going to be physically meaningful client-side anyway — the snap is a "cleaner" version of state that was already broken.

**Why this wasn't caught earlier**: every Stage 0–4 unit test verified an *atomic operation* (Welford push, lookahead formula, drop-detection sliding window) but no test exercised the *system under stress* — slow rafTick + server burst + held-ack-advance. The class of pure-function tests cannot exercise this bug because it's an emergent property of multiple components interacting over time. **Action item**: build a scenario harness (`tests/scenarios/`) that takes a synthetic timeline (rafTickHz, RTT, gaps, snapshot patterns) and runs the client logic through it, asserting properties like "ticksAhead never goes negative" or "no correction > 50 u". Tracked as `plans/network-feel-roadmap.md` Decision Log → "Stage 4.5: scenario harness" follow-up.

**Distinguishing future occurrences**: in a diagnostic, `predStats.ticksAhead p95 < 0` OR `min < 0` is the symptom. Cross-check rafTick gaps in the eqxLogs (`logs.filter(l => l.tag === 'rafTick')`); rafTick gap > 50 ms (= < 20 Hz) on the affected window confirms.

---

## 2026-05-08 — Network-Feel Stage 4 — `Reconciler.lastRtt` is *not* a clean RTT signal

Stage 4's Welford-based `leadTicks = ceil((mean + 2σ) / FIXED_MS)` formula assumes the input RTT samples are clean. They aren't.

`Reconciler.lastRtt = now - ackedRec.sentAt` is a "time since input was sent" measure, not the true TCP RTT. When a snapshot is delayed by a Pattern A network buffer (inbound 500 ms+ stall), the next snapshot's `lastRtt` is computed from an `ackedTick` that was sent before the gap — so the apparent RTT is the gap delay PLUS the real RTT.

In a real diagnostic (`diag/captures/2026-05-08T16-00-51-212Z-k35x92.json`):
- Live `rttMs = 37` (instantaneous, healthy)
- `rttMeanMs = 300`, `rttStdDevMs = 249` (Welford, contaminated)
- `mean + 2σ = 798 ms = 48 ticks` → clamped to 30
- `ticksAhead` distribution: median 6, p95 47, max 47
- During combat: 137 u / 115 u position corrections cascade

**Mechanism**: a single 572 ms snapshot gap injected one 500+ ms RTT sample into Welford. Welford's `mean + 2σ` saturated the lookahead at the 30-tick cap. Client speculated 500 ms ahead of server. Combat predictions diverged. Reconciliation produced massive corrections.

**Fix shipped**: clamp RTT samples at 250 ms before pushing to Welford (`RTT_SAMPLE_CLAMP_MS` in [src/client/net/ColyseusClient.ts](../src/client/net/ColyseusClient.ts)). Real-world high-RTT clients (international, cellular) measure 100–250 ms cleanly; outliers past 250 ms are almost certainly snapshot-delay contamination, not signal we want feeding the prediction window.

**Why the clamp instead of a smarter signal**: a true ping/pong RTT measurement would be cleaner but adds round-trip messages and a separate channel. The clamp is one line and bounded — σ on a `[0, 250]` clamped stream is ≤ 125 ms by uniform-distribution bound, so `mean + 2σ ≤ 500 ms` and the lookahead can't saturate beyond ~30 ticks even under sustained outliers. If multi-second real RTTs appear, revisit.

**Distinguishing future occurrences**: the symptom is `predStats.rttMeanMs >> live rttMs` AND `ticksAhead` p95 sitting at the cap. If both hold, the Welford state has been polluted; check the most recent 600 snapshots for any with `intervalMs > 200`.

---

## 2026-05-08 — Network-Feel Stage 0 — Two diagnostic patterns that look identical from stats but have different root causes

While verifying Stage 0 of the network-feel roadmap (`plans/network-feel-roadmap.md`) the user captured two diagnostics that both looked like "lag spike" from `stats.snapshotJitterMs` and `stats.rollingCorrRate`. They had completely different root causes; future investigations should distinguish them in this order before reaching for a fix.

**Pattern A — Mobile-network buffering** (Android, regular `sector` room, sub-second event):

- `stats.snapshotIntervalMs` median ~50 ms; one or two outliers in the 400–600 ms range; everything else clean.
- `stats.rttMs` low (37 ms in the captured case).
- `serverEvents` `tick_budget` for the user's room: `avgMs.total < 0.4 ms`, `maxTotalMs < 4 ms`, `overBudgetCount: 0`. Server **healthy**.
- `serverEvents` `snapshot_broadcast` for the user's room: continuous ~50 ms cadence with no gap matching the client-side gap. Server **kept sending**.
- Client `rafTick` log: continuous through the gap (max gap matches normal cadence, not the snapshot gap). Client **kept rendering**.
- Client `inputSent` log: ticks continued during the gap. Client **kept transmitting outbound**.

⇒ Diagnosis: cellular/WiFi power-save buffered inbound WebSocket frames briefly. Server sent fine, client rendered fine — only the *inbound packet delivery* stalled. The user perceived a single ~0.5 s "stutter" with a small drift correction afterward.

Stages 4 and 6 of the network-feel roadmap absorb this case (Welford-based mean+2σ lookahead, drop-detection, conservative spring half-life on post-gap snapshots).

**Pattern B — Server CPU-bound + mobile main-thread freeze + TiDi non-engagement** (Android, `swarm-tidi` 4000-entity room, sustained):

- `stats.rttMs = 2416 ms`, `snapshotIntervalMs = 214 ms`, `ticksAhead = 46`, `rollingCorrRate = 0.9`.
- `stats.lastServerTick` lags the *server's actual current tick* by hundreds of ticks (capture showed 222 vs server-current 475 = ~4 s of unprocessed broadcasts).
- `serverEvents` `tick_budget` for the user's room: `avgMs.total = 11–12 ms` (under 16.67 ms ceiling) — but **`maxTotalMs = 50–94 ms`** with **`overBudgetCount = 11–14 / 60`**. SAB-read alone consumed 8.7 ms (52% of budget) for 3200 entities.
- Server-side broadcast rate measured from `snapshot_broadcast.ts` deltas: ~42 Hz wall-clock (i.e. simulation falling behind real time at the 0.7× TiDi floor).
- TiDi did **not** engage despite the chronic falling-behind, because the trigger watches `avgMs.total` which sits under the threshold. Spike ticks (max 94 ms) don't move the average enough.
- Client `rafTick` log: max gap **3104 ms**, with multiple 400–700 ms gaps. The browser/OS scheduler paused the tab.

⇒ Diagnosis: the laptop running the server can't sustain 3200-entity physics + SAB-read at 60 Hz on this hardware. TiDi's averaging hysteresis hides the problem from its own trigger logic. A mobile main-thread pause then compounded the perceived lag into total unplayability.

This case is **outside the network-feel roadmap's scope**. Real fixes belong in three separate workstreams: TiDi tuning (engage on `p99(maxTotalMs)` or sustained `overBudgetCount`), SAB-read optimization (currently ~2.7 µs/entity), and mobile-client tab-pause resilience.

**Diagnostic checklist next time someone reports "lag":**

1. Read the user's-room `tick_budget`. If `maxTotalMs > 25 ms` or `overBudgetCount > 0`, suspect Pattern B. If both clean, Pattern A.
2. Compare client `rafTick` max gap with snapshot max gap. If they match, the client paused. If `rafTick` is steady through the snapshot gap, network/server caused it.
3. Compare server-side `snapshot_broadcast` cadence with client-side snapshot cadence over the same wall-clock window. A divergence is the smoking gun for Pattern A; a server-side slowdown is Pattern B.

Captured for posterity at `diag/captures/2026-05-08T12-01-30-847Z-omekg0.json` (Pattern A) and `diag/captures/2026-05-08T12-11-42-626Z-wpb1hl.json` (Pattern B).

---

## 2026-05-06 (final) — Limbo cooldown restore needs a tick-space plausibility gate

Third diagnostic in the same session reported "most/all of my shots are being rejected." The user had transited (or been Limbo-restored) between sectors. The capture showed `welcome.serverTick = 6814` and the ship spawned at `Y ≈ 5970` (clearly a Limbo restore, not a fresh spawn).

Cause: [src/server/rooms/SectorRoom.ts](../src/server/rooms/SectorRoom.ts) `onJoin` restored `lastFireClientTick` from the Limbo payload verbatim. That works for **same-room reconnect** (both sessions share the same `serverTick` counter, so the resumed value is within a handful of ticks of the new `welcome.serverTick`). It fails catastrophically for **cross-room sector transit**: room A's `serverTick` and room B's `serverTick` are independent counters. A resumed `lastFireClientTick = 200_000` from room A pinned in room B (whose `serverTick = 6_814`) makes every fire fail the cooldown check `tick - lastFireCt < WEAPON_COOLDOWN_TICKS` because `tick - lastFireCt` is hugely negative.

The cooldown check is correct in isolation — the bug is in the restore policy. The Limbo serialisation always carried `lastFireClientTick`; the cross-room hazard was latent until anyone tried to fire post-transit (and apparently no E2E exercised that exact path).

**Fix**: extracted [src/server/rooms/cooldownRestore.ts](../src/server/rooms/cooldownRestore.ts) — a pure helper `shouldHonourResumedCooldown(resumed, destinationServerTick)` that gates restoration on a plausibility window:
- A resumed value > `destinationServerTick + 60` is impossible same-room (client `inputTick` leads `serverTick` by `leadTicks ~6`) → discard.
- A resumed value > 600 ticks behind `destinationServerTick` (long-stale session) → discard for cleanliness.
- Otherwise honour it (preserves the legitimate same-room reconnect cooldown).

Regression coverage at [src/server/rooms/cooldownRestore.test.ts](../src/server/rooms/cooldownRestore.test.ts) including the exact 2026-05-06 reproduction (`destinationServerTick = 6_814`, `resumed = 200_000` → `false`).

**What downstream phases need to know:**
- Any future field carried across Limbo that's expressed in **ticks** must be evaluated for the same hazard. Tick-counters are per-room; resumed values from a different room can never be assumed compatible.
- The reverse case (a future feature wanting to enforce "no insta-fire after transit") would need its own state — wall-clock-based cooldown, not a tick counter.
- Diagnostic gap revealed: the client's diagnostic ring buffer doesn't log `fire` sends or `hit_ack` replies. Adding `logEvent('fireRejected', {clientShotId, ...})` inside the `hit_ack` handler when `ack.rejected === true` would have surfaced this immediately. Worth adding before the next round of diagnostics.

## 2026-05-06 (follow-up) — Network-Discipline — Held-ack-advance fix wasn't enough; throttling must be all-idle-only

After the previous fix, the user retested on mobile. Massive lag during steady-state was gone, but two new symptoms appeared:

- **Join lag** (1–3 s freeze on first snapshot).
- **`corr` rate stuck at 20–30 %** even when steady, with consistent ~8 unit drift per release event on a fast-moving ship.

Two more bugs underneath:

**Bug 1 — first-snapshot reconciler hang.** On join, the worker has applied no inputs yet, so the snapshot reports `ackedTick = 0`. The client's `inputTick` starts at `welcome.serverTick` (typically several thousand). The reconciler's replay loop runs `world.tick(1/60)` for every tick in the gap — a 2000+ step Rapier replay that froze the client. **Fix**: cap replay window at `BUFFER_SIZE` (128). Beyond that the buffer doesn't have the records anyway, so we accept a one-frame snap to server pose instead of a multi-second hang. Locked in by [src/core/prediction/Reconciler.test.ts](../src/core/prediction/Reconciler.test.ts) — the join-replay test asserts the reconcile call returns in < 50 ms even when `currentTick - ackedTick = 5000`.

**Bug 2 — throttled-then-changed inputs skip a tick of physics.** Trace: client sends thrust=true at tick 100, throttles ticks 101–104 (no state change), sends thrust=false at tick 105.
- Server worker dequeues 100, ack=100. Held-applies for ticks 101→103 (synth ack=103). Dequeues tick=105, `ack = max(105, 103) = 105` — **skipping client tick 104 entirely**.
- Server applied 4 thrust impulses (steps 100-103) + 1 no-thrust (step 105 with new input) = **4 thrust applications**.
- Client predicted thrust at tick 104 (kb still showed pressed) → **5 thrust applications**.
- Difference: 1 thrust impulse. At ~480 u/s velocity, that's the ~8 unit drift per release event seen in the diagnostic.

Why the held-ack fix didn't catch this: the held-ack contract works as long as the server's held state is what the client is also predicting. But when the server's `lastApplied.tick` lags the new message's tick by N (because the client throttled N ticks), the server's max-clamp on dequeue erases those N ticks of held physics from the ack timeline — even though the client did apply them locally.

**Why we can't gap-fill server-side**: physics is sequential. The server applies one impulse per `world.step()`. Squashing N held re-applications into one server step would integrate the velocity wrong (same impulse but only one step of motion = different position). Filling the gap properly costs N extra worker steps before the new input reaches the player — at a 250 ms heartbeat that's up to a 250 ms input latency on every release event. Not acceptable for a fast-paced shooter.

**Fix**: narrow A.2 throttling to **all-idle frames only**. When any control bit is held, the client MUST send every tick. The held branch on the worker still fires for true-idle suppression (which is harmless — held-all-idle adds zero impulse, so a skipped ack tick is physically equivalent to applying it). [src/client/net/ColyseusClient.ts](../src/client/net/ColyseusClient.ts) `tickPhysics()` now gates the throttle on `allIdle && lastAllIdle && !stateChanged && !heartbeatDue`.

Bandwidth cost: instead of saving ~3–5 KB/s/client during all input states, we now save it only during truly-idle stretches (AFK players, spectators). Active players send at full 60 Hz. Estimated upstream still drops 50 %+ for typical sessions where players spend much time coasting.

**What downstream phases need to know:**
- Any new per-tick input stream (fire commands, AI intent, future weapons) must NOT be throttled if its held state has any non-zero physics effect. The "all-idle only" gate is the safe pattern.
- The held-ack-advance contract from the previous fix still stands and is still load-bearing — without it, the all-idle synthesised acks would be stale. Both fixes together form the final correct design.
- The reconciler's replay-window cap (`BUFFER_SIZE` ticks) is now a hard ceiling on first-snapshot work — never iterate uncapped from `ackedTick + 1` again.

## 2026-05-06 — Network-Discipline — Client input throttling collided with the worker's "hold last input" branch

A bandwidth-reduction PR added client-side input throttling (`INPUT_HEARTBEAT_MS = 250`): when the control state hasn't changed since the last send, the client suppresses redundant input packets and the server's per-tick input queue runs empty for stretches of 1–15 ticks. On a mobile diagnostic, this produced **massive perceived lag** — the player's ship was being yanked back ~14–70 units per snapshot at a 100 % correction rate, with `maxDriftUnits = 165`.

Cause: the worker's input-queue tick had two branches —

```ts
if (q.length > 0) { ...dequeue, apply, set appliedTicks[slot] = entry.tick }
else { const held = lastApplied.get(slot); if (held) physics.applyInput(playerId, held); /* don't advance ack */ }
```

The "don't advance ack" comment was deliberate — it dates from when the client always sent every tick, so the held branch was just a defensive fallback for one-tick network gaps. With throttling enabled, the held branch fired for ~94 % of ticks while a key was held. The worker silently re-applied the held input every tick (advancing physics) but reported a stale `ackedTick` to the client. The client's reconciler then **replayed** the same inputs the worker had just re-held — a per-tick double-application that accumulated as visible drift.

**Diagnosis path that worked:** the [`/dev/capture` diagnostic](../src/server/routes/diagRouter.ts) on the mobile client surfaced `rollingCorrRate: 1` and `significantCorrectionCount: 196 / 328` immediately. 100 % corrections + huge per-snapshot drift can only be systematic divergence, not jitter — that ruled out perf and pointed straight at a prediction-model violation.

**Fix:** the held branch must advance the ack by 1 each step, synthesising an "implicit re-send" matching what the throttled client would have emitted under the old send-every-tick contract. Per-slot ack now persists across steps in `lastAckTick: Map<slot, number>`. Pure logic extracted to [src/core/physics/inputQueue.ts](../src/core/physics/inputQueue.ts) so the contract is unit-testable; regression coverage at [src/core/physics/inputQueue.test.ts](../src/core/physics/inputQueue.test.ts).

**What downstream phases need to know:**
- The send-every-tick contract is *gone*. Anywhere new that consumes `appliedTick` (snapshots, lag-comp, persistence) must treat it as monotonically advancing per server tick, NOT as "the highest tick of an actual inbound message". The two are no longer equivalent.
- Adding a NEW client-side throttle for any other per-tick stream (fire input, intent, etc.) needs the same audit: does the server have a "hold last value when missing" path? If yes, that path must advance whatever ack the client reconciles against.
- Held-tick monotonicity is locked in by `inputQueue.test.ts` — if anyone ever reverts the held branch to "don't advance ack", the 15-held-ticks assertion fails before merge.

## 2026-05-04 — Phase 7 — Two trap-doors hiding behind one E2E failure

The Phase 7 acceptance E2E (`tests/e2e/persistence-kill.spec.ts`) failed ~6 attempts in a row with a single shape: `victim_user_id` set, `killer_user_id` NULL, so `killerStats.kills >= 1` failed. Six rounds of speculative auth-path fixes did not move it. The actual cause was two unrelated issues compounding:

**Trap 1 — silent diagnostics.** The user's prior session added `pino.info`, `process.stderr.write`, and `appendFileSync('kill-diag.log', …)` inside the `SHIP_DESTROYED` bus handler. None of them produced any output, even though `recordKill` was clearly running (rows kept landing). Root cause: `playwright.config.ts` has `reuseExistingServer: true` for both `pnpm dev:server` and `pnpm dev:client`. A `node` process from earlier in the day was still alive on port 2567, so Playwright reused it. Bus handlers register *once* in `onCreate` and the closure captures the original function reference; even when `tsx watch` reloads modules, an already-instantiated `SectorRoom` keeps its old listener. Edits land in the source file but never reach the running process. **Fix for diagnostic loops:** run with `CI=1` (Playwright treats this as `reuseExistingServer: false`), or `Stop-Process` zombie PIDs on 2567/5173 first. Prefer absolute-path `appendFileSync` + `console.error` over `pino.warn` when the goal is to inspect a hot-path event — pino's worker-thread transport's stdout doesn't always make it through Playwright's webServer stdio capture, but synchronous fs writes always land.

**Trap 2 — drones, not auth.** Once diagnostics actually fired, every `KILL_RECORDED` line showed `shooterId=drone-N` (drone-20, drone-18, drone-26). The killer's playerId *was* in `playerToUser`, auth was clean for both players. The default `sector` room seeds 30 hostile `HostileDroneBehaviour` drones in a 350u ring around origin (see `SectorRoom.onCreate`'s `droneCount = 30` branch), and they were landing the killing blow before the human killer could. Drone shooters use `shooterId='drone-N'`, which is not in `playerToUser` → `playerToUser.get('drone-N') = undefined → null` → `killer_user_id NULL` in the row. **Fix:** the test now joins the drone-free `test-sector` room (already defined in `src/server/index.ts` for exactly this case) via `?room=test-sector`. Two follow-on details: `?room=` triggers `autoJoin=true` in `App.tsx`, which skips the splash screen entirely (so the test must NOT click "Enter Sector Alpha" — there is no such button); and ships spawn at angle 0 facing +Y (forward = `(-sin(0), cos(0)) = (0, 1)`), so aligning killer (0, 0) and victim (0, 100) keeps the beam on target without needing rotation.

**What downstream phases need to know:**
- Default `sector` is *not* a deterministic room for E2E kill tests. Use `test-sector` whenever a specific human attribution matters.
- Any future kill-attribution test must distinguish player vs AI shooters. The current `recordKill(null, victimUserId, …)` path for AI kills is intentional but means "killed by environment" rows have a NULL killer.
- For diagnosing hot-path bus events under Playwright: `CI=1` first, then synchronous `appendFileSync` to an absolute path. `pino.info`/`stderr.write` are not reliable.

## 2026-05-04 — Phase 6 — Accumulator-scaling vs Rapier-`integration_parameters.dt`-scaling

When the SimulationClock's `rate` drops to 0.7×, the worker scales the **input to the accumulator** (`physics.tick(FIXED_DT * rate)`) rather than Rapier's per-step `integration_parameters.dt`. The distinction is load-bearing: scaling Rapier's dt would change collision behaviour mid-frame (swept-AABB margins, contact persistence, friction integration), so a TiDi engagement would alter physics-correctness while it was active and a small position drift would accumulate after every recovery. Scaling the accumulator keeps every step deterministic — the `world.step()` math is identical at any clock rate; the only thing that changes is *how many* steps each wall-clock tick triggers. At 0.7× the accumulator gains 11.67 ms per 16.67 ms wall-clock tick, which is below the 16.67 ms `FIXED_DT`, so some ticks step 0× and some step 1×. Net 70 % progression with no per-tick rounding drift. This is the same pattern Source/Quake use for their slow-time effects.

## 2026-05-04 — Phase 6 — Quiet-evict for the Load Shedder

The Phase 6 LoadShedder despawns far drones when the budget can't recover at the floor rate. The eviction path deliberately bypasses both the `'destroy'` Colyseus broadcast and the `ENTITY_DESTROYED` bus emit (via the `evictSwarmEntity(rec, { broadcast: false, emitDestroyed: false })` opts), so the kill-feed and explosion SFX (when Phase 4 polish lands them) don't fire on cleanup of player-invisible entities 5000+ units away. Persistence and telemetry that need to distinguish "killed in combat" from "shed for budget" subscribe to the new `ENTITY_SHED` bus variant instead of `ENTITY_DESTROYED`. Combat kills still go through the same `evictSwarmEntity` helper with `broadcast: true, emitDestroyed: true` — single teardown sequence, two call modes.

---

## 2026-05-03 — Phase 6.5 — Wire-arrival-time interpolation breaks under jitter; display-delay buffer is immune
Phase 6.5 sub-phase A.

A 4000-entity diagnostic capture showed `avgMs.total = 1.5 ms / 16.67 ms` — server CPU was idle from a budget perspective — yet the user felt visible lag. Cause: `snapshotJitterMs = 29.3 ms`. Snapshot inter-arrival times scatter ±30 ms around the nominal 50 ms (broadcast every 3 ticks at 60 Hz) due to V8 minor-GC bursts and Colyseus's `setSimulationInterval` granularity, even when the server has 90 % budget headroom. TiDi (Phase 6) doesn't help — it scales physics dt under *budget overrun*, not arrival-time variance.

The interpolator before this fix lerped between exactly two cached arrivals using `prevArrivalMs → latestArrivalMs` as the time axis. When arrivals stalled (a 30 ms wire-late packet), the sprite hit `t = 1` and froze at the latest pose; when the late packet finally arrived the sprite caught up in one jump. Visually: freeze-burst-freeze-burst at ~1 Hz.

**Fix**: 3-deep `poseRing` per `SwarmRenderState`. Renderer reads at `now − DISPLAY_DELAY_MS` (100 ms) and walks the ring for the two arrivals bracketing that target time. Continuous lerp keyed by *render time* (always advancing at 60 Hz) instead of *arrival time* (jittery). 100 ms matches the Phase 3 remote-ship buffer so swarm and ship visuals stay temporally aligned.

**What downstream phases need to know**: any future test that reads `prevX/latestArrivalMs` directly is reading bookkeeping shadows now, not the interpolation source. The decoder still maintains those fields for back-compat, but the renderer's hot path goes through `interpolateSwarmPose(entry, now, out)` which only reads `entry.poseRing` + `entry.ringHead`. If you bump `MAX_ENTITIES` past ~50 000, the `populated.sort` allocation in the interpolator will start showing up; promote to in-place sort or single-pass scan.

---

## 2026-05-03 — Phase 5e — 500-entity acceptance gate met on dev machine
Commit: Phase 5e — bulk seed + bandwidth + sleep + benchmark.

After the 5d interest grid + the 5e bulk-seed harness landed, a headless soak with 500 entities (80% asteroids, 20% drones) sustained **60.01 Hz** with `update()` averaging **0.24 ms (1.4 % of the 16.67 ms budget)** on a Windows dev box. Phase per-tick averages: sabRead 0.04 ms, swarmEncode 0.08 ms (per client), aiTick 0.11 ms — every phase is sub-millisecond, including AI iterating 100 drones. The Fly.io `shared-cpu-1x` soak proof remains a Phase 10 deliverable, but the dev-machine equivalent is green.

The interest grid carries the wire-side acceptance — without it, 500 entities × 4 clients × 60 Hz × 24 B = 2.8 MB/s per client on a broadcast-all path, well above the 60 KB/s target. With the 9-cell window each client typically sees < 100 entities at full fidelity plus ~83 decimated entities/sec from the rest, comfortably inside budget.

**Bench note**: `pnpm bench` reports NaN/0 for all benchmarks under vitest 2.1 + Node 24. Pre-existing — `physics-tick.bench.ts` from Phase 2 has the same symptom. The bench files compile, import cleanly, and the underlying code is exercised; the timing-extraction pipeline upstream needs a vitest/tinybench bump. Real perf data lives in the `tick_budget` server event for now.

## 2026-05-03 — Phase 5 — `setInterval(fn, 16.67)` only fires at 32–46 Hz on Windows
Commit: hi-res tick loop.

The Phase 1 worker physics loop and the Phase 1 SectorRoom main-thread loop both used `setInterval(fn, 1000/60)` to drive their 60 Hz tick. On Windows, Node's `setInterval` resolves to the OS multimedia-clock granularity (~15.6 ms) and fires only every other tick of that clock — measured 37.67 Hz on a localhost dev box, 46 Hz on the user's mobile-against-LAN setup. The diagnostic capture instrumentation (`tick_budget` server event) confirmed the *work* per tick was ~0.2 ms; the missing time was timer scheduling, not computation.

**Fix**: replace both `setInterval`/`setSimulationInterval` callers with a `setImmediate`-driven hi-res loop:

```ts
const TICK_MS_HR = 1000 / 60;
let nextTickAt = performance.now();
const loop = (): void => {
  if (stopped) return;
  const now = performance.now();
  if (now >= nextTickAt) {
    step();
    nextTickAt += TICK_MS_HR;
    if (now > nextTickAt + 5 * TICK_MS_HR) nextTickAt = now + TICK_MS_HR; // catch-up cap
  }
  setImmediate(loop);
};
loop();
```

Result: server tick advanced 37.67 Hz → 60.00 Hz exactly. CPU overhead is negligible (the loop runs ~1000 iterations/sec, each one a clock check, totalling well under 1 % of one core).

**Don't re-introduce `setInterval` for sub-20-ms intervals.** It will silently halve the simulation rate on every Windows dev machine. The Linux (Fly.io) setInterval granularity is much better, but coding to the lowest-common-denominator scheduler keeps dev experience consistent across platforms.

**Diagnosis approach**: when the server tick rate seems wrong, sample `serverTick` advance over wall-clock from server-side `snapshot_broadcast` events (already in `getRecentEvents`). Don't rely on perceived feel — the user reported "30–60 % corr" which sounded like a client bug, but was actually the server failing to hit 60 Hz.

## 2026-05-03 — Phase 5 — Mobile `corr` rate of 30–60% caused by accumulator-cap discarding elapsed time
Commit: Phase 5 sub-phase A (mobile reconciliation).

`ColyseusClient.tickPhysics()` originally used a fixed-timestep accumulator with a 5-frame cap: `this.accumulator += Math.min(elapsedMs, FIXED_MS * 5)`. On mobile the main thread is regularly blocked for tens of ms (touch dispatch, scroll, GPU composite hiccups). Each block discarded the over-cap elapsed time, so `inputTick` permanently fell behind real wall-clock time — and therefore behind `serverTick`, which advances strictly at 60 Hz. Over a 30-second session the desync accumulated to a steady-state offset where 30–60 % of snapshots produced reconciliation drift > `LERP_THRESHOLD` (0.05 u) and triggered a visible lerp.

**Fix**: derive `targetTick` directly from wall clock — `serverTickAtWelcome + Math.floor((now − welcomePerfNow) / FIXED_MS)` — and step the input loop until `inputTick === targetTick`, capped at `MAX_CATCH_UP_TICKS = 4` per RAF (so a long pause amortises catch-up over several frames rather than burning CPU). Identical mechanism on respawn: re-anchor `welcomePerfNow` and `serverTickAtWelcome` to `msg.serverTick`.

**Why the existing `logEvent('snapshot', …)` ring buffer was sufficient for diagnosis**: it already captures `serverTick`, `ackedTick`, `ticksAhead = inputTick − ackedTick`, and `driftUnits` per snapshot. Any future "the corrections feel weird" investigation should start by reading `window.__eqxLogs.filter(e => e.tag === 'snapshot')` rather than adding new instrumentation. Specifically, a steady `ticksAhead` that shrinks rather than holds at the expected RTT/2 ticks is the smoking gun for a clock-anchor bug like this one.

**Don't re-introduce an accumulator-cap design** — the cap is a property of the inner loop (`MAX_CATCH_UP_TICKS`), not of the elapsed-time measurement. Capping `elapsedMs` itself is the bug.

## 2026-04-18 — Phase 0 — Foundation seeded
Commit: initial scaffolding.

Phase 1 is expected to surface the first real gameplay findings (Rapier WASM async init timing, Colyseus schema types under strict TS, pixi-viewport v8 with React's mount lifecycle).

## 2026-04-18 — Phase 0 — better-sqlite3 not installed at Phase 0
Commit: initial scaffolding.

`better-sqlite3` 11.x has no prebuilt binaries for Node 24, and `node-gyp` requires Python to build from source, which this Windows dev machine lacks. Rather than introduce a Python dependency or downgrade Node, we deferred installing `better-sqlite3` until Phase 7 (when it is actually used). The Technology Stack Matrix in the root CLAUDE.md still lists it as the server zone's persistence layer — only the `package.json` dependency was removed.

**Action at Phase 7**: evaluate whether to pin to `better-sqlite3@^12` (which ships Node 24 prebuilts), downgrade the project's Node engine, or switch to another SQLite binding. Decide at that boundary, not now.

## 2026-04-19 — Phase 1 — Thrust/turn direction mismatch between Rapier and Pixi
Commit: Phase 1 physics fix.

The ship polygon draws the nose at (0, -16) in Pixi local space — pointing visual-up at sprite.rotation=0. Rapier's angle=0 means facing +X (right). The original thrust formula `(cos θ, sin θ)` applied force in the wrong direction relative to the visual ship facing.

**Correct thrust formula**: `(-sin θ, cos θ)`. Derived from the visual nose direction in Rapier world space: at θ=0, the nose is Pixi-up = Rapier +Y = (0, 1) = (-sin 0, cos 0). ✓

**Turning was also inverted**: `sprite.rotation = -ship.angle`, so Rapier CCW (positive ω) produces a decreasing sprite.rotation = CCW on screen = visual left turn. The original code had A → negative ω (CW in Rapier → CW on screen → right turn). Swapped to A → positive ω, D → negative ω.

**Rule**: whenever the renderer applies a Y-flip (`sprite.y = -rapier.y`) and a rotation-flip (`sprite.rotation = -rapier.angle`), the "visual forward" direction is `(-sin θ, cos θ)` not `(cos θ, sin θ)`. Don't change the polygon — fix the impulse formula.

## 2026-04-19 — Phase 1 — Vite WebSocket proxy for Colyseus rooms
Commit: Phase 1 WS proxy fix.

After fixing HTTP matchmaking CORS via `/matchmake` Vite proxy, the Colyseus room WebSocket still hung. Root cause: `colyseus.js` constructs the room WebSocket URL as `ws://localhost:5173/<processId>/<roomId>?sessionId=xxx` (from the base `Client` URL). Vite's built-in proxy `bypass()` function is also called for WebSocket upgrade requests (contrary to what the docs imply), so a `'/'` rule with `bypass(req) { return req.url; }` caused both HTTP and WS to be served by Vite — the WebSocket hung waiting for a 101 that never came.

**Fix**: remove all `ws:true` proxy rules; add a `configureServer` plugin that listens for `httpServer.upgrade` events and manually TCP-proxies non-HMR WebSocket connections to port 2567 using `node:net`. HMR moved to a dedicated port (`server.hmr.port: 24678`) so it never hits the same upgrade listener.

**Diagnostic that unlocked it**: adding `httpServer.on('upgrade', ...)` to the Colyseus server to log every WebSocket upgrade. Absence of that log meant the upgrade was never reaching the server.

## 2026-04-18 — Phase 1 — @colyseus/schema v3 + tsx decorator mismatch
Commit: Phase 1 runtime fix.

Three separate decorator-related crashes appeared together:

1. **`defineTypes()` + `Symbol.metadata` crash** (`EncodeOperation.ts:37`): @colyseus/schema v3's encoder reads `constructor[Symbol.metadata]` to locate field type descriptors. `defineTypes()` registers types in a parallel registry but never populates `Symbol.metadata`. Result: every `broadcastPatch` tick throws.

2. **`@type` decorator + Stage 3 transform** (`target.constructor is undefined`): switching to `@type` decorators failed because `tsx watch src/server/index.ts` had no tsconfig to read, so esbuild defaulted to Stage 3 decorator semantics. @colyseus/schema's `@type` implementation is written for the legacy `experimentalDecorators` API where the decorator receives `(target: prototype, key: string)`. Under Stage 3, it receives `(value, context)` — `target` is `undefined`.

3. **tsx `watch` flag ordering**: `tsx --tsconfig ... watch ...` treats `watch` as the script to run. Correct order is `tsx watch --tsconfig ... <script>`.

**Resolution**: `tsconfig.server.json` gets `experimentalDecorators: true, useDefineForClassFields: false`. `useDefineForClassFields: false` is required because `target: ES2022` would otherwise default it to `true`, causing field initializers to run via `Object.defineProperty` *after* decorators and overwrite their registrations. The `dev:server` script passes `--tsconfig tsconfig.server.json` after `watch` so tsx/esbuild reads the right settings.

**Downstream phases**: any server-side schema class must use `@type` decorators (not `defineTypes()`). The tsconfig settings apply to the entire server zone.

## 2026-04-19 — Phase 1 — Rapier ball collider mass far exceeds expectations
Commit: Phase 1 movement fix.

`THRUST_IMPULSE = 0.15` produced visually invisible movement. Root cause: Rapier's default density is 1.0; a ball collider with radius=12 has area=π×144≈452, giving mass≈452. `dv = impulse/mass = 0.15/452 ≈ 0.00033 units/step` — after 800 ms of thrust the ship moved <0.01 units, indistinguishable from stationary.

**Fix**: set collider density to `1/(π×r²)` so mass≈1, keeping THRUST_IMPULSE at 0.15. At mass=1, 800 ms of continuous thrust yields ~4 units of displacement — clearly perceptible.

**Rule for future phases**: when tuning physics constants, always verify with a quick unit test or console readout that mass is in a sane range before assuming impulse values are reasonable. The Rapier default density of 1 is designed for meter/kg/second units; game worlds using "pixel-ish" units need explicit density or mass overrides.

## 2026-04-19 — Phase 1 — React StrictMode async IIFE needs disposal guard
Commit: Phase 1 StrictMode fix.

React StrictMode fires the effect cleanup synchronously after the effect function returns, then re-runs the effect. Because the async IIFE inside `useEffect` yields at `await renderer.init(el)`, the cleanup (setting `disposed = true`) fires before the IIFE resumes. Without a guard, the IIFE continues after `init()` resolves: it appends a second orphan canvas, starts a second render loop, and calls `gameClient.connect()` — resulting in two rooms joined per browser tab.

**Fix**: immediately after `await renderer.init(el)`, check `if (disposed) { renderer.dispose(); return; }`. This tears down the just-initialised canvas and exits the first IIFE cleanly, leaving the second (real) mount to proceed normally.

**Rule**: any async `useEffect` that allocates resources must guard against disposal at every `await` boundary, not only at the start.

## 2026-04-19 — Phase 1 — Shared localStorage causes playerId collision between tabs
Commit: Phase 1 identity collision fix.

Two browser tabs in the same Chrome profile share `localStorage`. Both tabs read the same `eqxPlayerId` and present it to the server. `assignPlayerId` accepts any valid UUID, so both sessions got the same playerId → server found an existing ship and skipped spawning a second one → both sessions drove the same ship.

**Fix**: in `SectorRoom.onJoin`, if `playerToSession.has(playerId)` (the ID is already held by an active session), call `assignPlayerId(null)` to generate a fresh UUID. The incoming tab gets a new identity rather than colliding.

**Downstream (Phase 8)**: Limbo reconnection relies on presenting the stored playerId to resume a mid-transit session. The collision guard must NOT fire when the reconnecting client is the *same* person on the *same* device — it fires only when a truly different session presents the same ID. At Phase 8, the Limbo flow should close the old session before the new one calls `onJoin`, so `playerToSession` will no longer contain that ID when the reconnect arrives. Verify this assumption when implementing Limbo.

## 2026-04-19 — Phase 2 — tsx ESM loader does not rewrite imports inside worker_threads on Node.js v24
Commit: Phase 2 worker fix.

The Phase 2 plan calls for `execArgv: ['--import', 'tsx/esm']` to load the TypeScript physics worker. This approach fails silently on Node.js v24: tsx IS registered in the worker (it handles the `.ts` entry file), but its resolve hook does NOT rewrite `.js`-extension or extensionless imports inside the worker to `.ts`. Both `import './World.js'` and `import './World'` fail with `ERR_MODULE_NOT_FOUND` even though `World.ts` exists alongside the worker.

Root cause is an incompatibility between tsx v4.21 and the Node.js v24 module loader internals. The same pattern works on Node.js 20/22.

**Fix**: bundle `worker.ts` to a self-contained CommonJS string at room startup using esbuild (`{ bundle: true, platform: 'node', format: 'cjs', write: false, external: ['@dimforge/rapier2d-compat'] }`), then spawn it as `new Worker(code, { eval: true, workerData: { sab } })`. esbuild resolves all TypeScript imports at bundle time, so the runtime worker is plain JS with no loader dependency.

**Why Rapier is external**: Rapier ships a pre-built WASM binary. Including it in the esbuild bundle doubles the binary size and causes a second WASM init. Keeping it external means the worker loads the same package copy as the main thread.

**Rule**: never rely on tsx/ESM loader hooks inside `worker_threads.execArgv` — it is fragile across Node versions. Bundle to JS with esbuild for workers that import project code.

## 2026-04-19 — Phase 2 — SharedArrayBuffer seqlock guarantees linearisable reads without locking the main thread
Commit: Phase 2 SAB implementation.

The physics worker writes state to SAB under a seqlock (SEQLOCK_IDX word flipped odd→even around each write batch). The Colyseus main thread reads under a spin-retry loop: load seq1, read all ship fields, load seq2 — retry if seq1 is odd or seq1 ≠ seq2. This guarantees the main thread always reads a consistent snapshot without any OS-level mutex.

The worker uses `Atomics.add(u32, SEQLOCK_IDX, 1)` (not `store`) for the lock/unlock increments. `add` issues a full memory barrier on x86 and ARM, which is necessary so that the subsequent `f32[base + ...] = ...` writes are not reordered past the unlock increment. `Atomics.store` only provides a release barrier, which is asymmetric and would allow reads to observe the unlock before all slot writes complete on some architectures.

**Rule**: use `Atomics.add` for seqlock increments in SharedArrayBuffer, not `Atomics.store`.

## 2026-04-19 — Phase 3 — onStateChange can fire before welcome; local ship accidentally enters remoteHistory
Commit: Phase 3 prediction fix.

Colyseus delivers `onStateChange` and `onMessage('welcome')` independently. When the initial state patch arrives before the welcome message, `mirror.localPlayerId` is still null, so `syncMirror` treats the local ship as a remote entity and adds it to `remoteHistory`. Subsequent state patches correctly skip `remoteHistory` for the local player (welcome has now fired, localId is known), but the stale entry from the first patch is never removed.

In `updateMirror()`, the remote-ship interpolation loop iterated over **all** `remoteHistory` entries, including the stale local-player entry. The interpolation returned the spawn-position snapshot (100 ms display-delay, still pointing at t=0), which overwrote the prediction-world position set earlier in the same `updateMirror` call. Result: the local ship appeared frozen at spawn coordinates despite the prediction world advancing correctly.

**Fix**: skip `localId` in the remote-ship interpolation loop inside `updateMirror()`:
```typescript
for (const [playerId, hist] of this.remoteHistory) {
  if (playerId === localId) continue;
  ...
}
```

**Diagnostic**: two symptoms pointed here — (1) position dist=0 after 800 ms of W-key thrust, and (2) cross-client position diff of ~5.5 units (P1's frozen spawn vs P2's server-updated view of P1). The frozen position was always the spawn coordinate, not a moving stale value, which revealed the single-entry stale remoteHistory.

**Rule**: when using a `localId` guard inside `syncMirror` to separate local vs remote handling, also apply the same guard in every subsequent read of `remoteHistory` — the guard in the writer is not enough if the writer had a race-condition window at startup.

## 2026-04-19 — Phase 3 — Lerp offset `lerpInitial * 0` produces -0, breaking Object.is equality in tests
Commit: Phase 3 reconciler fix.

The final `advanceLerp` frame decrements `lerpFramesLeft` to 0 and then computes `lerpOffset.x = lerpInitial.x * (0 / LERP_FRAMES) = lerpInitial.x * 0`. When `lerpInitial.x` is negative (ship teleported left), the result is `-0`. Vitest's `expect(...).toBe(0)` uses `Object.is`, which distinguishes `+0` from `-0`, so the test fails.

**Fix**: branch on `lerpFramesLeft === 0` and assign literal `0` rather than computing `lerpInitial * ratio`:
```typescript
if (this.lerpFramesLeft === 0) {
  this.lerpOffset.x = 0;
  this.lerpOffset.y = 0;
} else {
  const ratio = this.lerpFramesLeft / LERP_FRAMES;
  ...
}
```

**Rule**: never derive a zero value through multiplication when testing with `Object.is` equality; assign literal `0` when the intent is "cleared".

## 2026-04-19 — Phase 3 — Physics worker variable-dt caused server/client step-count divergence
Commit: Phase 3 diagnostics fix.

The physics worker originally used actual elapsed wall-clock time (`dtSec = (now - lastMs) / 1000`) to drive the accumulator. `setInterval` on Node.js is not perfectly timed; the actual callback period jitters by ±1–3 ms. When `dtSec` slightly overshoots `TICK_MS`, the accumulator produces 2 steps in one callback; when it undershoots, 0 steps. Over even 3 seconds this produces step-count drift between server and client, causing persistent reconciliation corrections even with no inputs.

**Fix**: remove the wall-clock measurement entirely. Pass the nominal fixed dt (`TICK_MS / 1000`) directly to `physics.tick()`. The accumulator in `World.ts` then always produces exactly 1 step per callback, matching the client's per-`requestAnimationFrame` behaviour.

**Diagnostic signal**: `no-input drift` E2E test reported mean drift of ~0.02 u per snapshot before the fix, dropped to 0.0000 u after — provably deterministic with no inputs.

**Rule**: the physics worker must use the *nominal* tick duration, not the *measured* one. Measured time is only ever needed for the fixed-timestep accumulator at the top level; inside `setInterval` the nominal value is canonical.

## 2026-04-19 — Phase 3 — Physics worker tick counter can hit two broadcast multiples in one Colyseus interval
Commit: Phase 3 diagnostics fix.

`SectorRoom.update()` runs at 60 Hz (Colyseus `setSimulationInterval`). The physics worker also runs at 60 Hz independently. On a lightly-loaded machine these are nearly in sync, but occasionally the worker fires twice before the Colyseus callback fires once. When the worker is exactly 1 tick ahead, the SAB tick counter is read as, e.g., 20 in one Colyseus update and 30 in the next — fine. But when the worker fires twice, the counter reads 20 and then 30 before the Colyseus callback has fired again; the check `serverTick % 10 === 0` then triggers on both 20 and 30 within 16 ms, broadcasting duplicate snapshots.

Clients receiving two snapshots within 16 ms interpret the first as a very short interval, which triggered the `snapshotIntervalMs` assertion in the no-input drift test (`16 ms < 100 ms`).

**Fix**: track `lastBroadcastTick` and guard the broadcast with `serverTick !== lastBroadcastTick`. This is idempotent — the same tick can never be broadcast twice regardless of how many times `update()` reads it.

**Rule**: any "broadcast every N ticks" logic must include a deduplication guard (`lastBroadcastTick`) because the SAB/Colyseus tick loops are not perfectly synchronised.

## 2026-04-19 — Phase 3 — Browser setInterval clock drift causes persistent post-collision corrections
Commit: Phase 3 LERP_THRESHOLD fix.

After a ship collision, clients showed persistent ~0.6 u correction every snapshot (~167 ms) that slowly decayed. Pre-collision drift was always 0 u. Root cause: browser `setInterval(1000/60)` fires at ~62–67 Hz; Node.js worker `setInterval(TICK_MS)` fires at ~57–60 Hz. After 9 seconds, the client `inputTick` counter is ~54 ticks ahead of `serverTick`. The reconciler replays `currentTick - ackedTick ≈ 1` step from `serverState`, placing `predWorld` ~1 step behind `before`. Drift = 1 step × velocity ≈ v/60.

Pre-collision drift is 0 because v ≈ 0. Post-collision velocity ~35 u/s gives 35/60 ≈ 0.58 u drift per snapshot — exactly what was observed. Drift decays as linear damping (0.01) bleeds velocity back to 0.

**Immediate fix**: changed `DRIFT_THRESHOLD` (2 u) to `LERP_THRESHOLD = 0.05 u`. All corrections above the Float32 noise floor (~1e-5 u) are now visually smoothed over 5 frames (83 ms). Post-collision corrections still occur but are imperceptible.

**Proper fix (deferred)**: synchronise client `inputTick` to `serverTick` via the server's welcome message, and let the client's tick counter track server time rather than raw `setInterval` accumulation. This eliminates the systematic 1-step overshoot entirely.

**Rule**: a correction rate of 0 on idle ships does NOT prove the reconciler is correct — idle velocity means 0 drift regardless of tick offset. Always test with ships that have been thrusted or collided before concluding corrections are absent.

## 2026-04-25 — Phase 3 — ackedTick SAB race caused 80-90% correction rate while holding W
Commit: Fix 1 (SLOT_APPLIED_TICK_OFF).

**Symptom**: holding W for 1–3 seconds drove the correction rate to 80–90%, even though the ship was accelerating in a straight line with no other players present. Worse, corrections *continued* for ~100 seconds after releasing W despite zero new inputs.

**Root cause — the race**: `SectorRoom.onMessage('input')` calls `postToWorker({ type: 'INPUT', inputTick: tick, ... })` and then immediately returns to the Colyseus event loop. The physics worker receives the postMessage asynchronously — up to one 16.67 ms tick later. `SectorRoom.update()` fires on its own 60 Hz interval. If `update()` fires in the gap between the main thread posting the input command and the worker actually applying it, the snapshot it broadcasts carries `ackedTick = N` (the tick the main thread knows about) while the SAB state still predates that input's effect. The client replays from `ackedTick + 1`, sees the pre-input state, and computes `drift = v/dt` — proportional to velocity.

**Root cause — why corrections persist after release**: `LINEAR_DAMPING = 0.01` gives a time constant of 100 seconds. After 3 s of thrust at ~270 u/s, drift is `270/60 ≈ 4.5 u` per snapshot — well above `LERP_THRESHOLD = 0.05 u`. Velocity decays so slowly that this race-induced drift stays visible for ~100 seconds.

**Fix**: added `SLOT_APPLIED_TICK_OFF = 7` (word 7 in each SAB slot, SLOT_WORDS = 8). The worker writes `inputTick + 1` into this word inside the seqlock window after it applies an input (`0` = no input applied yet; `N+1` = tick N was applied). `SectorRoom.update()` reads this word per slot and uses `storedValue - 1` as `ackedTick` in the snapshot — the tick the worker *actually* applied, not the tick the main thread last received.

**Why `inputTick + 1` encoding**: 0 is the SAB default, making it unambiguous ("no input applied yet" vs "tick 0 applied"). Subtracting 1 on the read side recovers the real tick.

**Downstream**: any future per-player SAB extension should continue using `SLOT_APPLIED_TICK_OFF` and avoid reading `lastReceivedInputTick` from the main thread for snapshot purposes. The main thread's view of which tick it sent is never the same as which tick the worker executed.

## 2026-04-25 — Phase 3 — Browser setInterval fires at ~70 Hz, not 60 Hz, diverging from server
Commit: Fix 2 (rAF fixed-timestep accumulator).

**Symptom**: after Fix 1 (SLOT_APPLIED_TICK_OFF), the W-thrust correction rate dropped from 80-90% to ~59%. Still too high. Diagnostic showed `inputTick - serverTick` growing from 32 to 47 over a 3 s thrust window, meaning the client was producing ~5 more ticks per second than the server.

**Root cause**: the client input loop used `setInterval(1000/60)` — `setInterval` fires at ~67–70 Hz in Chromium when the requested period is 16.67 ms, not exactly 60 Hz. The server physics worker uses its own `setInterval` but at a calibrated nominal dt (always `TICK_MS/1000`, not measured wall-clock), so it advances at true 60 Hz. The gap widens by ~7 ticks per second: after 3 s the client is 20 extra ticks ahead; the reconciler must replay all 20 to realign.

**Fix**: replaced `setInterval` in `ColyseusClient` with a rAF-driven fixed-timestep accumulator exposed as `tickPhysics(elapsedMs)`. The caller (`App.tsx` `GameSurface`) passes `now - lastFrameTime` each animation frame. `tickPhysics` accumulates elapsed time and steps exactly once per `1000/60` ms of accumulated time, capped at 5 steps per call to prevent spiral-of-death after long frames or background tabs. After fix: correction rate dropped to ~14%.

**Why rAF instead of a tighter setInterval**: `requestAnimationFrame` is the only browser timer guaranteed to fire exactly once per display refresh (~16.67 ms at 60 Hz). `setInterval` has OS-level clamping and jitter that makes precise 60 Hz impossible without drift. The accumulator converts variable-interval rAF calls into exactly-60-Hz physics ticks.

**Rule**: never use `setInterval` for the client input/prediction loop. Always tie it to `requestAnimationFrame` via a fixed-timestep accumulator.

## 2026-04-25 — Phase 3 — Overwrite-latest input model caused ackedTick >> serverTick in physics worker
Commit: Fix 3 (FIFO input queue).

**Symptom**: after Fix 2 (rAF accumulator), the correction rate was still ~14%. `ticksAhead` stabilised at ~18-20 (expected for ~300 ms RTT), but each snapshot broadcast arrived with `ackedTick ≈ serverTick + 2`: the worker was labelling snapshots with ticks it had *received* but not yet *applied*.

**Root cause**: the worker stored one pending input per slot with overwrite semantics. Between two physics steps, 2–3 inputs arrived from the client (the network delivers batches). All 3 were stored in `pendingInputs[slot]`, overwriting each other. The *last* received input's tick number was used as `ackedTick`, even though only one physics step was taken. After the step, `pendingInputs.clear()` discarded the other 2 inputs. The client set `ticksAhead = inputTick - ackedTick`, which appeared correct (~18), but the reconciler replayed `ticksAhead` steps starting from `ackedTick + 1` — replaying 18 steps from a state that was actually 20 steps behind reality. Two steps were always missing, causing drift proportional to velocity.

**Fix**: replaced the overwrite map with a FIFO queue per slot (`inputQueues: Map<number, Array<...>>`). Each physics step dequeues exactly one input (`q.shift()`). If the queue is empty, the last applied input is held (prevents the ship from coasting when inputs arrive in bursts). The queue is capped at 20 entries to prevent unbounded growth. `ackedTick` is only advanced when an entry is *dequeued*, not when it is *received*. After fix: correction rate dropped to ~14% (see collision note below).

**Startup backlog**: when a client first connects, 13–20 inputs queue up before the worker processes the SPAWN command and begins dequeuing. This creates a persistent queue depth of ~18–20 steps, explaining why `ticksAhead ≈ 20` and apparent RTT reads ~300 ms (real RTT + queue wait). This is correct and expected behaviour.

**Rule**: physics workers must dequeue inputs one-per-step via a FIFO queue, never via overwrite. Overwrite causes `ackedTick` to advance faster than physics steps, leaving the reconciler with a too-small replay window.

## 2026-04-25 — Phase 3 — Collision corrections are expected, not a bug; calibrate test thresholds accordingly
Commit: Fix sync-health W-thrust threshold.

After Fix 2 and Fix 3, the remaining ~14% correction rate during W-thrust is entirely from asteroid collision events. The client predicts a collision ~18-20 ticks before the server resolves it (equal to `ticksAhead`). When the server snapshot arrives post-collision, the client's prediction-world position differs from the server's authoritative post-collision position by `driftUnits` — a large single correction (typically 40-75 u) followed by a rapid decay to 0. This is correct client-side prediction behaviour.

**What distinguishes collision corrections from bugs**:
- Collision corrections: 1–3 large-drift events per thrust window, clustered in time, followed by immediate return to near-zero drift
- Timer drift (Fix 2 regression): continuous small corrections every snapshot, growing proportionally to velocity
- FIFO regression (Fix 3 regression): continuous corrections, `ackedTick` jumps ahead of `serverTick`, `ticksAhead` grows without bound

**Test threshold calibration**: the `sync-health.spec.ts` W-thrust test uses a 40% correction rate threshold (not 5%). The 40% bound:
- PASSES collision corrections (~20-28%)
- FAILS timer drift regression (~59%+)
- FAILS FIFO/overwrite regression (~80%+)
The additional `expect(stats.ticksAhead).toBeLessThan(30)` guard catches queue-runaway independently of the rate check.

**Rule**: do not reduce collision corrections by lowering `DRIFT_THRESHOLD` — that would mask real physics divergences. Instead, spawn test ships in asteroid-free zones if zero-correction tests are required.

## 2026-04-26 — Phase 3 — Snapshot-rate broadcast using tick divisibility missed ~25% of broadcasts

Two independent 60 Hz `setInterval` loops — the physics worker and the Colyseus main thread — are never in phase. When `SectorRoom.update()` reads the SAB tick counter with `% 3 === 0`, the counter has often already advanced past the next multiple of 3. In a 5 s window, 77 out of ~100 expected broadcasts fired (15.4 Hz, not 20 Hz). Gaps of 163–178 ms were observed between consecutive snapshots that should have been 50 ms apart.

**Fix**: replaced divisibility check with an independent `broadcastCounter` field incremented every `update()` call. The broadcast fires whenever `++broadcastCounter >= 3`, then resets. This is decoupled from the SAB tick value entirely — guaranteed every 3 main-thread update calls, regardless of whether the worker has advanced its tick counter by 1, 2, or 3 during that window.

**Why not track `lastBroadcastTick`**: the seqlock could re-read the same tick value on consecutive `update()` calls (if the worker is slow). `lastBroadcastTick` would prevent the duplicate but still skip a broadcast when the divisibility misses. The counter approach never skips.

**Rule**: never gate a broadcast on SAB tick divisibility when the broadcast period is driven by the main thread. Use an independent counter on the broadcasting thread.

## 2026-04-26 — Phase 3 — Obstacle temporal-frame mismatch caused large collision corrections

**Symptom**: asteroid collisions produced corrections of 10–30u even though both client and server simulated the same physics. Corrections should be near-zero for a deterministic collision.

**Root cause**: after each snapshot, obstacles were teleported to `serverTick` positions in the prediction world, while the local ship remained at `inputTick` (~20 ticks ahead). Collision detection then ran with the ship 20 ticks ahead of the asteroids — meaning the ship would "see" the asteroid 20 ticks too late or too early depending on trajectory.

**Fix**: After the reconciler replay (which naturally advances obstacles to approximately `inputTick`), keep Rapier's post-replay obstacle positions rather than teleporting them backward. A soft correction fires only if client and server differ by > 8u (indicating another ship changed the asteroid's velocity on the server). This preserves the client-side collision response while handling server-divergent cases.

**Why linear extrapolation caused oscillation**: Setting obstacles to `serverPos + serverVelocity × ticksAhead` ignores velocity changes from client-side collisions. The obstacle gets put back to its pre-collision trajectory, potentially causing a re-collision on the next frame → another correction → oscillation. The threshold-based approach avoids this by keeping Rapier's post-collision state.

**Rule**: Never hard-teleport obstacles to `serverTick` position when the prediction world is running at `inputTick`. Either extrapolate to `inputTick` or keep the simulation's post-replay position. Hard teleports backward break collision prediction.

## 2026-04-26 — Phase 3 — 20 Hz snapshot rate with adaptive lerp eliminated the "2-ship lag" feeling

At 6 Hz (every 10 ticks, 167 ms), human-perceptible lag persisted because prediction errors accumulated for up to 167 ms before the server corrected them (human lag threshold ≈ 70 ms). Three improvements shipped together:

1. **20 Hz snapshots** (every 3 main-thread update calls, 50 ms): correction window shrinks 3.3×
2. **Adaptive lerp duration** (lerpFramesForDrift): sub-pixel corrections (< 0.5 u) lerp over 3 frames (50 ms); large collision corrections (> 20 u) lerp over 18 frames (300 ms). Fixed 5-frame lerp made collision corrections jerky.
3. **Angle wrap in remote interpolation**: ships rotating through the 0/2π boundary were interpolating the wrong direction (backward through π). Fixed with `wrapAngle(b - a)` before lerp.
4. **Dead reckoning for remote ships**: when `renderTime > newest history entry` (snapshot slightly late), extrapolate using last known velocity for up to 100 ms. Previously froze at last position.

**Test signals to watch**: `snapshotJitterMs < 25` (catches scheduling regression), `rollingCorrRate < 0.25` (rolling 10-snapshot window, catches sustained drift).

## 2026-04-26 — Phase 3 — Obstacle double-advancement during reconcile replay caused post-collision jitter

**Symptom**: after any ship-asteroid collision, the impacted asteroid jumped and jittered at ~50 ms intervals indefinitely. Correction magnitudes for the LOCAL ship also drifted upward across snapshots rather than returning to near-zero.

**Root cause**: the `reconcile()` replay loop calls `world.tick(1/60)` once per replay step (≈ 19 iterations at ~300 ms RTT). This advances ALL Rapier bodies, including obstacle rigid bodies. Before the fix, obstacles were left at their current `predWorld` position (≈ `inputTick`) when reconcile started, so the replay advanced them a further 19 ticks to ≈ `inputTick + 19`. This overshoot of 19 ticks compounded across every 50 ms snapshot: for a 30 u/s asteroid, ≈ 9.5u per snapshot (19 × 30/60). When the accumulated overshoot exceeded the old 8u correction threshold, a hard teleport fired — then the overshoot started again. Fast post-collision asteroids (>26 u/s) exceeded the threshold on every snapshot, causing a hard jump every 50 ms.

**Fix**: Reset obstacles to the server's `serverTick` position BEFORE calling `reconcile()`. The replay loop then naturally advances them together with the ship from `serverTick` → `inputTick`. After reconcile, compute the visual lerp offset as `preReset - postReconcile` (not `preReset - serverTick`): in normal motion these are equal so no lerp fires; only a server-side velocity change (another ship hitting the asteroid) produces a non-zero offset that needs visual smoothing.

**Why lerp offset must be computed AFTER reconcile**: recording `offset = current - state` (inputTick - serverTick = v × ticksAhead/60) BEFORE reconcile is incorrect. After reconcile, predWorld is again at ≈ inputTick, so adding that offset to the rendered position pushes it to ≈ inputTick + ticksAhead — double-advancing the render. The correct formulation is `offset = preReset - postReconcile`, matching the ship's lerp pattern (`lerpInitial = before - after`).

**Why the previous "keep Rapier's post-replay state" comment was wrong**: the comment said "do NOT hard-reset obstacles to serverTick — that teleports them 20 ticks backward, out of sync with the ship." This is backwards. Resetting to serverTick and letting the replay advance them IS how both ship and obstacles end up at inputTick together. The old code failed because it tried to keep a position that was already 19 ticks too far ahead.

**Test**: `robustness.spec.ts` test 8 (post-collision asteroid frame-delta < 5u) catches this regression. Pre-fix: 10.53u jumps. Post-fix: < 2.06u (normal physics motion).

**Rule**: always reset obstacles to `serverTick` position BEFORE `reconcile()`, not after. The reconcile replay is the mechanism that brings both ship and obstacles to `inputTick` simultaneously.

## 2026-04-26 — Phase 3 — Remote ships absent from predWorld caused P2P collision delay and drift accumulation

**Symptom**: P2P collision response was delayed by ~RTT/2 (~200 ms), ships visually overlapped, and corrections accumulated with each successive hit (rollingCorrRate → 1.0 while ships were near each other).

**Root cause**: Remote ships were never spawned in `predWorld`. The local ship's prediction world had no rigid body for them, so it stepped freely through their positions — Rapier collision detection never fired client-side. When the server snapshot arrived with the authoritative post-collision state, a large correction fired (50–100 u drift) every snapshot for as long as ships remained near each other. This is the same temporal-mismatch pattern as the obstacle jitter bug, but more fundamental: obstacles were in predWorld at the wrong time; remote ships were not in predWorld at all.

**Fix**: apply the obstacle fix pattern to remote ships:
1. `syncMirror()` spawns a predWorld body via `world.spawnShip()` the first time a remote ship is seen.
2. `handleSnapshot()` resets each remote ship to `snap.states[remoteId]` (serverTick position) BEFORE calling `reconciler.reconcile()` — the replay then advances all bodies together from serverTick → inputTick.
3. After reconcile, compute lerp offsets (`preReset − postReconcile`) for each remote ship; apply in `updateMirror()` with the same decaying-offset pattern as local ship and obstacles.
4. `updateMirror()` reads remote ship positions from predWorld (not remoteHistory) so Pixi renders them at the same temporal frame as the local ship, with Rapier physics providing smooth intermediate positions between snapshots.

**Why the 100 ms display delay (remoteHistory) was wrong**: The display delay buffered the symptom (visual latency) without fixing the cause (no collision body). With predWorld, Rapier provides 60 Hz smooth intermediate positions between 20 Hz snapshots, making the delay unnecessary. Lerp offsets replace it for correction smoothing.

**Rule**: every physics entity the local ship can collide with must have a body in `predWorld`. Remote ships are no different from obstacles in this respect. Spawn via `world.spawnShip()`, reset before `reconcile()`, render from predWorld. See `syncMirror()` + `handleSnapshot()` in `src/client/net/ColyseusClient.ts`.

## 2026-04-27 — Phase 3 — Pre-welcome state patch caused local ship to be spawned as remote, killing the reconciler

**Symptom**: after the remote-ship predWorld fix landed, the W-key movement test returned dist=0 (ship not moving) and the two-client drift test showed ~56u divergence instead of the expected ~1u. `ticksAhead` was always 0 even during sustained W-thrust — a sign the prediction world was never stepping.

**Root cause**: Colyseus delivers the initial state patch (`onStateChange`) before the welcome message (`onMessage('welcome')`) resolves on the client. At patch time, `mirror.localPlayerId` is still `null`. Inside `syncMirror()`, the guard `if (playerId !== localId)` evaluates to `true` for ALL players (including the joining player's own ship, since any UUID `!== null`). My new code — added to spawn remote ships in predWorld — therefore ran for the local player's ship, calling `predWorld.spawnShip(localId, ...)` and adding `localId` to `predRemoteShipIds`.

When the welcome message then arrived and called `tryInitPredWorld(localId)`, the method saw `predWorld.hasShip(localId) === true` and returned immediately **without creating the Reconciler**. With no reconciler:
- `tickPhysics()` skipped the `predWorld.tick()` call (guarded by `&& this.reconciler`)
- `updateMirror()` skipped the local-ship update (same guard)
- The ship appeared frozen at spawn coordinates regardless of input

The 56u divergence in the two-client test was P2's `predRemoteShipIds` tracking P1 correctly, but P2's OWN ship frozen at its spawn Y-position because P2 had no reconciler — `updateMirror()` was never writing P2's mirror from predWorld.

**Fix — two changes**:
1. Guard the remote-ship predWorld spawn in `syncMirror()` with `&& localId !== null`. This prevents any ship from being spawned as remote during the pre-welcome window.
2. In `tryInitPredWorld()`, after creating the reconciler, iterate `mirror.ships` and retrospectively spawn any remote ships that were seen before `localId` was set (they had their mirror entries populated by `syncMirror()` but no predWorld body).

**Why this is subtle**: the existing `else if (!predWorld.hasShip(playerId))` branch in `syncMirror()` was safe even without the guard, because it only fires when `localId` is set (the `if` branch consumes all ships when `localId === null`). The new predWorld spawn code was the only caller that needed the guard.

**Diagnostic signal**: the pre-welcome bug produced exactly the same surface symptom as the earlier Phase-3 lesson (2026-04-19) about `remoteHistory` — dist=0 after W-press, position stuck at spawn. The difference is the mechanism: old bug = remoteHistory overwrote predWorld output in `updateMirror`; new bug = no predWorld output at all (reconciler null).

**Rule**: when adding any code to `syncMirror()` that spawns entities in predWorld as remote, always guard with `localId !== null`. Pre-welcome state patches are delivered before the client knows its own identity; spawning the local player's ship as remote breaks `tryInitPredWorld()`.

## 2026-04-30 — Phase 4 — Rapier `castRay`: `hit.collider` is already a `Collider`, `hit.toi` doesn't exist
Commit: Phase 4 combat.

Two Rapier API mismatches caused TypeScript errors when implementing hitscan:

1. `world.castRay(...)` returns a `RayColliderHit`. Its `.collider` property is already a `Collider` object — NOT a `ColliderHandle` number. Passing `hit.collider` to `world.getCollider()` (which expects a `number`) is a type error.
   - **Fix**: call `hit.collider.parent()` directly to get the parent `RigidBody`.

2. The toi (time of impact) property is `hit.timeOfImpact`, not `hit.toi`. The `toi` alias does not exist on this type.

**Rule**: when in doubt, read the `@dimforge/rapier2d-compat` TypeScript declaration file directly — the API surface differs from the Rust docs.

## 2026-04-30 — Phase 4 — Rapier query pipeline requires `world.step()` before `castRay` sees new bodies
Commit: Phase 4 combat.

Three `hitscanRaycast` unit tests returned `null` even though target bodies were spawned. Root cause: Rapier's broadphase/narrowphase (the "query pipeline") is only updated inside `world.step()`. Bodies spawned after the last `step()` do not yet exist in the pipeline — `castRay` cannot find them. In tests, the `beforeEach` spawned ships and immediately called `hitscan` without stepping.

**Fix**: call `world.tick(1/60)` in `beforeEach` after spawning all bodies, before any `castRay` call.

**Rule**: whenever a unit test spawns Rapier bodies and then calls `castRay` or any shape query, call `world.tick(1/60)` first to register the bodies in the query pipeline.

## 2026-04-30 — Phase 4 — Server-side lag-comp must use geometric ray-sphere math, not Rapier `castRay`
Commit: Phase 4 combat.

The server main thread does not have a live Rapier world — physics runs in the `worker_threads` physics worker (Phase 2). Calling `castRay` on the main thread would require a separate Rapier world initialisation just for lag-comp, which is heavyweight and unnecessary.

**Fix**: lag-comp uses `rayHitsSphere()` from `src/core/combat/Weapons.ts` — a pure-geometry ray-sphere intersection that operates on the `Float32Array` positions stored in `SnapshotRing`. No Rapier world needed.

**Rule**: server-side hit validation must use the `SnapshotRing` positions + `rayHitsSphere()` combo, not Rapier. Rapier is physics worker-only.

## 2026-05-03 — Auth — better-sqlite3 still broken on Node 24; use node:sqlite instead
Commit: auth system.

`better-sqlite3@^12` (v12.9.0) was supposed to fix Node 24 compatibility but still has no prebuilt Windows x64 binaries for Node 24.14.0 on this machine — `prebuild-install` finds nothing, and `node-gyp` cannot run because Python is not properly accessible even though 3.11 is installed (version string returns empty). Do not attempt to compile from source.

**Resolution**: use `node:sqlite` (built-in Node.js module, available from v22.5.0 as experimental, stable in v24). API is nearly identical to better-sqlite3 — `DatabaseSync`, `prepare().run()/.get()/.all()`. No install needed. Shows `ExperimentalWarning: SQLite is an experimental feature` at runtime — acceptable until Node.js removes the warning.

**Downstream rule**: All server persistence code must import `{ DatabaseSync } from 'node:sqlite'`, not `better-sqlite3`. Remove `better-sqlite3` from the allowed-deps list in `src/server/CLAUDE.md` and replace with `node:sqlite`. The Phase 7 threading plan (move DB to its own worker) is still valid but the binding changes.

## 2026-04-18 — Phase 0 — ESLint `no-undef` disabled globally
Commit: initial scaffolding.

TypeScript already checks for undefined identifiers with full type information, including `process`, `__dirname`, `document`, etc. under the right `lib`/`types` settings. ESLint's `no-undef` was double-checking the same thing and fighting against Node-context config files (`vite.config.ts`, `vitest.config.ts`). Disabled project-wide; TS is the authority. If a genuine "undefined identifier" slips through, `tsc -b` will catch it.

## 2026-05-04 — Phase 7 — 50 ms write-ahead buffer trades latency for transaction throughput
Commit: Phase 7 SQLite persistence.

Per-op `INSERT` calls into `node:sqlite` cost a non-trivial amount of CPU (statement bind + bytecode dispatch + journal sync). Issuing 1 000 individual KILL inserts on the main thread blocks for tens of ms; even off-thread in the worker, they stack up against each other.

**Fix**: `WorkerBackedSink` accumulates CRITICAL ops for up to 50 ms in a write-ahead buffer, then ships them to the worker as one `BATCH` postMessage. The worker wraps the batch in `db.exec('BEGIN') / COMMIT'`, amortising the journal sync. Earns ~5–10× write throughput at the cost of 50 ms p95 latency on persistence — acceptable because no CRITICAL op has a read-after-write consumer (kills go into the journal, not into the next combat tick).

**Rule**: any future CRITICAL op type that *does* need read-after-write semantics must use `enqueueCriticalAwaitable`, not `enqueueCritical`. The awaitable bypasses the WAB and round-trips through `AWAITABLE_ACK` for the rowid.

## 2026-05-04 — Phase 7 — `play_id` correlation beats round-trip rowid for game_sessions
Commit: Phase 7 SQLite persistence.

Pre-Phase-7, `recordGameJoin` returned `lastInsertRowid` synchronously; `recordGameLeave` then did `UPDATE game_sessions WHERE id = ?` against that rowid. Moving writes to a worker would have forced an awaitable round-trip on every join just to learn the rowid before the player could leave.

**Fix**: `playId` is already unique per game session (assigned by `assignPlayerId()`). `recordGameJoin` now stores `play_id` and `recordGameLeave` does `UPDATE WHERE play_id = ?`. Both ops are fire-and-forget through the WAB; FIFO ordering inside one batch (or across batches) guarantees the JOIN row exists by the time LEAVE's UPDATE runs. If LEAVE arrives before JOIN (impossible given the bus event ordering, but defensive), the UPDATE matches zero rows — a silent no-op rather than a crash.

**Rule**: any future "create-then-update" persistence pair should prefer a stable client-side correlation key over a server rowid. Awaitable round-trips are reserved for ops where the caller genuinely cannot proceed without the row's identity (auth `register` returning a userId).

## 2026-05-04 — Phase 7 — `bundleWorker` reused across all worker_threads workers
Commit: Phase 7 SQLite persistence.

The physics worker (Phase 2) bundled itself via an inline `bundleWorker()` defined inside `SectorRoom.ts`. Phase 7's DB worker needed identical esbuild config (`bundle:true, platform:'node', format:'cjs', sourcemap:'inline'`) but with different `external` (Rapier vs none).

**Fix**: extract `bundleWorker({ entryPoint, external? })` into `src/server/workers/bundleWorker.ts`. Both workers call it with their own entrypoints. Rapier physics passes `external: ['@dimforge/rapier2d-compat']` so the WASM binary isn't double-loaded; DB worker passes no externals so `node:sqlite` resolves at runtime via Node's CJS loader.

**Rule**: all future `worker_threads` workers must use this helper. Never re-introduce the tsx ESM loader path (broken on Node 24 inside workers — see entry above).

## 2026-05-04 — Phase 7 — Sole-writer invariant per WAL DB
Commit: Phase 7 SQLite persistence.

Pre-Phase-7 considered keeping auth's `register`/`updateDisplayName` writes on the main thread as a second writer to `eqx.db`. WAL mode allows multiple writers, so it would have worked — but it splits schema migrations across two code paths and complicates the "where do writes go" mental model.

**Fix**: auth keeps a `readOnly: true` connection on the main thread for `SELECT`s only. Every write — including `register` (via `enqueueCriticalAwaitable` because the HTTP handler needs the userId synchronously) — flows through the worker. One writer, one schema-creation site (`dbWorker.ts` exec's `SCHEMA_SQL` on init).

**Rule**: future schema migrations (ALTER TABLE, new tables) live in `dbWorker.ts`. Main thread reads-only assumes the schema. If you find yourself opening a writable `DatabaseSync` outside the worker, stop — you are breaking the invariant.

## 2026-05-04 — Phase 7 — Worker SHUTDOWN_ACK can race process.exit; use setImmediate
Commit: Phase 7 SQLite persistence.

Initial `dbWorker` shutdown handler did `post(SHUTDOWN_ACK); process.exit(0)` inline. The `parentPort.postMessage` call queues the message on the IPC channel; `process.exit(0)` immediately tears down the worker thread before the queue flushes. The main thread waits for an ack that never arrives.

**Fix**: `setImmediate(() => process.exit(0))` defers the exit by one event-loop iteration, giving the IPC channel time to flush. Belt-and-braces: `WorkerBackedSink.handleExit` also resolves the pending shutdownAck with `drained: 0` if the worker exits without acking, so the main thread cannot hang regardless of message-queue race.

**Rule**: in any worker_threads worker, any `postMessage` that the main thread is awaiting MUST be followed by `setImmediate` (or longer) before `process.exit`. Inline exit drops the message.

## 2026-05-04 — Phase 7 — Process-level signal handlers belong in `index.ts`, not `Room.onDispose`
Commit: Phase 7 SQLite persistence.

Initial design considered draining the persistence worker from `SectorRoom.onDispose()`. Rooms are per-instance (one per active sector); the DB worker is process-global. Tying the worker's lifetime to a room would mean spawning + draining once per room create/dispose — wasteful at minimum, broken at worst (room A's dispose draining room B's in-flight writes).

**Fix**: the worker is owned by the process. `src/server/index.ts:main()` calls `initWorker()` once at boot; `process.on('SIGINT'/'SIGTERM', shutdown)` drains it once at exit. `onDispose` only handles per-room cleanup (sim loop, physics worker terminate).

**Rule**: any process-global resource (DB worker, shared singletons, top-level connections) gets its lifecycle wired in `index.ts`. Per-room state stays in the room.

## 2026-05-04 — Phase 7 — Windows + pnpm/tsx wrapper swallows Ctrl+C; use HTTP shutdown for dev
Commit: Phase 7 SQLite persistence.

`pnpm dev:server` (and even `pnpm dev:server:nowatch`, which skips `tsx watch`) on Windows + PowerShell tears down the JS process on Ctrl+C before the SIGINT handler can complete a single async step. Confirmed by writing diagnostic lines synchronously to a file: only the first `[shutdown] received` line lands; the 10 s force-exit timer never fires; the process is gone within ~50 ms. Root cause is Windows' CTRL_C_EVENT broadcasting to the entire console process group — pnpm and/or tsx exit eagerly and abandon their child.

**Fix (production)**: SIGTERM on Linux/Fly.io works correctly — the existing handler runs, drains the persistence WAB, calls `gameServer.gracefullyShutdown()`, and `process.exit(0)`s cleanly. Test-covered by `WorkerBackedSink.test.ts` (mocked) and `dbWorker.integration.test.ts` (real worker).

**Fix (Windows dev)**: added `POST /dev/shutdown` (NODE_ENV-gated) that triggers the same `onSignal('HTTP_SHUTDOWN')` handler. Hit it with `Invoke-RestMethod -Method POST http://localhost:2567/dev/shutdown`. The drain runs end-to-end and the process exits cleanly.

**Rule**: do not rely on Ctrl+C in PowerShell to exercise shutdown handlers. Use the HTTP endpoint or trust the test coverage. Never workaround the wrapper chain (e.g. detached console processes) — production doesn't have this problem and the test coverage is already exhaustive.

## 2026-05-04 — Phase 8 sub-phase A — Snapshot schema versioning is the canonical "tear down all sectors" knob
Commit: Phase 8 sub-phase A.

The `game_snapshots` row produced by `saveSnapshot(sectorKey, payload)` carries an explicit `schemaVersion` field (defined in [src/server/rooms/SectorSnapshot.ts](../src/server/rooms/SectorSnapshot.ts) as `CURRENT_SCHEMA_VERSION`). On boot, `SectorRoom.hydrateFromSnapshot` reads the most recent row, parses it via `parseSnapshot`, and:
- discards rows whose `schemaVersion !== CURRENT_SCHEMA_VERSION` (logs a warn, falls through to fresh-spawn);
- never discards a row for its age (cold sectors C6 removed the old 24 h `SNAPSHOT_STALENESS_MS`: a sector left cold keeps its player structures);
- otherwise restores swarm health (positions are deterministic from config and are NOT restored — keeps the substrate simple and dodges entity-id-stability problems on shape changes).

**Bumping `CURRENT_SCHEMA_VERSION` is the canonical "tear down all sectors and reseed" knob.** When introducing a breaking sector-shape change: bump the version. All persisted snapshots become unloadable on next boot and sectors fresh-spawn from config. To preserve data across a bump, register a migration in `migrateSnapshot()` (currently throws by default — Phase 8 strategy is tear-down-on-change). See [docs/architecture/persistence-and-migrations.md](architecture/persistence-and-migrations.md) for the full pipeline.

## 2026-05-04 — Phase 8 sub-phase A — Galaxy graph hard-coded; bump CURRENT_SCHEMA_VERSION when re-shaping sectors
Commit: Phase 8 sub-phase A.

The galaxy graph lives at [src/core/galaxy/galaxy.ts](../src/core/galaxy/galaxy.ts) — a pure module exporting `GALAXY_SECTORS`, currently 7 sectors in a hexagonal sunflower. Both server and client consume it. The unit test enforces edge symmetry, no dangling neighbours, and that every outer is at axial-hex distance 1 from `sol-prime` — typos catch at `pnpm test`. To add or rewire sectors:
1. Edit `GALAXY_SECTORS` (axial coords, symmetric edges, asteroid config key, drone count).
2. If the change alters persisted swarm shape, bump `CURRENT_SCHEMA_VERSION` so old snapshots discard cleanly.
3. Run `pnpm test src/core/galaxy/galaxy.test.ts` to check structural invariants.
4. `pnpm dev:server` should log `galaxy room created sectorKey=...` × N for the new count.

Walkthrough: [docs/architecture/galaxy-graph.md](architecture/galaxy-graph.md). Future plans (SQLite-backed runtime-mutable graph, admin tooling, per-edge arrival points) are captured there.

## 2026-05-04 — Phase 8 sub-phase B — Vulnerable spool-up + two-TTL Limbo
Commit: Phase 8 sub-phase B.

The transit flow keeps the player's ship **in the source sector** during the 3-s spool. The orchestrator subscribes a one-shot `SHIP_DESTROYED` listener filtered by playerId; if it fires, transit aborts cleanly and the normal death path runs. This is intentional: it gives chasers a window to interrupt a fleeing target without inventing new gameplay. After the spool, `commitTransit` reads SAB pose (NOT Colyseus schema — schema is broadcast at 20 Hz, SAB is the 60 Hz ground truth), writes Limbo with the destination `sectorKey`, reserves a seat on the destination galaxy room, and sends `transit_state IN_TRANSIT` + `transit_ready` to the client. The client `consumeSeatReservation`s, the destination's `onJoin` consumes the Limbo entry, and the pilot reappears at the same `(x, y, vx, vy, angle, angvel, health, cooldown)`.

**Two-TTL Limbo**: the same `LimboStore` holds entries with `LIMBO_DISCONNECT_TTL_MS = 5 min` (browser tab close, network drop) AND `LIMBO_TRANSIT_TTL_MS = 30 s` (in-flight cross-sector hop). Schema row is identical; only `expires_at` differs. The destination's `onJoin` can `take` either; the `payload.sectorKey === this.sectorKey` guard ensures we only consume entries destined for THIS room. The `playerToTransitInFlight` set on `SectorRoom` prevents the source-room's `onLeave` (fired on `consumeSeatReservation`) from clobbering the destination-keyed entry with a source-keyed 5-min entry.

**Why pure Limbo, not Colyseus `allowReconnection`**: one path serves both same-sector reconnect and cross-sector transit. Trade-off: a same-sector tab-close-reopen does a fresh `joinOrCreate` instead of Colyseus's seat-locked reseat (slightly less ergonomic), but the simplification dominates and the design is forward-compatible with a future Redis-backed multi-VM Limbo without further refactoring.

## 2026-05-04 — Phase 8 sub-phase B — bindRoomHandlers refactor for ColyseusClient
Commit: Phase 8 sub-phase B.

`ColyseusClient.connect()` historically registered all `room.onMessage` handlers inline against `this.room`. Sub-phase B's transit flow needs to swap `this.room` mid-session (after `consumeSeatReservation`), so the handlers were extracted into a closure-local `bindRoomHandlers(room: Room): void`. The closure captures `storedPlayerId` / `callbacks` / `bwStats`; the body is otherwise unchanged. The initial join calls `bindRoomHandlers(this.room)`; the post-transit `transit_ready` handler calls it again on the destination room.

**Don't naively flag the room.onLeave callback as a disconnect during transit.** Mid-`consumeSeatReservation` the source room's WS is replaced and `onLeave` fires; if we set `connectionStatus = 'disconnected'` there, the HUD flickers a disconnect state for ~50 ms before the destination welcome rebinds. The handler now early-returns when `transitState === 'IN_TRANSIT' || 'SPOOLING'`, deferring connectionStatus updates to the destination's normal flow.

## 2026-05-04 — Phase 8 sub-phase A — Galaxy sectors tick when empty by design
Commit: Phase 8 sub-phase A.

`SectorRoom.update()` historically had `if (this.playerToSlot.size === 0 && this.swarmRegistry.size() === 0) return;` — a dual-zero short-circuit that saved CPU on rooms with no players AND no swarm. Phase 8 keeps this for engineering rooms but removes it for galaxy rooms (`sectorKey !== null`): the simulation step always runs so drones patrol, asteroids drift, and sleep transitions fire even when no player is connected. The world should feel like time has passed. Per-client broadcast work is gated separately on `clients.length > 0`, so empty galaxy rooms still skip the encode/broadcast cost. Phase 5e bench (500 entities at 0.24 ms/tick) gives plenty of headroom for 7 idle galaxy rooms.

## 2026-05-23 — Ship-Kinds — `applyTorqueImpulse` divides by moment of inertia, not mass

Ship-kinds rolled out with an "eased turn" implementation that wrote `body.applyTorqueImpulse(dω · body.mass())` per tick, capped at `turnAccel · dt`. With `turnAccel = 10` rad/s² this should produce ~0.167 rad/s of angvel change per tick. In practice the ship rotated ~4°/s — about 70× too slow.

Cause: Rapier's `applyTorqueImpulse(impulse)` integrates as `Δω = impulse / I` where `I` is the **moment of inertia**, not the translational mass. For a uniform disc collider of radius `r` and mass `m=1`, `I = 0.5 · m · r² = 72` for the Fighter's `r=12`. Multiplying by `mass()` (=1 by construction of our density formula) was a no-op when the intent was to multiply by `I` to cancel Rapier's `1/I` divide.

**Two fixes considered:**
1. Use `body.massProperties().principalAngularInertia` to get the real `I`. Correct, but adds an API call per tick and ties the controller to Rapier's mass-properties path.
2. Drop the easing entirely. Use `setAngvel(±maxAngvel)` while held and `setAngvel(0)` on release.

We took option 2. Top-down arcade cars don't actually need yaw easing — when you turn the wheel they respond. The "feel" comes from `linearDamping` + `lateralGrip`, not from yaw inertia. Bonus: per-tap rotation is now exactly `maxAngvel × duration`, which is what aim needs. See [docs/architecture/ship-physics-handling.md](architecture/ship-physics-handling.md) for the model.

**`angularDamping` is now 0** for player ship kinds — `applyInput` writes the angvel every tick, so Rapier's exponential decay never gets to act on it. Earlier tunings had `angularDamping = 8.0`, which was load-bearing for the eased-turn model but is dead code in the snap-turn model.

**What downstream phases need to know:**
- Any future ship-kind that needs eased turn must explicitly compute `I` and use option 1, OR introduce its own state machine for the angvel ramp. Mass-scaled torque-impulse is a trap.
- If we ever add per-kind `angularDamping > 0`, document why — the snap-turn model treats it as decoration.

## 2026-05-23 — Ship-Kinds — Swarm wire format v2 bumps record stride; old clients must hard-fail

Phase 6 added a `u8 shipKind` byte to each swarm-packet record so drones can render with the correct silhouette. The record went from 28 → 29 bytes; `SWARM_WIRE_VERSION` bumped 1 → 2.

A v1 client decoding a v2 packet would mis-stride every record after the first by 1 byte — entityIds would shift, poses would corrupt, asteroids would render as drones. The decoder hard-fails on `version !== SWARM_WIRE_VERSION` (drops the packet entirely) rather than guessing v1 layout from a v2 byte stream. **Never** add a fallback that tries to decode v2 with v1 strides.

The catalogue order in `SHIP_KINDS_LIST` is now part of the wire format: drone kinds encode as the index into that list. Reordering or removing a kind invalidates every in-flight v2 packet. Append-only is safe; deletions require another version bump. Test [tests/unit/shipKinds.test.ts](../tests/unit/shipKinds.test.ts) `catalogue order is fighter -> scout -> heavy (wire-format-stable)` pins the current order.

**Operationally**: a build with v2 server + v1 client tab silently shows nothing in the swarm channel. There's no in-band "please refresh" signaling — that would be a follow-up. For now, the decoder logging an `ignored swarm packet, version mismatch` warn is enough.


## 2026-05-09 — AI lockstep — Two correction paths fighting is worse than one wrong path

Chapter 2 of the network-feel work (chapter 1 was commit `31af74c`, the move of `AiController` to `src/core` so the client could run drone AI lockstep with the server). Chapter 2 closed the residual jitter the user reported as "two locations fighting over which is right and both winning."

The fix shipped in three structural commits (`1707261` Phase A wire-format v3 with angvel, `0642f75` Phase B per-drone snap diagnostic, `b59b523` Phase C drone reconcile anchor) plus one **load-bearing follow-up** (`d1e7ecf`) — and the follow-up is the lesson worth recording.

The initial Phase C added a snapshot-driven drone anchor: `SnapshotMessage.drones[]` slice ships in-interest drones at `snap.serverTick`, and `Reconciler.reconcile` re-anchors them before replay. That part worked structurally. **What broke it** was leaving the pre-existing binary-packet `setShipState` call in `syncSwarmIntoPredWorld` unchanged. Now there were two paths resetting drone state on the client at different cadences and to different targets:

  - snapshot path (20 Hz): seeds at `snap.serverTick`, replay advances by `currentTick − ackedTick` ticks → predWorld at `currentTick` (forward-extrapolated)
  - binary packet path (60 Hz): unconditionally `setShipState` to server pose at packet emit (≈ `serverTick`, behind `currentTick` by ~`leadTicks` worth of motion)

Every binary packet pulled predWorld backward by the same amount the snapshot path had just pulled it forward. The two paths cancelled. The mobile capture `2026-05-09T17-25-27-695Z-82ncsd` showed snap distance **TRIPLED** vs the pre-Phase-C baseline (3.5 → 15 u median, 18 → 39 u p99). The spring-offset render layer fired on every snap to smooth the residual, and at mobile RAF (~22 Hz) couldn't decay between them — the user saw rendered drone position alternating between two states every frame.

The fix (commit `d1e7ecf`): track which drones the snapshot anchored (`_droneSnapshotAnchored: Set<number>`, rebuilt each snapshot from `snap.drones[]`). In `syncSwarmIntoPredWorld`, for those drones, **skip both `setShipState` and the spring-offset capture**. Snapshot becomes the single source of truth; the binary packet still updates `mirror.swarm` (asteroid lerp source) but doesn't touch predWorld for in-interest drones. Out-of-interest drones fall through to the legacy path. Mobile capture `2026-05-09T17-52-07-928Z-qcub4y` after the fix: swarmSnapP99 9.92 u, swarmAngleP99 0.057 rad (~3.3°), swarmAngvelP99 0.013 rad/s. User reaction: "Holy fucking shit. Almost flawless. This is a huge milestone."

**The general rule**: one correction path per state surface. When you're adding a NEW correction path (snapshot anchor, schema sync, etc.) for state that already has an EXISTING correction path (binary packet, RPC, etc.), you must REMOVE or GATE the existing path. Don't run both.

**The diagnostic signature for this class of bug is distinctive**: per-event metrics get *worse* after a fix that "should help structurally," not better. If you see that pattern, look for two reset paths.

The TDD harness `tests/e2e/feel-test-lockstep.spec.ts` is the regression lock — its `swarmSnapP50 < 15` assertion will fail the moment a dual-correction-path bug reappears. Architecture walkthrough: [docs/architecture/ai-lockstep.md](architecture/ai-lockstep.md).

---

## 2026-05-13 — Phase 6b — Every collidable entity MUST be in predWorld (SECOND TIME this trap was hit)

Commit: `2c4aa5c` (Phase 6b lingering hulls). The user reported: "I cannot collide with them, or shoot them, I just fly through" — about lingering player hulls displayed in their sector.

**This is the same class of bug** Phase 4 hit with wrecks (commit `ca9c6df` "spawn wreck bodies in client predWorld for collision"). Two phases, same trap, same fix pattern. Time to capture the rule so it doesn't happen a third time.

### The contract

**Every entity the local ship can physically collide with — OR shoot via the local hitscan ray-test — must have a rigid body in the client's `predWorld` (the prediction physics world).** The render mirror (`mirror.ships`, `mirror.wrecks`, `mirror.lingeringShips`) is what the **renderer** reads. The render mirror is **NOT** what the prediction physics reads. The physics world is its own thing. Both must be populated for an entity to be both visible AND interactive.

If a new entity type only lives in the render mirror, then:

- The local ship passes straight through it (no `predWorld` body during `world.step()`).
- The local hitscan ray-test (which runs against `predWorld` bodies) finds nothing.
- Local projectile ghosts can't preview hits against it.

### The fix pattern (every time, same recipe)

1. Allocate a body-id namespace with a prefix that can't collide with playerId / wreck / etc. Phase 4 used `wreck-${id}`. Phase 6b used `linger-${id}`. Future: pick a unique prefix.
2. In the snapshot-pose handler for that entity type, lazily spawn the body the first time you see a pose: `predWorld.spawnShip(bodyId, x, y, kind)`. NB: **requires `kind` to be known** — defer spawn until kind arrives via the schema diff, or you build a default-fighter body with the wrong collision radius.
3. Every snapshot tick after spawn, `predWorld.setShipState(bodyId, { x, y, angle, vx, vy, angvel })` so the body tracks the authoritative pose.
4. On entity removal (cleared from `mirror.X`), `predWorld.despawnShip(bodyId)` to free the rigid body.
5. Track the spawned bodies in a `predXxxIds: Set<string>` so cleanup on room teardown / sector change can despawn them all.

### Server-side counterpart — projectile-sweep + hitscan iteration

When a new entity type can take damage, the server also needs to teach its hit-test loops to iterate it. Phase 6b had to add `lingeringSlots` iteration to both `advanceProjectiles` (the projectile sphere-sweep) and `handleFire` (the hitscan ray-test). The wreck flow has the same pattern via `wreckToSlot` iteration. **Adding a new collidable entity = three integration points server-side**: schema map, projectile sweep, hitscan ray.

Plus `applyDamage` must know how to route the targetId — Phase 6b added a direct `state.ships.get(targetId)` check before the playerId-based `getActiveShip` lookup, so a shipInstanceId-based targetId (used for lingering hulls) routes correctly.

### Why this is a recurring trap

When you add a new collidable entity type, you naturally think about (a) the server-side schema, (b) the wire format, (c) the render mirror. The predWorld registration is a **fourth thing** that's easy to forget because it's spatially in a different subsystem from the mirror. The renderer and predWorld both subscribe to per-frame updates, but the predWorld is the one that drives collision and local hit-testing.

### Look-here-first checklist for "I fly through this thing"

1. Is there a `mirror.X` for this entity? Good. Now is there a corresponding `predXIds: Set<string>` of spawned predWorld bodies?
2. Does the snapshot-pose handler call `predWorld.spawnShip(bodyId, ...)` lazily on first pose (with `kind` known)?
3. Does it call `predWorld.setShipState(bodyId, ...)` on every snapshot to keep the body in sync?
4. Does the cleanup branch call `predWorld.despawnShip(bodyId)` when the entity is removed?
5. Server-side: do `advanceProjectiles` and `handleFire` iterate the new entity's slot map?
6. Server-side: does `applyDamage` know how to route the new targetId form?

If any answer is no, the local player will fly through and the server may miss hits.

`src/client/CLAUDE.md` carries the rule in shorter form under the "Renderer Rules" section ("Every collidable entity must be in predWorld"). This was reworded from "Remote ships must be in predWorld" after this lesson — the old phrasing only covered the original case and didn't dissuade Phase 4 + Phase 6b from re-hitting it.

**Follow-up (Phase A3, 2026-05-13)**: the renderer-side half of this trap (lingering hull invisible because `if (!ship.kind) continue` skipped forever) is now covered by automated tests. The per-entity sprite-update decisions live in a pure module `src/client/render/spriteUpdateDecisions.ts` with unit-test + fast-check coverage of every branch. Adding a new entity type that surfaces in `RenderMirror` requires adding a corresponding `decideXxxSpriteAction` function with branch tests — the type-system contract makes the decision module the only path. The server-side half (snapshot routing) is harder to test in isolation; see the Phase A1 blocker note below.

---

## 2026-05-13 — Phase A1 — SectorRoom integration test harness (shipped after 5 layers of resolution)

Set up an end-to-end SectorRoom integration test that the Phase 6b "lingering hull invisible" bug class would have failed. The original goal — using `@colyseus/testing@0.16.3` — was abandoned partway through; the harness now bypasses `@colyseus/testing` entirely and drives the production stack directly via `new Server()` + raw `colyseus.js` client. Files:

- `tests/integration/sectorRoom/harness.ts` — boot-a-real-server factory
- `tests/integration/sectorRoom/lingering.test.ts` — Phase 6b regression locks (5 tests)
- `tests/integration/sectorRoom/sqliteStub.ts` — no-op `DatabaseSync`
- `vitest.integration.config.ts` — separate config (see #5 below)

**Blockers encountered, in order resolved:**

1. **Transitive `@colyseus/tools@0.17.19` mismatch**. A previous install of `@colyseus/testing@0.17` left tools 0.17 in the lock file. `@colyseus/testing@0.16.3`'s entry point imports tools, which imports `defineServer` from `@colyseus/core@0.17` — but we have 0.16.24. **Fix**: `pnpm add -D @colyseus/tools@^0.16.0`.

2. **`node:sqlite` import via the transitive chain**. `Database.ts` → `PersistenceWorker.ts` → `SectorRoom.ts`. Vite's resolver strips the `node:` prefix and fails to load `sqlite` as a bare module. **Fix**: `resolve.alias` `node:sqlite` to a no-op `sqliteStub.ts`. Integration tests stub the persistence layer at the `setPersistence` / `setLimboStore` / `setPlayerShipStore` seams anyway, so SQLite is never touched.

3. **Legacy `experimentalDecorators` not applied by esbuild**. Vitest's default esbuild transform emits TC39 stage-3 decorators with `Symbol.metadata`, incompatible with `@colyseus/schema@3.x`'s annotations. **Fix**: `esbuild.tsconfigRaw` in vitest.config with `experimentalDecorators: true, useDefineForClassFields: false`.

4. **tinypool worker-IPC serialization crash**. After all the above, `@colyseus/testing`'s `boot()` succeeded but vitest's reporter crashed with `TypeError: ERR_INVALID_ARG_TYPE` in `deserialize` — Colyseus's `registerGracefulShutdown` installs `process.on('uncaughtException')` which poisons tinypool's IPC during teardown. Tried `forks` and `threads` both — same failure mode. **Fix**: bypass `@colyseus/testing` entirely. Drive raw `new Server({ transport: new WebSocketTransport({...}) })` + `gameServer.listen(randomPort)` + `new Client('ws://localhost:port')` from `colyseus.js`. Nothing crosses the worker IPC boundary because server + client both live in the same node process as the test. Then pin `pool: 'threads'` with `singleThread: true, isolate: false` to keep Colyseus's global handlers out of the IPC path entirely.

5. **`pool: 'threads'` breaks `process.chdir()`-using tests**. Worker threads don't support `process.chdir()`. `src/server/routes/diagRouter.test.ts` does `process.chdir(tempDir)` in `beforeAll` to redirect a capture-dir module-load constant. Tried `poolMatchGlobs` to apply the threads pool only to integration tests, but the resulting cross-pool serialization triggers a separate `ERR_INVALID_ARG_TYPE` rejection in tinypool's child-process IPC even when the failing test is in the threads-only glob. **Fix**: split into two configs (`vitest.config.ts` and `vitest.integration.config.ts`) invoked by separate scripts. The main suite runs in default forks; the integration suite runs in single-thread threads. No cross-pool mixing.

**Additional discoveries (production-code semantics that bit the test):**

- **`assignPlayerId` rejects non-UUID join options**. `src/server/identity/PlayerIdentity.ts` validates the requested playerId against a UUID regex and returns a fresh `randomUUID()` on mismatch. Test playerIds like `'player-A'` are silently replaced. **Fix**: integration tests pre-generate `randomUUID()` values and assert against the same UUID end-to-end.

- **Sectors are "idle from birth"** — `IdleTracker.lastEventTick` defaults to `-Infinity`, so the first call to `isSectorIdle` returns true under any positive threshold. Snapshot broadcasts are gated on `!sectorIdle`, so a freshly-spawned stationary ship NEVER receives a snapshot until something moves. **Fix in tests**: send an `input` message with `thrust: true` to apply an impulse — the worker's pose update propagates back to `shipPoseCache`, the idle check sees motion, `noteSectorEvent` fires, `sectorIdle` flips false, broadcasts resume. The harness exposes `sendThrust(room)` as the canonical wake-up.

- **Galaxy rooms (`sectorKey` set) are `autoDispose: false`** so they persist across disconnect/reconnect. Tests use `beforeEach` (not `beforeAll`) to isolate per-test state — without isolation, lingering hulls from prior tests pollute later assertions.

**Harness API** (see `tests/integration/sectorRoom/harness.ts` for the canonical interface):
```ts
const harness = await bootSectorTestServer({ sectorKey: 'sol-prime', droneCount: 0, testMode: true });
const client = await harness.connectAs(uuid, { shipKind: 'fighter' });
harness.sendThrust(client);                       // unidle the sector
const snap = await harness.waitForSnapshot(client, 3000);
const state = harness.getServerRoom()!.state;     // direct schema access
await harness.disconnectClient(client);
await harness.cleanup();
```

**Result**: 5/5 integration tests pass in ~2.5s wall-clock; the regression that took 4 smoke-test cycles to surface in Phase 6b would have failed test 5 ("after fresh-spawn, original ship lingers + new ship is active") in CI.

**For future entity types** (drones-as-targets / Phase 6c, slot-cap eviction / Phase 6d): add a `describe` block in `lingering.test.ts` per scenario. Avoid the temptation to create a generic "sector harness" with too-many parameters — copy-paste a tight `beforeEach + connectAs + assert + disconnect` block instead. Integration tests trade isolation for speed; per-test boot is acceptable.

---

## 2026-05-13 — Drawer perf paradigm + MUI sx-hoist rules

Commits: `9c04bbf`, `f7386a9`, `2aa7d4f`, `55ff74f`, `f81e129`

Drawer first-open dropped from **13.7 s → 1.22 s** across five fixes shipped during the 2026-05-13 marathon. Target was sub-500 ms; we haven't hit it (the 1.22 s floor is dominated by React reconciler + emotion `sx`-prop work on the first cold mount of GalaxyTab + ShipRosterPanel, plus main-thread contention from the Pixi tick). The work surfaces a UI perf paradigm worth recording.

### 1. Measurement-first ordering — pick the largest slice first

The CPU profile (`diag/drawer-lag-trace/cdp-perf.json`) showed `_recomputeSwarmSnapStats` was 2.3 s self-time, dominating every other cost in the lag window. Throttling that to 1 Hz (commit `9c04bbf`) was a one-line change that delivered the largest single-step win (13.7 → 3.07 s). The emotion/sx-prop slice was second-largest. The Modal cold-mount was third-largest. *In that order.* Don't optimise without measurement.

### 2. The MUI sx + emotion paradigm — hoist, memoise, memo()

Every inline `sx={{...}}` allocates a fresh object on every render. MUI's emotion engine then has to hash it (murmur2), deep-merge it, and run `styleFunctionSx2` against the theme — per allocation. A single drawer-open showed ~6 s of emotion + sx work across all the chip/button/box renders in profile.

Rules (commit `55ff74f`, see [src/client/layout/Drawer/AdvancedDrawer.tsx](../src/client/layout/Drawer/AdvancedDrawer.tsx) lines 40–105 for the canonical example):

- **Hoist static `sx` to module-level consts.** Name them by purpose: `HEADER_SX`, `CARD_SX`, `RAIL_BTN_ACTIVE_SX`. Stable identity across renders → emotion cache hit, no per-render restyling.
- **Use `useMemo` for sx that depends on props/state.** Same caching benefit; just gated by deps.
- **`useCallback` for handlers** that get passed to memoised children. Stable prop identity is what keeps `React.memo` alive.
- **`React.memo` on per-item components** in lists (e.g. tab buttons in a rail). Without it, parent re-renders cascade. With it, the children render only when their own props change.
- **`useMemo` for derived JSX elements** (e.g. `active.node` in AdvancedDrawer). If the parent re-renders and the JSX element is rebuilt, React's reconciler treats it as a new element and unmounts/remounts the subtree — wiping the perf wins.

The pattern compounds: a single button in a 4-item rail unrolls to ~20 emotion hashes per render in the naive form. With the paradigm applied, those hashes happen once at module load.

### 3. `keepMounted` policy flip — the historic objection is now narrow

Pre-2026-05-13 the Drawer was `keepMounted: false` because the historic concern was: tab content (`ConnectionDiagnostics`, `DevOverlay`, `LogPanel`) subscribes to snapshot-rate state and would re-render at ~17 Hz if mounted-but-invisible, starving the Pixi RAF loop.

The 2026-05-13 measurement showed Modal **cold-mount** was the dominant first-open cost (commit `2aa7d4f`): pre-mounting drops CLICK→VISIBLE from ~13.7 s to ~1.22 s. We flipped `keepMounted: true` and narrowed the historic objection to its actual surface: snapshot-rate subscribers in hidden tabs MUST gate on `drawerTab === '<id>' && isDrawerOpen`. The cost is paid once at page-load; the hidden-tab cost is zero by gate.

`SlideProps.mountOnEnter: false` is also set (commit `f81e129`) so MUI's Slide doesn't defer child mount on first open. With `keepMounted` on the Modal AND `mountOnEnter: false` on the Slide, the children render at page-load.

### 4. Pixi viewport `eventMode` + `features.globalMove` — known fix per pixijs/pixijs#6515

Commit `f7386a9`: in `PixiRenderer.ts`, set `viewport.eventMode = 'none'` and `features.globalMove = false`. The viewport tree is gameplay-only — no per-sprite hit-test needed on every native pointer event. globalMove dispatches the move event to every interactive child each native frame; switching it off skips the traversal. Pixi v8 ships globalMove on by default for completeness, but for our gameplay subtree it's pure overhead.

### 5. Abandoned approaches — do not retry

The following were explored on 2026-05-13 and ruled out:

- **MutationObserver-wrapped visibility waits.** Obscured the actual signal; Playwright's `expect(locator).toBeVisible()` is the contract. If it can't find the element, the element isn't there — wrap doesn't fix that.
- **Custom `page.evaluate`-based clicks for UX steps.** Dodges the perf wall but breaks the user-experience contract the test is meant to verify. Setup steps (auth, drawer-open) MAY use Zustand setters; UX steps (the actual flow under test) MUST be real clicks.
- **Generous timeouts to "make the test pass".** Timeouts are signals, not solutions. A 30 s wait for a 16.67 ms target frame means something is fundamentally wrong; bumping to 60 s doesn't fix it.
- **`keepMounted: false` + `mountOnEnter: true`.** This WAS the slow path. Don't re-evaluate it — the win is measured and reproducible.

### 6. What's still unsolved (carry forward)

- **<500 ms drawer click→visible target.** Floor is 1.22 s. Open hypotheses (handoff doc priority order): Pixi tick starves Playwright's CDP; MUI internal `<Transition appear>` defers mount; pre-mount GalaxyTab outside the Drawer entirely.
- **`tests/e2e/drawer-galaxy-overview-spawn.spec.ts` still failing.** Times out at `[data-testid="galaxy-tab-show-map"]` not visible within 30 s. Next evidence-led step: verify `drawer-panel-galaxy` is in DOM at page-load BEFORE the drawer click (proves whether keepMounted is doing what we think).
- **`tabVisible` gate audit needed.** `DebugTab.tsx`, `ConnectionDiagnostics.tsx`, `DevOverlay.tsx`, `LogPanel.tsx` — each should be gated. Patch any unconditional snapshot-rate subscription before further perf measurement.

See `docs/HANDOFF-drawer-perf-2026-05-13.md` for the as-of-end-of-session record, including measurement table and hypothesis ordering.

## 2026-05-15 — Warp — world-anchor warp centre must flip game→Pixi Y (and a debugging-discipline lesson)

Smoke-test report: "the warp effect doesn't appear correctly over the ship's location"; after a first wrong fix: "Fail. I spawned in and it was off screen to the bottom right... I just saw a pulse appear from that direction."

**Real root cause.** A `{kind:'world'}` warp anchor carries GAME-space coords — `App.tsx` reads them straight from `mirror.ships`, which is game-space and **Y-up** (the same source the HUD grid readout uses). The renderer's `world` container is Pixi-space, **Y-down**: every entity is drawn `sprite.y = -ship.y` and the camera follows the already-flipped sprite. The warp projection passed `+worldY` straight into `world.toGlobal`, so the ripple rendered at the **vertical mirror** of the ship — offset `2·shipY·scale`. X is never flipped, so only Y was wrong; at a non-zero spawn Y the pulse flew off the bottom of the screen ("bottom right" = Y-mirror + spawn-X/pre-reconcile offset). The sandbox looked perfect because it only ever used screen-space / `null` anchors, which never touch the world projection and so never the flip.

Fix: `resolveWarpFilterCenter` (pure, exported from `PixiRenderer.ts` beside `shouldDetachWarpVisual`) negates Y for the `world` branch — `projectWorld(worldX, -worldY)` — exactly the `-ship.y` flip every sprite already gets. `screen` / `null` anchors pass through untouched. Locked by `PixiRenderer.warpCenter.test.ts` (3 world-anchor cases fail pre-fix, screen/null guards stay green).

**Superseded theory — do NOT re-apply.** An intermediate fix multiplied the centre by `renderer.resolution`, theorising that `ShockwaveFilter`/`ZoomBlurFilter` `uCenter / uInputSize.xy` needs physical px on HiDPI. That shader read is real, but the conclusion was wrong: the renderer's screen frame already matches the filter's `uInputSize` frame, so **no resolution rescale is needed**. The decisive evidence was on-device, not reasoning: the user had explicitly confirmed the sandbox screen-centre warp was pixel-correct on their actual DPR-3 phone *before* any DPR change. A `× resolution` would have broken that. The `resolution` param was removed entirely.

**Debugging-discipline lesson (the expensive part).** Two fixes shipped on shader/Pixi-internals reasoning before the third (correct) one. What broke the loop was re-reading the *user's own words* as ground truth: "sandbox was basically perfect on my phone" + "off-screen bottom-right on spawn" together point unambiguously at a Y-only, world-anchor-only error — i.e. the game→Pixi flip — and rule out a symmetric DPR scale. Rule: **when a renderer bug reproduces only on-device, prefer a fix derived from concrete on-device observations over one derived from engine-internals theory.** Engine-internals reasoning is a hypothesis generator, not evidence; an on-device "it looked perfect here" is evidence. Also: a HiDPI-only symptom does NOT automatically mean "missing `× resolution`" — frame conventions (Y-up vs Y-down, game vs Pixi) produce identical "only wrong on the phone" smoke reports because origin offsets only become visible once you move away from spawn.

Carry-forward rule: **any game-space coordinate handed to the renderer's `world`/scene graph must flip Y (`-y`)** — sprites, beams, mount offsets, halo arrows, and now the warp centre all obey `pixiY = -gameY`. Screen-space and world-unit-distance maths (e.g. the flash range check, in world units relative to `camera.center`) are frame-agnostic and need no flip.

## 2026-05-15 — Warp — an effect anchored to a moving entity must TRACK it, not capture a point once

Follow-up smoke-test after the Y-flip fix: "did the effect at the point when I started charging instead of where I actually was". Diagnostic `2026-05-15T22-08-40-272Z-s3b9l8` proved it numerically: `warp_mode_change` (spool start) at client ts 16895 with the ship at ≈(2974,1779); by curtain (ts 20492, ~3.6 s later) the ship had flown to ≈(3460,2013) — **~539 u away**. The warp centre was captured ONCE in `App.tsx` (`mirror.ships.get(localId)` → a frozen `{kind:'world'}` point) at spool-start, so the spool→climax→burst played where charging began while the player flew off.

Root cause class: **a visual effect whose anchor is a moving entity must re-resolve that entity's live position every frame for the effect's whole lifetime — never snapshot the position at trigger time.** A one-shot capture is only correct for a genuinely point-anchored effect (e.g. a remote ship that has already despawned: mark where it left from).

The user also flagged the first cut (`{kind:'localShip'}`) as a symptom fix: *"isn't this a symptom fix — what if a remote or bot ship is warping?"* — correct. The principled shape is an **entity-id anchor** (`{kind:'entity', entityId}`) the renderer re-resolves via `sprites.get(entityId)` every frame. Id-agnostic: local, remote and bot ships resolve through one path, no special-case. `localShip` was deleted, not kept as an alias. `{kind:'world'}` now means *only* "a fixed point with no live entity to track" (remote warp-OUT, ship already gone — `pendingWarpEvents`).

Why this matters beyond warp: any future effect that "sticks to" a ship (shields, charge-up auras, tractor beams, death throes) has the same trap. Anchor by entity id + resolve live; don't pass a captured `{x,y}`. Locked by `PixiRenderer.warpCenter.test.ts` (the entity cases assert per-frame re-resolution and id-agnosticism; reverting to a frozen value re-fails them).

Open follow-up (NOT yet fixed): the user also reported "a bit of lag". The capture shows 4 `raf_gap`s (116–183 ms) all clustered at the transit room-swap boundary (ts 20321–20869, 25961) — transient handoff cost, not steady-state — plus a ~29 ms mean frame during the spool window (16895–20492). That window is exactly when the full warp filter chain (stacked `ShockwaveFilter` ×N + `ZoomBlurFilter` + `BloomFilter`, all fullscreen) is active on a DPR≈2.6 mobile GPU; the every-micro-cell grid labels added the same day (`computeGridLabels`, O(n²) `Text` over the padded window) compound it. Not yet attributed/fixed — candidate mitigations: lower filter `quality`/count on mobile, shorten the spool, or pool the grid-label `Text` instead of create/destroy on pan. Do NOT ship a blind fix; get a capture that isolates filter-on vs labels-on. **[RESOLVED 2026-05-16 — see next entry: it was none of these; the lag was arrival prediction drift.]**

## 2026-05-16 — Warp — the warp-out "lag" was arrival prediction drift; `resetPredictionState`'s "fresh-connect seed" was a lie for the spatial body

The 2026-05-15 "bit of lag" follow-up above generated **three** plausible theories — filter fill, grid-label `Text` churn, room-swap mechanics. **All three were wrong.** They were killed, in order, by *data, not argument*: same-device sandbox A/B refuted filters (user: "lag free on mobile" — on-device evidence falsifies a whole theory class); F1 per-frame sub-cost markers showed <2.5 ms CPU through the stall (refuted grid/CPU); cross-clock correlation via `clientEpochMs` put the stall ~6.5 s *after* the room-swap completed (refuted room-swap). The honest move at that point was **not a fourth guess** — it was to instrument the black box (F-transit-instrument: gated discrete `transit_mark` lifecycle markers + a bounded `transit_frame` burst across engage→leave→seat-consume→first-state→`resetPredictionState`→first-snapshot-reconcile→curtain-down→post-reveal). One on-device capture (`2026-05-16T11-59-43-103Z-tl56wa`) then named the step in one read: `first_snapshot` `driftUnits` **210 / 380 / 87**.

**Root cause.** `resetPredictionState()` (called once, from the `transit_ready` handler) carries a doc comment promising the destination's first snapshot "is treated like a fresh-connect seed". That was true for the RTT/timing state it visibly re-creates (welford, lookahead, drop-detector, anchor — the 2026-05-09 pollution fix) and **silently false for the spatial body**: it never despawned the local `predWorld` ship body and never dropped the `Reconciler`. The `transit_ready` mirror-cleanup loop *preserves* the local ship, so at the destination `tryInitPredWorld` early-returned on `predWorld.hasShip(localId)` and the body arrived still at the **source-sector pose**. The destination's first `handleSnapshot` reconciled that stale body against the arrival pose (configurable-arrival / SAB-clamped, hundreds of units away) ⇒ the reconciler saw the entire source→destination delta as "drift" and lerped it out over ~1.3 s post-curtain. That lerp *is* the "lag" — choppy 33–144 ms frames with `raf_gap`s to 344 ms while the correction plays. Intermittency = how far the arrival point landed from the pre-transit pose (configurable-arrival makes it vary — hence 210 one warp, 87 another).

Fix: `resetPredictionState()` now also despawns the local predWorld body and nulls the `Reconciler`, so the destination's first state-diff / snapshot reseeds via the existing `tryInitPredWorld` path **at the authoritative arrival pose** (which rebuilds the Reconciler). `tickPhysics` + `handleSnapshot` already guard `!this.reconciler` (the pre-first-welcome state), so this re-enters a well-tested state rather than inventing one. One ownership site; no second correction path. Test-first per Invariant #13: `ColyseusClient.transitArrivalDrift.test.ts` drives the real seed→reset→reseed→first-snapshot sequence on a real `ColyseusGameClient` + real `PhysicsWorld` and asserts first-arrival `reconciler.lastDrift < 5` — RED at 384 u pre-fix, GREEN ~0 post-fix, re-fails on revert.

**Carry-forward lessons.**
1. **A `reset()`/`clear()` that claims a clean slate must be audited against EVERY piece of state on its surface, not just the fields it enumerates.** The comment said "fresh-connect seed"; the code reset 9 timing fields and silently inherited the spatial body + reconciler. A doc comment is an intention, not a guarantee — diff it against reality. The 2026-05-09 fix to *this same method* (for the *timing* pollution) created false confidence it was already complete.
2. **When successive evidence-backed hypotheses all falsify, stop theorising and instrument the black box.** Three wrong theories cost real cycles; the resolution came the moment a CLIENT-ts marker existed at the actual failure point. "No log events near the stall" was itself the finding — an instrumentation gap, not an absence of cause. (Reinforces the 2026-05-15 "on-device evidence over engine-internals theory" lesson and the user's "more logging, more tests, more instrumentation, that's how we fix this.")
3. **Prediction-seed bugs masquerade as render/perf bugs.** A large one-shot reconcile correction is visually indistinguishable from a frame-rate hitch on a phone. Before blaming the GPU/filters/labels for post-transit jank, check `first_snapshot` drift.

## 2026-05-16 — Warp (Phase G) — the WarpScreen never re-showed on consecutive transits: the SAME "comment promises a re-seed the code only does on another path" class — and Bug A was a *consequence* of Bug B

Two user smoke-test reports were filed as separate warp bugs: (A) "double arrival flash" on an inter-sector transit, (B) the WarpScreen status text shows on the first warp but never on the 2nd+. They turned out to be **one root cause + a coupling**.

**Root cause (Bug B), third instance of the 2026-05-09 / 7829d04 class.** `store.ts setPhase`'s comment claimed it "re-arms the WarpScreen — every entry into 'game' (initial join, ship-swap arrival, **transit arrival**)". It only re-armed on a *phase change* (`prev.phase !== 'game'`). A pure inter-sector transit keeps `phase==='game'` the whole time (only the Colyseus room hot-swaps), so `setPhase` returned a bare `{ phase }` and **never re-armed** — `useGameReady()` stayed stuck-true, `WarpScreen.visible` stayed `0`, and the load-bearing 5 s minimum-display floor (`joinMinimumElapsed`, armed by a `useEffect(…, [])` that only runs on GameSurface *mount* — which a pure transit doesn't trigger) never re-ran. This is *exactly* the 7829d04 defect class (a comment promising a re-seed the code only performs on a different path) — the **third** time the transit lifecycle has shipped this same shape (2026-05-09 welford pollution → 7829d04 spatial body → this). The transit path is a serial offender; treat every "reset on X" comment there as guilty until diffed against the pure-transit path.

**The coupling — Bug A was downstream of Bug B.** `loading = !gameReady || transitState IN_TRANSIT/ARRIVED`. The SPOOLING→IN_TRANSIT `setWarpMode(false)` spool-climax burst was *designed* to be hidden behind a simultaneous curtain rise (an author comment said so). But because Bug B left `gameReady` stuck-true, `!gameReady` was false, so `loading` only went true via the explicit `transitState==='IN_TRANSIT'` term — a beat *after* the burst fired. Player saw burst#1 (spool-exit) **and** flash#2 (curtain-drop `triggerWarpIn`) ≈ 200-500 ms apart = "double flash". Fixing Bug B (re-arm → `gameReady` false at `transit_ready` → `!gameReady` raises the curtain *at* `transit_ready`, before the IN_TRANSIT burst) masks burst#1 → single arrival flash. **Bug A required no dedicated code change.** Lesson: when two smoke-reported visual bugs live in the same lifecycle, map the shared state machine *before* fixing either — the fix for one is often the other, and "fixing" them independently would have stacked a redundant patch.

**The fix + a plan-vs-implementation refinement worth recording.** One consolidated `rearmJoinReadiness()` store action (clears `firstSnapshotApplied` + `joinMinimumElapsed`, bumps a monotone `joinGeneration`), invoked from the `transit_ready` handler as a sibling line to `resetPredictionState()` — the UI-readiness analogue of the one spatial-seed ownership site. The 5 s timer effect is re-keyed `useEffect(…, [joinGeneration])` so it re-runs per committed transit (the literal `setTimeout(…,5000)` is unchanged — the floor is not weakened, it now re-runs instead of never). The approved plan's B-2b step proposed also resetting `rendererFirstFrameRendered` and gating its re-latch on `mirror.ships.has(localId)`. **Implementation falsified that step:** the `transit_ready` mirror-cleanup loop *preserves* the local ship entry (only remote ships are dropped), so that gate would re-latch instantly; and more fundamentally, resetting `rendererFirstFrameRendered` on a transit is *semantically false* — the renderer is continuously painting across a transit (it is never recreated; GPU-init lag is an initial-join-only concern, handled by `setPhase` which remounts GameSurface). Correct minimal design: `rearmJoinReadiness` resets **2** flags, `setPhase` resets **3** — they legitimately differ, so DRY shares only the overlap (`commonReadinessRearm`), not the divergent flag. This *removed* an entire risky App.tsx `firstFramePixiLogged` surgery the plan had flagged as its highest-nuance step (R6). **Carry-forward: a plan derived from reading is a hypothesis; when an implementation discovery (here: "mirror cleanup preserves the local entry") contradicts a plan step, simplify toward the *semantically truthful* state — do not force symmetry for its own sake.**

Test-first per Invariant #13, at the level the bug lives (store + component + wiring): `store.rearmJoinReadiness.test.ts`, `WarpScreen.transit.test.tsx` (drives two consecutive simulated transits — the literal user complaint — + a 4-vs-5 gate-drift lock: WarpScreen now calls `useGameReady()` directly, a prior local 4-gate copy had silently dropped `firstSnapshotApplied`), `ColyseusClient.transitRearmReadiness.test.ts` (the reset *group* — reverting 7829d04 OR the new sibling line re-fails it). All RED pre-fix, GREEN post-fix.

## 2026-05-16 (later) — Warp (Phase G3) — the "Bug A is masked, no code change needed" conclusion was itself theory; on-device falsified it → Option A

The entry above states Bug A "required no dedicated code change" — fixing Bug B's curtain timing would mask the spool-exit burst → single flash. That was an over-confident *theoretical* conclusion (and the user had earlier picked the matching "keep the climax, mask it" option via AskUserQuestion — also without device evidence). **First on-device smoke test falsified it.** Post-G1 the curtain is *always* up before the IN_TRANSIT `setWarpMode(false)` burst, so that climax is now *always* occluded — never a visible climax — AND the ~200 ms curtain-rise tween vs the fast room-swap let it BLEED through: the user saw "a flash while the cover is on", then a 1–3 s opaque hold (the 5 s floor), then the curtain drop + the real `triggerWarpIn` flash. A reordered double-flash with a blackout between — arguably worse than the original.

Fix (G3, Option A): the burst now fires from exactly ONE site — the arrival reveal (`triggerWarpIn`). `setWarpMode(false)` fades the filter chain out only. Both `fireBurst()` call-sites defer to a pure `warpEventFiresBurst(event)` policy (extracted beside `shouldDetachWarpVisual`, the established "make a PixiRenderer warp decision unit-lockable without a Pixi app" pattern), regression-locked by `PixiRenderer.warpBurst.test.ts` (RED pre-fix: helper absent; GREEN post).

**Carry-forward lessons.**
1. **An effect you "mask" instead of remove is debt that the device collects.** Option B kept a burst whose only post-condition was "fires invisibly under a curtain" — i.e. pure cost, zero benefit, plus a leak surface (the imperfect-opacity bleed). When a fix's premise is "the user won't see X because Y hides it", that's a theory about rendering/timing — verify on-device or prefer deleting X. (Reinforces 2026-05-15 "on-device evidence beats engine-internals theory" and the user's standing "automated repro first, on-device falsifies whole theory classes".)
2. **A design decision taken via a question is still a hypothesis until the device confirms it.** Option B was an explicit user choice — but made from a verbal description, not the running build. Treat pre-implementation design picks the same as code-read hypotheses: not done until on-device. Re-surfacing the choice with the on-device evidence (B falsified → A) was correct, not churn.
3. **"No code change needed" is a claim that needs a test too.** The G1/G2 locks asserted call *ordering*; none asserted "exactly one burst per transit", which is why the wrong-but-passing state shipped — the classic Invariant-#13 "locked the wrong assertion / level" trap. The new policy lock closes it.

---

## 2026-05-16 - Shield/Hull (Phases 1-9) - five lessons

Commits: the `feat(shield)` Phase 1-9 series (plan
`.claude/plans/i-want-you-to-clever-wombat.md`).

1. **A 6 s real-time AI-sim E2E is a host-load sensor, not just a code
   sensor.** `feel-test-lockstep.spec.ts` swung `swarmSnapP50` <15 -> 47.8
   on IDENTICAL code across runs in a long heavily-loaded session. The
   move that broke the hypothesis loop: stash the WIP, run the canary on
   the committed PRE-feature HEAD in the SAME environment. Baseline failed
   it WORSE (`swarmAngvelP99` 1.54 vs the feature's 0.62) -> the failure
   was GC/scheduling noise, not the feature. Before chasing a timing-E2E
   "regression": measure the baseline in the same env. Read these specs on
   a quiet host/CI. Position-`p50` is the load-bearing lockstep signal;
   the angvel/angle `p99` TAIL legitimately rises during the bounded ~RTT
   shield-break transient (authoritative discrete collider state + client
   prediction is corrected by the existing collision_resolved/snapshot
   channels - "measure it", not "must stay under the pre-feature bound").

2. **Rapier mass is ADDITIVE and `recomputeMassPropertiesFromColliders`
   is a misnomer.** Total = sum(collider density contributions) +
   additional-mass-props. For a dynamically-transparent collider swap:
   ALL colliders density 0 + `setAdditionalMassProperties` once. The
   pre-implementation caution "never call recompute (zero-density => zero
   mass)" was INVERTED by `@dimforge/rapier2d-compat` rigid_body.d.ts
   377/395: recompute folds in the stored additional props and is
   REQUIRED (Rapier otherwise defers the total to the next step, so a
   pre-step applyImpulse sees inverse-mass 0). The d.ts is authoritative
   over a name-based hypothesis.

3. **A compound (N-collider) body multiplies contact-force events.** One
   ram of a shield-down hull = up to N sub-events sharing {aId,bId}. Sum
   per unordered pair per tick BEFORE floor/damage/broadcast or damage
   N-multiplies (orientation-dependent) AND a hard ram can fall under the
   force floor split across triangles. Aggregate-then-decide.

4. **`src/core` location does not imply symmetric (client+server) use.**
   `ShieldHull.ts` lives in core for testability but is
   SERVER-AUTHORITY-ONLY (unlike the shared AI brain): the client
   predicting the shield 0-cross would flap the collider every RTT. Code
   a banner + CLAUDE.md note when an in-core module is intentionally
   asymmetric, or a future contributor "shares it like the AI".

5. **One ownership site per predicted state surface (chapter-2 again).**
   The drone collider swap: a snapshot-anchored-channel variant was
   prototyped to "align with the pose anchor" and REVERTED - it created a
   spawn-gap (body spawned by the binary path, gated out of both
   channels) that regressed position p50. The correct design is the
   single idempotent binary-driven site; the snapshot only keeps the
   mirror field consistent. Don't add a second correction path even to
   "fix" alignment - make the one path correct.

## 2026-05-16 — Living World — "make the bots hunt" was a lockstep trap; the fix was to add NO behaviour

The natural implementation of "25 bots proactively chase players" is a new `HostileDroneBehaviour` mode (a `proactive` branch that seeks the nearest player without being shot). That is **wrong**, and the reason is the single most load-bearing fact about this codebase's drones: **the client constructs and ticks its own `AiController` + `HostileDroneBehaviour` for every in-interest drone** (`ColyseusClient.ts`; `src/client/CLAUDE.md` "Drone prediction is reconciled") — exactly so its prediction matches the server between snapshots. A server-only behaviour change is therefore the chapter-2 dual-path divergence by construction: the client predicts "patrol", the server does "pursue", and `feel-test-lockstep.spec.ts` (`swarmSnapP50<15`) fails. The user's instinct ("I've not had issues with the bots, is that right?") was the tell — bots have *never* diverged precisely because server and client build the *identical* behaviour; the moment a feature makes them differ, the guarantee breaks.

The fix carried no new AI at all. A hunter is just *a drone hostile to a player it wasn't shot by* — the existing `COMBAT` branch already pursues + fires. The director drives the **existing** `markHostile` channel and the server broadcasts one discrete `bot_aggro` the client feeds into its own `_aiController.markHostile` — the precise server→client twin of the long-proven `damage`→`markHostile` mirror, which already fires symmetrically. Zero behaviour code, zero `SWARM_WIRE_VERSION` bump, zero new lockstep surface. **Carry-forward: before adding any AI behaviour the server runs, ask "does the client predict this entity's AI?" If yes, you may only change it through a channel that already fires symmetrically on both sides (events both sides receive), never by editing the shared brain on one side.** Locked in `src/core/CLAUDE.md` (AI-lockstep corollary) so the rejected design isn't re-derived.

## 2026-05-16 — Process — a perf-gated E2E is environmentally non-deterministic in a git-worktree; get the base-commit control before attributing

`feel-test-lockstep.spec.ts` failed in the `worktree-living-world` worktree (`swarmSnapP50` 15.3, then 31.2 on an identical-code rerun — a 2× swing). A deterministic code regression cannot vary 2× run-to-run; only environmental nondeterminism can (GC timing, OS scheduling, the wall-clock-anchored client input loop racing a jittery server under worktree disk + a machine warm from a just-finished 97 s unit suite). The decisive move was **not** more reruns or a code audit but a control: `git stash` the change, `git checkout` the pristine base commit (zero feature code) in the same worktree, run the same spec → it failed **worse** (43.2) with `tick_hitches` ~2× budget on *every* run. That conclusively isolates the cause as the environment, not the feature — and the feature's code path was additionally provably dead in that scenario (engineering room, director not wired). An *outcome-gated* E2E (`living-world.spec.ts`, polling `/dev/population`) passed clean in the *same* worktree in 24 s. **Carry-forward: (1) a perf-metric assertion that sits on the noise floor (the test's own comment said "stable signal ~15", hard threshold AT 15) is not a regression signal in a non-authoritative env — run the base-commit control before spending cycles attributing it; (2) design feature E2Es outcome-gated, never perf/tick-gated, so a slow env just takes longer instead of flaking; (3) authoritative perf-E2E green-bar is the main checkout, per the worktree-verify rule.**

## 2026-05-16 — Process — "it's just data" is exactly when a value-locking test elsewhere bites: run the FULL unit suite every step

Step 7 lowered every galaxy sector's `droneCount` (8–20 → `AMBIENT_DRONE_FLOOR = 2`). It was judged a trivial data-only tuning change, so only the *targeted* `galaxy.test.ts` (structural invariants — no `droneCount` assertion) + typecheck + lint were run, not the full unit suite. Green; committed. Step 8's full-suite run then went red: `GalaxyRegistry.test.ts` asserts `resolveSectorConfig('sol-prime').droneCount === 8` — a value lock in a *different* file the targeted grep never looked at. The fix was correct (re-lock the test to `AMBIENT_DRONE_FLOOR`, the intended new contract) but the miss was a process failure: a `grep galaxy.test.ts` is not "did I check the tests", and a data change is *precisely* the kind that trips an `expect(x).toBe(<oldLiteral>)` somewhere unrelated. **Carry-forward: the inner loop is `typecheck && lint && test` (the FULL suite) on every committed step — there is no "data-only" exemption; the cost of the full suite (~45 s here) is far below the cost of a red commit + a cross-step bisect. Caught one step late only because Step 8 *did* run the full suite.**

---

## 2026-05-16 — Living World — a flickering signal into a cliff function = whipsaw churn

Commit: `fix/living-world-warp-churn`

The user smoke-tested the merged build on a phone and reported periodic "bumps" that "get worse the more ships … fine until more warp in … pretty consistent." Two diagnostic captures told **two different stories**, and the second one mattered:

- Capture 1 (`o0rhky`): genuinely bad mobile link (`rttMs 1289`, `ticksAhead 126`, `maxDriftUnits 547`), no combat. A real prediction-overshoot — but capture-specific.
- Capture 2 (`q272do`): **clean** network (`rtt 0`, drift 0, `swarmSnapP50 1.28`), combat active. `population.ndjson` showed the *same 16 bot IDs* cycling out of and back into the player's sector on a rigid ~1.5 s cadence, with a `disconnected {code:4000}` + rejoin mid-capture. The server `tick_budget` corroborated: a 4.06 ms spike (~6× the ~0.7 ms baseline) sitting 0.23 s from a transit batch — under the 16.67 ms budget, but a periodic burst.

**The on-device observation falsified the network theory class.** Re-asserting "it's the mobile link" because capture 1 said so would have been wrong; the user's "worse with more ships, on warp-in, consistent" is a *load/periodicity* signal, and capture 2 confirmed it. (Reinforces the standing "on-device evidence beats engine-internals theory" rule — and "a second capture can tell a different story; don't anchor on the first.")

**Root cause:** `computeDesiredDistribution` is a *cliff*: players-present ⇒ funnel all bots to the player's sector; `totalPlayers===0` ⇒ even spread across all 7. The function is pure and correct **per call** — the bug is the *director* feeding it a signal that flickers. A mobile client's disconnect→reconnect drops `SectorRoom.playerCount()` to 0 for several seconds (`onLeave` → lingering hull, `isActive=false`, and `playerCount()` filters on `isActive`). So every control tick during the flap flips the desired map, `planMigrations` streams `maxMigrationsPerTick` bots *out* of the player sector, and reconnect re-funnels them — each leg a periodic warp burst = the "bumps", worse with more bots, perfectly periodic at the control interval.

**Fix:** debounce the *input*, not the math. The director records per-sector last-seen-player wall-clock and feeds `computeDesiredDistribution` a *sticky* occupancy (occupied if a player is there now **or** was within `playerStickyMs`, default 30 s). The pure function is untouched (its tests are unchanged); only the signal into it is held — the exact anti-flap philosophy the system already had as `arrivalCooldownMs`/`shedRecoveryMs`, just on the missing (occupancy) axis. Hostility still keys off the **live** count so hunters stand down the instant a player truly leaves; only placement is damped. Scope was deliberately kept to the root cause — a "failed-hop backoff" was considered and *not* added (no diagnostic evidence of destination-full failures; that would be a symptom patch for a different trigger).

**Carry-forwards:**
- When a policy function has a discrete cliff (`x>0` vs `x===0`) and is driven every tick by a network-derived signal, the signal *will* flicker in production (mobile flaps, reconnects, lingering-hull windows). Debounce/hysteresis belongs on the **signal feeding the policy**, not bolted into the (correct, testable) pure function.
- Invariant #13 done right at the seam: the bug lives in the director's *stateful tick loop reacting to a transient `playerCount`*, crossing the real `onLeave→playerCount→director` boundary — so the regression lock is an **integration** test (`bootLivingWorldTestServer`, "does NOT evacuate the pack when the player connection briefly flaps"), not a pure-math unit test. It failed first (`expected 2 to be +0` — 2 bots evacuated during a 300 ms blip), then passed after the ~6-line hysteresis; reverting the fix re-fails it.
- Diagnostic correlation technique that nailed it: align `population.ndjson` transit timestamps against `perf.ndjson` `tick_budget` (same wall-clock) and against `lifecycle.ndjson` (`disconnected`/`player_join`). Client buckets use a perf-relative epoch — don't cross-correlate them naïvely (the `Δ=1e6 s` rows were a unit-mismatch artifact, ignored).

---

## 2026-05-16 — Prediction — the O(ticksAhead × N) reconciler cost *is* the chapter-2 lockstep mechanism

Branch: `fix/reconciler-replay-scaling` (WIP, NOT merged — see `docs/architecture/reconciler-replay-scaling.md`)

Follow-on from the warp-churn fix: post-fix diag `a3f5na` (clean network, rtt 0) still showed 116–266 ms client frame stalls on a player **sector change** with only ~25 drones, while the architecture targets ~500/sector (server proven at 33+25 in 1.19 ms/tick). The user's framing was decisive and correct: a client scaling defect, *not* "too many objects", and must NOT be throttled.

**Measurement killed two hypotheses and found the real one.** A `performance.now()` harness over the actual core cost-centers (vitest `bench` is repo-wide broken under vitest 2.1.9 — 0 samples even for the committed `physics-tick.bench.ts`; use a `test()` with `performance.now()` instead, it's a better gate anyway):
- Warp-in spawn burst (spawn + `new HostileDroneBehaviour` + `setHullExposed` ×N): **~2.6 ms at N=500** — cheap, scales fine. Shield/hull `setHullExposed` identical with/without. *Both exonerated by measurement* — the synchronous-spawn theory was wrong.
- `Reconciler.reconcile` replay: **O(ticksAhead × N)** — 12.8 ms (healthy ticksAhead=8) / **47.9 ms (ticksAhead=48, the captured stall-window value)** at N=500. That is the 266 ms stall.

**The non-obvious, load-bearing lesson:** that O(ticksAhead × N) is not an accidental inefficiency — it **is** the chapter-2 Phase C lockstep mechanism. `Reconciler`'s uncapped replay loop re-steps the world and the `perReplayTick` callback re-ticks every drone's `HostileDroneBehaviour` once per replayed tick, *by design*, so drones are forward-extrapolated to `currentTick` in lockstep with the server (documented `src/client/CLAUDE.md` "Drone prediction is reconciled", `docs/architecture/ai-lockstep.md` Phase C). Removing it ("scope replay to the player" — freeze drones during replay + drop the re-sim; implemented on the branch, proven **63 → 17 ms, 4×**, all deterministic gates green) trades documented drone-lockstep fidelity for scale. **There is no free lunch: tick-accurate N-drone lockstep is inherently O(ticksAhead × N) per snapshot — you cannot have both that and an O(1)-in-N reconcile.** Scaling to 500 requires changing the lockstep *model* (relevance-cull + dead-reckon the majority / a cheaper forward model / a tuned binary+spring correction channel), not just scoping the loop.

**Process:** the `feel-test-lockstep` canary failed under my change (`swarmSnapP50` 24.4 vs threshold 15) — but the mandatory baseline-in-same-env check (`git stash` → run committed HEAD same env) showed HEAD failing *worse* (25.2), i.e. the loaded marathon-session box is noise-pegging p50 and the reading is environmental, NOT proof of regression. Per the standing rule: don't iterate on a loaded-host timing-E2E; rely on the env-robust deterministic gates and defer the authoritative canary to a quiet host / CI. Because this change deliberately removes a *documented load-bearing* lockstep path, the quiet-host canary is a hard gate before it can merge — it stays on a branch, off main.

## 2026-05-17 — Prediction — Option A: a relevance predicate over the FULL tick is still O(ticksAhead × N); you need a subset tick

Resolves the entry above. The §6 fork was decided (user chose **A — relevance-culled re-sim**): re-sim only the drones the player can perceive (NEAR = hostile / within `HITSCAN_RANGE×2` / recently large-corrected), **dead-reckon** the FAR majority (NOT freeze — see the next entry, that distinction is the load-bearing one). Pure split in `src/core/prediction/droneRelevance.ts`; full story in `docs/architecture/reconciler-replay-scaling.md` §9.

**The non-obvious engineering lesson — measurement caught the *first* design being a false fix:** the plan said "injectable relevance filter on `AiController.tick`". I built exactly that — an optional `shouldTick?: (id)=>boolean` predicate; `tick` still loops the whole registry and `continue`s on filtered-out entities. It culls the **expensive** work (`behaviour.tick` + body integration) but the loop itself — `for (const [id] of this.entities) if (!shouldTick(id)) continue` — is **still O(N) per replayed tick**, so the replay stays **O(ticksAhead × N)**. The integration lock exposed it immediately: culled **17.2 ms** at N=500 with **1.93× N-sensitivity** (N=250→500 nearly doubled the time — the tell-tale "still linear in N"). The honest fix is a *subset* entry point — `AiController.tickOnly(ids, …)` that iterates the NEAR set (O(k)), sharing a private `runEntity` with the unchanged all-ticks `tick` (one per-entity code path, zero divergence risk). With `tickOnly` (no-freeze model): culled **~12.5 ms vs all-brain ~42 ms = 3.4×**, only **1.2×** the zero-brain dead-reckon floor (~10.4 ms) — the k=20 NEAR brain re-sim costs almost nothing over pure dead-reckon, with full lockstep where visible. **Lesson: "filter the loop" ≠ "don't run the loop". If the goal is O(k), the hot path must *iterate k*, not iterate N-and-skip. A predicate gate on the existing full iteration is a measurement trap — it looks like culling, the expensive counters drop, but the complexity class is unchanged. Always lock the scaling claim with an N-sensitivity assertion (N vs N/2 at fixed k), not just an absolute/ratio at one N — the ratio at N=500 alone would have passed the false fix.** This is also why the scaling lock asserts ratios (≥2.5× vs all-brain; culled ≤2.0× the zero-brain floor, both same-env/host-robust) and prints — but does not gate on — the N-sensitivity line: the residual N term is the always-O(N) body integration (present on `main` too — `main` integrates every drone every replayed tick), not the brain re-sim.

Culling is **client-prediction-only**: the server's `AiController.tick` still ticks every drone authoritatively (`tickOnly` is a client-replay path). Never cull the server tick "to match" — that changes authority, the exact server-only-divergence the Input Symmetry Rule forbids. And the relevance predicate reads the server-authoritative *anchor* pose (not free predWorld) so NEAR/FAR membership itself can't diverge per-side.

## 2026-05-17 — Prediction — a *frozen* held-anchor drone ≠ a *dead-reckoned* one; the quiet-host canary caught it when EVERY deterministic gate was green

The single highest-value finding of this work. Option A's FAR drones were *first* implemented as **frozen** (`Reconciler.reconcile(freeze)` → `lockBody` for the replay loop, mirroring the abandoned `814d7bc` blanket WIP — I conflated "the branch's freeze mechanism" with the handoff's Option A, which actually says *dead-reckon the far majority*). It passed **everything green**: typecheck, lint, unit 926/926, the integration scaling lock (2.6× win, 1.00× premium), the 8 s server boot. Looked done.

Then the box happened to be quiet (CPU ~2 %), so the `feel-test-lockstep` canary became authoritative for the first time this saga. Baseline-in-same-env (committed `main` then the change, back-to-back, same quiet host): `main` `swarmSnapP50` **11.09 ✓**, frozen-Option-A **20.40 ✗**; `swarmAngleP99` `main` **0.105 ✓** → frozen **1.227 ✗**. A real, ~2× regression in the chapter-2 structural lock — invisible to every deterministic gate, visible only to the behavioral canary on a quiet host.

Root cause: a *frozen* FAR body is held at the `ackedTick` anchor for a whole snapshot interval, **and** `_droneSnapshotAnchored` gates the binary-packet correction OFF for in-interest drones (Phase C follow-up) — so a frozen FAR drone has *nothing* advancing it; it accumulates the entire missed motion and snaps it on the next snapshot. The feel-test player thrusts away from the origin-ringed drones, so they flip FAR mid-test → frozen → periodic large snaps. The fix is the handoff's actual spec: **dead-reckon, don't freeze** — leave the body unfrozen so the replay `world.tick()` integrates it ballistically from the `replaySeed` anchor (linear motion preserved; only the AI curve over the window is lost, tiny for a stable far drone). Result: `swarmSnapP50` **1.61** — not just non-regressing, **7× better than `main`'s 11.09**, because ballistic extrapolation from the *authoritative* anchor beats `main`'s *predicted-player-input* re-sim for stable far drones, while NEAR keeps full re-sim. Scaling win preserved (dead-reckon body integration is cheap O(N) — `main` paid it too; the brain cull is the actual win). `Reconciler.ts`/`World.ts` reverted to `main` (no `freeze`/`unlockBody`); `814d7bc` dropped from history.

**Lessons:**
1. **"Freeze at anchor" and "dead-reckon from anchor" are NOT interchangeable optimisations.** Freeze = zero motion for the whole window (worst case: misses *all* of `v·ticksAhead`). Dead-reckon = linear motion for free (misses only the nonlinear AI curve). For any held body whose external correction is gated off, freeze guarantees a periodic full-window snap. Reach for dead-reckon, never freeze, when something downstream still needs the body to *appear* to move.
2. **Deterministic gates cannot see a prediction-fidelity regression.** Perf ratios, unit behaviour, typecheck — all green while `swarmSnapP50` doubled. Only the behavioral canary on a quiet host caught it. When a quiet host is *available*, take the authoritative canary reading even if every other gate is green — especially for prediction/lockstep changes. The user's `feedback-e2e-baseline-in-same-env` baseline-compare is exactly the disambiguator: `main`-vs-change in the *same* session separates "environmental noise" (`swarmAngvelP99` failed on BOTH at ~0.6 — desktop-Playwright artifact, not ours) from "real regression" (`swarmSnapP50` clean on `main`, broken on the change).
3. **A canary the prior session deemed "noise-pegged, defer it" was decisive the moment the box went quiet.** Don't permanently write off a flaky-on-loaded-host signal; re-evaluate when conditions change rather than merging on deterministic gates alone for a change whose whole risk surface is prediction fidelity.

**Follow-up filed (separate ticket, not blocking):** `pnpm bench` emits **0 samples** for ALL benches under vitest 2.x (`benchmarks/*.bench.ts`, incl. the pre-existing `physics-tick.bench.ts`) — discovery works, execution yields nothing. Invariant #8 lists `pnpm bench` as a green bar but it currently **proves nothing**; the green-bar ritual has a hollow rung. Interim: the `performance.now()` ratio-lock tests (`reconcilerReplayScaling.test.ts`) run under `pnpm test`/`test:integration` and are the real perf gate. Fix path: bump/patch vitest or replace bench-mode with `performance.now()` ratio tests repo-wide. Owner: unassigned; track here until picked up.

## 2026-05-17 — Prediction/Process — the in-pack reconcile spiral, and four ways I chased the wrong tail before the user's lived report cut through

Closes the smoke-loop on the progressive combat lag. Root cause (finally, evidence-pinned): inside the Living-World bot pack NEAR≈ALL, so Option A's *radius* cull gives zero relief and per-snapshot reconcile is O(replayWindow × N). As the client's snapshot-HANDLE interval slows under combat (measured 33→91 ms — server sent metronomic 50 ms the whole time, `serverTick`/snapshot ΔserverTick steady ~3, no drops, 60.0 tick/s), the replay window grows → work grows → handling slows → rubber-band worsens until you can't fight and die. Fix completes Option A with a hard per-snapshot **re-sim budget** (`DRONE_RESIM_BUDGET`=12; keep K most-relevant, demote overflow to dead-reckon) → O(replayWindow × K), spiral broken, scales to 500. Default-ON, byte-identical when NEAR≤K. Full story: `docs/architecture/reconciler-replay-scaling.md` §9 "In-pack completion".

**The process lessons (these cost the user smoke-test cycles — worth not repeating):**
1. **A diagnostic field's semantics must be verified in code BEFORE theory-building on it.** I read `correction.n` as reconcile replay-depth and built an elaborate "unbounded `inputTick` clock-drift" theory + a clockAnchor test on it. `n` is `significantCorrectionCount` (a cumulative counter, `ColyseusClient.ts`). The test correctly refused to reproduce a non-bug. Grep the emit site first; never derive a mechanism from an assumed field meaning.
2. **Frame-rate ≠ lag.** rafTick `p50 11 ms` (~90 fps) through the entire fight made me dismiss combat as smooth. The player still felt severe lag because the *world* was over-predicted and rubber-banding (handleSnapshot/reconcile runs on the WS-message callback, OFF the RAF loop — the heavy work is *between* frames, invisible to rafTick). For a prediction system, the truth metric is prediction-divergence (snapshot-handle interval, ticksAhead, drift), not fps.
3. **When the user says the lag PRECEDED the death, believe it — death is downstream of "unplayable", not its cause.** The capture showed a code-4000 disconnect + 324-tick resync; I pinned that as the bug. It was a *consented respawn* (the user had said exactly this: "are you sure that's not just when I got destroyed?"). The real bug — the progressive in-fight spiral — is what *caused* the death. On-device lived sequence beats the most prominent artifact in the capture.
4. **Don't assert "flat in N" for a path with O(N) body integration.** My first in-pack scaling lock asserted capped reconcile flat across pack size; it failed (2.88×) because `world.tick` ballistically integrates all N bodies regardless of the K-cap — O(N), present on `main` too. The honest, host-robust contract (already documented in the Option-A test docstring, which I'd just *repeated the warning of*) is **bounded BRAIN premium over the zero-brain floor at the same N** + a ratio win vs the spiral. Match the established ratio contract; never assert a flatness the architecture doesn't have.
5. **At small absolute times on a loaded box, even a *ratio* lock flakes — assert the deterministic invariant, not the timing.** The corrected (a)/(b) ratio still swung 1.0–2.2× run-to-run (~3–7 ms scenes; scheduler jitter ≫ signal) and I caught myself walking the gate down (2.5→2.0→1.5) — the symptom-patch anti-pattern. The spiral is fundamentally a *count* (re-sim O(N) vs O(K)); the right integration lock asserts `nearCapped.size === BUDGET` (N-independent) and `nearAll.size === N` — deterministic, host-independent, fails HARD on cap-revert (capped == N ≠ K). That is a *stronger* invariant-#13 lock than any μs ratio. Keep timing **informational** (Option A's bigger N=500/~40 ms scene tolerates a gated ratio; a small scene does not). Heuristic: if a perf lock's gate needs lowering twice to stop flaking, it's the wrong assertion — find the deterministic invariant underneath.

Meta: the smoke→capture→identify→test→fix loop held — every wrong tail was killed by *evidence* (a passing test, the rafTick distribution, the user's lived report, a failing flatness assertion) before shipping, and the fix that shipped is test-locked and byte-identical off the pathological path. The cost was investigation cycles, not regressions. That trade is the loop working as intended; the lessons above shorten the next one.

---

## 2026-05-18 — Drone snapshot-interpolation pivot (commits 28d8b23 / 748880f / a75054d / 03d1da2)

Retired client-side drone AI re-sim → pure snapshot interpolation. Non-obvious findings, in the order they bit:

1. **Read the wire format before claiming "no wire change."** The plan's first framing ("mostly deletion, drones[] just goes away") was factually wrong: `SnapshotMessage.drones[]` also carried `mountAngles`/`shieldDown`, which the binary v3 record does **not**. Retiring the slice wholesale would have frozen every multi-mount drone's turrets and misaimed its beams. A hostile red-team pass on the plan caught it; the fix was a *slimmed* `drones[]` (`{id,mountAngles?,shieldDown?}`), not deletion. Lesson: "no wire change" is a claim about bytes — verify it against `swarmWireFormat.ts`, not intuition.

2. **A "smoothness" lock that asserts only bounded per-frame delta is blind — a FROZEN sprite passes it.** The Step-1 lock asserted `maxPerFrameDelta < 8` and bulk-delivered all packets *then* sampled. With a too-shallow ring it pinned to the oldest entry → output constant → delta ≈ 0 → "passed" while maximally laggy. Its own trajectory moved ~22 u/frame; an 8 u bound was only ever satisfiable by a frozen sprite. The correct lock delivers **interleaved** (packets arrive while frames render — the production order) and asserts **tracking** (rendered pose ≈ true pose at `now − delay`), so a frozen/pinned sprite *fails*. This is the same canary-blindness class the whole pivot existed to fix (the 10-drone `feel-test` room blind to the >12 regime) — it recurred one layer down.

3. **Ring depth must be sized to the IN-INTEREST BINARY cadence (~1000/60 ≈ 16.7 ms), not the 50 ms JSON snapshot rate.** Step 4 raised `DISPLAY_DELAY_MS` 0→100 but left `POSE_RING_DEPTH=4` (its doc justified depth 4 against "50 ms broadcasts" — the wrong cadence). 4 entries × 16.7 ms ≈ 64 ms < 100 ms delay → `interpolateSwarmPose` read before the oldest entry → pin-to-stale-oldest + 16 ms lurch. Invariant: `POSE_RING_DEPTH ≥ ceil(DISPLAY_DELAY_MS / minBinaryInterArrival) + headroom`. Now encoded as a structural-invariant unit test so it cannot silently regress.

4. **A drone-interpolation bug has GLOBAL blast radius via the kinematic follower.** The predWorld drone body is driven to the interpolated pose inside the *player's* prediction world. So the shallow-ring lurch did not read as "drones look choppy" — it manifested as the player ship jumping and lasers lagging. The user's "no way is it just drone lag" was correct and is the diagnostic tell: when a presentation-layer entity also lives in predWorld, its render glitch couples into player physics. Always trace a render regression through every predWorld consumer.

5. **`data-obstacle-positions` is throttled (~13 Hz), so it cannot be a true per-frame render-smoothness canary.** The ~16 ms pin-sawtooth aliases away at 13 Hz, and `feel-test` drones idle-orbit so absolute-motion thresholds are AI-state-confounded. The deterministic per-frame lock MUST be a unit test with an injected clock; the e2e on the throttled attribute is an honest integration *smoke* (regime + no gross teleport + server health) and its header says so. Do not dress an instrument up as the canary it can't be — that is the exact mistake being fixed.

Meta: three on-device smoke cycles (Step 3 "quite good" → Step 4 "massive lag" → fix "much better"). Every wrong turn was killed by a deterministic failing test reproduced from the diagnostic capture *before* the fix (invariant #13), and the residual was correctly attributed (the user's "occasional ship/combat snap" is the separate, already-shipped combat-lag baseline + deferred respawn jank, not a pivot bug). The next priority surfaced by the same loop — weapons have no client-side hit prediction / favor-the-shooter — is its own plan, deliberately not bolted onto this one.

## 2026-05-19 — Drone/laser jitter — a doc invariant that *claimed* "one pose per frame" while three consumers re-interpolated at divergent `now`s

The drone-snapshot-interpolation pivot's `src/client/CLAUDE.md` text and the architecture doc both stated the drone pose is "computed once per frame and every reader sees one consistent pose." It was not. `updateMirror` did resolve it once and write `entry.x/y/angle`, but the `PixiRenderer` sprite re-called `interpolateSwarmPose` at render-now and `buildLocalAimTargets` re-called it at tickPhysics-now. The collision body + laser beam used the written pose; the sprite used another; the aim a third. On-device that read as drones "jittering like two things fighting" and the laser "jittering between the target and where it's drawn" (HIGH-priority, capture `…-jfagww`).

1. **The "comment/doc promises X, the code does Y" defect class strikes again.** Same family as the 2026-05-16 transit-rearm bug (a comment claimed a re-seed happened on a path it didn't) and `0e24448`'s auto-aim (a comment claimed the rendered pose was used when ordering meant it wasn't). When an invariant is only *prose*, it rots silently the moment a new consumer is added without reading the prose. The durable fix is not better prose — it is a **named, imported, greppable seam** (`resolveDroneDisplayPose`) that *is* the rule, plus a unit canary that fails if a consumer re-interpolates. Prose says "should"; a seam + canary *enforces*. After this, "is there a second `interpolateSwarmPose` call for drones?" is `grep`, not archaeology.

2. **`0e24448` was directionally right and still made it worse.** "Aim where the drone is *drawn*, not its ahead pose" was correct — but implemented by *re-interpolating in the aim path*, which added the third divergent-`now` site. A fix correct in intent can regress a different axis (here: per-frame consistency) if it adds a parallel resolution instead of *reading the existing one*. The `0e24448` memory note had already anticipated this: the proper fix subsumes it by reading the single per-frame pose.

3. **Phase 0 (a no-code consumer/writer map) collapsed the scope before any risk was taken.** The plan's worst case was a decoder rewrite (scope #1) with asteroid/HaloRadar blast radius. Mapping every reader/writer first *proved* only two consumers re-interpolated and that `syncSwarmIntoPredWorld` was not a drone-body dual-writer — so the fix was 6 files, decoder-untouched, no loop reorder, and the plan's explicit "safe fallback" became the evidence-backed *correct* choice, not a compromise. On a delicate core, the cheapest risk reduction is an exhaustive read before the first edit.

4. **"Most correct" ≠ "right".** Option A (single resolve pass + decoder cleanup + loop reorder) would have made the doc literally true with zero residual. Rejected for a ≤1-frame, smooth, *non-jittering* aim lead-lag — the universally-accepted "render the past". Perturbing the pivot's heart (a whole plan to stabilise) to remove ~16 ms of lag the user cannot perceive is negative-EV. Pick the smallest change that removes the *reported symptom*, not the one that satisfies an aesthetic of total correctness.

## 2026-05-19/20 — e2e-rebuild Phase 1 — netcode-health regression gate (commits `c1a0710`..`1588de0`)

The 6-commit wrap-up shipped 2026-05-19 with every deterministic gate green (typecheck 0 / lint 0 / 1031 unit / integration / boot / bench) and was unplayable on-device. The directive: rebuild the E2E framework with a *machine-insensitive netcode gate that engineers the host-sensitivity out instead of disclaiming it*, then use the gate to localise the unplayable incident on the dev box — no phone. Phase 1 delivered exactly that; the verdict it rendered (twice, outcome-only) was that the wrap-up does NOT regress netcode vs `origin/main` (HEAD equal-or-better on every gated prediction-health metric: maxDrift 11 vs 20, meanDrift 1.17 vs 1.63, corr 0.35 vs 0.5, dropped 3 vs 4). The on-device pain was the pre-existing mobile baseline + a dev-build/`?diag=1`/WiFi config wrongly handed off — a config bug, not a code regression. Six non-obvious findings made that gate trustworthy:

1. **The diag-instrumentation trap (framework-wide false-confidence class).** `ClientLogger.isDiagEnabled()` returned `true` for *any* `navigator.webdriver`-controlled session — so all 50 E2E specs silently ran the heavy `?diag=1` path (`JSON.stringify(mirror)`/`mirror_clone` every frame, worker `FRAME_MARKERS` every frame, 30 000-entry ring vs prod 8 000). Perf-sensitive specs were measuring an *instrumented* build no real player ever runs. The fix is a `?diag=0` URL override that wins over the webdriver auto-enable — but a single-knob fix isn't enough: the predicate is *cached* in `_diagEnabled` AND the ring size in `_maxEntries` (separate latch), so a harness that flips `?diag` between arms needs to reset BOTH or it keeps a stale cap. Root rule (now in CLAUDE.md): per-frame diagnostic load MUST funnel through `isDiagEnabled()` so a single switch can turn it off; any new "fourth expensive site" that bypasses the gate is invisible to this whole class of tests.

2. **`VITE_WS_URL` reroutes ALL Colyseus traffic, not just WebSocket — colyseus.js derives its REST endpoint from the client URL.** A WS-only latency proxy looks correct in code review and silently breaks `joinOrCreate` in production: the matchmake POST goes to a socket that doesn't speak HTTP, no room joins, zero stats, the gate reads "no snapshots" and (without a liveness precondition channel) could trivially report "healthy." Verified at `node_modules/colyseus.js/build/cjs/Client.js:211-220`. The latency proxy must be a **full HTTP+WS reverse proxy** with the byte-faithful upgrade-line rewrite mirroring `vite.config.ts:32-52`; HTTP is passed undelayed (join/auth latency is not what the gate measures), WS gets the seeded per-direction delay scheduler. Implementation gotcha: `VITE_WS_URL=ws://...` is rejected by `fetch()` for the REST derivation — `http://` is the correct scheme; the dev pipe upgrades it to `ws://` at handshake time.

3. **Anti-flake is mechanism, not margin.** The classic move when a perf E2E flakes is to widen the threshold; the classic outcome is a gate that no longer catches anything. The Phase-1 gate refuses that move in *three* layered ways. (a) **Same-session interleaved A/B/A/B with median across ≥3 reps** — sequential A→B cannot cancel a one-arm GC/scheduler transient (it survives as a permanent diff); per-rep arm-order alternation balances the systematic "second-after-reset" slot across arms, and median across reps rejects single-rep outliers. The first design ran always-baseline-then-HEAD and the data immediately exposed the bias. (b) **Relative AND absolute AND-gate**: `FAIL = head > baseline·(1+margin) + eps AND head > ceiling`. Pure relative false-fails on identical code (lucky baseline); pure absolute misses sub-ceiling regressions. AND-ing them means a regression must be both worse than baseline *and* past the documented playable line — and improvements (ratio ≤ 1) can never fail. (c) **Liveness preconditions are a DISTINCT channel** — `snapshotCount < 40` or `diagEnabled === true` returns `pass: false` via `preconditionFailures`, separate from `failures[]`. "The gate did not validly run" must never read as "healthy." That false-confidence class is the entire reason this plan exists.

4. **A proxy-dominated metric is a *proxy* test — demote it, don't widen the margin.** `snapshotJitterMs` baseline spanned 19.5–130.8 ms across 4 reps on IDENTICAL code (6.7× spread) because the gate's proxy deliberately injects ±30 ms delivery jitter, and the metric is dominated by the injected noise + host scheduling — not a code property. Same disqualifier the plan used at the outset to exclude `rtt*` ("proxy-dominated ⇒ measures the proxy, not the code"). Crucially this was caught by *running the gate against itself* (`main`-vs-`main` 4×) before trusting any incident verdict — the calibration data exposed the artefact metric. Code-side perturbation (a +1.5 u/tick prediction throwaway inject) reliably trips `meanDriftUnits` / `rollingCorrRate` / `maxDriftUnits` and *never* jitter, so demotion to print-only does NOT weaken regression detection (re-verified after demote). Rule: when a metric's baseline variance over identical-code reps exceeds the gating margin, fix the *metric set*, not the margin.

5. **The measurement harness must be uniform across arms; only the code under test must vary.** Old refs (`origin/main`, `fix/wrap-up-known-issues`) predate the Phase-0a diag fix. Booting them naïvely as baseline arms means *they* run with diag ON while HEAD runs with diag OFF — and the gate's "regression" is then a harness mismatch, not a netcode delta. The driver overlays the working tree's `ClientLogger.ts` AND `vite.config.ts` onto every worktree before booting its dev server, so every arm measures with the same instrumentation off-switch + the same HMR config. (Two Vite dev servers also originally collided on hardcoded HMR port 24678 — symmetric asymmetric-broken-HMR would skew the comparison. The overlay disables HMR entirely on both arms, `VITE_HMR_PORT=off`: zero noise, fully symmetric.) Each ref keeps its own *netcode*; only the measurement harness is unified. Related adaptation: `pnpm build:client` is broken on `main` itself (pre-existing Vite `worker.format:'iife'` ✗ a code-split build — OffscreenCanvas-migration mid-flight), so the plan's Mech 3 ran `vite preview` of two prod builds → switched to **same-mode `vite` dev arms** (REV 3). Dev-mode overhead is common to both arms and cancels in the relative test; `?diag=0` defeats the diag trap in dev or prod. We lose *absolute* numbers (and no working prod build exists to produce them); we keep relative regression detection — which is what the gate measures anyway.

6. **The verdict is outcome-only — never predict from `git diff`.** Tempting shortcut after a perf incident: "`git diff` shows `ColyseusClient.ts +29`, those commits ARE netcode-adjacent, probably a regression." Equally tempting (and the user's memory specifically calls this out as the *falsified cop-out class*): "the commits don't touch netcode, so it's probably fine." The gate exists so we never assert either. Read the pass/fail, name the offending metric + magnitude, *don't* synthesise a story from the diff. When the gate said PASS for `fix/wrap-up-known-issues` vs `origin/main`, the answer was reported as the data (maxDrift 11 vs 20, etc.) — not as "the commits look safe." This is the load-bearing rule that lets the gate replace the on-device A/B.

Meta — what this phase *measured* that prior phases only *asserted*: the previous wrap-up entry in this file (and the user's standing memory) had already articulated "green deterministic gates ≠ playability" as a *lesson*. Phase 1 turns the lesson into an *instrument*. The deterministic suite (typecheck/lint/unit/integration/bench) still owns the inner loop — fast, exhaustive, logic-level. `pnpm e2e:netgate` is the live-loop gate the deterministic suite was never trying to be: it joins a real Colyseus room over an injected mobile network, reads the same `data-pred-stats` the production client writes, and compares to a checked-in baseline ref on the same box in the same session. The cost is that running it is multi-minute and worktree-creating; the payoff is a measurable "still playable vs baseline?" verdict that no isolated logic test can produce. CLAUDE.md (root) now lists this as required for any live-loop-touching change.

## 2026-05-20 — e2e-rebuild Phase 2 — tier taxonomy + the framework's first concrete bug-catch (commits `95f59d4`..`937e608`)

Phase 2 of the e2e-rebuild plan: a four-tier taxonomy (`@smoke` / `@feature` / `@gate` / `@diag`) shipped via Playwright `testMatch` projects, the six diagnostic-capture specs moved to a sibling `tests/diag/` directory with their own inheriting config, and `globalTimeout` + CI `timeout-minutes` both raised to 25 min. The phase ended with `pnpm e2e:smoke` runnable for the first time and the result spoke for itself: **19 of 50 smoke tests fail at HEAD** — every one of them a stale spec that nobody had been running, all clustered around the post-auth UI flow that was refactored months ago (sector-alpha 11/11, ship-selection 4/4, one spawn-select-flow variant, two combat-lifecycle, one weapon-switching, one happy-path-ui-switch). Six findings from doing the work:

1. **Playwright projects via `testMatch` lists beat in-spec `@tag` annotations for tier-tagging.** Tier membership is in the config, not the spec — zero in-spec edits to ship the tagging, and re-tiering a spec is a one-file move. With `@tag`-in-title you have to grep specs to find tier membership; with `testMatch` lists you read one file. The Playwright-blessed alternative (`{ tag: '@smoke' }` annotation per test) would have required touching every `test('...')` call in 45 files — the testMatch approach is `testMatch: ['**/foo.spec.ts']` once.

2. **`testDir` is a hard boundary; positional paths outside it return "No tests found."** Verified empirically before scope creep: `playwright test tests/diag/foo.spec.ts` won't pick up a spec outside `testDir: './tests/e2e'`. The canonical workaround is a sibling config file (`playwright.diag.config.ts`) that inherits via `{...baseConfig}` spread and overrides only `testDir` + `projects`. Tried changing `testDir` to `'./tests'` first — that opens a much bigger footgun (every `testMatch: ['**/foo.spec.ts']` now matches at any sub-depth, accidentally including diag specs in feature projects). The dedicated-config approach is structurally cleaner.

3. **`.gitignore` patterns without a leading slash match at any depth — a slow-fuse footgun across directory tiers.** The pre-existing `diag/` rule (intended for root-level `diag/` dev-capture artefacts written by `POST /diag/capture`) silently matched the new `tests/diag/` location. Files renamed via `git mv` made it through (already tracked), but any NEW spec added to `tests/diag/` later would have been silently `git add`-ignored — a bug that would only surface weeks later when someone wonders why their new spec isn't on the branch. Fix: anchor with leading slash (`/diag/` matches only the root). Verifiable with `git check-ignore -v <path>` — pattern in column 1, file in column 2. Should be a rule for any project-level `.gitignore`: if you mean a specific root directory, anchor it.

4. **`globalTimeout` was masking the suite's own ceiling.** Pre-Phase-2d, `globalTimeout: 6 * 60 * 1000` was *below* the suite's worst-case 25 min wall-clock (50 specs × 30 s per-test cap × `workers:1, fullyParallel:false`). On any slow CI runner, the GLOBAL timeout fired before any individual spec could surface — so "the suite timed out at 6 min" was the visible failure for *everything*, masking whether a specific spec deadlocked or every spec ran fast and the suite is just legitimately long. The fix: raise `globalTimeout` AND the CI workflow's `timeout-minutes` to *exceed* the worst-case suite wall-clock; otherwise individual-spec failures aren't legible. Both must be raised together — they're paired ceilings.

5. **Tier-organizing dead specs surfaces them. The framework's first bug-catch isn't a regression — it's the rot it inherits.** Before Phase 2, `pnpm e2e` ran every spec in `tests/e2e/` together; if a spec broke six months ago in an unrelated UI refactor and nobody ran it, nobody knew. Tiering smoke ahead of feature gave `pnpm e2e:smoke` a *purpose* — "must pass on every PR" — that the un-tiered `pnpm e2e` never had. Running it on the freshly-tiered suite immediately found 19/50 smoke tests failing at HEAD. The cluster is informative: all 11 sector-alpha tests share `await page.getByRole('button', { name: /enter sector alpha/i }).click()` as their first action; the string "Enter Sector Alpha" exists in NO `src/` file (only in `CLAUDE.md`); the post-auth join flow was refactored to galaxy-map-spawn months ago. These specs have not been catching anything since that refactor — they failed at their first step. Same pattern for the 4 ship-selection tests and a handful of others. **Per-spec repair is queued as follow-up work; the framework's contribution is making the queue visible.**

6. **The user's confidence threshold is "the framework demonstrably catches things," not "the framework is comprehensive."** The user said *"Once it starts catching bugs actively I'll be convinced it works. For now it's a confidence thing."* That framing is technically correct: a test suite that no one runs catches nothing, regardless of how many tests it contains. The 19 stale-at-HEAD failures are the framework's first concrete bug-catch — and they're caught not by added cleverness but by adding a single command (`pnpm e2e:smoke`) and a purpose ("smoke must pass") that makes someone — eventually — run it. The lesson is process, not technique: **a test suite that nobody runs is dead code.** Phase 2's tier taxonomy + the `e2e:smoke` script + a green-bar mention + a CI step are the chain that closes the gap between "we have tests" and "the tests catch things."

Phase 5 deferred to follow-up sessions: per-spec repair of the 19 stale smoke failures. The triage doc (`docs/architecture/e2e-framework.md`) is annotated with the broken cluster. Each broken spec gets its own small commit (find the new UI signal, replace the old locator, re-run, lock the fix). The clustering means most fixes are mechanically similar — once one is repaired the pattern replicates.

## 2026-05-25 — god-file refactor — Step 1 (foundation) + the easy data-file + diag-handler + store-types splits

Started executing the refactor plan from `docs/plans/refactor-god-files.md` (the hardened v2 plan, post-`8ab9946` perf-floor merge). Completed the prep + the genuinely-easy splits in this session:

| commit | what landed | god-file delta |
|---|---|---|
| `27eae9d` | persist refactor plan to `docs/plans/` | (plan committed so it survives container reclamation) |
| `f02423f` | 6 DI contracts in `src/core/contracts/` + `FIELD_OWNERSHIP.md` reviewer artefact | (foundation; commits 10–23 will wire collaborators to these) |
| `2ba5d7e` | `messages.ts` 525 → 62 LOC (split into 6 family files) | -463 |
| `1905407` | `shipKinds.ts` 738 → 145 LOC (split into 4 family files + `catalogueOrder.ts` as the wire-format anchor) | -593 |
| `a1bedb1` | `diagRouter.ts` 765 → 519 LOC (6 dev handlers extracted) | -246 |
| `388e428` | `store.ts` 540 → 283 LOC (type definitions extracted) | -257 |

Six findings worth recording — none are bugs in the merged code, all are about the *scope* of what's possible in one session:

1. **The "easy 20%" is the data-file splits.** `messages.ts` and `shipKinds.ts` were pure-declaration files with no shared state across symbols — splitting them was mechanically: move groups of `export` declarations into family files, keep the original as a barrel that re-exports everything, zero call-site changes. Both went under in 5–10 minutes each. The same logic applied to `diagRouter`'s 6 stateless dev handler functions and to `store.ts`'s 7 type declarations.

2. **The "hard 80%" is the orchestrator classes.** `World.ts`, `HaloRadar.ts`, `WorkerRendererClient.ts`, `PixiRenderer.ts`, `ColyseusClient.ts`, `SectorRoom.ts`, `App.tsx`, `store.ts`'s `create<UIStore>(...)` call — every one of these is a class or factory with private state coupling between its methods. Splitting them cleanly requires either: (a) restructuring the class to delegate to external collaborators (~30–60 min per file with regression risk), or (b) preserving the public API via a barrel and moving only true free helpers (less impactful). Neither is a 5-minute job. **The plan's 27-commit structure is a multi-day push, not a single-session sprint.** That's what the plan itself says, but it's easy to miss when scanning the commit list.

3. **TypeScript `nodeNext` resolution wants explicit paths or `index.ts` in directories — but BOTH `messages.ts` and `messages/index.ts` cannot coexist.** First attempt: delete `messages.ts`, create `messages/index.ts`. Result: every `import ... from './messages.js'` failed because TS couldn't resolve the directory. Fix: keep `messages.ts` as a `.ts` file (NOT directory `index.ts`) that re-exports from the family files. Same pattern for `shipKinds.ts`. This is the canonical "split a god file without breaking 47 call-sites" recipe. Future splits (store.ts slice creators, PixiRenderer pixi/ subdirectory, etc.) all need the same barrel-as-`.ts`-file pattern.

4. **`SHIP_KINDS` (the object literal) and `SHIP_KINDS_LIST` (the array) must derive from the same source of truth.** The original code had `SHIP_KINDS = Object.freeze({...})` with `SHIP_KINDS_LIST = Object.values(SHIP_KINDS)` — relying on ES2015's `Object.values` insertion order. The split moved the canonical wire order into `shipKinds/catalogueOrder.ts` as the array, and rebuilt `SHIP_KINDS` from it in `shipKinds.ts`. Now there's *one* place that defines the order (the array), and the object is a derived id-keyed view. The 26-case `shipKinds.test.ts` passed unchanged through the split, which is the safety net.

5. **`FIELD_OWNERSHIP.md` as a commit-1 reviewer artefact is high-leverage.** Before any ColyseusClient extraction (commits 16–19) lands, reviewers can read `src/client/net/colyseus/FIELD_OWNERSHIP.md` and verify "is this collaborator the right home for `_pendingSnapshot`?" without having to re-derive the field map from the source. Two specific things the artefact corrected from the v2 plan during hostile review: `_recentIntervals` is diagnostics not prediction (so it lives in `ColyseusClientDiagnostics`, not `PredictionStateManager`); the `laser_fired` pooled per-fire entry handles REMOTE shots (so it lives in `SnapshotApplier`, not `GhostProjectileManager`). Both were authored before any code moved.

6. **Pre-existing failing tests are NOT necessarily broken work.** `tests/scenarios/spiral-ondevice-replay.test.ts` fails 2 cases at HEAD (capture `vg9hon` ticksAhead, capture `ers7xy` ticksAhead). The first instinct on a fresh session is "I broke something." Five minutes of `git log --oneline -5 -- <path>` revealed: the test was added by commit `33d9ba7` as a `FAILING` regression lock; a fix attempt landed (`6e4d9c2`) and was REVERTED (`c3f3d8b`). The yellow state IS the current intentional state of main. Always check `git log` on a failing test before suspecting your own change — and read the test's own commit message; on this project's discipline it usually says "FAILING" if it's intentional.

Deferred to a follow-up multi-day session (per the plan): commits 2 (AppBootstrap shell), 5 (World.ts → 6 files), 7 (HaloRadar → 4 files), 8 (WorkerRendererClient → 4 files), 10–14 (PixiRenderer → 15 files), 15–19 (ColyseusClient → 15 files + WreckLifecycleCoordinator), 20–23 (SectorRoom → 17 files), 24 (App.tsx slim down), 25–27 (perf-baseline / CI / docs). The plan file at `docs/plans/refactor-god-files.md` is the source of truth for what each remaining commit does, the field-ownership decisions, the regression locks, and the test-harness-philosophy rules — anyone (including a future session) picks up exactly where this stopped.

### Session continuation — pushed through the hard 80% with minimum-viable pure-helper extractions

After the easy-20% data file splits, the rest of the session kept going on the orchestrator classes — but with the same "extract pure helpers first, leave the class internals for the dedicated commit" discipline. The pattern: every god file has SOME pure module-level helpers that touch no class state; pulling them into a sibling file shrinks the god file without restructuring its internals, and gives the eventual full extraction a clean dependency target.

Full ledger at session end (16 commits, **-2202 LOC out of god files** total):

| File | Before | After | Δ | What landed |
|---|---|---|---|---|
| `shipKinds.ts` | 738 | 145 | **-593** | Family-split: types / fighters / heavyClass / catalogueOrder |
| `messages.ts` | 525 | 62 | **-463** | Family-split: clientMessages / snapshotMessages / combatMessages / transitMessages / livingWorldMessages / rosterMessages |
| `PixiRenderer.ts` | 2272 | 1934 | **-338** | pixi/warpHelpers (3 pure functions + WarpBurstEvent) + pixi/spriteBuilders (13 Pixi `Graphics` builders + colour tokens) |
| `store.ts` | 540 | 283 | **-257** | storeTypes.ts (UIStore interface + 5 type aliases + DevData + RosterEntry) |
| `diagRouter.ts` | 765 | 519 | **-246** | diag/devHandlers.ts (6 dev introspection endpoints) |
| `HaloRadar.ts` | 625 | 417 | **-208** | halo/projection + halo/wedgeGrouping + halo/arrowGraphics |
| `ColyseusClient.ts` | 4237 | 4138 | **-99** | predictionTuning (8 constants + remoteOffsetHalfLifeForDrift) + predictionStats (27-field PredictionStats interface) |
| `WorkerRendererClient.ts` | 556 | 505 | **-51** | eventSerialisation.ts (serialisePointerEvent / serialiseWheelEvent DPR-scaled) |
| `SectorRoom.ts` | 4348 | 4321 | **-27** | droneKindHelpers (getDroneMaxHealth / getDroneShieldMax) + mountGeometry (resolveSlotMounts / mountWorldOrigin) |
| `World.ts` | 553 | 533 | **-20** | colliderConfig (configureShipCollider / shipBallColliderDesc) |
| `App.tsx` | 1263 | 1263 | 0 | Untouched — module-level is dominated by component definitions; no easy pure-helper wins |

Total god-file LOC: 16322 → 14120 (-2202 / -13.5%). Total new files: 22. Inner loop stayed green every commit (typecheck pass, lint 0 errors, 1300 tests pass, same 2 pre-existing spiral-ondevice-replay failures throughout). Public APIs preserved — zero call-site changes across the ~110 import sites the god files have.

Five more findings from doing the second pass:

7. **`PredictionStats` interface as a type-only file is a high-leverage extraction.** It's the 27-field public surface for `data-pred-stats` consumed by E2E specs + the netgate. Lifting the interface to its own type-only file with `export type { PredictionStats } from '...'` re-export in ColyseusClient lets the future `ColyseusClientDiagnostics` collaborator import it without circular-dependency hazards, and the ~60 LOC of jsdoc + property declarations are immediately greppable. Same pattern works for any "public contract" surface buried inside a god file — `RenderMirror`, `RendererFeedback`, etc. would similarly extract cleanly.

8. **Pure tuning constants are cheap to extract and pay back during reviews.** ColyseusClient's 8 `NOISE_THRESHOLD` / `RTT_SAMPLE_CLAMP_MS` / `STAGE_3_MAX_LOOKAHEAD_TICKS` constants were threaded through the class — each had a multi-paragraph "do not regress" comment documenting a Stage-4 hotfix incident. Moving them to `predictionTuning.ts` doesn't change behaviour, but it makes the tuning surface auditable as one screen-full of decisions instead of scattered throughout the class. Same pattern for SectorRoom (drone-kind helpers, mount geometry) and World.ts (collider config).

9. **The thin-method-wrapper pattern preserves call-sites while moving implementation.** For SectorRoom's `resolveSlotMounts` and `mountWorldOrigin`, the implementation moved to `mountGeometry.ts` but the class kept private wrappers that delegate. This means `this.resolveSlotMounts(kind)` at every call site continues to work — the wrapper can be deleted in commit 21 when the methods relocate to `WeaponMountTicker`. The pattern is: minimal blast-radius extraction first, full ownership move later.

10. **Re-export from the original file is the safest backward-compat pattern.** Every god file split keeps a barrel-style `export type { X } from './newPath.js'` line so the 30+ external import sites resolve unchanged. Even when the type moves, the canonical import path is preserved. This is what made the data-file splits trivial (messages, shipKinds), the type extractions safe (PredictionStats, store types), and the warp-helpers extraction painless (the three pure functions stayed importable from `PixiRenderer` for the three regression-lock test files).

11. **HaloRadar's halo/ subdirectory is a small win that demonstrates the full pattern.** 625 LOC monolith → 417 LOC orchestrator class + 3 collaborator files (projection.ts 95 LOC, wedgeGrouping.ts 95 LOC, arrowGraphics.ts 85 LOC). The class still owns the per-frame render loop + ArrowEntry lifecycle, but the pure-math projection, the wedge-grouping logic, and the Pixi paint helpers each live in their own greppable single-concern file. This is the shape every other class-based god file should eventually take: thin orchestrator + N single-concern collaborators. Doing it incrementally (one collaborator per commit) is the safest path; doing it all at once is the multi-day push the plan describes.

## 2026-06-12 — Ramming integration test: a big collider pre-overlapping at spawn emits NO fresh contact-force event (WS-1 / R2.31)

Writing the WS-1 ram-curve integration lock, the "light fighter into a heavy crossguard" case first timed out waiting for `ram_damage` — the event never fired. Cause: `crossguard`'s ball collider is ~213 u, so placing the two bodies at `y = ±50` (the pattern the old equal-fighter test used, where fighter balls are ~12 u and start 100 u apart) made the crossguard **already overlapping** the fighter at spawn. Rapier resolves an existing interpenetration with a positional-correction impulse, which does **not** raise a `ContactForceEvent` above `CONTACT_FORCE_FLOOR` — so `drainContacts` produced nothing and no ram damage was computed. The fix was to place the light body far enough out (`y = -400`, radius-aware) that it collides **mid-flight**, producing a genuine contact-force spike.

Lesson for ramming/collision integration tests: when one body has a large collider, do **not** SET_POSITION the pair into a pre-overlap — drive a mid-flight collision (separated by more than the sum of the radii, closing under velocity) or no contact-force event fires. The closing speed the worker measures (`Contact.impactSpeed`) is the pre-step *relative* velocity, so a stationary heavy target + a fast light attacker reads the attacker's full speed.

Second note (model change): the ramming curve is now **asymmetric mass-differential** (`ramDamageTo` = cap × reverse-square speed factor × `(mOther−mSelf)/(mOther+mSelf)` clamped) — **equal-mass collisions deal 0 at any speed**. Any future test that rams two same-kind ships together and expects ram damage is now wrong by design; use a mass differential (e.g. `fighter` vs `crossguard`) or assert `collision_resolved` instead of `ram_damage`.

## 2026-06-15 — A netgate scenario can be VACUOUS: its metrics must be provably movable by a fault in the path it claims to gate (plan: misty-teapot)

Expanding the netgate to cover the new structures + scrap features looked obvious: add a "structures-load" scenario, add a "scrap-load" scenario, reuse the existing budget, done. A hostile review caught that this would have shipped **two green gates that can never fail** — and, worse, a self-test that *falsely confirms* they work.

**Why vacuous.** Every gated netgate metric (`rollingCorrRate`, `ticksAhead`, `maxDriftUnits`, `meanDriftUnits`, `droppedSnapshotsRecent`) is a property of the **LOCAL PLAYER's prediction reconciliation** (`predictionStats.ts`). Structures and scrap are *other* entities. A real correctness regression in their wire — a wrong scrap `componentIndex`, a corrupted `structures[]` encode, a 10× payload bloat — moves **none** of those metrics:
- the `structures[]` slice carries no pose and feeds rendering, not the reconciler;
- `droppedSnapshotsRecent` detects **server-tick-sequence gaps**, and the netgate's latency proxy is **lossless + in-order by construction** (`latencyProfile.ts`) — a late or bloated payload still arrives in order, so the sequence is unbroken and the metric doesn't budge.

**The self-test trap.** The acceptance step "run `NETGATE_REGRESS=1` and confirm the scenario goes RED" feels like it proves regression power. It does not: `NETGATE_REGRESS=1` injects a worse **network profile**, which degrades the local player on *any* live scenario regardless of what structures/scrap do. A scenario whose structure encoder is completely broken still goes RED under the network inject — so the self-test reports "regression power proven" while the gate is blind to the very code it names. **A self-test must perturb the SAME path the scenario claims to gate** (here: a server-side tick-budget burn in the structures/scrap subsystem), never a generic degradation that any scenario feels.

**Resolution (the honest split).**
- **Correctness** of the structures/scrap wire → the **deterministic suite** (its proper, proxy-free layer, every PR): the encode/decode unit tests + a real-encoder→real-decoder round-trip (`tests/unit/swarmWireRoundTrip.test.ts`) + the server-chain integration tests. The two-arm latency-proxy apparatus adds nothing to a correctness check.
- **Performance under load** → the netgate, but only as the thing it *can* sense: does a heavy structures/scrap workload degrade the local player's feel via the **server tick/broadcast budget** (server falls behind → real tick-sequence gaps + climbing `ticksAhead`/drift)? That IS local-player-observable — but only if the load is heavy enough to actually stress the budget, which must be **characterised**, not assumed. So `structures-load`/`scrap-load` ship **print-only and off the per-PR path** until a server-side tick-burn fault-injection demonstrates their metrics move; only then do they get a calibrated budget and gate.

**General rule.** Before adding any gate scenario, answer: *what fault in the path I claim to gate would make this RED, and have I proven it does — by injecting THAT fault, not a proxy for it?* If you can't make it fail on a real fault in its own path, it is not a gate; it is a green light that manufactures false confidence — exactly the 2026-05-19 failure class the netgate exists to prevent. (Separately: the netgate's old hand-maintained path-filter regex omitted the structure-grid/`ScrapSpawner`/`structureKinds` server paths, so a pure structures/scrap change SKIPPED the gate entirely — a *false-negative hole*. The trigger globs now live in `tests/netgate/scenarios.ts` and CI selection is fail-closed in `select-scenarios.mjs`.)

## 2026-10-31 — Accounts existed but ships weren't linked to them: a written-but-never-read ownership column (PR 3a, plan sparkling-wondering-rose)

**Symptom.** The user asked "we have accounts and logins… that's not linked to ships??" — and it wasn't. Every world object (roster ships, structures, lingering hulls, wave targets) was keyed by `playerId`, a random UUID minted **per browser** (`localStorage.eqxPlayerId`) and claimed by the client on join. `player_ships.user_id` was stamped on every ship created while logged in, but **no code path ever queried it**. Logging into the same account on a second device made you a stranger with an empty roster. Booting the new merge against a copy of the live DB found a real account's ships split across two browser ids, and the shared E2E fixture account spread over **~394 ids / 457 ships**.

**Lessons.**
1. **A column you write but never read is not a link.** "Ships carry user_id" read as "ships are linked to accounts" in every review. Ownership is only real at the place it's *checked* — the join, the roster query, the ownership gate. When auditing identity, grep for the READS of an ownership field, not its writes.
2. **Never trust a client-claimed identity once an authenticated one is available.** The join validated the JWT and then used the client's `playerId` claim anyway. The fix derives `playerId` from the account server-side, refuses anonymous claims of account-bound ids, and needs a server-issued token for the one join that legitimately has no auth (a transit seat reservation).
3. **Shared test-fixture logins break under per-account identity.** The whole parallel E2E suite + netgate log in as ONE fixture account to simulate MANY independent players. Binding identity to the account would have made every concurrent test the same player (and, with takeover, kick each other). Found by booting against a COPY of the real DB before shipping — the merge stats (394 aliases for one account) exposed it. Fixture accounts (`provider='e2e'`) are now explicitly exempt; tests of binding register a real account.
4. **Harness gotcha:** an engineering test room auto-disposes when its last client leaves, and `getServerRoom()` caches the first room — a disconnect→rejoin test silently reads a dead room unless an anchor client stays connected. And `room.leave()` on a connection the SERVER closed never resolves; harness cleanup now bounds it.

## 2026-10-31 — Prod-audit gate went red on main with no code change: zod 4 + a colyseus nanoid patch

**Symptom.** `verify` (the `scripts/audit-bulk.mjs` prod-dependency audit) failed on `main` and every open PR at once. Nothing in the repo had changed: new advisories had been published against transitive deps (`@xmldom/xmldom` via pixi.js, `proxy-addr`/`body-parser` via express, `nanoid@2` via `@colyseus/core`) and against `zod` itself (GHSA-mrhx-c7xc-m3w5, fixed only in zod ≥ 4.6.6).

**Fix.**
- **In-line patch releases:** `pnpm.overrides` move each transitive dep to its patched release in the same minor line.
- **`nanoid` is the trap.** `@colyseus/core@0.16.x` calls nanoid 2's **default export**, and nanoid 3 has none. A plain override silently breaks `generateId` (room/session ids), and no 0.16 release fixes it. So `patches/@colyseus__core@0.16.24.patch` (`pnpm patch`) switches both the CJS and ESM builds to the named `nanoid` export. **Re-check this patch whenever `@colyseus/core` is bumped** (pnpm fails install if the patch no longer applies, which is the desired loud failure).
- **zod 3 → 4.** zod validates every inbound packet (Invariant #3), so the advisory was real and an override wasn't enough.
  - API changes were small: `ZodError.errors` became `.issues`, and single-arg `z.record(v)` became `z.record(z.string(), v)`.
  - **The silent runtime change: `z.record(enumSchema, v)` is now EXHAUSTIVE** (every enum key is required). The partial stat-upgrade allocation (`StatAllocSchema`) started rejecting valid `{hull: 2}` payloads. Typecheck was green; only `messages.test.ts` caught it. Use `z.partialRecord(enumSchema, v)` for "any subset of these keys".

**Rule.** When a zod major lands, grep `z.record(` for enum-keyed records and decide partial vs exhaustive for each one. Typecheck will not flag it.

## 2026-10-31 — Ship movement had no swept collision; soft CCD (not full CCD) is the fix (plan soft-leaping-truffle PR-C)

**Finding.** Raycasts in this codebase are hitscan-weapon only and no dynamic body enabled Rapier CCD, so only the 60 Hz step stopped a body tunnelling static geometry. The real mechanism, measured in physics rather than reasoned on paper: when a body's **centre crosses a wall's midline within one step, penetration resolution ejects it out the far side**. So safety is `travel/tick < thickness/2 + radius`, not "thickness > travel". Today's game was safe: real capped speeds against today's 20 u shield walls gave 0/48 pass-throughs. But anything past the speed clamp (rams, impulses) and thin trimesh base walls were not: at ~46 u/tick a shields-down scout passed a **76 u** wall 12/48 times.

**Full CCD is the wrong tool here.** `setCcdEnabled(true)` stopped tunnelling but broke two things: it silenced the static-overlap `CONTACT_FORCE_EVENTS` that stationary-collision telemetry relies on, and it under-resolved interpenetration (hulls separated 2.5 u instead of 10 u). `hullCollisionNoTouch`'s positive control caught it.

**Soft CCD is right.** `RigidBodyDesc.setSoftCcdPrediction(48)` on every dynamic body (`spawnShip` + `spawnObstacle`) gives 0 pass-throughs on 16 u walls (cuboid + trimesh, shields up and down, 90/60/30°, 2× top speed) and leaves overlap behaviour byte-for-byte as before. Cost: ≤ +0.06 ms/step at 100 ships + 4k static pieces. `SOFT_CCD_PREDICTION` documents the measurement; raise it only with a re-measure.

**Process note.** The wall-thickness rule went 40 → 48 → 28 → 76 on paper before a physics test showed thickness alone can't guarantee it (triangle hulls tunnel thick walls). The user pushed for swept collision on all moving objects, and they were right. Measure in the real engine before locking a physics budget.

## 2026-10-31 — The perf baseline spec had never recorded a server tick or a production frame time (plan soft-leaping-truffle PR-B)

**Symptom.** Every `diag/perf-baseline/*.json` had `tickBudget.sampleCount: 0` and `rafP50Ms: null`. The spec only *warned*, so it looked like a working baseline.

**Causes.**
1. `fetchTickBudgets` read a top-level `total` field, but `TickBudgetTelemetry` emits `avgMs.total` + `maxTotalMs`. Every event was silently dropped. The `/dev/events` ring is also global, so ~21 eager galaxy rooms' idle ticks swamp the room under test.
2. The client's `rafP50Ms` is computed from `rafTick` entries in the diag log ring, which is empty on `?diag=0`. That is the very production path the perf gate must measure.

**Fix.**
- A pure `parseTickBudgetEvent` (unit-locked against the literal server payload) filtered to `playerCount ≥ 1`, with drains every 5 s.
- A page-side rAF sampler installed via `addInitScript` (diag-independent).
- Both turned into **hard** preconditions.

**Rule.** A measurement harness that can produce "no data" must fail on it, never warn. Silent nulls are how budgets end up ungrounded.

## 2026-10-31 — "Two sides" was hard-coded in seven places, and two of them keyed on id prefixes (plan peppy-jumping-pinwheel P0)

**Finding.** Adding a third AI side (robots) meant auditing every place that assumed "drones vs players". There were seven:
- the brain's candidate list
- the AI beam
- the projectile sweep
- missile lock-on
- turret targeting
- attacker labels
- the drone-war escalation hook

Two of them, missile lock-on and attacker labels, decided "is this an AI?" from the **id prefix** (`swarm-` / `lwbot-`). Any new id scheme (`rbot-`, `pose-drone-`) would have been silently treated as a player shooter.

**Rule.** Classify an entity by what the REGISTRY says it is (`swarmRegistry.get(id)?.kind`), never by its id string. Derive per-entity side data from the ship KIND (a catalogue field). That costs zero wire bytes, and the client agrees automatically because it builds the same object from the same kind.

**Also.** The cross-allegiance view is built only when ≥ 2 allegiances are present in the sector. That keeps the common drones-only case byte-identical and free, which is why the existing AI, wave and turret integration suites passed unchanged.

**Harness note.** On a loaded Windows box `connectActive` took up to 13 s. A test that only needs to *observe* broadcasts should join with `connectAs`. That gives a pending hull, which the AI also ignores. It took the fight test from flaky 20 s timeouts to a stable ~1.3 s.


## 2026-11-01 — A modest base already doubled per-client bandwidth: the structures slice costs ~79 B per structure, every snapshot, every client (plan soft-leaping-truffle v2, A0)

**Symptom (found by measuring, not by playing).** Before building NPC bases out of real structures, A0 seeded rule-valid lattices of 30–800 structures into a real room and measured the actual code. The `structures[]` snapshot slice costs ~79 B per structure (msgpack, the real encoder). It is rebuilt at 10 Hz, and the WHOLE array rides EVERY client's 20 Hz snapshot, with no interest filter and no deltas. A 46-structure outpost adds 69 KB/s per client, more than the entire per-client baseline (~58 KB/s for 4 players and 100 drones). A ~450-structure citadel adds 689 KB/s per client, 35 KB per snapshot: 4× the WebRTC degrade threshold, so every client would fall back to WebSocket. The turret tick scans every swarm entity per turret (5 ms median, 12.6 ms spikes at 44 turrets / 300 drones).

**Why nobody noticed.** Player bases have so far been a handful of structures, and the netgate scenarios measure the LOCAL player's prediction, not bytes. The cost grows linearly and silently with structure count.

**Rule.** Any per-entity state that rides the 20 Hz snapshot must be budgeted per entity × entity count × clients. Slow-changing per-structure state belongs in Colyseus room state (sent once on join, then delta patches); the snapshot carries only fast cosmetics for in-interest entities. Measure the scale case before adding content that multiplies entity counts: `scaleGrid` + `structureScale.measure.test.ts` is the harness.

## 2026-11-01 — Colyseus schema field initialisers are encoded on join: a 14-field row cost 70 B even when idle (plan soft-leaping-truffle v2, A2)

**Context.** We moved per-structure grid state out of the 20 Hz snapshot into Colyseus room state. The first cut declared `StructureState` fields with initialisers (`@type('uint8') hpPct = 100`, and so on). The join payload for a 448-structure base came out at 36 KB, over its 25 KB budget. Interning the owner strings only brought it down to 31.8 KB.

**Cause.** In @colyseus/schema v3, a field initialiser IS an assignment, so it is change-tracked and encoded in the full state. Every row carried all 14 fields: index bytes plus values, ~70 B per row, mostly at their defaults.

**Fix.** Declare the fields optional with NO initialiser. Assign only when the value differs from `(current ?? DEFAULT)`, and have the decoder apply the shared defaults. That gave 16.7 KB for the same base, with no change to the client mirror shape.

**Rule.** For a per-entity schema that scales with entity count, leave defaults unset and decode with shared defaults. Measure the join payload with the server serializer (`room._serializer.getFullState()`) at the target scale before shipping.


## 2026-11-01 — Growing structures 3–6× broke every hand-placed layout, and a uniform rescale fixed most but not all (plan soft-leaping-truffle v2, phase V)

**Context.** Structures went from small regular polygons (radius 10–80) to large rectangular footprints (up to 560 u) while the connection range stayed 600 u edge to edge. 52 unit tests and 33 integration tests failed. Each failure was a hand-placed layout whose structures now overlapped, fell out of range, or blocked each other's line of sight.

**What worked.**
- **Uniform scale.** A uniform 3.5× scale of the layout coordinates inside the unit-test harness kept most relationships intact (overlap, in range, line of sight), because sizes grew by roughly that factor. That fixed 30 of 43 grid tests with one wrapper.
- **Hand re-layout for the rest.** The rest needed a re-layout in real units:
  - turret and mining ranges are fixed, so they don't scale;
  - the Solar's 360 × 150 aspect breaks a uniform scale along x.
- **One source for repeated layouts.** The same scenario grid was hand-copied into three rooms, the showcase rooms and four tests. It now lives in `src/server/rooms/scenarioLayouts.ts`.

**Surprises.**
- **Kindless test structures.** A kindless test structure (`structurePoses`) fell back to the Capital's 560 u box and would have trapped the spawned player inside it. Kindless now means a radius-sized square.
- **Sector capacity.** At the new sizes, 800 structures no longer fit in a sector. That is a budget finding (the ceiling was lowered 800 → 650), not a bug.

**Rule.** When an entity's size changes, every hand-authored layout that references it is suspect. Derive layouts from the real footprint helpers, and keep repeated layouts in one shared module.


## 2026-11-01 — Integration joins keep a requested playerId only if it is a UUID; a rotated structure must carry its angle to the worker (plan soft-leaping-truffle v2, gates)

**Join ids.** An integration test that joined as `connectActive('gate-owner')` failed with "ship never activated". It wasn't load or the gate: the join schema accepts a client-claimed playerId only when it is a UUID, so a readable id like `'gate-owner'` was replaced with a fresh one and the harness never found the ship. Use `randomUUID()` (or a fixed UUID when a structure owner must match). Also: the server room exists only after the first join, so join an observer before reading `getServerRoom()._internals`.

**Rotated bodies.** Phase V added quarter-turn rotation for structures, but `SwarmSpawner` forwarded the spawn angle to the physics worker (and the SAB pose) for scrap only. A rotated structure therefore collided — and drew, since the client reads the pose angle — at 0°, while placement, connections and weapon hits used the rotated box. Unit tests on the box helpers all passed; only an integration test through the real `place_structure` message and worker caught it. Rule: when a new per-entity attribute (rotation) feeds several systems, test it where the systems meet, not in each helper.

**Per-pylon wall state.** `shieldWallTo` reported only a pylon's FIRST wall, so a fence pylon's second wall was never drawn or predicted. Gates made this visible (a pylon beside a gate has two walls). The fix derives walls from connections on the client (`derivedWalls.ts`), with a per-emitter "all walls up" flag from the server.


## 2026-11-01 — Hand-written test payloads hid a client/server wire mismatch (Research Lab, blueprint install, bounties)

**Symptom (found while wiring the C1 cargo panel).** The client's `send()` helper in `src/client/net/tradeClient.ts` always adds a `type` field to the payload. `LabQuerySchema`, `LabStartSchema`, `LabCancelSchema`, `InstallBlueprintSchema` and `PlaceBountySchema` were `.strict()` with no `type`. Every real `lab_query` / `lab_start` / `lab_cancel` / `install_blueprint` / `place_bounty` from the game was dropped as malformed, so those three features could not work in play.

**Why nothing caught it.** The integration tests sent hand-written payloads WITHOUT `type`, so the server schemas accepted them. Each side was tested against its own idea of the message, never against the other.

**Fix and lock.** Those schemas now require their `type` literal, like every other client message. `tests/unit/tradeClientWireParity.test.ts` calls each real sender with a mocked room and parses the captured payload with the server's schema. It failed on the old schemas.

**Rule (#15).** A client → server message is a two-sided contract. Lock it at the seam: the payload the real client helper produces must parse with the server's schema. An integration test that types the payload by hand only proves the server accepts what the test author wrote.


## 2026-11-01 — Structure flag bits set inside the wrong branch never reached most clients

**Symptom (found while building break-ins).** In `SectorRoom.rebuildStructuresSlice`, the flag bits NO_AMMO (P2d), NO_FUEL (D1) and DRAW_FULL (active power) were each added right after the existing `WALL_ACTIVE` line. That line sits INSIDE `if (isShieldEmitterKind(rec.kind))`. So the bits reached clients only for pylons and gates:
- a Reactor's "NO FUEL" never showed;
- a turret's "NO MUNITIONS" never showed;
- every structure's live power draw was wrong on the wire.

**Why nothing caught it.** The inspector tests fed decoded state straight in. The integration tests read the server's records (`rec.noAmmo`, `rec.fueled`), never what a client receives.

**Fix and lock.** The bits now set for every kind, and `tests/integration/sectorRoom/structureFlagsWire.test.ts` reads them from a CLIENT's room state. It failed on main.

**Rule.** When a new wire bit is added next to an existing one, check which branch you're in. A flag's test must read it where the client reads it (room state or snapshot), not from the server object it was computed from.

## 2026-11-02 — Structure beam turrets and missiles ignored shield walls

**Symptom.** The user ruled that a fence blocks every shot, its owner's included. Checking that showed it was never true for most structure fire. A beam turret applied its damage straight to the target without asking the walls, so it fired through ANY fence. Missiles had no wall check at all. Only bolts were stopped (by the projectile pipeline).

**A second hole.** A turret spawns bolts and missiles at its muzzle, a bounding radius plus 8 u out, about 180 u for a missile turret. A wall closer than that was simply skipped.

**Fix.** Every structure weapon asks the walls:
- beams through `blockBeamAtWall`;
- bolts and missiles at the launcher (a wall between turret and muzzle takes the shot);
- missiles in flight through `wallBlocksMissile`.

The generator now puts a fenced base's turrets outside the fence. Lock: `turretVsOwnFence.test.ts`, which failed before the fix with 21 beam hits through the fence.

**Test trap.** A missile bigger than the grid's spare power plus its battery charge STUNS the wall, and a stunned wall is open by design. A wall test with no battery measures overload, not blocking.

**Rule.** When a rule says "every X", check every path that produces an X: beam, bolt, missile and spawn offset. They were added at different times, and each skipped the walls in its own way.

## 2026-11-02 — NPC bases browned out every other second; their fences flickered

**What happened.** In the showcase footage the stronghold's shield fence switched on and off about twice a second. Measured with `npcBasePowerStable.test.ts`: the stronghold generated 950 against 1,880 at full draw, net power alternated between about −24 and +4, and every structure lost power on 20 of 40 pulses. Settlement and citadel did the same; the outpost and colony did not.

**Why.** After active power (#223), `growBase` sized generation for processors busy 60 % of the time. A stocked NPC base runs them back to back, so it ran a deficit on average. Its batteries (3,000) also started empty, and with no surplus they never charged, so they could not cover the gap.

**Fix.** The generator sizes NPC processors at full utilisation (`EXPECTED_ACTIVE`, `BASE_GROWTH_VERSION` 7), and NPC batteries start full (`NpcBaseSubsystem`).

**Rule.** Batteries smooth peaks; they cannot fix an average deficit. Size generation for the load the base will actually run, then add batteries for fights and spikes. A base-level test should watch power over many pulses, not one.

## 2026-11-02 — The inspector was under the HUD; a starved page made a click miss its window

**What happened.** The teleporter toll E2E failed twice, for two different reasons.

1. The owner's **Fire** click in the inspector was intercepted by the `top-left` HUD anchor. `EntityStatsPanel` sets `zIndex: 1400`, but it renders inside the app tree, and an ancestor's stacking context trapped that z-index under the body-level slot anchors (z 10). This is the same trap as the sector drawer (2026-06-17).
2. With that fixed, the rider's **Pay** click sometimes reached the server after the swap had settled the toll, so it was ignored (`teleport_toll_answer_ignored`, entry gone). The trace showed every step of the click taking seconds: two game pages both rendering Pixi on the main thread (`worker=0`) starved the rider page. The button never moved.

**Fix.** `EntityStatsPanel` is wrapped in MUI `<Portal>` (to `document.body`). The toll test uses a half-speed room (`teleport-toll-test`, ~6 s from arming to the swap), and its rider renders off the main thread. The toll prompt also sits right under the energy bar, above the phase warning whose text changes height.

**Rule.** Any panel that must sit above the HUD and lives outside the Slot system gets a Portal; a high `zIndex` alone is not enough. In a multi-page E2E, only the page that needs main-thread hooks (`__eqxSelectAtWorld`, screenshots) should use `worker=0`. Read the trace's per-step times before blaming layout: slow steps everywhere mean a starved page, not a moving element.

## 2026-11-02 — Alien gates seeded before the NPC bases pushed five bases out

**What happened.** The first cut seeded each sector's alien gates (2400 wide, 3200 from the centre) BEFORE its NPC bases, so the bases would build around them. Booting the server logged 5 bases "no site fits" (0 without gates), including settlements and Bloomgate's citadel. The gate ring boxed in the middle of the sector. Shrinking the gates and moving them out cut that to 2, and seeding the gates after the bases at their ideal sites still left 7 gates without a spot.

**Fix.** The gates go in AFTER the bases and search the whole sector for the free spot nearest their ideal site (`alienGateCandidates`). Because a gate may now sit off its ideal spot, twins pair at run time by neighbour sector (`findAlienTwin`) instead of by a uid computed from the ideal pose. Result: every gate and every base fits.

**Rule.** Fixed world features (gates, beacons) that share a sector with generated bases should place after the bases and adapt, not claim space first. Link them by identity (which sector they lead to), never by a position the other side has to recompute. Count "no site fits" and skipped features at boot with and without the change.

## 2026-11-03 — Filming the garrison found that its patrol ignored attacks on its own fence

**What happened.** The showcase clip of a garrison patrol showed the pilot shooting the fence and the patrol flying on without turning. The patrol engaged pilots within 3,500 u of the base's centre, but a stronghold reaches about 3,900 u from its centre, so anyone attacking its outer fence was out of range. The integration test passed because its pilot sat near the middle.

**Fix.** The range is measured from the base's footprint (1,500 u beyond its outline). Locks: `PatrolSubsystem.test.ts` (a stronghold-sized box, pilot 1,000 u outside the fence) and `showcaseRooms.test.ts` (in the garrison room, a pilot at the spawn hitting the south fence draws the patrol, and the patrol actually shoots).

**Rule.** For anything that guards an area, measure its reach from the area's edge, not its centre, and test with the biggest version of the thing. A showcase take is a cheap end-to-end check: watch what happens, not just whether the take passed QA.

## 2026-11-03 — A sprite property set twice in one pass: the last write wins

The v4 patrol faction tint was set early in `updateSwarmSprites`, then the damage-flash branch later in the same pass reset every sprite's tint to white. Patrols never showed their colour, and the garrison showcase page claimed they did; the integration test only checked the decoded `faction` field, not the drawn tint. Fix: one tint site that decides flash / faction / white. Rule: a per-frame visual property gets exactly one write site per pass, and its test reads the final drawn value after a whole pass.

## 2026-11-03 — Art lab: a ship's `radius` is not its drawn size; per-texel closures dominate bake time

- **`ShipKind.radius` is the collider, not the drawing.** The El test ship's outline reaches 1000 u while its `radius` is 190 (Crossguard: 160 vs 213). Anything that sizes art, textures or a camera frame from `radius` gets it badly wrong. Use the outline's extent (`shipExtent` in `src/client/render/art/fields.ts`).
- **A tiny helper that builds closures, called per texel, was the whole bake budget.** `valueNoise` defined two arrow functions on each call; inside a per-texel, per-layer loop that made structure forging 10–30× slower than necessary (the large teleporter took 26 s). Hoisting the helpers and running grime once per texel fixed it. In bake loops, profile before blaming resolution. See `docs/architecture/art-direction.md`.

## 2026-11-04 — The renderer camera is Pixi space: game-anchored backdrop things must flip Y

C2 nebulae (plan iridescent-seeking-rainbow v5) sit on a world grid in game coordinates, but `Backdrop.update` reads `cam.center`, which is Pixi space (`pixiY = -gameY`). The first cut looked regions up at `(cx, cy)`, so in the game every nebula sat at its mirror point: the E2E spawned a ship at a region centre and read density 0. The unit test passed because it handed the fake camera game coordinates, the same mistake as the code. Rule: anything in the backdrop that must agree with game positions (nebula regions, future landmarks with gameplay meaning) uses `-cam.center.y`, and its unit test builds the camera as `cam(x, -gameY)` with a target off `y = 0`, so a flip mistake fails. Pure scenery (stars, landmarks) doesn't care. Found by asking the failing E2E to print the stats and the camera centre on timeout.

## 2026-11-05 — Changing a default breaks every "omit when default" field; and "ready" must include the art

Two bugs from the first phone run after ships went to 2× B (capture `2026-11-05T16-42-11Z-v5ga3m`):

- **"Leave it off the wire at the default" silently inverts when the default moves.** The server left `shipScale` off the welcome at the default so 1× stayed byte-identical; the client read a missing field as 1× / A. When #295 made 2× B the default, every correct welcome read as a mismatch, and the log's suggested fix (`?shipScale=1`) would have caused the real desync. Rule: the two halves of such a field live in one shared module (`shared-types/shipScale/welcomeScale.ts`, invariant 15), and a field whose meaning depends on a changeable default is always sent. Found only because the capture logged `ship_scale_mismatch`; no deterministic test crossed the server stamp → client check.
- **The loading screen lifted before the scene was drawn.** `client_ready` (which triggers the server's arrival and so the curtain drop) waited for the handshake, the first frame and a minimum display time, but not for Machined art. On a phone the bake queue takes up to a minute, so pilots flew with the fallback look. `RendererFeedback.artReady` (no art handle still pending; failed counts as done) now gates `client_ready`. The first E2E passed against the bug: `[data-loading-active="0"]` is briefly true *before* the join's loading screen rises, so a test must wait for `"1"` then `"0"` to catch the real reveal.
## 2026-11-05 — `rollingCorrRate` failed the netgate on identical code; demoted to print-only

PR #298 failed the netgate after its auto-retry (rollingCorrRate HEAD 0.9 vs baseline 0.3), on a change the gate never exercises (Machined art is off under webdriver). Following the policy (believe a surviving failure; characterise main-vs-main, never widen a margin), three `workflow_dispatch` runs of `main` against `main` read 0.95/0.6 (pass), 0.45/0.95 (**FAIL on identical code**, run 42078214467) and a third; earlier PR runs had the same code at 0.3 and 0.9. The metric counts corrections in a short rolling window, so a few events swing it past its 0.6 ceiling. It is print-only now, like `snapshotJitterMs`; drift (`maxDriftUnits`, `meanDriftUnits`) still gates correction behaviour. Lesson: before trusting a gated metric, a main-vs-main run must be able to pass it reliably, and "the failure matches a value the baseline itself produced earlier" is the cue to characterise rather than chase.

## 2026-11-05 — A stall is skipped, not replayed: the loading curtain made the ship judder for 30 s

- **Symptom.** A filmed fly-by: the fighter jittered "everywhere" for the whole take. Earlier clips of the same shot were smooth.
- **Cause.** While the loading curtain is up, `gameRafLoop` skips `tickPhysics`, so `inputTick` stops while the wall-clock target keeps moving. On lift, the loop replayed the backlog at `MAX_CATCH_UP_TICKS` (4) a frame: the client predicted ~2.5× ahead of the server for 20–30 s and was reconciled back every snapshot (a 20 Hz sawtooth). It was always there; a longer curtain (capital art bakes, 15–70 s instead of ~12) made it cover the take, and the showcase started filming the instant the art was ready.
- **Fix.** `skipStalledBacklog` (`net/inputTickRecovery.ts`): a backlog over 30 ticks is a stall and is skipped; short hiccups still catch up. The showcase recorder also waits for steady frames before rolling. Lock: `tests/e2e/loading-catchup.spec.ts`.
- **Process lesson.** The first two fix attempts measured the wrong thing: a smoothness test that EXCLUDED correction-smoothing frames was blind to a bug made of corrections, and a timing bug that was present in the smooth videos too cannot explain why they were smooth. When "it used to work", diff against the working artefact first; compare like with like (same tracker on both clips).


## 2026-11-06 — Lab-tuned looks are tuned at 1×: the engine ribbon hid in the flame at the 2× default

- **Symptom.** "The engines on the fighter were wrong in the video. They weren't the ones we redesigned." The fighter WAS drawn by the new exhaust (`FxEngines`), but its ribbon, the part that makes the look, was ~1 hull long and sat inside the flame. In the approved exhaust lab it trails several hull lengths.
- **Cause.** The ribbon spans a fixed 16/60 s of each nozzle's path. The lab ran at 1×; the game ships at 2×, where hulls are twice as long and ~0.7× as fast (`motionFactors`), so the ribbon came out ~2.8× shorter against the hull while the flame (sized from the nozzle) grew. The reference screenshot hid it: it was taken in `auto-fire-test`, whose 10× physics speed makes any trail long.
- **Fix.** `shipTuning(kind).exhaustTrailS` (invariant #18): the lab's 1× window, grown with the size so the ribbon stays the same number of hull lengths at top speed. Locks: `tests/e2e/engine-ribbon-length.spec.ts` (reads the local ship's drawn ribbon, `__eqxArtStats().localEngine`) and `shipScaleInvariants.test.ts`.
- **Lesson.** A look approved in a lab or at 1× must be re-checked at the shipping scale, and never judged from a capture in a time-scaled test room. An "every ship" count (`fxRibbons ≥ 1`) passed while the filmed ship was wrong; assert on the ship the user looked at.

## 2026-11-07 — Capital guns: four bugs that only a film showed

- **Symptom.** The first capital-combat clip showed no fire at all, then shells only once they were near the pilot, then no recoil or flash ("Quiet underwhelming… only one shot I could see instead of 9").
- **Causes, one per layer:**
  - drone turrets picked targets within 250 u of the hull's centre, so a battleship could never engage anything outside its own hull;
  - `SwarmSpawner` inserted every entity into the interest grid without its radius, so spawned capitals were never "wide" and their turret angles never reached a viewer 5,000 u away;
  - the projectile box was a fixed 3,072 u, so a wide ship's shells were hidden until close;
  - drone projectiles carried the drone's internal id, so the renderer never matched a shot to its gun (no drone turret ever recoiled).
- **Lesson.** Every fighter-scale constant on the path from "a gun fires" to "a viewer sees it" breaks at capital scale (invariant #18). A green integration test that a hit LANDS proves nothing about what a viewer SEES: lock the client's view too (turret angles, shell positions, wire owner id), as `capitalEngagement.test.ts` now does.

## 2026-11-07 — "Jitter" was a one-tick ack bug, found from game-side ground truth (showcase capital clips)

- **Symptom:** the user saw jitter and jumpiness in the capital-gun clips, with every QA gate green.
- **Wrong turns first:**
  - "being hit causes corrections": disproved, 12 vs 13 with and without hits;
  - "server starvation": real only with two browsers + Vite on the laptop;
  - a dead-reckon "half step": an artefact of my sampler using its own clock instead of the game's frame time.
- **What found it:**
  - a per-frame pose trace from inside the client (drawn pose, physics state, tick, the game's own frame time; `pose-trace.json`);
  - a hostile audit of the capture chain.
- **Two real causes:**
  1. **Encode.** CDP screencast frames arrive out of timestamp order with noisy times, and the encoder used arrival order, so frames held and skipped about 5×/s. A late epoch-stamped frame also broke the clip's end. Fix: sort, snap to the 60 Hz grid (#325).
  2. **Netcode.** Every correction was exactly one tick of motion along the path, flipping back later. The worker applied a late input as an extra step without advancing the ack (`inputQueue.ts`): the pose one tick ahead of its `ackedTick`. Fix: one sim step = one acked tick. Corrections went from 9-61 per take to 0.
- **Rules:**
  - A camera-locked ship can't show its own jitter. Measure the world, or the game's own trace, not the followed ship.
  - A correction that is exactly v/60 is a tick-labelling bug, not a physics mismatch.
  - Time a sampled trace by the game's frame time, never the sampler's clock.

## 2026-11-07 — The idle server held ~2 GB: one physics worker per sector

- **Symptom:** showcase takes stalled 100-800 ms with no Chrome thread busy (a CDP trace showed no task over 30 ms), on an 8 GB laptop down to 212 MB free.
- **Measured** (`GET /dev/memory`, new): an idle dev server was 1,966 MB rss. 817 MB was the heaps of 21 physics workers, one per galaxy sector. A bare worker costs ~37 MB before any body: its own V8 isolate, an 894 KB bundle (half of it zod, pulled in through the ship-kind types) and the ship catalogue built at load.
- **Fix:** a worker pool (one worker per core, several sector worlds each). Rss 1,966 → 908 MB, worker heap 817 → 173 MB, 60 Hz kept. Test and showcase servers that only use test rooms boot no galaxy sectors (`EQX_GALAXY_SECTORS=none`): 268 MB.
- **Rules:**
  - A `worker_threads` worker is a whole engine. Count its floor before making one per entity.
  - A stall with no busy thread is the host (memory, paging, driver), not game code. Measure the process before profiling frames.
- **Not yet done:** the worker still loads zod and builds the whole catalogue; the main-thread heap (163-266 MB) is unexamined; the client side is unmeasured.

## 2026-11-08 — GPU-lit art: what only the in-game film showed

- **Context:** GPU-lit ships (`?shiplight=gpu`, docs/architecture/gpu-lit-ships.md) looked right in the art lab, then broke four ways in the game.
- **Findings:** a capital's own occluder shaded its other tiles and guns (hull rendered black); muzzle-flash lights placed at a shell's first-seen position sat past the barrels; data in side-by-side map slices blended at far mip levels (guns dark, then beaded when the cap was too low); a canvas atlas page premultiplies alpha and wipes data in alpha-0 texels.
- **Rules:**
  - Look R&D goes in the game behind a flag on a branch, not in a parallel renderer: the art lab lacked turrets, the game's effects, shields and sky, and the user called it "some weird parallel system".
  - Pin effect lights to the sprite that draws the effect.
  - Packed multi-slice textures need gutters at least 2^(highest mip level read).

## 2026-11-08 — A 3-rep exact Mann-Whitney can never reject at 0.05

- **Symptom:** every GPU-lighting A/B (#344–#346) came back GREEN at 3 reps per arm. A desktop re-check showed the verdict could not have been anything else.
- **Cause:** the exact two-sided Mann-Whitney's smallest possible p is 2 / C(n1+n2, n1): 2/20 = 0.10 at 3 v 3, 0.057 at 3 v 4, 0.029 at 4 v 4. With RED requiring p < 0.05, a 3-rep run is GREEN for any effect, however large. Odd rep counts also gave one arm the warmer second slot more often, and the laptop's same-code spread reached ×2 on hitches.
- **Fix:** `perf/verdict.ts` gives RED / GREEN / INCONCLUSIVE. GREEN needs the sample sizes to have been able to reach p < 0.05; a move over the thresholds that isn't significant, or that sits inside the A/A noise floor (`--noise-check`), is INCONCLUSIVE. `--reps` defaults to 8 and rounds odd counts up.
- **Rules:**
  - Before trusting "no significant difference", check the test could have found one: compute the minimum achievable p for your n.
  - "Not RED" is not "GREEN". A verdict needs a third state for "couldn't tell".
  - Measure the host's own same-code spread in the same session before calling a move a regression.

## 2026-11-08 — Heap-delta tests: a `vi.fn` on the hot path is the leak you measure

- **Context:** `pnpm test:gc` ran in no CI job and had 5 failures nobody saw for months. Two were stale fixtures (the damage-number "no sign" restyle `eca1f32c`; the selection/helm-course fields `98e76b32`/`8906d5bb` the `gameRafLoop` stub feedback lacked). The third looked like a hot-loop allocation regression: `gameRafLoop` retained 500–507 KB over 3000 RAFs against a 500 KB bound.
- **Finding:** the growth was the test's own mock. `isFullDiagMode` was a `vi.fn()` called every RAF; a `vi.fn` retains `mock.calls` / `results` / `contexts` / `invocationCallOrder` per call (~165 B × 3000 ≈ 500 KB). Its comment said "use a plain function", but the code didn't. Backed by a plain flag, the loop retains ~1–100 KB. No game code changed.
- **Rules:**
  - In a heap-delta test, nothing called per iteration may be a `vi.fn` (or any recorder). Use a plain function over a mutable flag; keep `vi.fn` for calls you assert on that happen rarely.
  - Before widening a heap bound, swap the mocks for plain functions and re-measure. Growth that vanishes is the harness.
  - A suite no CI job runs rots. `test:gc` now runs in the `gc-tests` job.

## 2026-11-08 — Coastal guns: the shells were fired, but no one could see them

- **Symptom.** In the coastal-defences gun-line test every battery fired (its magazine emptied, the battleship took hits), but the pilot's snapshots never carried a 40.6 cm or 80 cm shell.
- **Cause.** The projectile slice only sends shells inside the viewer's box, with an exception for a WIDE owner (a capital) in view. A coast gun is a small structure, so its 7,000 u shells vanished a few thousand units out — exactly the "only seen near the pilot" bug the capital round fixed for ships.
- **Fix.** A structure in the viewer's interest sends its shells too (`SnapshotBroadcaster`), locked by `tests/integration/sectorRoom/coastalDefences.test.ts`, which now asserts the pilot sees every calibre.
- **Lesson.** Same as the capital round: "it fired" and "a viewer sees it" are separate claims. Any new long-range shooter (ship OR structure) needs the view locked, not just the hit.

## 2026-11-08 — Melee corrections: the drone collision body is on the wrong timeline (WS7.1, fixed)

- **Symptom:** the `pack-battle` and `new-effects` showcase shots (both `feel-test-25`, a hostile 25-drone pack) failed the pose-trace gate on a fast desktop with the server at 60 Hz: 4–14 prediction corrections per take (max 2). Other shots: 0.
- **Not host starvation.** A browser probe (own ports, the shot's input script, the pose gate's 0.3 u onset rule) found every onset within ~30 u of a drone hull, and the one take with no local contact had zero corrections.
- **Cause:** the local ship is predicted AHEAD of the server (inputTick ≈ serverTick + lead), but a drone's predWorld body is the kinematic follower posed at the DISPLAY-DELAYED interpolated pose (now − 100 ms; `ColyseusClient.updateMirror`). So the predicted ship meets each drone where it was ~(100 ms + lead) ago, the server meets it where it is, the contacts differ, and the next snapshot corrects the ship. The replay can't help: it re-runs against the same lagging bodies.
- **Not the cause (measured):** `collision_resolved` overwriting the local ship's velocity. Dropping it in-page gave 2 / 6 / 1 / 9 onsets per take, inside the noise of 8 / 9 / 7.
- **Evidence for a fix direction:** an in-page patch that dead-reckons each drone body to the tick being predicted (latest server pose + v·(tick − poseTick)/60, re-seated at ackedTick+1 before the replay) took the shot from mean 6.4 onsets per take (1 of 8 takes within the gate) to 1.9 (8 of 10). The deterministic model in `tests/scenarios/meleeDroneContactPrediction.test.ts` agrees: peak contact correction 16 u → 1.9 u.
- **Why it isn't shipped:** it makes the collision body lead the drawn sprite by ~(100 ms + lead)·speed, against the documented render == collision rule for the follower (src/client/CLAUDE.md), and the local hitscan rays test predWorld bodies. Options to decide between: (a) collision on the predicted timeline, sprite delayed (classic, the patch above); (b) also draw drones near the local ship on the predicted timeline; (c) accept contact corrections and exempt contact frames from the showcase gate. The residual ~1–2 u after (a) is the follower being re-posed every frame, which throws away the client's own push on the drone.
- **Rules:**
  - A contact between a predicted body and an interpolated one is resolved on two different timelines. Any correction that only happens near another entity is this, not the network.
  - Before blaming a "second correction path", A/B it: switch it off in-page and count.
- **Decision and fix (user: "I don't want two systems, it should be one system and paradigm"):** option (a), done as ONE path rather than a drone-specific dead-reckoner. Drone and scrap bodies now take exactly the route remote player ships always took: `preResetRemoteShips` anchors them to their latest server state on each snapshot (`anchorRemoteSwarmBodies`, from the pose ring at `snap.serverTick`), and the replay + `tickPhysics` step them forward. The per-frame follower is gone. Sprites still draw the interpolated pose; local beam / hit-prediction rays test drones and scrap at the drawn pose (`DisplayPoseHitscan`), the pose the turret aims at.
- **The residual went too.** Because nothing re-poses the body per frame, the local ship's own push on a drone survives until the server's answer, as on the server. Model: peak 16 u (follower) → 1.9 u (re-posed dead-reckon prototype) → 0.06 u (unified path); scrap 17 corrections → 0.
- **Rule:** one collision paradigm for every remote moving entity: predWorld on the predicted timeline from the latest server state; rendering is a separate, per-type choice. A new moving entity kind joins `isRemoteMovingSwarmKind`, not a new path.
- **Lock:** `tests/scenarios/meleeDroneContactPrediction.test.ts` (production anchor within the pose gate, drones and scrap; the retired follower kept as the failing contrast).

## 2026-11-08 — A unit test killed a live perf run (misspelt env override)

- **Symptom:** a `perf:scenes` self-test lost its base arm mid-run ("fetch failed", then ERR_CONNECTION_REFUSED on 5373) the moment `vitest run showcase` started in the same checkout.
- **Cause:** `showcase/tools.ts` read `process.env['EQX_SHOWCASE_pidFile()']`, a find/replace slip for `EQX_SHOWCASE_PID_FILE`. The reap test's temp-file override was ignored, so `reapStale()` read the real `showcase-out/.showcase-pids.json` and killed every live process the perf runner had tracked there (2 servers, plus its own test child: "expected 3 to be 1"). The same file's writes also crashed with ENOENT on a fresh checkout (no `showcase-out/`).
- **Fix:** correct the variable name; every pid-file write creates its directory; each entry records its owning run, and `reapStale()` never kills the children of a run that is still alive. Locked by `tests/unit/showcaseReap.test.ts`.
- **Rules:**
  - A test that kills processes must prove its isolation override took effect (assert the temp file is the one written) before it kills anything.
  - Shared state files (pid lists, ledgers) record their owner; a reaper checks the owner is dead.
  - Bulk find/replace on identifiers can rewrite string keys too. Grep env-var names after a rename.

## 2026-11-08 — Gate on counts, not timings: what makes a count really host-independent
Commit: perf/count-budgets (plan machine-independent-perf WS3)

The laptop's timings were mostly host noise, the desktop isn't always there, and a hosted runner failed a "≤ 2 ms" unit test at 2.07 ms with no code change (convoyBudget, PR #352). So the per-PR perf gate is now COUNTS: server work per tick (bodies, AI agents, swarm records/bytes, entities per snapshot) and client draw calls / display objects / uploads / atlas pages. Four things a count needed before it stopped depending on the machine:

1. **Window on scene ticks, not wall time.** The scene script is tick-driven; a wall-clock window on a slow host covers an earlier part of the scene. Both gates read at fixed scene times.
2. **Pin adaptive quality.** `EffectsBudget` drops tiers when frames are slow, so a slow host draws fewer effects and "improves" the count. `?perfcounts=1` pins High.
3. **Same rasteriser everywhere.** SwiftShader (`--use-angle=swiftshader --enable-unsafe-swiftshader`) on every host, at 960×540 CSS with a 0.5 device scale, so a 2-core runner still renders 20+ frames in the window.
4. **Count frames on the renderer, not on `update()`.** The worker's Pixi ticker renders independently of the mirror updates; draw calls are closed per frame on Pixi's `postrender` runner.

What still varies is the SCENE: combat outcomes differ run to run (wide-view ended with 50 ships one run, 135 another), so display objects and close-up draw calls carry a real spread. That is not host noise, but it widens the budgets; contacts per tick (±25 % on one machine) stayed print-only.

CPU time is NOT a fix for noisy timing here: the room's tick loop is a `setImmediate` spin, so process / main-thread CPU reads ~100 % busy whatever the tick does. `process.threadCpuUsage()` sampled around `update()` is the only meaningful main-thread figure, it needs Node ≥ 23.9 (CI runs 22), and Windows rounds it to ~15.6 ms. Print-only.

Unit tests: convoyBudget now gates candidate checks per planning pass (988, deterministic; budget 1235) and prints the time; the Reconciler "replay under 50 ms" now counts physics steps (≤ 128).

## 2026-11-08 — `--base HEAD` measured the perf-base worktree's own HEAD

- **Symptom (found reading the code while building the phone lane):** `pnpm perf:scenes --base HEAD --head-params ...` is the documented way to A/B one switch on one build, but `prepareBase` ran `git checkout --detach HEAD` *inside* `.claude/worktrees/perf-base`. There `HEAD` is that worktree's own commit, so after the first run the base arm stayed where the worktree was created while head moved on. A "same build" A/B could have been two builds (the ledger's per-arm SHAs show it).
- **Fix:** both runners resolve the ref to a SHA in the calling checkout (`git rev-parse --verify <ref>^{commit}`) before touching the worktree.
- **Rule:** a symbolic ref handed to `git` in another worktree means something else there (`HEAD`, `@{-1}`). Resolve refs where the user typed them.

## 2026-11-08 — The GPU-lighting phone defaults have no evidence yet

- **Context:** GPU lighting went default (#344–#346), phones on Medium/Low, on 3-rep A/Bs (laptop and phone-proxy) that could never go RED (entry above). Whether it costs frames on weak hardware is open, and the desktop (not a target platform) can't answer it.
- **Now:** `pnpm perf:phone` runs the same 8-rep A/B on a real phone over adb; `pnpm perf:scenes --device phone-proxy --cpu-rate 2` is the no-phone fallback. Commands and the decision rule: `docs/architecture/gpu-lit-ships.md`, "Open question: cost on weak hardware".
- **Rule:** a default that "passed perf" must cite a ledger whose verdict could have failed (≥ 4 reps per arm, on the machine class it targets).

## 2026-11-08 — `lsof -ti tcp:PORT` lists the CLIENTS too: `killPort` killed its own caller on Linux
Commit: perf/count-budgets (PR #356)

`perf:counts` died with exit 137 on the first CI run, right after its last scene. `CaptureServers.stop()` → `killPort()` ran `lsof -ti tcp:3167 | xargs kill -9`; without `-sTCP:LISTEN`, lsof also lists every process holding a CLIENT connection to that port, and the runner had a keep-alive connection open from polling `/dev/perf`. So it SIGKILLed itself. Windows (`netstat … LISTENING`) never had the bug, which is why local runs were fine. Fix: `lsof -ti tcp:PORT -sTCP:LISTEN`. Rule: any "kill whatever is on port N" must match listeners only.
## 2026-11-08 — Turning solar-system sectors on by default

- **Context:** W1c flipped `EQX_SOLAR_SECTORS` to on. Unit tests, integration tests and a 10-minute live-galaxy soak (`scripts/soak-galaxy.ts`) were run with it on and off.
- **Findings:**
  - Three integration specs failed only with it on. Two were a real bug: arrival placement for a sector with no solar pockets fell back to `SECTOR_PLAYABLE_HALF_EXTENT`, now ±200 km, so test-room haulers spawned 190 km out and never docked. The third (elites) was a test parked at Home while elites now play out in the battle-zone pocket.
  - `sectorSpace.measure.test.ts` wrote `scale-1.json` regardless of mode, so a solar run silently overwrote the committed classic ledger. It now writes `solar.json`.
- **Rules:**
  - A fallback for "no pockets" means the classic sector (`HOME_POCKET_HALF_EXTENT`), not the current extent.
  - A measurement that writes a ledger file must key the file on every switch that changes what it measures.
- **Soak memory readings (same day):** without a forced collection the physics-worker heap appeared to climb from 190 to 374 MB in 5 minutes with solar on. After a forced collection (`/dev/memory?gc=1`, server started with `--expose-gc`, as `scripts/soak-galaxy.ts` does) it stayed flat at about 150 MB. V8 collects lazily, so per-tick garbage looks like growth. Rule: judge a memory trend only from post-collection readings.

## 2026-11-08 — 14 feature specs "broke" when their deadlines became real

- **Context:** #310 (23b15fb0) moved 126 `waitForFunction` `{timeout}`s out of the arg slot, so their deadlines finally applied. A batch of feature specs went red; the desktop verification proved one (`beam-appears`: 6/6 pass on the parent, 6/6 fail after).
- **Causes, spec by spec (each measured, not guessed):**
  - **Acting behind the loading curtain** (beam-appears, fence-hits, fx-turrets, gate-fly-through): the join helpers returned on `ship-count > 0` while the curtain was still up (~2.4 s more). Input is dead and the ship is untargetable until it lifts. Fix: `launchTestClient` / `launchGalaxyTestClient` now wait for play by default (`waitForInPlay: false` opts out for specs that watch the curtain).
  - **The test asserted against old tuning:** missile-frigate (cooldown 180 → 90; it now reads the catalogue); energy-bar (a scout's bolts drain 12/s and regen is 12/s, and in the 10× room regen is 120/s, so the bar never fell — now an interceptor at 1×); auto-fire (the 150-hull fighter died to the "short" manual burst plus the auto-fire that took over, so the beam's drop-then-return never happened — now asserts on server `fire_received` after release).
  - **The test's own geometry was stale:** interceptor-beam compared the drawn beam to the ship NOSE; the beam starts at an offset wing mount (a constant ~16 u "detach" on a correct build). It also joined the live `sector` room, whose drones killed it mid-coast.
  - **Node, not the game:** machined-art's nebula test did `await import('../../src/…/depth')`; on Node 22.6+ that goes to Node's strip-only TypeScript loader, which rejects parameter properties. Now the maths runs in the browser through Vite.
  - **A real game gap** (wave-attack): `warp_warning` is a one-shot broadcast to the room's occupants at the time. Once Phase 8 dropped the owner-presence gate, the wave fired 2.7 s before the owner joined and the banner never showed. A real pilot arriving mid-approach had the same problem. The server now replays live inbounds on `client_ready` (`IncomingRegistry.forEachInbound`). Its next step ("a drone hits a structure") passed only when a drone RAMMED the base: the room's `peacefulDrones: true` gave the wave's own bots the passive brain, so they never fired.
- **Rules:**
  - A deadline that "never applied" hid every one of these. When a lint or harness fix makes waits real, expect old specs to surface stale assumptions, and triage each from measurements.
  - A test helper that says "joined" must mean "can act": wait for play in the helper, not in every spec.
  - Read tuning from the catalogue in specs, never copy a number.
  - A one-shot broadcast needs a replay path for whoever arrives later.

## 2026-11-08 — The showcase filmed a paused game behind every menu (ticker pause keyed on webdriver)

- **Symptom:** the `trade-deal` showcase shot failed the smoothness gate (~34 fps, 1.2–1.5 s frame gaps). The pipeline doc blamed the Trade tab "blocking the main thread ~1 s".
- **Cause:** `App.tsx` stopped the Pixi ticker while a drawer or the galaxy overview was open whenever `navigator.webdriver === true` (the 2026-05-13 §6 CDP-starvation workaround for drawer E2Es). The showcase recorder is Playwright, so it met the same condition and filmed a paused game.
- **Fix:** the pause is keyed on an explicit flag only the E2E harness sets (`localStorage.eqxE2ePause`, written into the e2e projects' storageState by `global-setup.ts`; or `?e2ePause=1`). See `src/client/app/automationTickerPause.ts`.
- **Rules:**
  - Never infer "this is a test" from `navigator.webdriver` for behaviour that changes what is shown: the recorder, perf runs and the netgate are automation too. Use an explicit flag the harness sets.
  - Before profiling a recorded stall, check whether automation-only code is running in the recording.

## 2026-11-10 — Showcase clips judder at ~25 fps while QA said 60 (ffmpeg concat time base)

- **Symptom:** take QA reported "60.1 fps, worst gap 23–34 ms", but a frame-difference count of the encoded clips found ~24–26 different frames a second (pack-battle: 395 repeats in 720 frames, a repeating 2/3-slot hold).
- **Cause:** not the game and not the capture. The raw screencast frames of capital-guns-fighter were 1321 different JPEGs in 22 s (60.0/s; the page's rAF also 60.0/s). The encode lost them: the concat demuxer opened each JPEG with the image demuxer's default 25 fps time base, so each `duration 0.016667` rounded to 0 or 0.04 s (ffprobe pts 0, 0, .04, .04, .08, .08, .12, .12, .12 …) and `fps=60` kept one frame per 40 ms.
- **Fix:** `option framerate 60` on every concat entry (`CONCAT_FRAMERATE` in `showcase/compositor.ts`). The same shot re-filmed: 60.0 different frames/s in the clip (was 25.6).
- **Rules:**
  - A frame-rate gate must count DIFFERENT frames, at the output, not frames that arrived at the input. Take QA now records `uniqueFps` (capture) and `encodedUniqueFps` (what reaches the encode) and gates both.
  - When feeding images to ffmpeg's concat demuxer, set the per-file framerate: a `duration` is rounded to the file's time base.

## 2026-11-10 — Death froze the frame: the build palette cold-mounted in the destroy-message task

- **Symptom:** a 50–67 ms stall (3–4 frames at 60 fps) exactly when the local ship dies and the client flips into spectator (`pack-battle` 0.90 s, `capital-guns-fighter` 14.47 s; one 72 ms long frame attributed to Colyseus `onMessageCallback`).
- **Cause:** `killEntity` (run inside the `destroy` message handler) calls `setPilotMode('spectator')`. React flushes that Zustand update in the same task, and the desktop `BottomControlPanel` went from `return null` to ~40 MUI `Tooltip` cells: **864 components mounted, 2,228 rendered** in the first 300 ms, a ~70 ms React task on the death frame (headless, `worker=0`). Not the explosion, not texture creation.
- **Fix:** the palette is mounted for the whole desktop game and hidden (`display: none`, `data-panel-mode="hidden"`) while piloting; cells are a memoised `BuildCell` with hoisted per-state `sx`. Same session, 4 reps each: React task on the death frame 67–79 ms → 8–12 ms; death-frame LoAF 164–188 ms → 103–119 ms (this host's steady frames are ~95 ms under the CPU profiler); components mounted on death 864 → 21.
- **Rules:**
  - Anything that appears on a gameplay event (death, lock, level-up) and holds more than a handful of MUI components is pre-mounted and toggled, like the drawer's `keepMounted`. A store flip inside a message handler renders inside that handler's task.
  - Measure with `tests/perf/death-spectator-hitch.spec.ts`: it stubs `__REACT_DEVTOOLS_GLOBAL_HOOK__` to count components rendered and mounted per commit (skip subtrees whose `child` equals `alternate.child`, or untouched fibers read as mounts). The count lock was `BottomControlPanel.test.tsx` "the spectator flip inserts no DOM"; the hotbar and that test were later deleted when building moved into the Build sidebar, which the flip never opens.

## 2026-11-11 — A shell moved once per room update but aged by the worker tick

- **Found while building shells-as-events slice 1.** `ProjectilePipeline.advance()` runs once per `SectorRoom.update()`, but `serverTick` is the physics worker's counter read from the SAB, which can skip or repeat a tick when main thread and worker drift. The Euler step (`x += vx · DT`) moved a shell once per update while its lifetime (`serverTick − birthTick ≥ maxTicks`) counted worker ticks, so a shell's pose was a function of how many updates ran, not of time. Any client that draws a shell from its spawn event (`shellPoseAt`) would drift from where the server hit-tests it.
- **Fix (event shells only):** each advance sweeps to the closed-form pose at `serverTick + 1`. A skipped tick makes the step longer (still swept, no tunnelling); a repeated tick makes it zero. Bolts keep the Euler step. Lock: `ProjectilePipeline.shellEvents.test.ts` (updates that skip and repeat ticks stay on `shellPoseAt`).
- **Rule:** anything both sides compute from a tick (a pose, a countdown) must be a function of `serverTick`, never of how many times a loop ran. The unit parity test (`shellFlightParity.test.ts`) could not see this because it advances exactly one tick per call.

## 2026-11-11 — Turret recoil never fired after a frame hitch (fx-turrets quarantine)

- **Symptom:** `fx-turrets.spec.ts` "auto-fire kicks the gunship's guns" never saw `turretShots` count. The quarantine note blamed the drone dying before the guns were drawn; joining in MAN and switching to AUTO after the bake still failed.
- **Cause:** headless Chrome draws the Machined scene at ~3 fps, so a 1,600 u/s bolt is first seen ~1,000 u past its muzzle, and `MountVisualManager.noteShotNear` only matched a shot within ~120 u of a gun tip. A player hits the same after any frame gap over ~75 ms: every shot fired in that gap loses its recoil, flash and heat.
- **Fix:** when no tip is close, trace the shot back along its own velocity (up to 1.5 s of flight) and kick the gun whose tip lies on that line, nearest behind the shot. Lock: `MountVisualManager.reactions.test.ts`.
- **Rule:** a renderer match keyed on "first seen near X" must survive a long frame. Measure the test page's real frame rate before blaming game timing (a 1 s rAF count in `page.evaluate` is enough).

## 2026-11-12 — Some files have MIXED line endings; a small edit can rewrite hundreds of lines

- **Symptom:** a 31-line edit to `src/client/net/ColyseusClient.ts` showed as 895 changed lines. `git ls-files --eol` reported `i/mixed`: the committed file has 432 CRLF lines out of 6,752. The Edit tool rewrote the whole file as LF; `git checkout` / `git show >` produce all-CRLF; either way the commit would churn every untouched CRLF line.
- **Trap:** in Git Bash, `grep -c $'\r'` reported 0 CRs on these files, so "compare CR counts" (the 2026-11-11 handoff advice) says nothing is wrong. `tr -cd '\r' < f | wc -c` counts correctly. A shell `printf` of that advice wrote a real carriage return into this file once (git then called it binary): write such text from a script, not `printf`.
- **Rule:** before every commit, compare `git diff --numstat` with `git diff -w --ignore-cr-at-eol --numstat`. If they differ, rebuild the file from `git cat-file -p HEAD:<path>`, keeping each unchanged line's original bytes, and only add your new lines. For a one-line change to a mixed file, edit it with an exact byte-level replace (read and write as latin1) instead of the Edit tool.

## 2026-11-12 — Under load, missiles and bolts slowed down; the E2E event ring hid it

- **Symptom:** the quarantined `missile-frigate-homing` E2E: heat-seekers never reached a target 1,000 u away in 7 s, and an expiring missile was never seen. A probe showed missiles flying ~150-180 u/s, not 400.
- **Cause 1 (game):** the E2E server runs the whole galaxy (21 sectors, director bots, NPC bases). On the laptop the room loop ran at ~25 Hz and the physics worker (one for every room) at ~34 Hz, itself behind real time, and missiles and bolts moved ONE 1/60 s step per room `update()`. Under load they slowed down relative to the ships. Fix: step by elapsed worker ticks (`max(1, n)`, capped at 30); naval shells already did (closed form). The general fix is the shelved time-scale plan.
- **Cause 2 (tests):** `/dev/events` is ONE 500-entry ring for every room, which held only ~2-3 s of history, so a spec polling for a lone event (or starting to poll after a slow `ctx.close()`) missed it. Fix: `GET /dev/events?tag=` filters over the whole ring server-side, and the Playwright server runs with `EQX_DEV_EVENTS_MAX=5000`. Poll for rare events with `tag`, and start polling BEFORE the slow step that precedes the event.
- **Not fixed by that:** the whole simulation still runs at ~0.57× real time on that host (a missile's 6 s lifetime took 10.6 s), the unmanaged time dilation the shelved time-scale plan covers. Specs that assume 60 Hz wall-clock (`impact-only`) fail there.
- **Also:** on the main-thread renderer in headless Chrome a click or key press can take seconds (`fence-hits`: 2.8 s per Space press, `break-in`: a click past a 5 s cap). Prefer AUTO / state over synthetic input, and hold an input until its effect is observed rather than for a fixed time.

## 2026-11-12 — A clip "chugged like crazy" and every check passed it

- **Symptom:** the owner watched the re-filmed long-guns clip and saw the zoom-out chug. The take QA said 60 different frames a second (worst gap 45 ms) and a hostile reviewer found "nothing broken".
- **Cause (game):** the wheel-zoom ease (`Camera.tickInner`) snapped to its target once within an ABSOLUTE 0.001 of it, written for a 0.15 zoom floor. A battleship's gunnery floor is ~0.0085, where 0.001 is ~12 % of the scale: the end of every notch landed in one frame, then the camera stood still until the next notch. Fix (#474): a relative threshold. **A threshold in scale units is a bug once the range grows; make it relative.**
- **Why QA missed it:** "different frames" compares bytes, and the HUD text (lock %, countdowns) changed while the world was frozen. **Why the review missed it:** it was briefed for misplaced things in 10 fps frames, which cannot show motion.
- **How it was found:** consecutive-frame PSNR at 60 fps on the clip (`ffmpeg -lavfi "[0:v]split[a][b];[b]trim=start_frame=1,setpts=PTS-STARTPTS[c];[a][c]psnr=stats_file=psnr.log"`, run from the log's folder because a Windows drive colon breaks the filter argument): near-identical frames (> ~55 dB) clustered in the zoom. Then the game without recording (`?perfprobe=1`, `__eqxPerf`): frames a steady 16.7 ms, so not the renderer's cost. Then the camera scale logged every frame: steps of 17 14 … 3 **30** 0 0 0. Measure the motion itself, not the frame clock.
- **Rule:** see "Smoothness gets its own check" in the root CLAUDE.md showcase section.
- **Probe gotchas:** `page.evaluate` of a closure compiled by tsx fails with `__name is not defined` (pass a string). Returning a Pixi `ObservablePoint` from the page serialises its scene-graph links and hangs; return `.x`.

## 2026-11-12 — Capitals passed through each other: Rapier loses big-hull contacts at depth, and caps push-out at ~10 u/s
Commit: fix/capitals-collide-solidly

Owner: "They absolutely should collide by design." In a clip a heavy cruiser under thrust stayed inside an NPC battleship for ~7 s, and a capital spawned inside another stayed there for a whole take.
- **Two separate Rapier limits, both about scale.** (1) Between two multi-thousand-unit convex hulls (round or plain, shields up or down) the narrow phase reports a contact on the first step of a deep overlap and **no contact points** from the next step on, with nothing moved. A 100× smaller copy of the same hull resolves fine, and `lengthUnit` does not help, so it is a precision limit of the polygon contact at these coordinates, not the shape. Two heavy cruisers posed 350 u deep stayed 349 u deep for 6 s. (2) Where a contact survives, position correction is capped at `normalized max corrective velocity × lengthUnit` ≈ 10 u/s per contact (not exposed in the JS bindings), and the bodies fall asleep partway: a 350 u box overlap was still 332 u deep after 2 s.
- **Why not raise `lengthUnit`:** it fixes only (2), and it is global: it also raises every body's sleep threshold (×100 ⇒ ~40 u/s), so slow fighters and drifting asteroids would freeze.
- **Fix:** a capital-only pass after every fixed step (`physics/capitalOverlap.ts`, run by `PhysicsWorld.tick`, so the server worker and the client predWorld run it identically). Pairs of capital bodies whose real hulls overlap past a skin are moved apart along the SAT axis (bounded per tick by `shipTuning.overlapMaxStep`) and lose their closing speed along it. Non-capital bodies are never registered, so fighters are byte-identical (`World.capitalContact.test.ts` pins Rapier's global parameters and a fighter ram's exact trajectory recorded before the fix).
- **Lesson:** at capital scale, check that Rapier still HAS a contact (`world.contactPair` → `numContacts()`), not only that collision is on. A contact on the first step proved nothing.
## 2026-11-12 — A flying capital "jittered": the speed zoom breathed

- **Symptom:** the capital-guns-fighter clip (a heavy cruiser on the follow camera flying at a battleship) "jitters a bit". Take QA: ship wobble p99 0.99 px against 0.01 px on the other capital takes, with 0 prediction corrections. The pose trace showed both drawn poses smooth (< 0.06 px residual a frame), so it was not prediction, interpolation or the hulls' overlap.
- **Cause:** the speed zoom-out (C3). `stepSpeedFx` eases the zoom from a raw per-frame speed, and `PixiRenderer` measured it as (camera centre change) / (`performance.now()` change). The centre moves by the ship's drawn pose, resolved at `mirror.frameTimeMs` in steady 16.7 ms steps, while the renderer clock stepped 15-31 ms, and at that point of `update()` the centre is still last frame's. The raw speed swung ±15-60 % a frame; the zoom breathed ~0.3 % of the scale (~2 px at the screen edge, ~1 px at a capital's hull ends). Ships at rest have no speed and no breathing, which is why only this take showed it.
- **Fix:** `render/camera/speedFxSample.ts`: while following, sample the followed sprite at the mirror's frame time; the camera centre at the renderer clock only when nothing is followed. Replay of 6 s of the real take: 2.4 → 0.15 px p99 at the screen edge (`speedFxSample.test.ts`).
- **Rule:** never divide a pose delta by a different clock than the one the pose was resolved at. The cinematic director learned the same thing (`IRenderer.frameTimeMs`); any new velocity estimate in the renderer reads it too.

## 2026-11-12 — "Turrets home while reloading" was hostility decaying mid-reload

- **Report (integration probe, showcase-capital-duel):** after its first 16" volley the battleship's turrets slewed back toward home at 4°/s during the 30 s reload, "although the target is still there, still locked and still hostile".
- **Cause:** not the reload. The fight was started by ONE `test_aggro` and the pilot never fought back, so the battleship's hostility expired 30 s after the cue (`FORGET_TICKS`, the owner's rule: 30 s after the last hit on the drone or the end of the pilot's last lock on it). The volley lands at ~18-28 s, so the decay falls inside the reload; the NPC lock drops on the next lock step, and the turret, now with no target, goes home. Sampled per second: tracking held through the reload until the tick `hostileTo` emptied, then homed. The aim path (`tickCapitalMounts`, `tickPlayer`, the client's `fcTickMountAngles`) never reads a reload.
- **Locks:** `tests/integration/sectorRoom/turretsTrackWhileReloading.test.ts` (keeps hostility alive and checks it on every sample, so the test can't pass vacuously) and `tests/unit/turretsTrackWhileReloading.test.ts` (NPC capital + player turret). Both fail with a mutation that homes a reloading turret.
- **Rule:** before calling a turret's homing a bug, log hostility and the lock per sample. A one-shot `test_aggro` lasts 30 s, which is shorter than a 16" train-and-reload cycle.

## 2026-11-12 — "Full-screen hairlines" in capital clips were the background grid, flickering at sub-pixel width
- **Symptom:** faint bluish one-pixel lines across the whole screen, at a new place on most frames, flickering on and off (capital-turrets clip; reviewers guessed a debug guide or a broken tracer).
- **Found by:** scanning the clip frames for full-width rows and full-height columns. They formed a lattice: lines every ~60 px, every 5th one brighter, so the 500 u / 2500 u `BackgroundGrid` at camera scale ~0.12. All the rows lit on the same frames and vanished together. The lines were hidden under hulls, so they were not drawn on top.
- **Cause:** the grid stroked `width: 1` in world units. At a capital zoom (0.01-0.15) that is a 0.01-0.15 px quad, and the GPU lights a pixel only when the quad covers its centre. So the lattice showed up as hard 1 px lines on some frames and dropped out on others as the camera moved by sub-pixel amounts. At the battleship floor the 500 u tier is ~6 px apart: a hatch whenever it drew.
- **Fix:** grid strokes use `pixelLine: true` (one device pixel at any zoom). A tier fades out below 8 px screen spacing (`gridTierAlpha`). Lock: `BackgroundGrid.hairline.test.ts`.
- **Rule:** any world-space stroke that must stay visible at the capital floors needs a screen-space width (`pixelLine`, or width ÷ scale). A fixed world width goes sub-pixel and flickers.

## 2026-11-12 — Shells left barrels that weren't drawn there: spectating froze NPC turrets

- **Symptom:** in the capital-turrets clip a battleship's 16" shells left points and flew directions ~45-60° away from its drawn barrels (forward turrets drawn toward the bow, shells aft of the beam).
- **Measured:** the server is self-consistent (shell origin = server barrel tip, heading = server barrel angle, 0.0 error), and the snapshot `drones[].mountAngles` match it to 0.3° before and after the pilot spectates. In the browser, `mirror.swarm[..].mountAngles` froze at the moment of Spectate for 40 s while the hull kept moving.
- **Cause:** `ColyseusClient.handleSnapshot` applied the drone slice (`applyDroneMountAngles`, also hostile / hp / charging / warp) only inside the own-active-ship branch, after the reconciler gate. A spectator has no own ship, so every NPC turret stopped where it was, while naval shells (events, not the snapshot) kept leaving the real barrels.
- **Fix:** apply the drone and asteroid slices for every recipient, before the own-ship gate. Locks: `ColyseusClient.spectatorTurrets.test.ts`, `tests/e2e/spectator-npc-turrets.spec.ts`.
- **Rule:** a snapshot slice about OTHER entities must not sit behind an own-ship gate. Spectators and not-yet-reconciled pilots still watch the world.

## 2026-11-12 — Wreck pieces "barely drifted": the tiled pieces cancelled their own push

- **Symptom:** a filmed heavy-cruiser break-up kept the hull's outline with hairline gaps for 6 s; cracks spread over ~60 % of the hull; the bow split lengthwise.
- **Cause (drift):** the push was ~20–60 u/s away from the kill point, and the pieces tile the hull exactly with default collision groups. A piece pushed from the kill point drove into its slower neighbour; the contacts traded the push away (nearest piece 60 u/s, farthest 76 u/s after 2 s). The kill point itself was right (a real-shell integration test matches the impact to the float).
- **Cause (spread):** a 1/d² seed falloff has a long tail on a long thin hull, and a Voronoi bisector between two seeds at the same station across a narrow beam runs down the keel to the hull's end.
- **Fix:** `WRECK_COLLISION_GROUPS` (pieces never collide with each other), a push fastest at the kill point from `shipTuning` (#18); fracture v5 (1/d⁴ falloff, a metric stretched along the keel, a keel-wise seed spacing away from the kill point).
- **Rule:** bodies spawned touching each other with diverging but unequal velocities will collide; give a break-up's pieces their own collision group, as scrap has.

## 2026-11-12 — Wreck pieces lost the hull art only in the player's look

- **Symptom:** in a filmed take the lit hull turned into flat dark-grey pieces at the break; the S3 E2E said every piece was textured.
- **Cause:** the player look is GPU-lit art (`shiplight=high`), whose frames are data pages of UNLIT maps that only the lit shader turns into a hull. The pieces drew the raw albedo slice through the default shader. Automated browsers default to the BAKED look, so the E2E never ran the path players see.
- **Rule:** a renderer feature that draws ship art must have a case with `shiplight=high` (and assert what draws, e.g. `artStats().wreckLit`), not only the automation default.

## 2026-11-12 — The newest-wins snapshot coalescer dropped a wreck descriptor

- **Symptom:** wreck pieces appeared 1.2–3.6 s after a kill under slow frames, too late for the break-up explosion (an intermittent `wreckBreaks: 0`).
- **Cause:** `wrecks[]` is not full-state on every snapshot (it rides a few after a change, then 2 Hz). Coalescing keeps only the newest snapshot per frame, so the one carrying it was dropped.
- **Fix + rule:** the coalescer carries a dropped snapshot's `wrecks` forward. Any snapshot field that is absent-means-no-change must be carried forward the same way (the DataChannel byte coalescer still has this gap).

## 2026-11-13 — Two features built in parallel: wreck glow and blasts ran on the wall clock

- **Symptom (code review while landing the money-shot polish onto time scale):** the polish branch predated the time-scale lint wall. Its break-up blasts were spawned with `performance.now()` while `FxExplosions` ticks on `fxNow()` (lint caught it), and the cut-edge glow aged on the `now` of `updateSwarmSprites`, which is allowlisted as wall time because swarm poses interpolate on wall-stamped arrivals (lint could not catch it). In slow motion the glow would cool at full speed; at 4× it would linger.
- **Fix:** the renderer hands the updater its presentation clock (`ctx.fxNowMs = fxNow()`); wreck death clocks and the glow age on it, poses stay on the wall clock. Lock: `swarmSpriteUpdater.wreckArt.test.ts` "cools on the game clock".
- **Rule:** an allowlisted wall-clock file can still hold presentation timers. When a file is on the real-time allowlist for one reason (pose interpolation), anything else in it that animates must take the game clock explicitly. Scrap fade (`scrapBorn` in the same file) still uses the wall `now`.

## 2026-11-13 — Naval hit flash led the drawn shell: an event's FX must wait for the clock its object is drawn on

- **Symptom:** in the 4× capitals clip at 0.25×, a heavy cruiser's whole-hull red hit flash came ~0.3–0.5 s before the battleship's 16" shells were drawn arriving.
- **Cause:** `handleDamage` fired the flash, number, health-bar hit and spark when the `damage` message ARRIVED, but event shells are drawn at the display tick (`SHELL_DISPLAY_DELAY_MS` behind the server, plus RTT/2) and their burst waits for the display to reach the `shell_end`. Slow motion stretches that lead (it is game time).
- **Fix:** `net/navalHitHold.ts`. The damage event names no shell, so it is matched by position: a hit point on a live, unended shell's path is held; the `shell_end` (same server flush, same `bestHitX/Y`) gives it the hit tick, splash victims included; it is released the frame the display reaches that tick. Safety timeouts (300 game ms unmatched, 1.5 game s matched) so a lost `shell_end` never swallows the flash. State (HP, shield bit, hostility) is never held.
- **Rule:** when an object is drawn on a delayed clock (display tick, interpolation buffer), any one-shot visual about it must be released on that same clock, not on message arrival.

## 2026-11-13 — Capital break-up, heavy look: five lessons from four filmed rounds

- **"Breaks where it was hit" means no cuts away from the hit (fracture v7).** Every full-width cut away from the kill point reads as random slicing; many cracks at the kill point read as a comb of slivers. A primary crack through the hit, a crack about a beam either side, and at most one fan crack into each side gives 2–4 big chunks. Lock the look with shape tests (min width, max aspect, distance from the kill point, no near-parallel cracks under 0.45 beams); counting pieces does not catch it.
- **A push that falls off with distance converges along every ray.** Fastest-at-the-hit pieces drive into slower neighbours on the same ray; with piece-vs-piece collision off (2026-11-12) the bump became an overlap, and seeded spins hinged pieces at shared seams. Give every pair of neighbours a parting velocity along their shared cut at both ends (the cut separates them, so no overlap), then let pieces collide with colliders inset a hair. Separation speed adds up along chains of neighbours, so it only stays slow with a few big chunks.
- **Replace one drawn thing with another only when the new one is fully drawn.** The dying hull was removed on one signal while its wreck pieces waited on two others (binary pose, JSON descriptor) that arrive at different times and per piece. Hold the old visual until EVERY piece of the new one is drawn (hide early arrivals), with a deadline so a lost replacement never leaves a ghost.
- **While pieces are meant to read as one body, hits must treat them as one.** Later shells of the killing salvo land during the crack hold; a per-piece impulse bent the "still whole" hull. Inside the hold, apply hits to the whole wreck (v = v_com + ω × r); per-piece shoves only after the split.
- **Effects at the kill point hide under the kill blast.** A crack front paced evenly over distance and ripples placed "on the far part of the cracks" were still under the fireball on v7's short cracks. Pace and place presentation against the blast's covered radius, and draw glow only on the piece's own side of a cut (centred glow fills an opening gap and reads as a dark strip).
- **Never gate a polygon hit test on `rayHitsSphere`.** It returns null once the segment starts inside the circle and past its closest point; stepping shells then passed through the far half of capital hulls (three server paths, two client paths) and wreck pieces. Gate on `segmentNearCircle`.

## 2026-11-13 — Fire control: a per-pilot flag on a ship rule split the same gun into two lock times
Commit: fix/npc-lock-parity

The 2026-11-10 "heavy guns lock small targets slowly, never impossibly" rule was implemented as an opt-in input flag (`LockInputs.neverImpossible`) set only by the player `LockSubsystem`. NPC lock paths (`NpcLockSubsystem`, the capital turret's structure lock in `WeaponMountTicker`) never set it, so a battleship's 16" locked a still fighter 5 km out in ~38 s for a player and never (Infinity) for an NPC. The owner's rule is "Ships turning, acceleration, weapons, everything is related to the ship, regardless of pilot"; asked about locks: "Same rule as players — an NPC's heavy gun locks a small fast ship slowly, but always gets there in the end. It's the same ship and the same gun, so it gets the same lock."

Fix: the flag is gone. `lockSeconds` keys the rule on what the shooter IS, not who flies it: a heavy (`absRange`) gun under ship tuning skips the `maxSeconds` gate; fixed batteries keep their own rule through their own tuning (`clampAtMax`). Lesson: when a rule belongs to a ship, gun or structure kind, express it in the kind's data or tuning, never as a flag one caller remembers to pass; a second caller silently gets the old behaviour. Lock: `tests/unit/npcLockParity.test.ts` (same kind + gun + target ⇒ same lock time, and the NPC capital then fires).

## 2026-11-13 — Ram damage keyed on mass difference ignored speed and angle

- **What happened.** The 2026-06-12 fix for "ram damage too high" made damage proportional to `(mOther − mSelf)/(mOther + mSelf)` times a speed factor on |relative velocity|. Two equal ships then dealt 0 at any speed, and a glancing scrape counted the same as a head-on hit. The owner: "You're telling me speed and angle of attack have no bearing? Wtf?!"
- **Fix.** Damage is now the impact energy along the contact normal, `½·μ·(vN − floor)²` (μ the reduced mass, vN the pre-step relative velocity projected on Rapier's `maxForceDirection()`), shared by weight. Head-on hurts, a scrape barely does, both ships are hurt and the lighter more.
- **Lesson.** A "too high" complaint is a tuning problem; answer it by scaling the constant, not by changing which inputs matter. A model whose inputs drop the physical cause (speed, angle) reads as broken the first time someone rams on purpose. Lock the SHAPE of the dependence (monotone in angle and speed, equal masses equal), not the numbers.
- **Physics to remember.** Two equal ships head-on at v each take what one takes hitting an immovable wall at v, so "a fighter into a parked capital" is not worse than a fighter head-on; only an oncoming capital is.

## 2026-11-13 — Arcade handling: re-solve thrust from Rapier's damping, and lock feel with a measuring harness
Commit: feat/arcade-handling (PR TBD)

Owner: "make it more like micro machines and make fights a bit longer. Also don't forget the afterburner to gain speed fast". At the 2× default a fighter took ~11 s to reach 90 % of cruise (τ = 1/d ≈ 4.7 s) and 3.2 s to turn round, so in a fight it never reached its own top speed and filmed fights looked floaty.

- **Raise damping and thrust by the same factor, never thrust alone.** Rapier damps velocity by `1 / (1 + d·dt)` a step, so a per-tick impulse `a` settles at `a / (d·dt)`: thrust × k with damping × k keeps cruise to the unit while the rise time drops by k. Re-solving with the old `1 − e^(−d/60)` formula left cruise 3 % low at the new dampings (the ShipKindPhysics closed-form check also drifts at a 1× scout's damping 8; it is a 10 % typo guard now, the literals live in the tuning lock).
- **A per-class multiplier layer beats editing records.** `shipScale/arcadeHandling.ts` runs inside `defineShipKind`, so the 1× authored records stay as written, every consumer (player input, prediction, drone `ai.thrust` + `maxAngvel` turn) reads the same numbers (#15), and capitals (solver-authored, locked to WW2 reference turn times) are simply a row of 1s.
- **Halving lateral grip was wrong once turns got 4× faster:** a held 90° turn at cruise then left 0.6 of cruise sideways. Grip unchanged leaves ~0.55, bled by the high damping within ~0.3 s.
- **Fast turns wrap angles.** Any test that holds a turn for a second and reads `rotation()` now passes ±π (a 1× scout turns 12.6 rad/s); the harness unwraps per tick.
- **Tests that coast a ship with no input assumed near-zero damping** (a 150 u run-up to a glancing contact stopped after ~80 u). Pose such probes close, but leave 2–3 ticks of flight: the worker reads impact speed from the PREVIOUS tick's velocity, which is 0 on the tick a ship is posed (a 16 u gap gave a head-on ram of 0).
- **Ramming scales with the pool.** `RAM_DAMAGE_PER_ENERGY` / `RAM_DAMAGE_MAX` × 1.75 with the fighter pool, so #558's "~55 % of the pool head-on" holds.
- **Measure, then lock bands.** `ShipHandling.arcade.test.ts` drives every kind through the real `PhysicsWorld` and prints t90, cruise, boost, 180°, brake, slide and TTK (`EQX_HANDLING_REPORT=1`); its per-class bands are the regression lock. Before/after table: docs/architecture/ship-physics-handling.md "Arcade (Micro Machines) tuning, 2026-11-13".

## 2026-11-13 — The same ship was a smaller target when an NPC flew it

- **Symptom (audit).** A player's ship was hit on its shield bubble (`kind.radius + shieldPad`) while its shield was up, but an NPC drone of the same kind on a bare `kind.radius` circle (no pad), and on that circle even with its shield DOWN (only capitals were refined to the hull). Shell splash measured a player ship and a parked hull as a 12 u fighter (`GLOBAL_SHIP_TUNING.hitRadius`) but a drone as its own radius, so a capital pilot shrugged off splash an NPC capital took; missiles hit a player on the fighter `hitRadius` circle. Owner's rule: "everything is related to the ship, regardless of pilot."
- **Why it survived.** Each weapon path (player bolt, player beam, NPC beam, structure beam, missile, splash, client beam-end) had its own copy of "what shape is a ship", written at different times. The player copy was fixed in 2026-05-27 and the drone copies never followed.
- **Fix.** ONE helper, `src/core/combat/shipHitShape.ts` (`shipRayHit` / `shipSweepHit` / `shipHitBound` / `shipSplashRadius`), keyed by ship KIND and shield state, used by every server path and by the client (`DisplayPoseHitscan`, `shieldEdgeDist`, #15). The projectile broadphase bins ships by `shipHitBound` (bubble and hull), or a shot at the edge of the bubble was never offered to the narrow phase. Lock: `tests/integration/sectorRoom/shipHitShapeParity.test.ts` fires the same shell, beam and missile at the same kind flown by a player and by an NPC.
- **Rule.** Any new weapon path that can hit a ship must call `shipHitShape.ts`, never `rec.radius` or a tuning `hitRadius`. A record's `radius` is not its hit shape.

## 2026-11-14 — An NPC beam ran through its target to the edge of the screen

- **Symptom (hostile review of filmed NPC fights).** An NPC interceptor's wing turrets were drawn on the pilot, but its beam ran straight past the ship to max range.
- **Cause.** Server, not renderer. `AiFireResolver.fireNow` fired a mount at the AI's AIM vector plus the mount's slewed angle. A turret's slewed angle is ship-relative and already turned onto the target, so the shot went out at twice the hull's bearing error: a real server miss (full-range distance on the wire). The client draws a remote beam down the visible barrel (hull + base + slewed angle) for the server's distance, so the miss was drawn through the target.
- **Fix.** A turning mount fires down its barrel (hull angle + base + slewed angle), the angle the client draws. A fixed mount keeps the exact aim vector (the 2026-06-03 accuracy fix). Lock: `AiFireResolver.test.ts` "a turret beam leaves along its visible barrel" (wire ray direction == drawn barrel, #15).
- **Lesson.** When a drawn beam disagrees with its target, check that the server's ray and the drawn ray are the SAME ray before touching the beam-end maths. Adding a relative angle to an absolute direction is a frame mix-up that no hit-shape fix can hide.
- **Closed 2026-11-14 (next entry).** A FIXED mount's beam is drawn along the hull's nose while the server fires along the aim vector (within the AI's aim cone), so a hit can end beside the target rather than on it.

## 2026-11-14 — Turrets that never turned, and a shooter pose borrowed by its own hit test

- **Symptom (owner, fight clips npc-dogfight / fleet-melee):** "The turrets also aren't turning to shoot the direction they do."
- **Cause 1:** `WeaponMountTicker.tickDrone` trained a non-capital drone's turrets only on hostile PILOTS. In a drones-vs-robots fight there were none, so the interceptor and gunship turrets sat at rest, while the AI fired whenever its hull was inside its cone PLUS the turret arc (up to 104° for a gunship), and since #572 the shot leaves down the resting barrel.
- **Cause 2:** a fixed nose gun (fighter, scout, heavy, every robot) fired along the AI's exact lead vector anywhere in a 14°-26° cone, while the nose gun is drawn straight ahead.
- **Cause 3 (found by the room-level test):** `SectorRoom.swarmEntitySnapshot` returns ONE shared scratch. `AiFireResolver.fireNow` kept the reference across the mount loop, and the first barrel's hit test looked other ships up through it, so the second wing fired from the TARGET's pose and angle. Unit tests with a fake snapshot could never see it.
- **Rule:** an AI shot leaves down its drawn barrel (hull + base + slewed angle) and only a barrel that bears fires (`mountFireTolerance`, the pilot's rule); the brain's `aimPoint` drives its turrets. Copy a pooled snapshot's fields before any other lookup.

## 2026-11-13 — Same keys, different ship: an NPC body is twice a player's mass

- **Finding (virtual pilot, slice 1b):** NPCs now press a player's keys through the same `applyShipInput`, yet a drone of a kind still accelerates at half the player's rate and tops out at half its thrust-only speed. `SwarmSpawner` spawns a drone with `massOf(kind, 2)` (`DRONE_DEFAULT_MASS`), a player ship with `massOf(kind, 1)`, and `thrustImpulse` is an impulse, so Δv = J/m. Boost reaches `maxSpeed` either way.
- **Rule:** anything that reasons about how an NPC body responds (the pilot's braking, arrive ramps, tests) must use the spawned mass, `NPC_MASS_FALLBACK` from `shipScale/tuning.ts` (now the spawner's source too), never `thrustImpulse` alone. Whether NPC bodies should match the player's mass is an owner balance call (it also changes ramming), not a pilot fix.
- **Also:** the old impulse brain needed `HostileDroneBehaviour` to know nothing about inertia. A capital flown by keys turns by torque, so the pilot must stop the turn early on the coast `ω / angularDamping` (Rapier's damping sums to exactly that), or it swings past the heading by ~4° and hunts.

## 2026-11-13 — Ship stats belong to the ship, never the pilot (one mass source)

- **Owner rule:** "Ships turning, acceleration, weapons, everything is related to the ship, regardless of pilot." An NPC-flown ship and a player-flown ship of the same kind must have the same physical and combat stats; only per-instance upgrades (leveling `SET_STAT_MUL`, quality, fitted modules) differ.
- **Symptom:** a kind with no authored `mass` had THREE masses: 1 as a player ship (`World.spawnShip`, `massOf(kind, 1)`), 2 as a server drone (`SwarmSpawner`, `NPC_MASS_FALLBACK`) and 3 in the client predWorld (`DroneClientLeaf`, `DRONE_FALLBACK_MASS`). At the 2× default that is 8 / 16 / 24: the same fighter accelerated half as hard and turned capitals half as fast when an NPC flew it. A server drone body also had angular damping 0 until its first AI input.
- **Why the old parity test passed:** `World.aiInput.test.ts` spawned its "drone" with `massOf(kind, 1)` by hand instead of the spawner's mass, so it compared a pilot ship with a pilot-massed obstacle.
- **Fix:** `shipBodyMass(kind)` / `shipBodyInertia(kind)` (`shipScale/tuning.ts`) are the ONE source. `spawnShip` uses them, and `spawnObstacle` with a ship kind (every drone, server and client) pins them whatever mass the caller passed. `NPC_MASS_FALLBACK`, `DRONE_DEFAULT_MASS`, `DRONE_FALLBACK_MASS` and `DroneSpec.mass/radius` are gone. `World.setPilotKind` (server worker only) gives the drone body its kind's damping at spawn. Lock: `tests/unit/shipStatsPilotAgnostic.test.ts` (every catalogue kind: mass, inertia, damping, motion under the same keys, through the real spawner and the real client leaf).
- **Rule:** a parity test must build each side through its real spawn path, never by copying a constant into the test.

## 2026-11-13 — AI pilots' guns were free: a ship rule enforced only on the player path

- **Finding:** `PlayerFireResolver` gated every slot trigger on `canAfford(pool, resolveSlotEnergyCost(slot))`, but `AiFireResolver` (and capital `fireMount`) had no energy gate at all, while the virtual pilot (PR #549) had already given each AI pilot's ship a boost pool. An AI-flown fighter could boost to empty and still fire every cooldown; a player of the same kind could not.
- **Fix:** one pool per AI-flown ship on its brain, spent through `IAiBehaviour.trySpendEnergy` by boost and by both AI fire paths, with the player's refusal rule (no cooldown/reload spent). Capital turrets pay the player capital's per-mount share.
- **Balance:** at today's numbers no existing suite changed. Most AI-flown weapons regen faster than they fire (fighter laser: cost 2 per 10 ticks, regen 2.5), so energy bites only when boost drains the pool or on missile/charge kinds (robot-hexagon: 60 per 90 ticks vs regen 31.5 ⇒ about 5 opening shots, then regen-paced).
- **Rule:** a ship rule (handling, energy, cooldown, damage) lives where BOTH pilots go through it. When adding one to the player path, ask what the AI pilot path does.

## 2026-11-13 — AI pilot keys must be held between messages, like a pilot's

- **Finding (filmed npc-dogfight / fleet-melee, "ships barely move"):** the worker applied each AI pilot's `AI_INPUTS` keys on ONE physics step and then dropped them. The room loop (main thread) and the worker (its own 60 Hz timer) are not lock-stepped, so steps with no fresh message ran with no keys: no thrust, no brake, a snap turn left spinning at its last rate. On a real dev server 8 % of steps had no keys on an idle box and 46 % with the room loop slowed to ~32 Hz (`EQX_PERF_BURN_MS=30`), where NPC turn rate fell 0.36 → 0.12 rad/s. A pilot's held input (input queue rule #3) never had this coupling, and the in-process integration harness runs an idle room loop, so it never showed.
- **Rule:** keys from a brain are HELD by the worker until replaced, cleared only by despawn, a switch to the impulse path or a bot warp. Lock: `src/server/rooms/physicsWorkerAiInputHeld.test.ts` (real bundled worker, keys at 20 Hz must fly like keys every step).
- **Not the whole story:** the same filmed take's server log showed 92 % of steps keyed at 59.9 Hz, so the slow look of those clips is mostly elsewhere: an AI-flown body at twice a player's mass (#556), a 4.7 s thrust time constant (`1 / linearDamping`), and a fight that ends in ~8 s once hulls are mortal (the integration test makes them endless).
## 2026-11-14 — "notepack skips undefined" stopped being true: the snapshot paid for every empty key

- **Symptom:** capital-fleet's rx rose from ~17 to ~21 KB/s per pilot over three days with no single big change; the snapshot JSON alone went 9.8 → 13.1 KB/s for one pilot's ship and a few drones.
- **Cause:** `SnapshotBroadcaster` cleared pooled wire fields with `field = undefined`, written when the encoder was notepack.io, which skipped undefined values. Both encoders now in use (Colyseus 0.16's msgpackr on the WebSocket, the WebRTC `Packr`) write an undefined own property as its key name plus a 3-byte ext. So every "emit-when-non-default" field (#16) still cost 14–25 B a snapshot when empty: ~30 keys, ~8 of the 13 KB/s. Each feature that added an optional field added its key to every snapshot.
- **Fix:** `setOrDrop(obj, key, v)` deletes the key when `v` is undefined. Snapshot JSON 13.1 → 5.5 KB/s; capital-fleet rx 13.2–14.0 KB/s. Lock: `tests/unit/snapshotAbsentKeys.test.ts` (packs with both production encoders).
- **Rule:** on a pooled wire object, "absent" means deleted, never `undefined`. A per-field byte breakdown must count key names too: summing `pack(value)` per field hid the keys (the "unexplained" ~1.3 KB/s).

## 2026-11-14 — A pool keyed by size shares one buffer between every entity of that size

- **Finding (nose turrets, showcase take 9):** the snapshot broadcaster pooled `mountAngles` arrays by length. The message is encoded only when sent, so every one-turret ship in a recipient's snapshot pointed at the same array and the wire carried the last ship's angle for all of them. It stayed hidden while almost no drone had exactly one turning mount; once six kinds got nose turrets, every AI pilot's gun was drawn at some other ship's angle. Renderer, art path and display follower were all correct.
- **Rule:** a pooled buffer that ends up inside an outgoing message is pooled per ENTRY (a cursor reset per message, or keyed by entity), never per size. A test of a broadcaster copies its arrays at send time, as the encoder reads them, with two entities of the same shape.

## 2026-11-14 — Streaming capture: a one-shot fail-stop turns a transient blip into a silent, permanent stop

- **Finding (capture `2026-11-14T17-46-29Z-qrspcq`):** `streamingDiag.ts` disabled streaming for the tab on the FIRST 404 and had no fetch timeout, so one 404 or one never-settling POST while the dev backend restarted stopped the capture for good, with only a console warning. The `_flushedFinal` latch also never re-armed, so only the first tab-hide got a final beacon (fetch streaming itself carried on after a hide, as the capture shows).
- **Rule:** a client diag/telemetry loop treats every failure as transient: abort hung requests (10 s), and fail-stop only on a sustained signal (5+ consecutive 404s spanning > 30 s). Latches tied to a lifecycle event re-arm on the opposite event. Lock: `streamingDiag.resilience.test.ts`.

## 2026-11-14 — Interpolation samples stamped at drain time jitter as much as the drain does

- **Finding (fleet-melee follow, take 10: "the ship jitters, or is it the camera"):** a per-frame probe showed the camera moving evenly (jerk 0.03 u) while the drawn drone stepped 0–5.3 u per frame at a ~2.8 u cruise. The pose ring stamped each binary packet with the time it was DECODED, and packets decode once per RAF, so two ticks in one frame shared a stamp. The "display delay makes us immune to arrival jitter" claim only holds if the samples carry the time they stand for.
- **Rule:** stamp an interpolation sample with its source time (server tick on a fitted clock, `swarmArrivalStampMs`), never with when the client happened to process it. When a followed entity "jitters", measure the drawn pose and the camera separately per frame before touching either. The source time must be right too: a packet labelled with a tick read earlier than its poses (room loop vs physics worker loop) pops the drone one step forward (take 11); label it with the SAB tick read right before the encode (`sabPoseTick`).

## 2026-11-14 — A new welcome key must reach clients before the server sends it

- **Finding (PR #584, netgate red 3×):** switching the sub-cap break-up on made the server send `subcapWrecks: true` in `welcome`. `WelcomeSchema` is `.strict()`, so the netgate's baseline arm (origin/main client against the HEAD server) dropped the whole welcome (`welcome_malformed_dropped`) and never showed a ship: `waitForFunction` timed out on "Ships > 0", with no console error.
- **Rule:** an additive key on a strict server→client message lands reader-first: the schema change ships to `main` on its own, then the server starts sending it. The netgate baseline arm enforces this one-release skew.

## 2026-11-14 — A charge weapon needs the pilot to hold its line

- **Finding (#611):** a locked-direction charge (robot charge laser) fires down the barrel when the wind-up ends. The new dogfighting AI kept flying its strafing pass during the 1.2 s wind-up, slid ~400 u and missed a parked pilot 6 times out of 6. The charge path and the manoeuvre layer were each right on their own.
- **Rule:** while `view.isCharging` the combat brain holds its line on the target. Any new manoeuvre must respect it; a behaviour change to the AI's movement re-runs `chargeLaser.test.ts`.

## 2026-11-14 — A per-test room that persists shares one save with every other test

- **Finding (contacts-overview e2e, "2 `p:` rows, expected 1"):** `galaxy-test` is isolated per test by `filterBy(['testId'])` but keeps a real `sectorKey`, so every instance wrote and read the ONE `galaxy-test` sector snapshot. A new test's room restored the parked hulls (`lingeringHulls[]`) earlier tests left behind (their roster rows never expire), and a stranger's ship showed up in the list. It failed only on a machine whose `eqx.db` already held such a row, so it "passed on the other branch". Not a duplicate ship and not the re-key slice.
- **Rule:** a test room that is isolated per test and has a `sectorKey` sets `persistSector: false` (now `galaxy-test`, `galaxy-wave-test`, the trade test room). Need restore across restarts in a test? Use a dedicated room and clear its row first.

## 2026-11-14 — The render worker gets input before it can use it

- **Finding (RTS smoke, "Cannot read properties of undefined (reading 'onPointerMove')" x7 on every sector load, worker path only):** `WorkerRendererClient.init` posts BOOT and installs the canvas pointer/wheel listeners at once. The worker sets `renderer` before `await renderer.init(...)` (so the config messages that follow BOOT land on it), so a mouse move during init reached `forwardPointerEvent` before the Camera existed. Pre-existing on `main`; Command view just made it common (the player's hand is on the mouse while the sector loads).
- **Rule:** in `renderer.worker.ts`, input messages (POINTER_EVENT, WHEEL_EVENT) are dropped until READY (`rendererReady`). A new worker message that touches something `init` builds needs the same gate. Lock: `tests/e2e/rts-warp-worker-errors.spec.ts` (worker path, mouse moving through a Command-view join).

## 2026-11-15 — "Black gaps" in a wreck were the sky: measure a dark finding before fixing it

- **Finding:** a hostile review of the rail-channel take said the channel and cracks between wreck pieces were painted near-black, darker than space. It looked like the old "dark scrap" class (a shadow or underlay under the pieces).
- **Measured:** freeze the ticker (`app.ticker.stop()`), render by hand and read the canvas back while hiding one thing at a time: pieces only, the whole ship layer, each sibling. Every gap pixel equalled the bare backdrop, and the gaps were transparent over a magenta clear colour. On the filmed frame the gap matched the sky beside it. Nothing to fix; the sky behind the ship was near-black.
- **Rule:** before fixing "too dark" or "black" in a film review, sample the frame (the region against its neighbours) and do a hide-one-at-a-time readback in the game. Fix only what the numbers show; a look preference goes to the owner.

## 2026-11-15 — A shebang in a CRLF checkout makes a script unimportable by vitest

- **Finding:** `tests/unit/context-nudge.test.ts` collected 0 tests on Windows ("Invalid or unexpected token", at a meaningless line in the test file) but passed on CI. The test imports `scripts/dev/context-nudge.mjs`, which began with `#!/usr/bin/env node`. With `core.autocrlf=true` that line ends in `\r\n`; Vite's SSR transform only skips a hashbang matching `/^#!.*\n/`, and `.` does not match `\r`, so the imports were hoisted above the `#!` and the module no longer parsed.
- **Rule:** a script a test imports carries no shebang; run it as `node <file>`. The error location vitest prints points at the test file, not the imported script, so check the imports' first line.

## 2026-11-16 — v8 coverage slowed the art pixel tests ~6× and set the unit check's wall clock

- **Finding:** the required `unit-tests` job took ~17 min, almost all of it art tests (`fields.livery.test.ts` 1016 s on CI, 131 s plain locally). v8 coverage instruments every pixel-loop iteration: `hullVents.lightCruiserC.test.ts` took 6.5 s plain and 40 s with `--coverage`.
- **Rule:** pixel-heavy art tests (forge / bake / livery loops) match `ART_TEST_GLOBS` in `vitest.config.ts`; the main config excludes them and `vitest.art.config.ts` (`pnpm test:art`, CI job `unit-art`) runs them without coverage. `pnpm test` runs both configs. A new art test that forges or bakes pixels goes under `src/client/render/art/` (or joins the globs); measure a slow unit file with and without `--coverage` before splitting it.

## 2026-11-16 — an integration duel window in wall time ran a host-load-dependent amount of game

- **Finding:** `dogfight.test.ts` sampled duels for 20 s / 30 s of `Date.now()`; `harness.advance(ms)` is a real `setTimeout`, so a loaded host ran a different number of ticks and the ram counts drifted (attack-run rams 2-3 against a limit of 1).
- **Rule:** bound integration observation windows by `room.serverTick` (60 per game second) and derive per-sample dt from the tick delta, skipping samples where no tick passed.
- **Follow-up:** with the window on ticks, CI still gave the same 3 attack-run rams on one branch every time and 0 on main: the physics worker's thread timing shifts a near-miss into a contact. A ram count from a thread-timed sim is a measurement, not a gate. The owner signed off the dogfight look; ram counts are printed, never asserted, and the AI is never tuned to chase them.

## 2026-11-16 — the physics worker can step between two of your messages

- **Finding:** `subcapWrecks.test.ts` "missile-frigate's pieces stand clearly apart" failed only beside other integration files (1.34 vs 1.5 hull radii). Each wreck piece was its own `SPAWN_OBSTACLE` `postMessage`; the worker thread handles each message as its own task with its step timer between, so on a loaded host one piece of a ship killed at speed started a step ahead of its neighbour and the wreck parted differently each run.
- **Rule:** commands that must land on the same physics step go in ONE message: wrap them in `PhysicsWorkerProxy.beginBatch()` / `endBatch()` (a `BATCH { cmds }`). Order inside one message is kept; order across messages is not "same step". Lock: `tests/integration/sectorRoom/wreckSpawnOneMessage.test.ts`.

## 2026-11-16 — two SAB reads in one room tick can be a worker step apart

- **Finding:** a capital turret was aimed from the hull pose its ticker read off the SAB, then the shot was cast from a second, later SAB read (`swarmEntitySnapshot`). The physics worker writes the SAB on its own thread, so on a loaded host the second read was a step on: a turning lance's kill follow-through left the kill line by one tick of turn and hit its own wreck (`beamFollowThrough.test.ts`, 1 run in 2 alongside other integration files).
- **Rule:** a decision and the act it licenses use ONE pose read: pass the pose that was aimed with (or hit-tested against) down to whatever acts on it, never re-read the SAB. To test it deterministically, move the SAB between the two calls in the test (`beamKillBurnsGap.test.ts` "worker step").

## 2026-11-16 — an idle stage filter silently turns off edge smoothing

- **Finding:** desktop frames had no MSAA although the canvas asked for it. The old shader warp chain stayed on `app.stage` after the join curtain; any filter on the stage renders the whole frame into a non-multisampled filter texture, so `antialias: true` did nothing (and the frame paid four invisible passes).
- **Rule:** nothing idle attaches a filter to `app.stage`. A probe that reads `gl.getParameter(gl.SAMPLES)` and the stage's filter list catches it.

## 2026-11-16 — Pixi v8 filterArea follows the container's transform

- **Finding:** the FXAA pass on `world` did nothing. `filterArea` is in the container's local space and mapped through its `worldTransform`; the camera moves and scales `world`, so `app.screen` landed off screen and Pixi skipped the pass.
- **Rule:** a screen-space pass over a camera-moved container goes on an unmoved host container around it.

## 2026-11-16 — a uniform's precision must match across shader stages

- **Finding:** with the FXAA filter on, the whole world vanished. Pixi's `defaultFilterVert` declares `uInputSize` with no qualifier (highp in a vertex shader); the fragment shader's default mediump made the program fail to link ("Could not initialize shader").
- **Rule:** a filter fragment shader declares every uniform it shares with the vertex shader as `highp`. Lock: `render/pixi/FxaaFilter.test.ts`.

## 2026-11-16 — a rule that leans on another system must ask that system, not a look-alike number

- **Finding:** the barge-mining showcase stalled: the lasers cut the rock into a few pieces, stopped, and the hold stayed at 0. The showcase room had no `sectorKey`, so no roster, so the loot pickup (`forEachLootCollector`) never visited the barge; but the lock step judged "consumable" from cargo capacity minus hold weight (both fine with no roster), so every laser and tractor left pieces nothing would ever take in.
- **Rule:** when a rule hands work to another system ("nobody targets it, the pickup takes it in"), its gate asks the same predicate that system uses (`SectorRoom.hasHold`), so the two cannot disagree. A showcase or test room that films holds or cargo needs a real `sectorKey`. Lock: `tests/integration/sectorRoom/bargeMiningTake.test.ts`.

## 2026-11-17 — settle-to-sleep zeroes velocity, so a slow tow never arrived

- **Finding:** in the barge mining test, heavy rock pieces under a tractor beam crept ~10 u a minute and never reached the hull. The beam's pull (inverse-square, not mass-scaled) kept a 2,000-mass piece far below its settle speed, so `World.settleStep` put it to sleep every 30 steps, and sleep zeroes the velocity the beam had built up; 10× rock drag ate the rest.
- **Rule:** a per-body rule that stops bodies (settle, sleep, clamp) must exempt bodies another force is deliberately moving, and drag tuned for loose debris must not apply to a body being hauled. `World.settleStep` skips a tractor-held body and caps its damping at `BEAMED_LINEAR_DAMPING`. Lock: `World.sleepSettle.test.ts` (tow keeps its speed; beamed piece has plain drag), `tests/integration/sectorRoom/bargeMiningTake.test.ts`.

## 2026-11-17 — an installed iPhone web app has its own cookie jar

- **Finding (design):** behind a cookie gate, a page that works in Safari would open to "forbidden" once added to the home screen: the installed app does not share Safari's cookies, and the browser fetches the manifest without credentials by default.
- **Rule:** behind a gate, the manifest's `start_url` carries the key and the manifest link uses credentials (VitePWA `useCredentials`). Guide: [phone-link](ops/phone-link.md).

## 2026-11-17 — an installed app picks up a manifest orientation change late

- **Finding (design):** switching the manifest to `orientation: 'landscape'` does not lock an already-installed Android app at once: Chrome refreshes an installed app's manifest lazily (it can take days), and iOS ignores manifest orientation entirely. An upright-phone screen is still needed for the iPhone app and the browser.
- **Rule:** never rely on the manifest alone to keep a phone sideways; the in-page turn-sideways screen covers every case, and a manifest change is verified on a fresh install. Guide: [mobile-layout](features/mobile-layout.md#orientation-policy).

## 2026-11-17 — a cut field's keep-out test must use the rock's final outline

- **Finding (bug):** galaxy field clearings dropped only pieces whose pre-warp centre was inside and that were smaller than the clearing. Large pieces and the field warp (up to ~1.1 km) reached across, so belt warps in three sectors dropped ships inside rock. One test checked one sector, so it missed them.
- **Rule:** a keep-out area in a generated field is tested on the rock's final, warped outline (or a pre-warp reach padded by `cutFieldPad()`), and its test covers every seed that ships, not a sample. Guide: [macro-terrain](architecture/macro-terrain.md#galaxy-sectors-f4).

## 2026-11-17 — a galaxy showcase shot's retakes film the earlier takes' ships

- **Finding:** a showcase shot targeting a real galaxy sector keeps one server for every take. Each take's player disconnects at the end and its ship lingers, and the next take's player lands at the same home-pocket spot, so take 3 filmed three battleships side by side. A galaxy join also lands in Command view, so a course tap before Fly (and picking the ship from its menu) steers nothing.
- **Rule:** film a galaxy-sector shot that spawns a ship with `EQX_SHOWCASE_TAKES=1` (a restart keeps the DB, so it keeps the ships), and have the shot tap Fly and pick the ship the way a player does.

## 2026-11-17 — a backing inside a faded element fades with it

- **Finding:** the resting touch stick fades to 40 % opacity, and a dark wash added to its own background faded with it, so the ring stayed invisible over bright asteroid rock however dark the wash was.
- **Rule:** a readability backing goes on its own element beside the faded one (`FloatingStick`'s `-backing` layer moves with the ring but keeps full opacity); HUD panels use `HUD.color.panel` (0.72) so they read over rock.

## 2026-11-18 — a new placement rule silently drops hand-written layouts

- **Finding:** the Capital gained a crane bay pad (`keepClear`), and every prebuilt layout with a relay or solar just north of a rot-0 Capital lost those structures at room seed (`overlap-pad`, a log line only): the scenario, gate, wave, defence and homestead bases ran short and some gates went unpowered.
- **Rule:** after changing a footprint, a pad or `placementRejection`, run `src/server/rooms/prebuiltLayouts.test.ts`; it seeds every exported layout through the real placement seam. Prefer turning the Capital (`rot`) so its pad faces open space over moving the base.

## 2026-11-18 — a test delay that holds a shared worker multiplies by the queue

- **Finding:** `?artDelayMs=8000` held each bake worker for 8 s, so the 36 warm-up bakes queued at load made the pilot's own ship wait two or more rounds on CI's 3-worker pool and join-art-ready ran past its 30 s wait. Whether the delay applied at all depended on a race (the cut field's lazy import could create the shared pool first, without the delay), so the spec failed only on some CI runs and never locally.
- **Rule:** a test delay holds back the result, never the shared resource; a page-wide pool reads its test options from the URL, not from whichever caller creates it first.

## 2026-11-18 — a per-cell worst-case bound closes gaps narrower than its slack

The nav fine layer stored, per 64 u cell, a room bound valid anywhere in the cell (rocks padded half a
diagonal, the reader subtracts a diagonal: ~136 u lost in all). The cut field's streets pinch to
60–68 u, so every street read as rock, and no finer padded grid (down to 8 u) reopened them. Measure
the gap against the exact distance first; then refine exactly only where the bound is too rough to
decide (`docs/architecture/navigation.md`, fine layer), instead of shrinking cells everywhere.

## 2026-11-18 — a route follower that leaves turns early needs the planner's slack

AI ships moved to the next nav waypoint once within their arrive radius (a fighter's 80 u). That flies
the chord across each corner, so the ship's path was never the planned one; it held only while the fine
layer's rough bound left ~90 u of slack round every turn. Once routes took the field's streets at the
hull's clearance (30 u), the chord crossed rock. A follower must stay on the route it was handed: pass a
turn only once level with it (`stepNavRoute`), and test the follower against a route with no slack.

## 2026-11-19 — a stack merged bottom-up costs one CI round per link

Seventy-odd PRs, mostly god-file split chains up to 16 deep, backed up for a day: each link waited for
a full ~1 h CI round after the one below it, every merge put the siblings into conflict on the shared
cap table in `scripts/audit-god-files.mjs`, and flaky required tests (a wall-clock bound, a coin flip)
reset the clock. Merge only a stack's top (one round lands the whole chain), resolve cap conflicts by
taking the lower cap, and fix a flake's cause the first time. Post-mortem:
`docs/HANDOFF-2026-11-19-pr-backlog.md`.

## 2026-11-18 — a joint blend between two IK poses is not a path

- **Finding:** the crane reach blended its joints from a waypoint to the IK pose with different eases (jib linear, boom cubic in). Both ends were right, so pose tests passed, but the clamp swung out sideways away from the ship, then the boom whipped it into the hold pose at full speed: a one-frame snap on film.
- **Rule:** an arm that must travel AT a target uses `tipPath` (straight eased tip line, fold fixed); test a clip by sampling it every half tick (on the line, never backing off, one fold, ending at rest), not just its end poses (`cranePath.test.ts`).
- **Follow-up (boom ease):** an evenly eased TIP is not an evenly eased ARM. Near the chain root (a folded arm) a little tip travel turns the joints a lot, so the boom whipped where the line left READY. `tipPath` now eases joint travel along the line (`retimeTipPath`); test joint speed per half tick against the travel's even pace, not only the tip.

## 2026-11-19 — a death-loss coin flip makes "the kill drops a pod" a flake

Every ship death (NPC too) keeps each good in its hold only on a coin flip, salted at random per room
(`LootSubsystem.deathSalt`). `walletKillBounty` and `tradeDeal` asserted a pod with known contents after
a kill and failed about 40% and 50% of runs, on main as much as on any branch. The integration harness now
defaults `keepAllOnDeath` ON; a test of the loss itself passes `false` and pins the roll.

## 2026-11-19 — brake for a corner from the angle between legs, not the bearing to it

The follower braked for a route corner by how far the next leg runs the same way as the ship's bearing
to the corner. Far off, that bearing points almost straight down the route, so a sharp street turn looked
shallow: the brake distance jumped to 450-700 u and a fighter entered a 75° turn at ~260 u/s, running
~32 u off its line into rock. Use the angle between the incoming and outgoing legs, and cap the carried
speed by how far the ship may swing sideways (`NAV_TURN_SWING`).

## 2026-11-20 — a corner is lost on the way out, not only on the way in

The streets flight still touched rock ~3 runs in 10 at its 76° corner. Logged per tick, the failing runs
did not carry speed in: tick jitter left the ship almost stopped at the corner, and once past it the brain
asked for the new leg's full cruise. The pilot thrusts along its nose while the nose comes round, so it
lurched ~33 u sideways off the new leg into rock. Cap the speed out of a sharp corner by the swing
its nose has left (`NavRoutes.turnCap`, scaled by that angle and the hull's turn rate): a timed hold
cost time and still brushed rock when the nose came round late. Don't add the cap to a capital: its
planner already fits corners to its turning radius, and a second limit only slowed it. Log the ship's
track against the corner before tuning the brake; the contact point says which side of the corner failed.

## 2026-11-19 — a long hull planned as a disc of its length never fits a lane

The route planner kept a battleship's centre a full hull length (3 595 u) from rock everywhere. Lanes are
laid out only ~560 u wider than that, so any bend in the wall shut them and capitals went round the
outside. A long hull needs its beam on a straight and its length only where it turns (`navHull`,
`navTurnRoom`). Once lanes opened, the heading graph let a wide-turning hull stack four 45° steps into a
U-turn inside a lane; the fix is a just-turned bit (go straight a cell after each turn when the turning
radius is wider than a cell), and the string-pull must not skip a doubling-back point or it hides where
the turn really happens.

## 2026-11-19 — a seed that follows the server tick rerolls every integration run

A wreck's fracture seed is `fnvMixU32(fnv1a32(id), serverTick)`, and in an integration room the death
tick follows the wall clock of `harness.advance`, so "pieces >= 1.5 radii apart 1 s after the break"
drew four new seeds each run; a rare 3-piece split (1.3-1.5 radii) failed it a few runs in ten. A
test that asserts on a break-up's shape pins the seed (`setWreckSeed(fnvMixU32(fnv1a32(id), TICK))`)
and sweeps seeds offline, never trusting the tick it happens to die on.

## 2026-11-19 — a per-wait cap shorter than the shared join budget flakes on slow CI runners

`join-art-ready.spec.ts` waited 30 s for its curtain to lift, though the reveal there holds every bake
8 s (`?artDelayMs`) on top of the bakes, the main-thread SwiftShader frame and the arrival handshake,
and every other join (`waitForInPlay`) gets 60 s. It failed only at that reveal wait, only on the
slowest e2e-smoke (1) runners (5 of 26 jobs; one went 3 of 3). A spec that watches the join itself
keeps the shared join budget plus its own deliberate hold, and logs which gate held on a timeout.

**A "fresh event" window measured at the drawing frame is eaten by a slow frame.** The capital
wreck's break-up (burst, kill blasts, crack ripples) plays only for a wreck younger than
`WRECK_BREAK_FX_MAX_AGE_MS` at first sight. Its age was `lastUpdateTick - deathTick` at the frame
that built the first piece sprite; on slow CI runners the GPU-lit look ran 2-3 s frames under
SwiftShader, so that frame was already past the window and `capital-wreck-render.spec.ts` (S3,
GPU-lit) saw no break-up on roughly half the runs. Measure an event's age at the tick the client
first received it (`SwarmRenderState.firstTick`, stamped by the decoder), never at the frame that draws it.

## 2026-11-20 — a moving door has one clock: read doorPosAt, never integrate

Solid gate doors (docs/plans/door-power.md) are posed in three places: the server's hit boxes, the
physics worker's kinematic leaves and client prediction, plus the deck light. Each reads the door's
segment `{p0, t0, dir, level}` through `doorPosAt(seg, tick)`. A second copy that steps a position by
dt each tick drifts from the others the first time a tick is late or the power level changes, and a
door that one side thinks is shut and the other half open snaps ships back. Store the segment, compute
the position at the tick you need it; a new target or level starts a new segment from `doorPosAt` now.

## 2026-11-20 — door leaf hit boxes lag up to one structure tick while the door moves

The server tests gunfire against main-thread boxes, not the worker's Rapier bodies, so
`doorLeafBoxes.ts` re-poses each gate's leaf boxes from `doorPosAt` on the 10 Hz structure tick. While
a door moves, the boxes are up to 100 ms (at full power ~90 of 2700 position units, ~3 %) behind the
leaves the worker collides ships with. Shots fired right at a moving leaf's edge can land a frame early
or late; a still door (the case that matters, shut or open) is exact. Don't assert shot-vs-leaf hits
on a door in mid-travel, and don't "fix" it by posing every 60 Hz tick without measuring the cost.

## 2026-11-20 — an estimate built from a period constant lies in a room that changes the period

The build bar's ETA divided the remaining cost by `CONSTRUCTION_PULSE_AMOUNT / TRANSFER_PULSE_MS`, but
test rooms run the grid pulse faster (`structureGridPulseMs`, 100 ms in `base-build-test`), so a
Solar built in ~8 s while its label read 1m 7s. The period now lives on `StructureGridSubsystem.pulseMs`:
the room's pulse timer and `estimateBuildEtaMs` both read it, and `StructureGridSubsystem.test.ts`
builds to completion at 1000/250/100 ms and checks the ETA against the pulses it really took.
Any rate derived from a timer's period reads that timer's period, never the default constant.

## 2026-11-20 — a reactionless pull on a body pressed against the emitter is a thruster

The tractor has no reaction on its emitter (owner: "magic"), and its muzzle sits inside the hull. A
beam-line body was pulled toward the muzzle even inside `hold`, so a crumb from the same cut resting on
the skiff's bow was pressed into the hull with lineFrac × F; ship and crumb moved off together at
~40-57 u/s, helm on Stop, the towed piece trailing at `hold`. A one-sided force law must never push a
body into the emitter: inside `hold` a line body now feels nothing (`tractorImpulse`). Reproduce such
bugs with the real hull and the shared pose helpers (`World.tractor.test.ts`), not two balls.

## 2026-11-21 — one sector's physics panic took down every sector on its worker

A Rapier WASM panic ("RuntimeError: unreachable" in `stepWithEvents`) in one sector's world was
uncaught, so the pooled physics worker exited and every sector it hosted lost physics for good; the
pool also kept placing new sectors on the dead worker. A worker hosting several worlds must catch per
world: the worker now drops only the failing world and reports `WORLD_FAILED` with its last commands
(`worldFailure.ts`), and the pool tells a dead worker's worlds and replaces the worker. Do not `free()`
a world after a panic (its objects can still be borrowed). The same log showed a second bug: any
unknown attacker id counted as a player, so a rock that rammed an elite "earned" its bounty and was
looked up as a structure owner. `classifyAttacker` now takes the swarm registry and classes a registry
rock or wreck piece as `environment`, by kind.

## 2026-11-21 — an RTT measured against a synthesised ack only measures your own lead

The input lead sized itself from `lastRtt − lead × 16.67 ms`. The server acks tick X at server tick X
even when input X has not arrived (the held-input rule), so `lastRtt` equals the lead by construction and
the sample was ~0 on every link. On a phone over the tunnel the lead sat at 2–3 ticks on a ~100 ms
link. Inputs landed late, held repeats replaced them, and the heading snapped by whole turn steps.
Measure lateness where it happens: the server records `inputLeadMargin` for each input and sends it as
the snapshot `inputMargin`, and the client sizes the lead from `inputPathTicks` (prediction-and-correction
"Adaptive lookahead"). Treat any timing derived from an ack the server can synthesise as suspect.

## 2026-11-21 — the touch stick wobbled fast hulls left/right every tick

Phone report: flying forward on the stick, the ship "would quite often jitter from left to right".
`joystickToInput` is a bang-bang steerer with a ±0.04 rad stop band, tuned when hulls turned ≤ 0.05
rad per tick. The arcade handling pass (`turn` × 4.2) made a scout turn 0.105 rad/tick and an
interceptor 0.087 (a fighter with ≥ 3 turn-rate points crosses too): a ship 0.06 rad off the stick
lands 0.045 off the other side, still outside the band, flips direction, and repeats every tick
forever. A steerer that toggles snap-turn bits must stop within half the per-tick step
(`maxTurnPerTick`, from `applyShipInput`); retuning a turn rate must re-check every closed-loop
controller that toggles the turn keys (`joystickToInput.test.ts` closed-loop cases).

## 2026-11-21 — the course autopilot (helm) wobbled the same way

`helmStep` stopped turning inside a fixed 0.02 rad deadband and leaned on the coast angle
(`|ω| / angularDamping`) to stop early, but a snap-turn hull has no angular damping, so its coast is
zero: a fighter 0.03 rad off a course turned 0.07, landed 0.04 off the other side and turned back
every tick (sideways wobble on course orders). The helm and the stick now share one stop rule,
`turnStopAngle(floor, turnStepRad)` in `applyShipInput.ts` (half the per-tick step, never below the
steerer's own floor). The AI `virtualPilot` already stopped at half a step behind a 2.5-step
deadband and a no-reverse window, so it was not affected. Locked by `helm.test.ts` "holds a heading
without turn wobble".

## 2026-11-21 — a detached cmd.exe on Windows drops its node child's output

The phone lane's `run/server.log` was 0 bytes for a whole play test: the server ran detached
(`spawn(cmd, { shell: true, detached: true, stdio: [ignore, fd, fd] })`) so it outlives `pnpm phone up`.
A detached `cmd.exe` has no console, so the `node.exe` it starts gets a console of its own and writes
there; even `node -v >> file` inside that shell writes nothing. A detached node spawned directly keeps
the file handles. `loggedSpawnPlan` (`showcase/servers.ts`) runs an outliving Windows child under a
detached node relay; `showcase/servers.test.ts` spawns a real grandchild and reads the file. Also: a
play-test capture went to the SERVED checkout's `diag/captures/` (a worktree that gets deleted); the
lane now sets `EQX_DIAG_DIR` to its `run/captures/`.

## 2026-11-21 — moveTo the arc's start, then arc(): a stray line to the Graphics' origin on phones

Pixi v8's `arc()` pushes its own start point onto the current subpath, so `g.moveTo(arc start);
g.arc(...)` gives the stroke polygon two identical leading points. `buildLine` normalises the first
segment by its length (zero), so the whole stroke tessellates to NaN vertices. Desktop GPUs drop
those triangles; a phone GPU draws them at the Graphics' local origin, so every lock progress arc,
threat arc, galaxy padlock shackle and flip-ring dash grew a long thin line from far off-screen. A bare
`arc()` is no fix: after an earlier stroke or fill the path keeps its last point and the arc joins it.
Draw arcs with `arcSubpath` (`src/client/render/arcSubpath.ts`: moveTo + lineTo, which skips
duplicates). `g.context.bounds` does not catch this (NaN never widens bounds): test the tessellated
vertices with `strokeVertices` (`src/client/render/strokeVertices.testutil.ts`) and assert finite.

## 2026-11-21 — a reflection clear that truncates arrays throws on a frozen constant

`clearMirror` walks the render mirror and did `v.length = 0` on every array. `tickPhysics` parks the
frozen `EMPTY_AIM_IDS` on `mirror.localAimMountIds`, so in strict-mode ESM the truncate threw
"Cannot assign to read only property 'length'" and `dispose()` stopped half-way (no
`dispose_complete`, mirror half-cleared) on every leave from the Lost Connection overlay. A generic
walk that mutates must check `Object.isFrozen` and swap in a fresh value instead; a test that stores
a frozen constant on the mirror (`colyseusClient.disposeAudit.test.ts`) locks it.

## 2026-11-21 — a fixed speculation cap breaks when the horizon it bounds grows

Remote ships forward-predict their held bits from `serverTick` across the lead (the replay) plus a
snapshot interval of live ticks. The stall cap was a fixed 8 ticks, sized when the lead sat on its
3-tick floor. Sizing the lead from the server's input margin let it grow (an idle observer also keeps
its initial 6: it sends no input, so it gets no margin): every snapshot then cut the last held ticks,
landed a correction, and the hysteresis guard turned remote prediction off
(`remote-ship-held-thrust.spec.ts`: 13 u per snapshot). A cap on a window must be relative to the
window: `remoteForwardTickCap(lead)`. When you resize a lead, grep for every constant that assumed
its old size.

## 2026-11-21 — a shared read-and-reset histogram reads empty for every reader after the first

The first tick-health log (`TickHealthWindow`) let every sector room read one process-wide `monitorEventLoopDelay` histogram and the first room to close its window reset it. Rooms close their windows in the same timer phase, so every room after the first read an empty histogram: a playtest logged `eventLoopP99Ms 0` on all 415 lines. A read-and-reset source needs exactly ONE reader (`ProcessTickHealth` reads it once per bucket). Also: the histogram is in nanoseconds and each sample is the whole interval between its timer callbacks, so an idle loop reads ≈ the resolution (≈ 15.6 ms on Windows); subtract the resolution to get delay.

## 2026-11-21 — a button that acts on touchstart hands its release to whatever it opened

The dial's Warp action runs on `touchstart` (so a second finger works), which opens the warp picker
under the still-down finger. On release the browser's click for that touch landed on the picker row
now under it, and the ship warped: one press opened the menu and picked. `preventDefault()` in a
React `onTouchStart` cannot stop that click (React's touchstart listener is passive), and the dial's
own click-suppress window only guards the dial. Options of a menu opened on touchstart bind
`useFreshPress` (`touchClickActivate.ts`): they act only on a pointerdown on the same option, at
least `MENU_ARM_MS` after opening (touch; a mouse opens on release), then its click (keyboard clicks,
`detail === 0`, always act). A whole surface (the drawer, the in-game galaxy map) spreads
`useFreshPressSurface`, the same guard in the capture phase.

## 2026-11-25 — Playwright 1.49 hangs forever under Node 24.14 on Windows, even `--list`

Running the e2e CLI (`pnpm exec playwright test …`, even `--list`) under Node 24.14 on Windows never returns: a module-loader deadlock between Node's main thread and its loader thread. It is not the game, the server or the port. Run the Playwright CLI with Node 22 (what CI uses, `node-version: '22.x'`): `<node22> node_modules/@playwright/test/cli.js test …`, where `<node22>` is a Node 22 binary on the box.

## 2026-11-26 — Showcase: a phone take can come back as a black frame with the game in its top-left quarter

Chrome's screencast sometimes reports a capture surface twice the page (`deviceWidth` 1688×780 for an 844×390 page at 2× DPR) while the page itself still reads 844×390 at DPR 2. The game paints only the top-left quarter and the rest of every frame is black. It hit every take of the Sol Prime alien-gate shot; a bare test page never shows it. The recorder now reads the first frame's metadata and stores a crop in `frames.json` (`showcase/captureCrop.ts`); the encode crops each frame back to the page. Check a take's raw frame size against its `deviceWidth` before you blame the camera or the shot.

### Phone showcase takes: first-tap full screen broke the capture (2026-11-26)
- **Symptom:** a `phone-landscape` take switched mid-clip from full frames to the whole page (HUD too) drawn in the top-left quarter with black elsewhere. Raw screencast frames went from 844×390 to 1688×780 at the moment the shot's first finger lifted.
- **Cause:** the game asks for full screen on the first touch lift (`useFirstTapFullscreen`). In headless capture Chrome that changes the screencast surface mid-take. Not a game bug: on a real phone the emulated viewport already is the whole screen.
- **Fix:** the recorder grants `requestFullscreen` as a no-op on phone takes. Check raw frame sizes (`ffprobe` on `clips/<id>/frames/*.jpg`) when a phone clip looks cropped.

## 2026-11-27 — E2E: a spec that parks hulls in a galaxy entry sector loses them to drone squads
- **Symptom:** `rts-fleet-warp` arrival test found 0 own parked hulls in ashfront (sometimes even before the newShip rejoin).
- **Cause:** ashfront is an entry sector (`ENTRY_SECTOR_KEYS`): Living World squads warp in there. At `timeScale=4` a squad killed the parked Fighters within seconds (trace stills: drone flock and damage numbers on the spawn spot).
- **Fix:** specs that need hulls to survive start outside greenfall, ashfront and abyssal-gate.

## 2026-11-28 — Formations: one spacing for a mixed group stalls the form-up
- **Symptom:** battleship + 6 fighters, Line abreast Move: the battleship never moved; the fighters crawled out past ±7.5 km.
- **Cause:** three at once. Every slot was spaced by the largest member (a battleship spacing per fighter rank); a follower's pace was max(45 % cruise, 1.25 × leader speed), so behind a HELD leader it crawled; and the slots were laid off the stopped leader's nose, not across the Move.
- **Fix:** neighbouring slots are the mean of their two ships' sizes apart (`formationSlotOffset` with per-slot sizes); a slotted follower closes at its own cruise; the temporary squad carries the travel heading as the slot frame while the leader holds; the on-slot tolerance is each follower's own spacing. Never size a mixed group by its largest ship, and never pace a form-up by a leader that is waiting for it.

## 2026-11-28 — Formations: a capital's short Move arrived on the first tick
- **Symptom:** battle-mixed, battleship + 6 fighters, Line abreast Move 3.5 km off the beam: the battleship never left; the fighters crawled toward their slots and never settled.
- **Cause:** two. The battleship's arrive radius (`wingmanArrive`, ~4.3 km) was longer than the Move, so its travel counted as arrived at once, the temporary squad dissolved and it guarded where it sat. And the goal slots were laid in the group-centre frame while the squad flies them in the leader's frame, so each fighter had a 1.5-2 km cross-over after the dissolve.
- **Fix:** a capital's arrive radius is a share of its hull (`moveArrive`, 0.25 R; it replaced this branch's first fix, a leg-scaled `TravelMode.arriveRadius`); `formTemp` turns the goal slots into the leader frame (`turnSlotsToHeading`). Never let a hull-sized radius decide a leg that is shorter than it, and lay slots in the frame that will fly them.

## 2026-11-28 — Formations: a battleship held while turning, and its fighters flew into its hull
- **Symptom:** battle-mixed take 2: 54 s after the Move the battleship had turned ~45° and not set off; three fighters sat on its hull, three sat still 2.5 km off (on their own slots, held by the leader's wait).
- **Cause:** four. The leader held for the form-up while still turning at 1.2°/s, though holding never shortens a turn. Once released it crept at ~28 u/s, right on the speed where the slot frame swaps from the travel heading to the leader's velocity, so the slots swung and the hold flickered. A follower flew straight at its slot and kept off the leader only by its own 300 u separation, so fighters bound for the far side rammed the 2876 u hull and stuck. And an open-space capital Move asked for a velocity straight at a goal off its beam, which its nose engines cannot give, then sped up mid-turn and circled the goal.
- **Fix:** no hold while the leader is more than 20° off the heading (`FORM_UP_TURN_COS`); the travel heading is a fixed slot frame; slots carry `leaderClear` and a follower flies round the leader (`leaderDetour`); a capital flies its turn forward along its nose at a share of the arc speed (`MOVE_TURN_ARC_FRAC` × `turnFitSpeed`). A wait must only hold what waiting can fix, a frame must not switch on a speed a ship can sit at, and separation from a leader must use the leader's size.
## 2026-11-28 — AI: a steering fix in HullAvoid changed combat dodge timing
- **Symptom:** making `HullAvoid` judge a big hull by when its edge is reached (not closest approach) made the dogfight flap tests fail (`runOpen.test.ts`: more nose flips).
- **Cause:** `HullAvoid` is shared by combat and Move legs; any timing change moves every duel.
- **Fix:** plan-ahead steering for Move legs is a context-steering writer (`addDangerFromDisc`, `pilot/hullDetour.ts`); leave HullAvoid as the last-moment guard. A head-on detour must latch its side, or a slow-turning capital flips sides and stalls.

## 2026-11-28 — AI: nearest-K by centre hides a big hull in a crowd
- **Symptom:** a fighter wing Moved past its own battleship flew into the hull; one fighter alone went round.
- **Cause:** the ship index returned the K nearest CENTRES; eight wingmates filled the list and the battleship's centre was kilometres off while its side was right there.
- **Fix:** obstacle queries rank by distance to the hull surface (`queryNeighbours(..., bySurface = true)`). Test steering in a crowd, not with one ship.

## 2026-11-28 — AI: a group Move needs non-crossing slots and contact-sized blocking
- **Symptom:** six destroyers given one Move: one or two never settled, crawling or looping beside their slots.
- **Cause:** greedy slot picks left two flights crossing (they bumped); the detour blocked on a 3.6 r disc, so a parked wingmate well clear of the leg turned a ship away; the nose-off approach swept past the slot.
- **Fix:** an uncross swap pass in `spreadMoveSlots`, block only near contact, a turn-fit speed cap. Debug a room test by logging every ship's pose, not just the failing one: the cause was a neighbour.

## 2026-11-28 — AI: time a dodge of a big hull to contact, not the closest pass
- **Symptom:** a fighter on a Move whose line crossed a moving battleship's flew straight into it; it reacted only ~1.5 km from the centre.
- **Cause:** `HullAvoid` fired once the closest pass of the CENTRES was nearer than the sidestep time. A 2.9 km disc is touched seconds before that.
- **Fix:** on travel, time to contact (`t − √(clear² − miss²)/|w|`). Travel only: the same change in combat broke the dogfight flap tests (entry above).
- **Showcase gotcha:** a shot that taps a world point must log what the tap hit and what the client sent (`__eqxLogs` `fleet_order`); a wing that "crashed" in a take can be a Move that was never sent.

## 2026-11-28 — AI: a capital's give-way rule must not catch wingmates fanning out
- **Symptom:** a 6-destroyer group Move hung CI (`ownedShipsGroupMove`): one back-slot destroyer never reached its slot.
- **Cause:** a capital's crossing brake is timed on its ~80 s turn, so it fires for ships 6 km off. Wingmates fanning out to their slots converge at ~30°, right on the old "same way" edge (cos 0.87), so they braked each other to a crawl. Group slots sit inside capital contact (spacing 2.2 R < shield bubbles), so the late ship then found its path walled by parked wingmates and circled in the detour.
- **Fix:** "same way" (no one gives way) is within 45° (`SAME_WAY_COS` 0.7); a real crossing is ~90°. A capital that comes in a couple of hundred units beside its spot cannot turn onto it, so its arrival band is 0.25 R (`MOVE_ARRIVE_HULL_FRAC`, was 0.15 R: it circled at ~200 u). A test that waits on game progress caps its wall-clock time so a stuck case fails with its report instead of hanging the shard.
## 2026-11-28 — Formations: form-up broke the group Move (destroyers) and the fighter wing (battleship hull)
- **Symptom:** with form-up on, the 6-destroyer group Move never completed (one moved only 291 u) and a fighter wing Moved past a parked battleship cut through its hull (closest 2772 u, needs > 2900).
- **Cause:** destroyers turn ~1°/s (9 km turning radius at cruise) on a 10 km Move: a wedge behind a line-abreast leader meant flying back and across, the end ship of the line led (the leader tie went to the first mover), the leader held for ships abreast that had to turn round, and after the dissolve they were 0.7-2.7 km off their slots inside their turning circles and crawled. The fighters flew straight at their formation slots: the slot path never used the Move's hull detour, and a wedge slot swept across the parked hull, where the detour skips a hull holding the goal ("the ship was sent there").
- **Fix:** a Move forms up only when every follower's trip is ≥ 2 of its turning radii (`formUpFits`, `FORM_UP_TURN_LEG_MUL`), else each flies straight to its slot; a tie for the lead goes to the ship the spread gave the lead slot; a follower ahead of its slot is waited for only on its sideways error and never flies back; a slot leg rounds hulls with the Move's own `HullDetour` (`MoveToHelm.roundHull`, `FlockMode.helm`) without the leader's velocity while rounding, and a slot inside a parked hull moves out to its clearance (`HullDetour.clearSlot`). A formation is only worth flying if its ships can turn into it on the way.
## 2026-11-28 — Formations: a mixed group's escort ring must clear every capital, not just the lead
- **Symptom:** in a mixed Move (capitals + fighters) the fighters were strung on the capitals' line, so the shape a battleship-led line abreast gave the fighters was a beam row, not a screen.
- **Cause:** one slot generator treated every ship as a rank in the same shape. Ringing the escorts round the LEAD alone puts stations inside a second capital's hull once the capitals spread out in the shape.
- **Fix:** the ring is round the capitals' centre, radius = max over capitals of (offset from centre + `escortRing`), from the one `groupSlotOffset` that the goal slots, the follow slots and the leader-wait all call; the wait counts an escort's radial distance off the ring only, since it may slide round the ring on the way.

## 2026-11-29 — One tick loop for all rooms; Windows 11 timers sleep ~15.5 ms
- **Symptom:** idle galaxy (no players) kept ~81% of the main thread busy; ~35 points of it were 23 per-room `setImmediate` loops each calling `performance.now()` to ask "is my tick due?".
- **Cause:** each `SectorRoom` spun its own loop. The worker-loop lesson above says libuv raises the Windows timer to 1 ms; measured on Windows 11 (Node 24) it does not: `setTimeout(1)` and `Atomics.wait(…, 1)` both sleep ~15.5 ms (p50), up to ~16.7 ms.
- **Fix:** one shared pump (`core/physics/tickPump.ts`) drives the worker worlds and all rooms; it MEASURES its sleep length and only sleeps when that still lands by the due tick (+ tolerance), else spins once for everyone. See [physics-worker](architecture/physics-worker.md#the-shared-tick-pump).
- **Rule:** never assume a timer's resolution on Windows; measure it at runtime. A room never gets a loop of its own.

## 2026-11-29 — A disposed room leaves ghost AI ships in the directors
- **Symptom:** after a sector room was disposed and rebuilt (the dev reset, or a cold sector warming), the directors still counted squads, elites and flagships there, but the new room had no ships: ghosts that never fought and never died.
- **Cause:** `SectorRoom.onDispose` emits no death events, so director records outlive the room's ships.
- **Fix:** cold sectors C4 parks a disposing room's director ships as data (`coldBotPark.ts`) and re-spawns them with the same ids in the next room of that key. See [living-world](architecture/living-world.md#ai-ships-in-a-cold-sector-cold-sectors-plan-c4).
- **Rule:** anything a director tracks by id must survive a room rebuild; a dispose is not a death.

## 2026-11-29 — Cold sectors: an alien gate's timetable would keep every sector warm
- **Symptom (caught in review, never shipped):** warming a gate's cold twin whenever the gate fired would rebuild every neighbour within a few timetable cycles, so no sector would ever stay cold.
- **Cause:** every sector has an alien gate on every neighbour edge, and gates fire on a timetable with or without anyone aboard.
- **Fix:** a gate or NPC link pad builds its twin's sector only while a ship is aboard (`warmColdTwin`, `teleportTwins.ts`). See [living-world](architecture/living-world.md#getting-into-a-cold-sector-cold-sectors-plan-c7).
- **Rule:** something that runs in every sector on its own must never warm a cold one; warm only on a real arrival, a player action or a spawn.

## 2026-11-29 — Cold sectors: a private copy of the room map held every cold room alive
- **Symptom:** with sectors going cold, memory did not drop. A heap snapshot held 107 `SectorRoom`s while about 10 were live.
- **Cause:** two holders. `TradeDirector` keeps its own room map and never unregistered a disposed room. Every other director moved its `RoomBusSubs` on the list's add event but never dropped it on remove, and the listener closures on the old bus held the room (99 of the 107).
- **Fix:** `followSectorRooms` (`tradeRoomFollow.ts`) follows the sector room list's add AND remove events; the directors' `roomChanged` runs on both, so a room that left drops its subscription. Heap after both: 9 `SectorRoom`s, the live count.
- **Rule:** anything that copies rooms out of the room list follows `onRemove` as well as `onAdd`; measure a dispose with a heap snapshot, not with the room count.

## 2026-11-29 — Cold sectors: director bots hopped forever into sectors that kept going cold
- **Symptom:** idle CPU near a full core with cold sectors on; squads stuck in their entry sectors, starting and cancelling the same hop every few seconds.
- **Cause:** three gaps in "what keeps a sector warm": a hop's cold far end was never built; the inbound registry keeps one entry per squad, so two members bound for different sectors overwrote each other; and the spooling bot's own source room counted as empty.
- **Fix:** a hop builds its far end at spool start (`spawnRoom`), and `IncomingBanners.forEachInboundSector` visits both ends of every bot hop in flight (`squadHopCold.test.ts`).
- **Rule:** before a sector may go cold, list every thing physically in it or on its way, including entities mid-spool; a director's "inbound" view is not the whole list.

## 2026-11-30 — `vi.mock` does nothing in integration tests
- **Symptom:** a mock-based integration test (teleporter roles R5) passed alone and failed beside other files.
- **Cause:** the integration config runs `isolate: false` (one shared module graph for every file), so a `vi.mock` in one file never replaces a module another file already loaded.
- **Rule:** in `tests/integration/` inject slowness or failure through the game's own seams (take a room off `getSectorRooms()` and put it back on a `gameClock.after` delay), never module mocks. In unit tests, `getSectorRooms().clear()` also wipes the broker singleton's listeners: remove rooms one by one.

## 2026-11-30 — Overlay marks ran ahead of the ships they framed
- **Symptom:** on a phone, the Command selection bracket (and Target lines) sat ahead of a moving drone.
- **Cause:** the WS `swarm` message decodes inline and writes the NEWEST pose into `mirror.swarm` between frames; sprites were placed earlier in the frame, and the ticker overlays read the mirror after that.
- **Rule:** anything drawn in the Pixi ticker that marks an entity reads its DRAWN sprite pose (`render/drawnPose.ts`), never the mirror pose; the mirror only gives size.

## 2026-12-01 — A dead capital's Target moved onto another ship's wreck piece
- **Symptom:** after a fleet ship's target capital died, the readout said "HOLD FIRE · Wreck", the Target line pointed at an unrelated wreck piece, and no "target gone" cross appeared; the server Target and lock were still `swarm-7`, now a battlecruiser wreck piece.
- **Cause:** `SwarmEntityRegistry` reused freed wire ids LIFO, and a capital's wreck pieces register on the tick it dies, so the first piece took the dead ship's id. Everything holding a swarm target by `swarm-<entityId>` (fleet Targets, locks, AI pilots, the client mirror) silently followed.
- **Rule:** a freed swarm entityId is never handed out again at once: fresh ids first, then the longest-freed. Never key anything lasting on a recycled id without a death check. Lock: `SwarmEntityRegistry.idReuse.test.ts`.

## 2026-12-01 — A missile wing shot down its own missiles
- **Symptom:** a player's 8 AI-flown missile frigates lost every missile ~3 km out to their OWN point defence, with no enemy missiles in the air.
- **Cause:** a player missile's launch rule was `id !== ownerId`; a fleet hull fires under its shipInstanceId, so its wingmates (and the owner's piloted hull, a playerId) read the missile as hostile, and point defence asks that rule (`CapitalTargetList.hostileTo`).
- **Rule:** a player's side is every hull they own: compare owning players (`fleet.ownerOfAttached(id) ?? id`, as `lockOwner` does), never one id.

## 2026-12-01 — Torpedoes did no damage to capitals
- **Symptom:** in the torpedo-run room, torpedoes struck the battleship's hull and its hull bar never moved.
- **Cause:** the struck target took splash falloff by its CENTRE distance; a big hull is hit hundreds of units from its centre, outside `splashRadius`, so it was skipped (0 damage).
- **Rule:** a direct hit is measured where it lands. Distance falloff applies to bystanders only; the struck entity takes full damage (`MissileSimulation.detonate` / `applySplash`).

## 2026-12-01 — A function on the render mirror froze desktop on the warp screen
- **Symptom:** e2e on desktop never left the warp screen; the sensors S1b PR timed out in `waitForInPlay` and lock-to-fire specs.
- **Cause:** `SensorContactTable` kept its clock as a constructor-parameter field; the whole `RenderMirror` is structured-cloned to the desktop worker renderer each frame, and a function field throws `DataCloneError`.
- **Rule:** anything hung on the mirror holds plain data only; keep callbacks off the instance (module `WeakMap`), and give the class a `structuredClone` test.

## 2026-12-03 — A turned laid battery shot its own guns
- **Symptom:** in the trailer battle room one siege gun's first shell hit the gun in front of it; the rail ship took 2 shells of 5.
- **Cause:** the deck generator lays guns in a clump, some behind others; a kind-only `rot` turns each gun where it stands, and every shot hits the first thing in its path, own side included.
- **Rule:** a room that turns a laid battery onto one point tests each gun's path to that point clear of every other building's footprint box, not its radius (`trailerBattleRoom.test.ts` does).

## 2026-12-03 — A scripted warp landed 3-6 km short of its point
- **Symptom:** the trailer room's rail battleship, sent to a point 7 km from our line, came out of warp ~10 km from the line's head every run.
- **Cause:** a warp lands at the nearest point clear of other hulls, each kept off by its own `spawnClearance` plus the landing ship's (~10 km for two capitals).
- **Rule:** a scene that warps a ship to a point keeps every other hull more than both clearances away, or reads the real landing in its test.

## 2026-12-03 — Six films to learn that build taps worked
- **Symptom:** a touch Build shot's taps "never moved the ghost"; five refilms (about 90 minutes, best-of-3 each) tried theories about full screen, taps landing on HUD, and snap.
- **Cause:** the taps did work. The build camera opens so close that the screen is smaller than one deck-plate lattice cell, so every tap snapped to the same cell; the cells near the base were taken (its plates, fence, wreck field), and the one accepted was off the deck, so it got no minerals.
- **Rule:** read the mode's input code and log the values first; aim with `__eqxWorldToScreen`; find free cells with the server's placement check in a booted room; debug films are one take (`EQX_SHOWCASE_TAKES=1`). Full text: [showcase-pipeline](architecture/showcase-pipeline.md#filming-and-review-rules).

## 2026-12-03 — A point on a hex corner belongs to whichever side rounds it
- **Symptom:** the Build ghost refused "plate area not clear" for a plate beside the base's fence that the server accepted.
- **Cause:** fence posts sit exactly on hex corners; the client tests the wire-rounded pose and the server the exact one, and half a unit decided which plate the post was "on".
- **Rule:** a client check that classifies a slot-snapped pose (a corner or edge) first snaps the wire pose back to its slot with the same core snap the server used (`PlacementGhostVerdict.prepare`); changing the core rule instead changed what the base generator lays out.

## 2026-12-03 — A whole-sector weapon reach froze the page on a 10x sector
- **Symptom:** after sectors went 10x wider, e2e `auto-fire-multitouch` (`?room=sector&worker=0`, phone context) hung on "Placing your ship"; the page main thread was blocked for 10–40 s whenever a missile frigate drone was near.
- **Cause:** the dashed aim-line guide is drawn to the mount's reach, one dash per 10 u; the cruise missile's reach is the sector diagonal (`SECTOR_SPAN_REACH`, ~5,657 km at 10x), so each rack built ~565,000 dashes for Pixi to tessellate and draw.
- **Rule:** never size drawn geometry from a sector-scaled distance; anything drawn from a reach stops at the widest view (`aimLineLengthForMount` caps at `shellViewHalfExtent` corner to corner).

## 2026-12-03 — Colyseus `@view()` is per class and filters the whole room
- **Symptom:** (sensors B2.2 trial) with `@view()` on `SectorState.structures`, a client with no `StateView` decoded no structure row at all, and every room would have paid one encode per client view per patch.
- **Cause:** one view-tagged field anywhere in the state tree sets `TypeContext.hasFilters` for the room: the serializer switches to its filtered path and a viewless client gets only the shared, untagged part. And the `view()` decorator on a subclass writes into the field record it finds, which for an inherited field is the PARENT's (it would tag the base class too).
- **Rule:** tag only a room-specific subclass (`SensorsSectorState`: `Metadata.initialize`, copy the field record, then `view()`), never register it with `TypeContext`, and lock `hasFilters === false` for the plain state (`tests/integration/wire/structureViews.test.ts`).

## 2026-12-03 — A room-state row that comes and goes must not make a drawn ship
- **Symptom:** (sensors B1c) with ship rows per client view, a ship re-entering a view could arrive as its row before its snapshot pose; `syncMirror` made the mirror entry from the pose-less row, at the world origin, until the next snapshot.
- **Cause:** ship rows carry no pose (by design); before view filtering a row only appeared at a join, so the origin seed was rarely seen.
- **Rule:** in a sensors room a remote ship entry is made only by the snapshot router (pose from the snapshot, kind from the row); a row alone never makes one (`src/client/sensors/hiddenShipRows.test.ts`).

## 2026-12-04 — A fleet capital's shells killed the capital beside it
- **Symptom:** in the trailer battle room the pilot's AI-flown heavy cruiser and battleship killed their own battlecruiser (~1,500 u apart on one line) with 5" and 8" shells in 33-51 s, while their turrets engaged raider fighters.
- **Cause:** two holes in `NpcLineOfFire.hullLineBlocked`. It measured the line to the brain's trigger target, but a capital's turrets fire on their own group locks with no brain trigger, so it found no target and let every shell through unchecked. And a naval shell's line ended at its target, while a shell that misses a small fighter flies on for its whole reach.
- **Rule:** a line-of-fire check measures to the target THAT barrel fires at (its mount's group lock), never a per-ship stand-in, and runs as far as the shot can fly; only a homing missile's line ends at its target. A gate that finds no target must not mean "clear" for a gun that is firing. Lock: `fleetCapitalShellLine.test.ts`.
