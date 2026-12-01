/**
 * Main → Worker wire format. Discriminated union on `type`; every
 * variant is structured-cloneable (no functions, no DOM/Pixi handles,
 * no class instances). Locked by `protocol.test.ts`.
 */

import type { FleetOverlayModel, FleetPickKindWire, FocusEntityKind, RenderMirror, SwarmRenderState } from '@core/contracts/IRenderer';
import type { EffectQuality } from '@core/contracts/IEffects';
import type { CameraCue } from '@core/contracts/cameraScript';
import type { SerialisedPointerEvent, SerialisedWheelEvent } from './serialisedEvents.js';
import type { SectorLiveState } from '../../../../shared-types/galaxySnapshot.js';
import type { SectorPresence } from '../../../../shared-types/galaxyPresence.js';
import type { FactionLookWire } from '../../../../shared-types/factions.js';
import type { RadarInsets, RadarPrefs } from '../../../../shared-types/settings/radar.js';

/**
 * Initialise the worker. Sent once after `new Worker(...)`.
 * `canvas` MUST be transferred (second arg to postMessage) — the
 * main thread loses control of it.
 */
export interface BootMsg {
  type: 'BOOT';
  canvas: OffscreenCanvas;
  width: number;
  height: number;
  /**
   * Device pixel ratio at boot. `width`/`height` above are LOGICAL (CSS)
   * px; the worker passes `resolution: dpr` to Pixi (HiDPI contract:
   * backing buffer = width × resolution) with `autoDensity: false`
   * (the transferred OffscreenCanvas has no CSS box for Pixi to write).
   * DPR changes at runtime arrive via RESIZE.
   */
  dpr: number;
  /**
   * Optional `?zoom=` override (on-device crispness/framing A/B). Absent
   * → renderer uses its DEFAULT_GAMEPLAY_ZOOM. The worker has no `window`,
   * so the main thread reads the URL param and forwards it here.
   */
  zoom?: number;
  /** Machined art look, resolved on the main thread (artMode.ts). */
  artMode?: 'classic' | 'machined';
  /** Test-only bake delay (`?artDelayMs=`). */
  artDelayMs?: number;
  /** New effects + backdrop (`?fx=new`). */
  fx?: boolean;
  /** Speed effects off (Settings → Graphics / `?speedfx=0`). Absent = on. */
  speedFxOff?: boolean;
  /** Dense-nebula look R&D (`?neblook=`), "preset:seed"; absent = today's. */
  nebLook?: string;
  /** GPU-lit art settings (`?shiplight=gpu`), plain data; absent = baked. */
  lighting?: import('../../art/lightingSettings.js').LightingSettings;
  /** Ship livery treatment (`?livery=a|b|c`); absent = today's paint. */
  livery?: import('../../art/artMode.js').LiveryTreatment;
  /** Structure livery (on by default, `?structLivery=0` = off); absent = off. */
  structLivery?: boolean;
  /** Structure style (`?restyle=a`); absent = today's art. */
  structStyle?: string;
  /** Restyle grid line look (`?lineLook=`); null = off. Absent = the default. */
  lineLook?: import('../../pixi/connectorLineLooks.js').LineLook | null;
  /** Restyle rig parts (`?rigs=0` = false). Absent = on. */
  rigs?: boolean;
  /** Deck floor look (`?deckTex=`). Absent = the default. */
  deckTex?: import('../../pixi/structureDeckTexture.js').DeckTex;
  /** Lit deck spike (`?deckLit=on`); absent = off. */
  deckLit?: boolean;
  /** Deck fence link look (`?fenceLook=`). Absent = the default. */
  fenceLook?: import('../../pixi/connectorFenceBeam.js').FenceLook;
  /** Fence post + link mock-up look (`?edgeLook=`). Absent = off. */
  edgeLook?: import('../../pixi/connectorEdgeLook.js').EdgeLook;
  /** Deck zone markings (`?zones=`). Absent = on. */
  zones?: boolean;
  /** Gate approach lights (`?approach=`). Absent = off. */
  approach?: boolean;
  /** Free build-slot outlines (`?buildSlots=`). Absent = on. */
  buildSlots?: boolean;
  /** Readable construction ring (`?buildRing=on|off`). Absent = on (the worker default). */
  buildRing?: boolean;
  /** Cut-field ore look (`?ore=`, F1c trial); absent = off. */
  ore?: import('../../art/artMode.js').FieldOreLook;
  /** Graphics quality (`?aa=` / `?renderscale=` / `?texsoft=`), plain data; absent = today's look. */
  quality?: import('../../graphicsQuality.js').GraphicsQuality;
  /**
   * FX kill switches (`?cleanworld=1`, `?nofilters=1`, …) resolved on the
   * main thread by `readFxKillSwitches()`. The worker has no `window`, so
   * reading the URL there yields all-off. Absent ⇒ the renderer reads its own.
   */
  fxKillSwitches?: import('../../fxKillSwitches.js').FxKillSwitches;
  /**
   * Touch-device flag (Equinox P6.1). The worker has no reliable
   * `window.matchMedia`, so the main thread (which knows via `isTouchDevice()`)
   * forwards it; the worker's PixiRenderer seeds the placement ghost at
   * screen-centre on touch. Absent ⇒ desktop (ahead-of-ship + hover-follow).
   */
  isTouch?: boolean;
  /** prefers-reduced-motion, read on the main thread (no matchMedia in a
   *  worker): the galaxy map then skips its tweens, pulses and drift. */
  reducedMotion?: boolean;
}

/**
 * Per-frame render request. Posted by the main thread after
 * `gameClient.updateMirror()`. The renderer reads this snapshot;
 * the worker's response (if any) is asynchronous via FEEDBACK.
 *
 * `RenderMirror` is plain data — no DOM/Pixi handles. Verified
 * structured-cloneable by `protocol.test.ts`.
 */
export interface MirrorUpdateMsg {
  type: 'MIRROR_UPDATE';
  /** The mirror WITHOUT `swarm` (it rides `swarmDelta`). */
  mirror: RenderMirror;
  /** The swarm as a change set against the worker's own copy (absent ⇒
   *  `mirror.swarm` is posted whole, the legacy shape). */
  swarmDelta?: SwarmDeltaMsg;
}

/**
 * The swarm map as a change set (render-mirror post delta, 2026-11-13). The
 * worker keeps its own copy (`SwarmMirrorReplica`) and applies this each
 * MIRROR_UPDATE, so the per-frame post costs what CHANGED, not every entry
 * (a sleeping wreck piece costs nothing). Encoder + replica:
 * `render/worker/swarmMirrorDelta.ts`; parity lock `swarmMirrorDelta.test.ts`.
 */
export interface SwarmDeltaMsg {
  /** Clear the worker's copy before applying (first post, or a new swarm Map). */
  reset: boolean;
  /** `mirror.swarm` exists (false ⇒ the worker's mirror gets no swarm). */
  present: boolean;
  /** Entries sent whole (new, or a non-pose field changed), with their ids. */
  fullIds: number[];
  full: SwarmRenderState[];
  /** Entries gone since the last post. */
  removed: number[];
  /** Pose-only changes packed as float64 records (layout in
   *  `swarmMirrorDelta.ts`); transferred, and handed back on FEEDBACK. */
  pose: ArrayBuffer | null;
  /** Float64 slots used in `pose`. */
  poseLen: number;
}

/** GalaxyMapLayer overlay state — driven by Zustand useEffects in `App.tsx`. */
export interface SetVisibleMsg { type: 'SET_VISIBLE'; visible: boolean }
export interface SetCurrentSectorMsg { type: 'SET_CURRENT_SECTOR'; sectorKey: string | null }
/** Galaxy map focus view: glide into the selected sector, or back out (null). */
export interface SetGalaxyFocusMsg { type: 'SET_GALAXY_FOCUS'; sectorKey: string | null }
export interface SetTransitDockedMsg { type: 'SET_TRANSIT_DOCKED'; docked: boolean }
/**
 * Switch the worker-hosted GalaxyMapLayer between the in-game additive
 * overlay (`overlay`) and the full-screen spawn/warp picker (`selector`).
 * The mode string is inlined (not imported from `galaxyLayerDecisions`)
 * to keep the worker-protocol dir free of client-render imports — same
 * convention every other message here follows.
 */
export interface SetOverlayModeMsg { type: 'SET_OVERLAY_MODE'; mode: 'overlay' | 'selector' }

/**
 * Live per-sector galaxy stats for the worker-hosted GalaxyMapLayer (Living
 * Galaxy P4b). `SectorLiveState` is a plain structured-cloneable shape from
 * shared-types (no Pixi/DOM/functions) — polled main-side by `useGalaxyStats`
 * off `GET /galaxy/snapshot` and pushed here for the live count glyphs.
 */
export interface SetGalaxyStatsMsg { type: 'SET_GALAXY_STATS'; stats: SectorLiveState[] }

/**
 * Equinox Phase 7 — the logged-in player's merged per-sector presence (own ships
 * + own structures) for the galaxy-map "my presence" overlay. Built on the main
 * thread (roster + GET /galaxy/presence) and pushed here.
 */
export interface SetPlayerPresenceMsg { type: 'SET_PLAYER_PRESENCE'; presence: SectorPresence[] }

/**
 * Every claimed faction ship look (the main thread's registry, posted when its
 * version changes). The worker's own copy of `shared-types/factions` applies
 * it, so `teamColorOf` / `teamSigilOf` / `teamEdgeOf` agree on both threads.
 */
export interface SetFactionLooksMsg { type: 'SET_FACTION_LOOKS'; looks: FactionLookWire[] }

/**
 * Canvas resize. Width/height in LOGICAL (CSS) px; `dpr` carries the
 * current devicePixelRatio so the worker re-applies it as the renderer
 * resolution (buffer = width × dpr). The worker resizes the renderer and
 * any layer overlays.
 */
export interface ResizeMsg {
  type: 'RESIZE';
  width: number;
  height: number;
  dpr: number;
}

/**
 * Pixi ticker FPS cap. See `PixiRenderer.setTickerMaxFPS`. `null` =
 * pause entirely; `undefined` = remove cap; number = throttle.
 */
/** Perf scenes (plan prancy-squishing-donut P2): enable / reset / read the
 *  worker renderer's frame-cost probe. The worker answers `PERF_PROBE_RESULT`. */
export interface PerfProbeMsg {
  type: 'PERF_PROBE';
  op: import('@core/contracts/IRenderer').PerfProbeOp;
  reqId: number;
}

export interface SetTickerFpsMsg {
  type: 'SET_TICKER_FPS';
  fps: number | null | undefined;
}

/**
 * Sandbox-only: position the camera so a given world point sits at
 * screen centre. Used by the visual-effects sandbox to anchor world
 * (0, 0) at screen centre WITHOUT needing a local player ship to
 * follow. Production code uses Camera.follow on the local ship, not
 * this message.
 */
export interface SetCameraCenterMsg {
  type: 'SET_CAMERA_CENTER';
  worldX: number;
  worldY: number;
}

/**
 * Show or hide the load curtain — an opaque overlay that hides the
 * canvas during the join + transit load periods. Driven by App.tsx
 * orchestration: visible while connecting, while waiting for the
 * first snapshot + readiness gates, and during the IN_TRANSIT /
 * ARRIVED travel window of inter-sector transit. The renderer alpha-
 * tweens between target states (instant rise, 380 ms fade — see
 * `curtainAlphaAt` in `pixi/LoadCurtain.ts`).
 */
export interface SetLoadCurtainMsg {
  type: 'SET_LOAD_CURTAIN';
  active: boolean;
}

/**
 * Phase 4 WS-A1 — spectator/construction mode render-state toggle. When
 * `active`, the renderer DETACHES the follow camera (`Camera.follow(null)`) so
 * the world camera free-roams the sector (drag-pan + wheel/pinch zoom via the
 * existing gameplay pointer path); `update()` stops re-issuing the local-ship
 * follow each frame. `active:false` restores normal follow-the-ship behaviour.
 */
export interface SetSpectatorMsg {
  type: 'SET_SPECTATOR';
  active: boolean;
}

/** RTS slice 15a — own ships' squads + orders for selection expansion and
 *  order lines. See `IRenderer.setFleetOverlayModel`. Posted when the main
 *  thread's fleet status version moves. */
export interface SetFleetOverlayModelMsg {
  type: 'SET_FLEET_OVERLAY_MODEL';
  model: FleetOverlayModel;
}

/** RTS slice 14b — start (or cancel, null) a map pick for a fleet mode.
 *  See `IRenderer.setFleetPick`. */
export interface SetFleetPickMsg {
  type: 'SET_FLEET_PICK';
  kind: FleetPickKindWire | null;
}

/** RTS slice 14b — Done for a patrol pick. See `IRenderer.commitFleetPick`. */
export interface CommitFleetPickMsg {
  type: 'COMMIT_FLEET_PICK';
}

/** UI plan U3-3 — undo the last patrol point. See `IRenderer.undoFleetPickPoint`. */
export interface UndoFleetPickPointMsg {
  type: 'UNDO_FLEET_PICK_POINT';
}

/** Off-screen indicator radar (plan sparkling-wondering-rose) — the active
 *  preferences. Posted on change only (the live settings modal coalesces to
 *  ≤ one post per animation frame). */
export interface SetRadarPrefsMsg {
  type: 'SET_RADAR_PREFS';
  prefs: RadarPrefs;
}

/** HUD geometry the radar must keep clear of (measured on the main thread —
 *  the worker has no DOM). Posted on resize / orientation / layout change. */
export interface SetRadarInsetsMsg {
  type: 'SET_RADAR_INSETS';
  insets: RadarInsets;
}

/** Clear the radar while IN_TRANSIT / ARRIVED (not during the spool-up). */
export interface SetRadarSuppressedMsg {
  type: 'SET_RADAR_SUPPRESSED';
  suppressed: boolean;
}

/** HUD-mode world overlays (`IRenderer.setHudOverlays`). Posted on a HUD-mode
 *  change only, never per frame. */
export interface SetHudOverlaysMsg {
  type: 'SET_HUD_OVERLAYS';
  lockMarks: boolean;
  radar: boolean;
}

/** Tactical overlay view (`IRenderer.setTactical`). Posted on a change only. */
export interface SetTacticalMsg {
  type: 'SET_TACTICAL';
  view: 'fly' | 'command' | null;
}

/**
 * Phase 4 WS-A2 — kick off a one-shot eased camera glide to a GAME-space point
 * over `durationMs`. Drives `PixiRenderer.glideCameraTo` → `Camera.glideTo`. The
 * smooth same-sector ship-switch camera transition (not a snap; independent of
 * pose interpolation → no teleport-guard trip).
 */
export interface GlideCameraMsg {
  type: 'GLIDE_CAMERA';
  gameX: number;
  gameY: number;
  durationMs: number;
  /** > 0: also ease the zoom to this camera scale (build mode). */
  toScale?: number;
  /** > 0: a look (missile FOCUS): hold this long, then glide back. */
  holdMs?: number;
}

/**
 * RTS fleet warp (S8) — set THE selection to these own ships (posted once on
 * arrival with the fleet). Drives `PixiRenderer.selectFleetShips`.
 */
export interface SelectFleetShipsMsg {
  type: 'SELECT_FLEET_SHIPS';
  ids: string[];
}

/** Tap rule T2: the strip Lock / T key. Drives `PixiRenderer.attackFocus`. */
export interface AttackFocusMsg {
  type: 'ATTACK_FOCUS';
}

/**
 * Focus (select) one entity, as a map tap on it does — the Contacts panel's
 * row tap. Drives `PixiRenderer.focusEntity`. Id + kind in the pick form.
 */
export interface FocusEntityMsg {
  type: 'FOCUS_ENTITY';
  id: string;
  kind: FocusEntityKind;
}

/**
 * Cinematic camera — play a cue script (`null` = stop, hand back to gameplay).
 * Drives `PixiRenderer.setCameraScript` → `CameraDirector`. Posted once per
 * script, never per frame. See docs/architecture/cinematic-camera.md.
 */
export interface SetCameraScriptMsg {
  type: 'SET_CAMERA_SCRIPT';
  cues: readonly CameraCue[] | null;
}

/**
 * Phase 5 — set the spectator WASD free-pan velocity (SCREEN px/sec). Posted on
 * a key state change, NOT per frame; the worker `Camera.tick` integrates it.
 * Drives `PixiRenderer.setPanVelocity` → `Camera.setPanVelocity`.
 */
export interface PanCameraMsg {
  type: 'PAN_CAMERA';
  vx: number;
  vy: number;
}

/**
 * Native pointer event, forwarded from the main thread because
 * `OffscreenCanvas` has no DOM event source in the worker (per
 * pixijs/pixijs#9132). The worker hand-rolled camera consumes these
 * via a state machine (`Camera.onPointerDown/Move/Up`).
 */
export interface PointerEventMsg {
  type: 'POINTER_EVENT';
  native: SerialisedPointerEvent;
}
export interface WheelEventMsg {
  type: 'WHEEL_EVENT';
  native: SerialisedWheelEvent;
}

/**
 * Toggle the worker's per-frame diagnostic-marker emission (F1 of the
 * warp-spool perf investigation — see
 * `docs/HANDOFF-warp-spool-perf-followup.md`). When `enabled` the worker
 * `postMessage`s a `FRAME_MARKERS` message at the tail of each
 * `MIRROR_UPDATE`; when disabled it posts NOTHING (zero extra IPC in
 * production). The cheap `performance.now()` brackets that produce the
 * numbers stay unconditional in the worker (sub-µs, uniform), so the
 * markers-off baseline is the production cost.
 *
 * Sent once at `WorkerRendererClient.init` based on `isDiagEnabled()`
 * (`?diag=1` in the URL OR `navigator.webdriver`), so E2E specs /
 * diagnostic captures get markers with zero cost on normal sessions.
 */
export interface SetDiagMarkersMsg {
  type: 'SET_DIAG_MARKERS';
  enabled: boolean;
}

/**
 * Trigger a one-shot effect at a world point. Visual-effects subsystem
 * (plan `wiggly-puppy` M2). Production code rarely posts this directly —
 * most triggers ride `RenderMirror.pendingEffectTriggers` (drained by
 * the renderer each frame). Direct post is used by the sandbox + by
 * `IFilterEffects.triggerOneShotFilter` to attach a one-shot
 * ShockwaveFilter / flash overlay.
 */
export interface TriggerEffectMsg {
  type: 'TRIGGER_EFFECT';
  effect:
    | 'impact'
    | 'destruction'
    | 'shield-hit'
    | 'warp-arrive'
    | 'destruction-shock'
    | 'shield-flash';
  worldX: number;
  worldY: number;
  /** 0..1 multiplier on default count + lifetime. Defaults to 1. */
  intensity?: number;
  /** Optional tint override. RGB hex like 0xff66aa. */
  tint?: number;
  /** Optional entity id (currently unused; reserved for entity-glued
   *  one-shots like the destruction position lookup). */
  entityId?: string;
}

/**
 * External quality push. Posted by the main-thread `PerfMonitor` ONLY on
 * tier transition (≤ once per 500 ms by hysteresis construction), NEVER
 * per-frame. The worker's `EffectsBudget` keeps the more-restrictive of
 * (locally-resolved tier, pushed tier).
 */
export interface SetEffectQualityMsg {
  type: 'SET_EFFECT_QUALITY';
  level: EffectQuality;
}

/**
 * Sandbox-only: live-tune a single effect's params. Production code never
 * posts this; per-effect defaults live in
 * `src/client/effects/config/effectDefaults.ts`.
 */
export interface SetEffectParamsMsg {
  type: 'SET_EFFECT_PARAMS';
  effect: 'engine' | 'laser' | 'shield' | 'impact' | 'destruction';
  params: Record<string, number | boolean>;
}

/**
 * Sector-handoff reset for the effects subsystem (M9). Posted from the
 * main thread when `transit_ready` fires; the worker calls
 * `pixiRenderer.resetEffectsForSectorHandoff()` which delegates to
 * `EffectsService.resetForSectorHandoff()`.
 */
export interface ResetEffectsHandoffMsg {
  type: 'RESET_EFFECTS_HANDOFF';
}

/** Tear-down request. Worker should clean its Pixi handles then `self.close()`. */
export interface DisposeMsg { type: 'DISPOSE' }

export type MainToWorkerMsg =
  | BootMsg
  | MirrorUpdateMsg
  | SetVisibleMsg
  | SetCurrentSectorMsg
  | SetGalaxyFocusMsg
  | SetTransitDockedMsg
  | SetOverlayModeMsg
  | SetGalaxyStatsMsg
  | SetPlayerPresenceMsg
  | SetFactionLooksMsg
  | ResizeMsg
  | SetTickerFpsMsg
  | PerfProbeMsg
  | SetCameraCenterMsg
  | SetLoadCurtainMsg
  | SetSpectatorMsg
  | SetFleetOverlayModelMsg
  | SetFleetPickMsg
  | CommitFleetPickMsg
  | UndoFleetPickPointMsg
  | SetRadarPrefsMsg
  | SetRadarInsetsMsg
  | SetRadarSuppressedMsg
  | SetHudOverlaysMsg
  | SetTacticalMsg
  | GlideCameraMsg
  | SelectFleetShipsMsg
  | FocusEntityMsg
  | AttackFocusMsg
  | SetCameraScriptMsg
  | PanCameraMsg
  | SetDiagMarkersMsg
  | TriggerEffectMsg
  | SetEffectQualityMsg
  | SetEffectParamsMsg
  | ResetEffectsHandoffMsg
  | PointerEventMsg
  | WheelEventMsg
  | DisposeMsg;
