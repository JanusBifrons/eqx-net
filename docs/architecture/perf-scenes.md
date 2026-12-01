# Perf scenes: measuring and locking performance

*Plan prancy-squishing-donut (performance lock-down), 2026-11-06.*

## Why

Before this, nothing measured speed on a PR:
- the micro-benchmarks were kept out of CI because GitHub's machines vary about 7× in speed;
- the `tests/perf` specs ran in no workflow;
- the netgate only judges the local player's prediction health, so it can't see server tick time, frame time or bandwidth.

Capital ships (many mounts, wide hulls, big art bakes) were about to land with no way to tell what they cost.

## The idea

A **perf scene** is a scripted, repeatable situation in a real room: a fleet fight, a raid warping in beside a base, a wide view over a battle. The runner plays it in a real browser on the real GPU and records what it costs. This is the industry's usual shape: Unreal's Gauntlet perf runs and FPS charts, Unity's Performance Testing package, replay benchmarks.

Three rules make the numbers trustworthy:

1. **Counts gate; timings compare.** Counts (bytes per second, display objects, live entities) barely depend on the machine. Timings (server tick, frame time) do, so a timing is only ever judged against a **base arm run on the same machine in the same session**, interleaved base/head/base/head (rustc-perf and Chrome's Pinpoint work the same way).
2. **Percentiles and hitches, never mean FPS.** One 120 ms stall in a second of 16 ms frames is invisible in a mean.
3. **Deterministic scenes.** A seeded room, a scripted timeline and an idle, near-invulnerable pilot, so both arms play the same scene.
4. **Fixed work.** Perf rooms set `perfFixedLoad`: no time dilation and no load shedding. With them on, an overloaded server slows its clock and drops drones, so a slowdown shows up as fewer ships rather than slower ticks. The first injected-slowdown run (2026-11-06) showed exactly that: head finished below the ship floor and its tick time didn't separate from base.
5. **Alternate the arm order** every rep. The arm that runs second in a round runs on a warmer machine; a fixed order gave head extra hitches in the self-test.

## Pieces

| Piece | Where |
|---|---|
| Scene timeline (spawn N ships at t, warp-in, hostility, end) | `src/server/rooms/scene/SceneScriptRunner.ts`, room option `sceneScript` |
| Scene catalogue (one entry = one `perf-<id>` room + camera + window) | `src/shared-types/perf/perfScenes.ts` |
| Server numbers: tick and worker-step percentiles while the scene runs, entity counts | `GET /dev/perf` (`scenePerfRegistry.ts`) |
| Client numbers: main-thread frame interval, renderer cost (worker or main), long tasks, display objects, heap | `?perfprobe=1` → `window.__eqxPerf` (`src/client/debug/perf/perfProbe.ts`) |
| Network bytes | the runner, from DevTools network events (no app code; works on a phone too) |
| Runner, A/B and ledger | `pnpm perf:scenes` (`perf/run-perf.ts`) → `perf/ledger/*.json` |
| Verdict | `perf/verdict.ts`: exact Mann-Whitney U plus a relative AND an absolute floor per metric; RED / GREEN / INCONCLUSIVE, optional A/A noise floor |

## Running it

```
pnpm perf:scenes                                  # every scene, 8 reps, head vs origin/main
pnpm perf:scenes --scenes fleet-fight --reps 4    # one scene, the fewest reps that can decide
pnpm perf:scenes --base HEAD --head-params shiplight=gpu --noise-check   # one switch, with a noise floor
pnpm perf:scenes --scenes naval-broadside --base HEAD --base-env "EQX_NAVAL_RANGE=real" --head-env "EQX_NAVAL_RANGE=real&EQX_SHELL_EVENTS=1" --base-params navalRange=real --head-params navalRange=real   # a process-wide server switch, same commit (shells-as-events slice 3; that switch is gone since slice 4)
pnpm perf:scenes --head-only --reps 1             # a quick look, no A/B
pnpm perf:scenes --device phone-proxy --cpu-rate 2 --base HEAD --base-params shiplight=baked --head-params shiplight=medium   # phone-class, on the laptop
pnpm perf:phone --base HEAD --base-params shiplight=baked --head-params shiplight=medium      # on a real phone over adb (below)
```

`--base HEAD` means this checkout's HEAD (resolved before the perf-base worktree is checked out; before 2026-11-08 it silently meant that worktree's own, stale HEAD).

## Reading the verdict: RED, GREEN, INCONCLUSIVE (2026-11-08)

Each gated metric gets one of three verdicts (`perf/verdict.ts`):

| Verdict | Means |
|---|---|
| **RED** | head is worse by more than the metric's relative AND absolute threshold, p < 0.05 (exact two-sided Mann-Whitney), and (with `--noise-check`) the move is bigger than this host's same-code spread. |
| **GREEN** | the move is under the thresholds, **and** the rep count could have produced p < 0.05. A real regression would have shown. |
| **INCONCLUSIVE** | the run can't tell. Too few reps to ever reject; or over the thresholds but not significant; or over the thresholds but inside the A/A noise ("within host noise (×N)"). |

The scene is RED if any metric is RED, else INCONCLUSIVE if any gated metric is, else GREEN. The runner exits 0 GREEN, 1 RED or INVALID, 3 INCONCLUSIVE.

**Minimum reps.** The exact test's smallest possible p is 2 / C(2n, n): 0.10 at 3 v 3, 0.029 at 4 v 4. A 3-rep A/B can never go RED, so before this change its "GREEN" meant nothing (the GPU-lighting A/Bs in #344–#346 were 3 reps). So:
- `--reps` defaults to 8;
- odd counts round up to even (each arm runs second in a round equally often; the second slot runs on a warmer machine);
- below 4 reps per arm a metric is INCONCLUSIVE, never GREEN.

**Noise floor (`--noise-check`).** Adds a third arm, `aa`: the base build with the base params again, booted fresh. Per metric, the spread is max(base/aa, aa/base) of the two arm medians, the same statistic as the head/base ratio over the same number of reps. A head move no bigger than that can't be RED. It is on by default when base and head are the same commit with the same params (an A/A run), and opt-in otherwise; it adds 50 % to the run time. With three arms the order walks all six permutations, and base-before-head still flips every rep. A laptop's same-code spread reached ×2 on hitches (2026-11-08), so on a laptop a hitch "regression" under ×2 is noise until shown otherwise.

**Host-load gate (2026-11-08).** A parallel Claude session once ran its own game server through a whole perf run and nobody noticed. Before and after every rep the runner samples the host (`showcase/hostLoad.ts`):
- system CPU % over 1 s, from `os.cpus()` tick deltas;
- free RAM;
- listeners on the game's ports (2567/5173 dev, 2667/5273 netgate, 2767/5373 capture, +1 and the usual offsets) or EQX node processes, owned by a PID outside this run's process tree.

A rep is **INVALID** (excluded from the verdict, kept in the ledger with its samples) and repeated up to 2 more times, 15 s apart, when free RAM < 1 GB, CPU > 25 % of all cores before it starts, or a foreign game server / Vite is listening. Flags:
- `--ignore-ports 2567,5173` acknowledges a known listener (logged in the ledger);
- `--max-cpu-pct N` moves the CPU limit;
- `--no-load-gate` records only.

Parallel sessions: `EQX_SHOWCASE_PORT_OFFSET=<n>` moves the perf arms to 2767+n / 5373+n (head +1). The capture servers kill whatever listens on their own ports at start, so two runs on one machine must use different offsets.

**The ledger records the run's conditions**: each arm's SHA, full client URL params (`art`, `fx`, `shiplight`, `worker`, …) and server env (the injected burn), the device, the GPU renderer string the browser really used (`UNMASKED_RENDERER_WEBGL`), and the host (CPU model, threads, total and free RAM). Two ledgers from different hosts or renderers are not comparable.

The base arm is a worktree at `.claude/worktrees/perf-base` that shares the root `node_modules` through a junction. Never remove it with `git worktree remove` while the junction is there: that deletes through the link (2026-11-06). Run `cmd /c rmdir <dir>\node_modules` first.

A run is **INVALID**, never fast, if any of these happen:
- a scene spawn was refused (slot pool full);
- the scene never reached its end;
- too few ships were left;
- too few frames were recorded.

## The per-PR count gates (plan machine-independent-perf WS3, 2026-11-08)

The user's laptop is noisy (×2 on hitches, same code) and the desktop isn't always there, so wall-clock timing can't gate a PR anywhere. What gates is **counts**: numbers the host can't move. Timing stays in `pnpm perf:scenes` as an A/B tool.

Two gates, both on every PR, both on any machine:

| Gate | Where | What it asserts |
|---|---|---|
| **Server** | `tests/integration/sectorRoom/perfSceneCounts.test.ts` (integration-tests job) | per scene (`fleet-fight`, `teleport-raid`, `wide-view`, and the capital baseline `capital-fleet` / `capital-duel`, wrap-up W2d: rx and busyness only, no work budget yet): no refused spawns, the scene busy enough, rx KB/s, and the work per tick over the first 720 **scene ticks**: bodies stepped, AI agents ticked, binary swarm records and bytes encoded, entities per JSON snapshot |
| **Client** | `pnpm perf:counts` (`perf/run-counts.ts`, CI job `perf-counts`, advisory) | per scene × `shiplight` (`fleet-fight`, `wide-view` × `baked`, `high`; plus the print-only `wreck-field`, `wreck-field-far`): WebGL draw calls per frame (p95), display objects, texels uploaded in the window, atlas pages |

Budgets live in `src/shared-types/perf/perfBudgets.ts` (`COUNT_BUDGETS`, `CLIENT_COUNT_BUDGETS`): max of the calibration runs + 25 %, rounded up, each naming its runs in `measured`. Both tests report EVERY budget a run broke, not just the first.

**Why these are host-independent:**
- The scene script is **tick-driven** (`SceneScriptRunner`), so a slow host plays the same ticks. The server gate reads its counters after a fixed number of scene ticks; the client gate measures between two **scene** times (t = 11 s – 19.5 s, polled from `/dev/perf`), not wall time.
- The client gate renders with **SwiftShader** (`--use-angle=swiftshader`) on every host, so the GL driver is the same on a laptop, a desktop and a GitHub runner.
- `?perfcounts=1` **pins the effects tier to High** (`EffectsBudget.pin`). Without it a slow host's budget drops effects and draws less, which would read as an improvement.
- Draw calls are counted by wrapping the WebGL context's draw entry points (fixed-arity wrappers, no allocation) and closing each frame on Pixi's `postrender` runner. It works on the worker renderer and on `?worker=0` (same counts: 22 draws p95 wide-view/baked both ways).

**What varies, and why it's not the host.** Combat plays out differently every run: wide-view ended one run with 50 ships and another with 135. So display objects (4.9k–7.2k fleet-fight) and the close fleet-fight's draw calls (40–140 p95 baked, over 6 runs on two hosts) swing with the battle. The wide shots' draw calls barely move (LOD dots: 20–22 baked, 25 high). Contacts per tick swing ±25 % on one machine, so they are print-only.

**Server work counters** (`SceneWorkCounters`, in `/dev/perf` as `work`): plain numeric fields bumped on the tick path only while a scene runs (#14). Alongside, print-only CPU time: process CPU per tick over 60-tick batches (`process.cpuUsage()`), the main thread's CPU inside `update()` on 1 tick in 10 (`process.threadCpuUsage()`, Node ≥ 23.9 only; Windows rounds it to ~15.6 ms ticks, so treat it as rough), and the physics worker's event-loop utilisation. **Process CPU is NOT the tick's work**: the shared room tick pump (`roomTickPump.ts`) spins between ticks when a timer sleep would land late (always at 1× on Windows), so the main thread can read ~100 % busy whatever it does. The perf ledger records all of these.

**Ports.** `perf:counts` shifts the capture ports by `EQX_SHOWCASE_PORT_OFFSET` (default 400: server 3167, Vite 5773), so it never touches the dev ports or a parallel session. It refuses to start if anything listens on its ports, and kills nothing it didn't start.

**Local vs CI (2026-11-08, PR #356).** The server work counts on a GitHub runner fell inside the desktop's run-to-run range on every metric (fleet-fight bodies 38.6 vs 38.4–39.9; teleport-raid identical to 0.1). Client: wide-view draw calls p95 matched exactly (20 / 25); fleet-fight stayed inside the desktop spread. The one host difference is atlas pages on wide-view/baked: 9 on CI vs 8 on the desktop (bake completion order packs one more page), so that budget comes from the CI max. The runner rendered only 17–27 frames in the window under SwiftShader at full size, so the page renders at device scale 0.5 (a 480×270 backbuffer; layout, camera and LOD follow the CSS size, so the counts are unchanged) and a run needs ≥ 20 frames. Counts depend on the VIEWPORT (the camera zoom scales with width; at 640 px the fleet fight drops to LOD dots), so it is fixed at 960×540 CSS. The close fleet fight's draw calls are a loose gate: p95 40–140 over 6 runs on both hosts, all scene (explosions on screen), none host.

**Self-tests (2026-11-08):**
- Server: fleet-fight with 45-ship waves instead of 30 failed rx (281 > 275 KB/s), bodies (52.7 > 50), AI agents (51.8 > 48) and entities/snapshot (90.9 > 86). With 40-ship waves (+33 %) it passed: fights thin out, so bodies rose 22 %. The gate catches ~25 %+ growth in per-tick work, not 10 %.
- Client: 40 shapes with alternating blend modes (each breaks the batch) put wide-view at 61–62 draw calls p95 against budgets of 28 / 32: both failed.

```
pnpm perf:counts                          # gate: 2 scenes × 2 lighting levels (+ 2 print-only wreck scenes), ~4–6 min
pnpm perf:counts --calibrate              # print readings + the budgets they'd set
pnpm perf:counts --scenes wide-view --shiplight baked --worker 0
pnpm perf:counts --runs 2                  # pool 2 runs per window (CI: SwiftShader renders 15–18 frames a run; frames add, counts take the worst run)
```

`pnpm bench:gc` stays out of CI. It gates GC pause times and major-GC counts, which depend on the machine (its baseline had 0 major GCs and a run on 2026-11-06 had 1). A true per-tick allocation count needs a heap-profiling harness; that's a follow-up.

## The perf lab: watch it on your own device

The harness's numbers come from a headless laptop browser with an idle pilot. To check that they match what a person sees, `pnpm perf:lab` serves the scenes on the local network:
1. It prints a link: `http://<pc-ip>:5374/__perf-lab__/index.html`. When pasting it into chat, put it in a code block so Markdown doesn't eat the `__`.
2. Open the link on a phone or another browser and tap a scene. It plays in the real game on that device, with a countdown chip.
3. When the scene ends, the device posts its reading (frame times, hitches, renderer cost, device, plus the server's tick numbers for the same window) to `POST /dev/perf/client`. The reading is saved to `perf/ledger/devices/`.
4. The viewer only says whether it looked smooth. Nobody pastes numbers.

Those verdicts, next to the numbers from the same take, set the absolute budgets per device (`perf/budgets.{desktop,phone}.ts`, still to come).

## The phone lane: `pnpm perf:phone` (2026-11-08)

The perf lab gives one reading per tap. The phone lane runs a full A/B on a real Android phone, unattended: the same arms (base, head, optional `aa` noise arm), the same arm order (`perf/order.ts`), the same probe reads (`?perfprobe=1` + `GET /dev/perf` + DevTools socket bytes), the same verdict (`perf/verdict.ts`) and the same ledger shape as `pnpm perf:scenes`. Only the browser differs: Chrome on the phone, driven through Playwright's `_android` over adb (the path `tests/mobile-perf/helpers/androidConnect.ts` proved).

```
pnpm perf:phone --scenes fleet-fight,wide-view --reps 8 --base HEAD --base-params shiplight=baked --head-params shiplight=medium --noise-check
```

- **Where things run.** The game servers run on the laptop (one arm at a time, ports as for perf:scenes). The phone reaches Vite through `adb reverse tcp:<port>` (USB or wireless adb, no Wi-Fi routing needed, and `localhost` is a secure context); `--lan` uses the laptop's LAN IP instead (`HOST_LAN_IP` overrides the pick). Chrome is relaunched for every run, like perf:scenes' fresh context per run.
- **Fails fast.** Before any worktree or server is touched it runs `adb devices -l` and stops (exit 4) with what to do: adb not on PATH, no device, the USB-debugging prompt not accepted, a device offline, or several devices and no `--serial` (or `ANDROID_SERIAL`). Flags that only mean something for the laptop proxy (`--device`, `--cpu-rate`, `--headed`, the burn injections) are refused.
- **The phone's own noise.** A hot phone throttles its clocks. Before every run the lane reads `dumpsys thermalservice`; at or above `--max-thermal` (default 2, MODERATE), or with the screen off or locked, the run is INVALID and repeated after 30 s (up to 2 more times), the same way a busy laptop is. The laptop's host-load gate still applies too (the server arm runs there). Every sample is kept in the ledger (`load.before/after.{host,phone}`).
- **Saved settings.** Chrome on the phone keeps its localStorage between launches, so an arm without `shiplight` would run the phone's saved Lighting level. The lane warns when only one arm pins it; pin both.
- **Ledger.** `perf/ledger/<stamp>-<sha>-phone-<model>.json`. `device` is the phone ("phone · Google Pixel 7 · Android 14 · Mali-G710": model, Android version, and the GPU renderer string Chrome reported), `phone` has the getprop identity, SoC and thermal status at start, `host` is the laptop that ran the servers. `--append <ledger>` adds chunks, as for perf:scenes.
- **Exit codes:** 0 GREEN, 1 RED or INVALID, 3 INCONCLUSIVE, 2 crashed, 4 no usable phone.

On the phone, first time: Developer options → USB debugging on; accept the "Allow USB debugging?" prompt; in Chrome enable `chrome://flags/#enable-command-line-on-non-rooted-devices` and Relaunch; set a long screen timeout. The laptop needs adb (Android platform-tools) on PATH.

**No phone?** `pnpm perf:scenes --device phone-proxy --cpu-rate 2 ...` runs the same A/B on the laptop with Chrome's CPU throttled and a phone screen. It is a proxy: CPU only, with the laptop's GPU. When the two disagree, the phone wins. The GPU-lighting question's exact commands for both lanes are in [gpu-lit-ships.md](gpu-lit-ships.md#open-question-cost-on-weak-hardware).

Code: `perf/run-phone.ts` (the CLI) and `perf/phoneLane.ts` (arg parsing, the adb device check, the thermal gate, arm plan; unit-tested with adb mocked in `perf/phoneLane.test.ts`). The per-run measurement mirrors `run-perf.ts` `runOnce`; a metric added there must be added to the phone lane too.

## Proving the gate sees a regression

The runner can slow the head arm on purpose: `--inject-server-burn N` busy-waits N ms in every server tick of the perf rooms, and `--inject-client-burn N` does the same in every client frame. Before a metric gates anything, two runs must hold:
- main-vs-main comes back GREEN;
- an injected run goes RED on the right metric.

### Results (laptop, 2026-11-06)

- **Self-test:** 5 reps of idle and fleet-fight, identical code on both arms. Every gated metric GREEN. Ledger: `perf/ledger/selftest-2026-11-06.json`.
- **Injected:** fleet-fight, 4 reps, head slowed by 6 ms per server tick and 20 ms per client frame. The planted metrics went RED, the others stayed GREEN:

  | Metric | Verdict | Base | Head | p |
  |---|---|---|---|---|
  | server tick p95 | RED | 17.6 ms | 34.5 ms | 0.03 |
  | frame p95 | RED | 16.8 ms | 50 ms | 0.03 |
  | hitches | RED | 18 a minute | 482 a minute | 0.03 |

  Ledger: `perf/ledger/inject-2026-11-06.json`.
- **How sensitive it is:** the laptop is noisy. Base fleet-fight tick p95 ranged from 10 to 19 ms across one session, so the gate catches large regressions (around 1.5× or more), not 10 %. It needs at least 4 reps per arm: with 3, Mann-Whitney can never reach p < 0.05. Until 2026-11-08 the verdict still called such runs GREEN; now they are INCONCLUSIVE (see above).
- **Re-run with the three-way verdict (desktop, RTX 5070 Ti, 2026-11-08):** `--reps 3` with the same burns rounds up to 4 reps and goes RED (server tick p95 2.15 → 8.08 ms, frame p95 16.8 → 33.4 ms, hitches 0 → 323 a minute, each p = 0.03). The same ledger's first 3 reps per arm re-judged give INCONCLUSIVE on every gated metric (min p 0.10). Ledger: `perf/ledger/inject-2026-11-08.json`.
- **A finding:** a sustained 60-ship fight (180 ships over the window) pushes the laptop server's p99 tick to about 40 ms with load shedding off, against a 16.7 ms budget. In real play, time dilation and shedding absorb it.

## The RTS fleet scene (`rts-fleet`, 2026-11-14)

The scene script's `fleet` step gives the first pilot N PARKED hulls (a roster row each, rebuilt through the lingering-hull restore path), each flown by its wingman brain in a mode and stance. `rts-fleet` is 40 fighters on hunt / aggressive against 20 hostile drones reinforced every 8 s; the hulls' hit points are huge so the fleet stays 40 strong. Measure the cost of the brains with the kill switch on the base arm:

```
pnpm perf:scenes --scenes rts-fleet --reps 4 --base HEAD --base-env "EQX_DISABLE_WINGMEN=1"
```

`/dev/perf` `work` prints (never gates) `wingmenPerTick`, `wingmanReplansPerTick`, `wingmanHostileQueriesPerTick` and `wingmanHostileScansPerTick`.

**First reading (desktop, RTX 5070 Ti, 4 reps, wingmen off → on):** server tick p95 0.76 → 1.15 ms (GREEN, ≈ 10 µs per wingman), p99 1.08 → 1.37 ms, worker tick p95 0.46 → 0.68 ms, contacts per tick 6.7 → 27 (hulls under way bump each other and the drones); client frame p95 unchanged at 16.7 ms; rx 379 → 479 KB/s (RED, +26 %, ≈ 2.5 KB/s per wingman: the moving hulls' poses, their shots and the wrecks they make) and display objects 4,637 → 5,243 (RED, +13 %). Re-plans 6.5 a tick (40 / 6), one owner-hostile swarm scan a tick (the per-owner cache), 19 lookups a tick. The RED rows are the price of a live fight, not a defect. Client draw calls (`perf:counts`, one run): 149 p95 baked, 240 high. Ledger: `perf/ledger/2026-11-14T13-01-30-309Z-2b116a41-desktop.json`.

## The rock-cut scene (`rock-cut`)

Eight still rocks (scene steps `rocks`, then `rockCut` at t = 2 s) are mined to a break through the mining laser's real wear path (`RockCutter.sceneCut`: one line per rock, angle and fracture seed from the rock id, so both arms break the same way). Their 16 wreck pieces stay on screen at the normal zoom, where each piece draws its stretch of the rock's surface with the field rock shader, all rocks and pieces in one mesh (`rockBatch.ts`; no mask; before the field shader it was one batched mesh of the rock's bake). Client draw calls (`perf:counts`, SwiftShader, baked): 12 p95 broken = 12 whole (a per-piece polygon mask cost 60). The intact arm is the same commit with the cut switched off:

```
pnpm perf:scenes --scenes rock-cut --base HEAD --base-env EQX_SCENE_ROCK_CUT=0
```

## The galaxy field scene (`galaxy-field`)

A real asteroid-marked galaxy sector's cut field (sol-prime: seed and pocket clearings exactly as `resolveSectorConfig` boots the live sector), the pilot idle at the belt warp drop on the belt clearing's edge, camera pulled out. The room options come from `src/server/rooms/perfRooms.ts` (`galaxyField` on the scene). The no-field arm is the same commit with the field off:

```
pnpm perf:scenes --scenes galaxy-field --device phone-proxy --cpu-rate 2 --base HEAD --base-env EQX_SCENE_GALAXY_FIELD=0
```

First reading: [macro-terrain](macro-terrain.md) (Galaxy sectors, phone cost).

## The navigation scene (`galaxy-field-nav`)

The `galaxy-field` sector plus a squad of eight owned fighters spawned beside the pilot and given a fleet MOVE (the `fleet` step's `moveTo`) about 10 000 u inward across the belt, so every hull asks the nav worker for a route round the rock. The work view prints the route work over the window (print-only, not yet calibrated): `navRoutes` (routes asked), `navExpanded` (cells their searches expanded), `navMessages` (commands posted to the nav worker: routes plus chunk, rock and obstacle events) and `navInFlightMax` (most routes unanswered at once). The A/B arm with no field (and so no nav field) is the same commit:

```
pnpm perf:scenes --scenes galaxy-field-nav --device phone-proxy --cpu-rate 2 --base HEAD --base-env EQX_SCENE_GALAXY_FIELD=0
```

Readings: [navigation](navigation.md).

## The wreck field scenes (`wreck-field`, `wreck-field-far`)

The client draw cost of a fully loaded old battlefield (macro-terrain F3, wreck fields slice 6; spots re-picked for the wreck fields 13 tuning). The room takes the opt-in room option `wreckField` alone (layout seed `thornfield` at 0,0, the most pieces of the test seeds; no rocks, `persistSector: false`). Its worst 5 × 5 chunk ring is centred on chunk (-1, 0): 337 live pieces of 158 hulls, nearly the whole field; the idle pilot spawns in that chunk at (-2200, 2500), clear of every footprint, so the streamer loads that whole ring (`perfRooms.test.ts` checks it is the worst ring and under `FIELD_LIVE_CAP`). `wreck-field` holds the normal play zoom (0.6) on the densest sideways-phone view in the ring (-700, -3500: 11 hulls, 25 pieces); `wreck-field-far` holds the fighter's zoom-out floor (0.15) on the densest floor view (-2200, -3000: 27 hulls, 61 pieces; fighter and frigate pieces become `wreckPieceFarLod` specks, capital pieces stay art). **Field off:** `EQX_SCENE_WRECK_FIELD=0` drops the `wreckField` option (the A/B's no-field arm: `--base HEAD --base-env EQX_SCENE_WRECK_FIELD=0`), as `EQX_SCENE_GALAXY_FIELD=0` does for `galaxy-field`; so both scenes have `minSwarm` 0, and the field arm's swarm count is read from the verdict.

**Print-only.** Both are in `CLIENT_COUNT_PRINT_ONLY` (`perfBudgets.ts`): `pnpm perf:counts` plays them by default and prints `print-only wreck-field/<shiplight>: draw calls p95 … · display objects …` at the end of its log (CI job `perf-counts`, step "Client count gate", and the `perf-counts` artifact JSON), never failing the run. They get `CLIENT_COUNT_BUDGETS` rows (and leave the list) once local AND CI numbers exist. Both are `soak` scenes, so a default `pnpm perf:scenes` skips them; the phone-proxy timing is slice 10.

## The base-flow scene (`base-flow`, structure restyle)

A small player base that pulses about once a second, so cables actually flow: a Capital, 4 Miners on rocks and 11 Solars, laid on the hex deck by the base generator (`scenarioLayouts.BASE_FLOW_OPTS`; each rock sits 500 u out the back of its Miner's hex). The `teleport-raid` citadel sends no `grid_pulse`, so cable flow never draws there. The scene exists only on the restyle stream, so `--base origin/main` is INVALID (the base arm has no such room). Compare on one commit instead:

```
pnpm perf:scenes --scenes base-flow --reps 4 --base HEAD --base-params fx=classic
```

The socket cables, nubs and charge cells follow `fx=new` (`restyleLook.ts`), not `restyle=`, so `fx=classic` is the arm without them. It also drops the rest of the new effects, which are already the player default on main.

**Layout change (structure shapes S2c).** The layout gained 5 connectors for the option-B Solar footprints (one more relay on each Miner spur, three more on the east spine) and its rocks moved outboard of the Miners, so compare from the new baseline, never against a reading taken before it.

**Reading (2026-11-20, 4 reps).**
- **Desktop** (ff8dca33d):
  - frame p95 16.7 → 16.7 ms;
  - render p95 0.5 → 0.5 ms;
  - tick p95 0.21 → 0.18 ms;
  - hitches 0.99 → 0;
  - display objects 575 → 791 (RED, ×1.38).
- **Phone-proxy** (`--device phone-proxy --cpu-rate 2`, 4d02eeb61):
  - frame p95 16.75 → 16.75 ms;
  - render p95 0.8 → 0.9 ms (×1.13, p = 0.11, GREEN);
  - hitches 0.99 → 0;
  - display objects 579 → 791 (RED).

Every timing is flat or better. The RED is the object count of the new look plus the rest of `fx=new`. The cables draw into the two shared `ConnectorRenderer` Graphics; each structure adds one nub Graphics, and the Capital crane about 15 parts.

Ledgers:
- `perf/ledger/2026-11-20T07-27-33-803Z-ff8dca33d-desktop.json`
- `perf/ledger/2026-11-20T07-40-14-377Z-4d02eeb61-phone-proxy.json`

A real phone timing is still owed before the stream's PR.

## The base-loop scene (`base-loop`, Sunday base loop)

The base a player builds in the Sunday loop, owned by the pilot (the first joiner adopts it, `PREBUILT_ADOPT_OWNER`), a fenced deck base laid by the base generator in sol-prime's centre clearing (r 7500, the one clearing the fenced deck fits; `galaxyField`, so the cut field streams around it): a Capital, 12 Solars (the fence's pylons draw most of the power), a Shipyard building an Interceptor, a Refinery, a Cargo Bay, the shield fence with its wall up and a Turret on a bastion outside it (`baseLoopLayout.BASE_LOOP_OPTS`). The pilot's Mining Skiff and two Interceptors are parked inside the fence (scene `fleet` steps, hold fire). A prebuilt entry's `recipe` puts a processor on that recipe with a junk blueprint copy in its slot, so the Shipyard is building from the start (a 40-pulse cycle, longer than the 30 s window). Since teleporter redesign T6 (2026-11-25) it also has a powered, paired Teleporter pair and an Ancients' gate past the fence (room option `testAlienGate`), both on a sideways phone's screen (`baseLoopLayout.test.ts`). `tests/integration/sectorRoom/baseLoopScene.test.ts` checks the scene really stages all that. The no-field arm: `--base HEAD --base-env EQX_SCENE_GALAXY_FIELD=0`. Readings before T6, and before the deck layout (deck only s4: a far bigger base, camera zoom 0.125), are of old layouts and cameras, so they do not compare with later ones.

```
pnpm perf:scenes --scenes base-loop --head-only --reps 4 --device phone-proxy --cpu-rate 2
```

**Reading (2026-11-21, phone-proxy, 4 reps, head only, 5c526aade).** Run with `--no-load-gate`: another session's shots server was up and outside CPU was 18–35 %, so every gated attempt was refused. A busy host only inflates these numbers.

| Metric | Median (range) | Budget |
|---|---|---|
| Server tick p95 | 0.41 ms (0.31–0.94) | 16.67 ms |
| Server tick p99 | 0.65 ms (0.38–2.2) | 16.67 ms |
| Frame p95 / p99 | 16.8 / 16.8 ms | the ~60 Hz internal work loop |
| Render p95 / p99 | 1.25 / 2.05 ms | |
| Hitches | 4.0 a minute (2.0–5.9) | |
| Display objects | 1,194 | |
| rx | 14.8 KB/s | |

Within budget. Ledger: `perf/ledger/2026-11-21T09-50-14-654Z-5c526aade-phone-proxy.json`. A real phone reading is still owed.

**Teleporter redesign T6 A/B (2026-11-25, phone-proxy, 16 reps per arm, `--no-load-gate`: the phone-host game server was busy).** Base = origin/main b75c96589 plus this layout (5809ce3b1); head = the T2–A3 stack plus the layout (11a840871), so both arms play the same pads and gate and only their looks differ. **GREEN**: frame p95 16.7 → 16.8 ms, hitches 4.9 → 5.9 a minute (×1.21, p = 0.48), render p95 1.35 → 1.3 ms, tick p95 0.43 → 0.44 ms, tick p99 0.59 → 0.68 ms, display objects 1,492 → 1,255. The first 8 reps alone were INCONCLUSIVE on hitches (host-noise reps on both arms); 8 more appended settled it. Ledger: `perf/ledger/2026-11-25T18-41-40-765Z-11a840871-phone-proxy.json`.

## The deck-bases scene (`deck-bases`, base platforms)

The cost of the hex-edge fence ring on NPC deck bases. The scene takes the `?room=deck-bases` pair (`testRooms/deckBasesRoom.ts`: two Traders refinery settlements, seed 7, sparse at the origin and dense to the east, both fenced) through `prebuiltLayout: 'deck-bases'`. It holds zoom 0.25 over the dense base's north-west fence at (10 800, 3 200) for 20 s: a sideways phone sees 19 ring pylons and gates there (whole pair: 103). The pilot idles in the gap between the bases. The old `deck-bases-rows` comparison arm (the same bases off the deck, straight-row fence) is gone: every room is a deck room (deck only 9). A `soak` scene, so name it:

```
pnpm perf:scenes --scenes deck-bases --reps 4 --device phone-proxy
```

## The freight-terminal scene (`freight-terminal`, freight dock)

The `?room=rig-terminal` world as a perf room: the pilot's Capital and a Freight Terminal, with two trader haulers docked on bays 2 and 4. Each of the six pads has its own arm and word. The camera holds the terminal at Fly zoom (0.2). The no-terminal arm drops the terminal and keeps everything else:

```
pnpm perf:scenes --scenes freight-terminal --reps 4 --base HEAD --base-env EQX_SCENE_TERMINAL=0 --device phone-proxy --cpu-rate 2
```

**First reading (laptop phone-proxy, CPU ×2, 4 reps, no terminal → terminal):** GREEN on every gated metric. Frame p95 16.75 → 16.7 ms, render p95 0.6 → 0.7 ms, server tick p95 0.27 → 0.25 ms, hitches 1.5 → 3.0 a minute (p 0.11, within noise), rx 10.5 → 10.9 KB/s, display objects 764 → 831 (+67: the terminal, six arms and six words). Ledger: `perf/ledger/2026-12-01T15-08-22-554Z-ad268aee7-phone-proxy.json` (local). The real-phone reading (`pnpm perf:phone`) is still owed.

## The galaxy map scene (`galaxy-map-250`, galaxy map at scale)

The in-game galaxy map overlay at 252 sectors on a sideways phone. The server boots with `EQX_GALAXY_SECTORS=x12` (12 copies of the 21-sector galaxy); a Vite dev server started with an `xN` value bakes the same copies into the client (`__EQX_GALAXY_COPIES__`, `galaxyCopies.ts`), so the map draws what the server serves. Each run joins sol-prime (Pixel 7 landscape, touch, CPU ×2, `art=machined&fx=new`, main-thread renderer), opens the map from the right rail and measures one window: hold the opening view 5 s, pan with touch drags, zoom out with the wheel until the scale stops shrinking (a synthetic two-finger pinch only moved the map), hold 5 s, then wait for at least two 10 s galaxy-stat polls. It is a client gesture script, not a server scene, so it has its own runner (`perf/run-galaxy-map.ts`) on the same pieces (CaptureServers, `?perfprobe=1`, the host-load sample, `perf/verdict.ts`). The host CPU gate is judged before each arm's server boots (the 252-sector server is part of the scene). Display objects count the whole Pixi stage, the world behind the map included; there is no Text-count hook.

```
pnpm heavy run --kind perf -- pnpm perf:galaxy-map --reps 4 --base-dir <base checkout with the copies hook>
pnpm perf:galaxy-map --stills <dir>     # open.png, mid.png, out.png of the overlay, no A/B
```

The base checkout must carry the two-file client hook (`galaxyCopies.ts`, `vite.config.ts`), else its map shows 21 sectors and the run is INVALID.

**First reading (laptop, CPU ×2, 4 reps, origin/main → the step-2 galaxy-map stack): INVALID.** 7 of 8 runs were refused for a busy host (other sessions' load 26–39 % against the 25 % gate, and a foreign Vite on :24678); valid runs base 1, head 0. Unjudged readings: frame p50/p95/p99 16.7/16.7/16.8 ms and 0 hitches a minute in every run on both arms; render p95 0.7–0.8 ms base vs 0.8–1.0 ms head; display objects 6116–8037 base vs 1900–3821 head. The arms do not reach the same zoom: main's floor is scale 0.120, the stack's 0.024 (the whole 252-sector galaxy on screen). Ledger: `perf/ledger/2026-12-01T18-03-23-903Z-54fc90dcc-galaxy-map-250.json`. Rerun on a quiet host before calling it.

## Adding a scene

Add one entry to `PERF_SCENES` with:
- the room options and `sceneScript`;
- the pilot spawn;
- a camera hold;
- the window;
- the minimum live entities for a valid run.

The room `perf-<id>` is registered automatically.

A scene marked `soak: true` runs only when named with `--scenes`: the long debris soaks, and the terrain stress scenes (`rock-field-1k`, `rock-field-4500`, `rock-field-fight`), which only terrain PRs need. The terrain scenes build their rock field with the bulk seed (`swarmCount`, `swarmRatio: 1` = rocks only, `swarmAtRest` = still rocks at the real asteroid mass, so they settle and sleep). What they measure and why: [macro-terrain](macro-terrain.md).

## Who runs it, and when

- **Claude runs it, not the user.** It is part of Claude's own verification before a PR that touches rendering, the server tick, the snapshot path or combat at scale. The verdict table goes in the PR body.
- **Phone-class checks need no phone.** `--device phone-proxy [--cpu-rate 2]` runs the same A/B on this machine with a throttled CPU and a phone screen. Its absolute numbers are far slower than a real phone; trust only base-vs-head. Don't ask the user to run phone tests or set up adb.
- **Another session on this machine?** Run with `EQX_SHOWCASE_PORT_OFFSET=300` (perf and showcase) so neither kills the other's servers, and only pass `--ignore-ports` for listeners you know are idle. Showcase takes record the same host-load samples in `manifest.json` (`hostLoad`).
- **Look and feature R&D** is measured on the game itself behind a flag: `pnpm perf:scenes --base <sha> --head-params <flag>` (see `showcase-pipeline.md` "Filming and review rules").

## Performance budgets and rules

Root `CLAUDE.md` keeps the short form of these rules.

| Surface | Budget | Notes |
|---|---|---|
| Physics tick (server + client `predWorld`) | 16.67 ms (60 Hz) | Fixed timestep (#4) |
| Drawer click → visible | ≤ 500 ms | See `docs/LESSONS.md` "Drawer perf paradigm + MUI sx-hoist rules" |
| Inline `sx={{...}}` allocation | Avoid per-render | Hoist static sx to a module const; `useMemo` for dynamic |
| GC pauses | < 2 ms | `scripts/analyze-cdp-profile.mjs` |
| Structures at base scale | Every number in [src/shared-types/structureBudgets.ts](../../src/shared-types/structureBudgets.ts), each with its measurement | Raised only by a reviewed change citing a NEW measurement; never widened to get green. Ledger: [structure-network-scale](structure-network-scale.md) |
| SectorRoom `update()` per tick | Per [src/server/CLAUDE.md](../../src/server/CLAUDE.md) | |
| Perf-scene COUNTS (every PR) | `src/shared-types/perf/perfBudgets.ts` (`COUNT_BUDGETS`, `CLIENT_COUNT_BUDGETS`) | Server: `perfSceneCounts.test.ts`; client: `pnpm perf:counts`. Budget = max of calibration runs + 25 %. See "The per-PR count gates" above |

**Gate on counts, compare timings.** A per-PR test never asserts a wall-clock bound: count the work (calls, ticks, bytes, draw calls) or print the time and gate nothing. Timings are judged only by `pnpm perf:scenes` (same machine, interleaved A/B). A new count budget is calibrated locally AND on CI; one that differs materially between them stays print-only.

- **Trust a metric only after its main-vs-main and injected-burn self-test** (see "Proving the gate sees a regression" above).
- INVALID is never "fast"; INCONCLUSIVE is never a pass; at least 4 reps per arm. Counts gate; timings compare only against the same-session base arm.
- **Per-entity art with its own draw call** (GPU-lit meshes) drops to a batched stand-in at the zoom where ships become far-zoom icons (wreck pieces: `wreckPieceFarLod`, [capital-destruction](capital-destruction.md)); never widen a draw-call budget instead.

## History

- **Phone proxy (2026-11-08).** Added because the user could not run phone tests themselves ("I can't do that").
- **Three verdicts and the 4-rep minimum (2026-11-08).** Before INCONCLUSIVE existed, 3-rep A/Bs (the GPU-lighting runs of #344–#346) were reported GREEN although a 3-rep exact Mann-Whitney can never reach p < 0.05.
- **Busy-host refusal (2026-11-08).** Reps started rejecting a loaded host (free RAM, CPU, foreign listeners) after parallel sessions skewed results.
