# Cinematic Camera — `CameraDirector`

A scriptable camera layer for showcase / trailer capture (and any future
in-game cutscene). It sits **above** the gameplay `Camera`
(`src/client/render/worker/Camera.ts`) and drives it from plain-data shot
scripts. In normal play it is inert: no script, no cost.

## Why it exists

The gameplay camera only knows how to follow the local ship (plus spectator
free-roam and the one-shot pilot-swap glide). Filming the game needs framed
groups, keyframed dollies, slow orbits and tracking of *other* entities, and it
needs them to be **repeatable**: the same script must produce the same camera
move every time the showcase is re-recorded (see
[showcase-pipeline.md](showcase-pipeline.md)).

## Moving parts

| Piece | File | Role |
|---|---|---|
| Shot data | `src/core/contracts/cameraScript.ts` | `CameraCue[]` / `CameraShot` union. Plain data, structured-clone safe, game-space (Y-up) coordinates. |
| Director | `src/client/render/camera/CameraDirector.ts` | Pure. Advances cues by time, resolves this frame's target (pixi space) from a `CameraTargetLookup`. |
| Spring | `src/client/render/camera/smoothDamp.ts` | Critically-damped spring (no overshoot), alloc-free. |
| Camera hook | `Camera.setDirectorTarget / clearDirector` | Applies the target inside `Camera.tick` with the spring; zoom damped in log space. |
| Renderer seam | `IRenderer.setCameraScript(cues \| null)` | Main-thread `PixiRenderer` + worker `SET_CAMERA_SCRIPT` message. |
| Automation hook | `window.__eqxCinema` (DEV) | `play / stop / setHud / isScripted` for Playwright. |
| HUD mode | `src/client/cinematic/hudMode.ts` | `?cinematic=1` / `?hud=full\|minimal\|none` → one class on `<html>`. |

## Shot types

| Shot | Use |
|---|---|
| `hold { x, y, zoom }` | Fixed framing. |
| `track { target, zoom, offsetX?, offsetY?, leadMs? }` | Follow an entity; `leadMs` looks ahead along its measured velocity. |
| `frame { group \| ids, padding?, minZoom?, maxZoom? }` | Fit a group (`ships`, `drones`, `structures`, `asteroids`, `scrap`, `all`) or explicit ids. A group counts structures the renderer hid off screen (view culling), so the framing never depends on what is already in view (`camera/groupBounds.ts`). |
| `path { keys[{t,x,y,zoom}], easing? }` | Keyframed dolly; zoom interpolates geometrically. |
| `orbit { x, y, radius, periodMs, zoom }` | Slow circular drift for establishing shots. |
| `followProjectile { shooter, weapon?, zoom, leadMs?, waitZoom?, latchEaseMs?, waitOffsetX?, waitOffsetY? }` | Ride the shooter's next naval shell to its impact (see "Projectile follow"). |
| `release` | Hand the camera back to gameplay follow. |

Each cue carries `atMs` (relative to script start) and `smoothMs` (spring time
constant; `0` = hard cut, default 450).

Entity ids: `'local'`, a playerId, or `swarm-<entityId>` (the renderer's sprite
keys).

## Ownership rules (load-bearing)

1. **One driver.** While a script plays, the director is the only thing moving
   the camera. `Camera.tick` precedence is **director > glide > follow > pan**;
   activating the director clears the follow target, cancels any glide and
   kills momentum. `PixiRenderer.update` stops re-issuing the local-ship follow
   while a script is active (the same pattern as spectator mode). Without this,
   the follow target that `Camera` keeps between frames snaps the view back to
   the ship every tick.
2. **Read rendered poses.** Targets come from sprite positions after this
   frame's sprite update, the same source the gameplay follow uses. Never
   re-interpolate a drone (one-pose-per-frame, invariant #12).
3. **Smoothing lives in `Camera.tick`.** The director only sets the target, so
   camera motion stays at the 60 Hz ticker rate even when `update()` runs at the
   30 Hz worker render cadence.
4. **No allocation per frame** (invariant #14): director state is class fields,
   the lookup's group scan uses one pre-bound `Map.forEach` callback, and the
   `Camera` computes its centre inline (the `center` getter allocates).
   Locked by `CameraDirector.heapDelta.test.ts`.
5. **Keyframes never touch Zustand** (invariant #2). `__eqxCinema` calls the
   renderer directly; the HUD mode is a CSS class, not a store field.
6. **Halo radar re-anchors** on the camera centre while a script plays
   (`HaloRadar.setCameraRelative`), since the subject may not be the ship.
7. **Lock visuals are HUD (2026-11-10).** Below `hud=full` the fire-control
   lock visuals are hidden, in the DOM and in the world: the lock banner
   (`fc-lock-band`, an `index.html` rule), and through
   `IRenderer.setHudOverlays(lockMarks, radar)` (worker `SET_HUD_OVERLAYS`)
   the `AimFeedbackRenderer` layer (lock rings, brackets, firing lines, threat
   arcs, pulsing diamonds), the hover outline, structure turret range rings and
   aim lines, and the off-screen edge radar. The pure decisions are
   `lockOverlaysVisible(mode)` and `radarVisible(mode, search)` in
   `cinematic/hudMode.ts`; `?radar=1` keeps the radar (the `radar` shot).
   App pushes them when it creates the renderer and on every `__eqxCinema.setHud`.
   The `fc-*` shots use `hud=full`, so they still film fire control.

8. **The zoom-in limit is not the pilot's (2026-11-12).** The gameplay zoom-in
   cap follows the piloted hull so it always fits on screen
   (`Camera.setMaxScale`, see [ship-scale.md](ship-scale.md) "Camera"). A
   scripted shot keeps the constructor's limit (3), so it can still frame a
   detail of a capital; on `clearDirector` the camera eases back inside the
   pilot's cap.

## Projectile follow

`followProjectile` is the trailer's "ride the railgun slug" shot: the camera
sits on the shooter, rides the next shell it fires, and holds on the impact.

- **What it rides.** Naval shells are events
  ([shell-events.md](shell-events.md)): `ShellSalvoStore.place` writes each
  drawn shell into `mirror.projectiles` (`event: true`, game space, velocity in
  u/s, `ownerId` = the salvo's wire owner: a playerId or `swarm-<eid>`). The
  shot reads those drawn poses, never the salvo records, so it rides what is on
  screen (#12). Snapshot bullets and ghosts are never latched. `'local'`
  resolves to `mirror.localPlayerId` (a parked hull's shells still carry the
  playerId).
- **Which shell.** The renderer has no display tick, so "the next shell" means
  one not in flight when the cue started: on the cue's first frame
  `ProjectileLatch.arm` (`render/camera/projectileLatch.ts`) remembers the
  matching shells already flying (up to `LATCH_SEEN_CAP`, a fixed array, no
  allocation); each frame `latch` returns the first matching id it has not
  seen. `weapon` narrows it to one gun. The shot latches once per cue and
  never re-latches; a later `followProjectile` cue re-arms.
- **Riding.** Target = the shell's pixi pose + its exact velocity ×
  (`leadMs` + `FOLLOW_PROJECTILE_SMOOTH_MS`), on that short spring (80 ms):
  a rail slug crosses a screen in a fraction of a second, so the cue's 450 ms
  spring and the `track` shot's 250 ms velocity EMA would leave it behind. A
  pass-through hit keeps the shell flying, so the camera stays on it.
- **Impact.** The store deletes a shell in the pass that draws its hit, so the
  shot holds the last drawn pose (where it struck) on a 250 ms spring
  (`FOLLOW_PROJECTILE_IMPACT_SMOOTH_MS`) until the next cue.
- **Waiting.** Until the shell appears the shot tracks the shooter like `track`,
  at `waitZoom` (default `zoom`): a wider wait keeps a capital's whole hull and
  the firing gun in frame, and `waitOffsetX/Y` (game units, like `track`'s
offsets) move the wait framing off the hull centre onto the gun about to fire
(a rail battleship's turret sits ~1.5 km from its centre). `latchEaseMs` (default 0) eases the ride's spring
  (smoothstep) from the cue's `smoothMs` down to 80 ms over that long after the
  latch, with the lead using the same value, so the hand-over from shooter to
  shell (and the zoom-in) is a glide instead of a whip.
- **Limits.** The lead uses game velocity, so at a sector speed other than 1×
  the spring trails a little more or less. A spectating client sees shells only
  if the shell hub routes them to it (checked by the trailer stream's A2 slice).

## Interest-window caveat

The client only receives full-fidelity entities inside the piloted ship's 3×3
interest window (2048 u cells, ~±3000 u). A shot that frames far from the ship
will show stale or missing entities. Keep the piloted ship near the action or
stay within that window.

## Tests

- `CameraDirector.test.ts`: each shot type, cue ordering, lead, hold-on-missing, release.
- `CameraDirector.followProjectile.test.ts`: waits on the shooter, latches only a new shell of the shooter/gun (no ghosts, no snapshot bullets), rides with the velocity lead, through a pierce, holds the impact, never re-latches, re-arms per cue.
- `projectileLatch.test.ts`: Y-flip and u/s → u/ms, seen list, cap.
- `groupBounds.test.ts`: `frame` group membership, incl. off-screen (culled) structures.
- `Camera.director.test.ts`: precedence over follow/glide/pan, spring convergence without overshoot, cut, zoom clamp, hand-back.
- `cameraLook.test.ts`: the look glide (`glideTo` with `holdMs`, missile FOCUS) leaves the followed ship, holds, and returns to the moving ship without a jump.
- `CameraDirector.heapDelta.test.ts` (`pnpm test:gc`): zero per-frame allocation.
- `protocol.test.ts`: `SET_CAMERA_SCRIPT` structured-clone round-trip.
- `tests/e2e/cinematic-camera.spec.ts`: HUD hide/show, hold lands on the game-space point, track converges on the rendered ship, release restores follow, followProjectile rides an injected shell.

## Client rules in detail

Moved verbatim from `src/client/CLAUDE.md`, which keeps the short form of each rule and points here.

- **Cinematic camera — `CameraDirector` (showcase capture, 2026-10-31).** `IRenderer.setCameraScript(cues | null)` (worker `SET_CAMERA_SCRIPT`) plays a plain-data `CameraCue[]` (`@core/contracts/cameraScript`: `hold`/`track`/`frame`/`path`/`orbit`/`release`, GAME-space Y-up). The pure [render/camera/CameraDirector.ts](../../src/client/render/camera/CameraDirector.ts) resolves each frame's target from RENDERED sprite poses (never re-interpolates — one-pose rule) and feeds `Camera.setDirectorTarget`; the spring smoothing runs inside `Camera.tick` with precedence **director > glide > follow > pan** (activation clears follow + glide + momentum, and `PixiRenderer.update` skips the local-ship follow while a script plays — the follow target otherwise persists and snaps the view back). The halo ring goes camera-relative while scripted. Inert in normal play. **Debug overlays never appear in showcase footage:** `?cleanworld=1` (an `fxKillSwitches` flag the capture pipeline always sets) drops the BackgroundGrid, turret aim-guide lines (`MountVisualManager.setAimLinesVisible`) and NPC callsign labels (the worker has no `window`, so `WorkerRendererClient` resolves the switches on the main thread and carries them on BOOT → `rendererArgsFromBoot`; lock `bootRenderer.test.ts`); `?noselfdmg=1` hides only the local ship's incoming damage numbers. HUD hiding is `?cinematic=1` / `?hud=full|clean|minimal|none` (`clean`/`minimal` also hide the sector-info panel, pilot toggle, idle warning chip and the landing's diagnostic/engineering buttons) → one `<html>` class (`cinematic/hudMode.ts`, styled in `index.html`) — no store field. **Lock visuals are HUD:** below `full` the lock banner (`fc-lock-band`) is hidden by that class, and `IRenderer.setHudOverlays(lockOverlaysVisible(mode), radarVisible(mode, search))` (worker `SET_HUD_OVERLAYS`; `WorkerRendererClient` re-sends it after BOOT) hides the world lock marks (`AimFeedbackRenderer`, hover outline, structure turret range rings + aim lines) and the edge radar (`?radar=1` keeps the radar). Pushed on renderer creation and on `__eqxCinema.setHud`. DEV hook `window.__eqxCinema` (`play`/`stop`/`setHud`/`isScripted`) calls the renderer directly (keyframes never touch Zustand, #2). Full story: [docs/architecture/cinematic-camera.md](../../docs/architecture/cinematic-camera.md). Locks: `CameraDirector.test.ts`, `Camera.director.test.ts`, `CameraDirector.heapDelta.test.ts`, `hudMode.test.ts`, `protocol.test.ts`, `tests/e2e/cinematic-camera.spec.ts`.
