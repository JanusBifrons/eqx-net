/**
 * Main-thread proxy that implements `IRenderer` against the
 * `renderer.worker.ts` Web Worker. From the App's perspective this is
 * a drop-in replacement for `PixiRenderer`; underneath, every contract
 * method posts to the worker and `getFeedback()` reads a locally-cached
 * struct that the worker refreshes via FEEDBACK each frame.
 *
 * At end of Phase 3 this class is dead code — `App.tsx` still wires
 * `PixiRenderer`. Phase 4 swaps in `WorkerRendererClient`, with a
 * capability check (`OffscreenCanvas` + `transferControlToOffscreen`)
 * to fall back to `PixiRenderer` on browsers that lack OffscreenCanvas
 * (Safari < 17, etc.).
 *
 * Construction cost: ~50–200 ms for worker spawn + Pixi `app.init`
 * (measured in the Phase 1 spike). One-time at GameSurface mount.
 *
 * See `~/.claude/plans/humble-strolling-coral.md` Phase 3 / 4.
 */

import { prefersReducedMotion } from '../galaxy/galaxyMapMotion';
import { ART_OFF, type ArtOptions } from '../art/artMode.js';
import { readFxKillSwitches } from '../fxKillSwitches.js';
import { readDeckLitFlag } from '../pixi/rendererSetup/restyleLook.js';
import { readApproachFlag } from '../pixi/deckApproachLights.js';
import type {
  FleetOverlayModel,
  FleetPickKindWire,
  FocusEntityKind,
  IRenderer,
  RenderMirror,
  RendererFeedback,
  RenderPerfReading,
  PerfProbeOp,
} from '@core/contracts/IRenderer';
import { SwarmDeltaEncoder } from './swarmMirrorDelta.js';
import type {
  MainToWorkerMsg,
  MirrorUpdateMsg,
  WorkerToMainMsg,
  SerialisedPointerEvent,
  SerialisedWheelEvent,
  TriggerEffectMsg,
  SetEffectParamsMsg,
} from './protocol';
import type { EffectQuality } from '@core/contracts/IEffects';
import type { CameraCue } from '@core/contracts/cameraScript';
import type { RadarInsets, RadarPrefs } from '../../../shared-types/settings/radar.js';
import { logEvent, isDiagEnabled, isAutoCaptureEnabled } from '../../debug/ClientLogger';
import { serialisePointerEvent, serialiseWheelEvent } from './eventSerialisation.js';
import { setCanvasPointerCapture } from '../pointerCapture.js';
import { shipScaleWorkerName } from '../../../shared-types/shipScale/config.js';
import { factionLookVersion, factionLooksWire } from '../../../shared-types/factions.js';
import { copySelectionTagFeedback, selectionTagFeedbackInit } from '../selectionTagFeedback.js';

/** Callback invoked when the worker emits OVERLAY_TAPPED. Equinox Phase 9:
 *  `sectorKey: null` = an empty-space tap → blur/deselect (close the drawer). */
export type OverlayTapHandler = (sectorKey: string | null) => void;
/** Living Galaxy Phase 6 — invoked when the worker emits GALAXY_HOVER (deduped
 *  on sector key). Drives the canvas cursor + the React sector tooltip. */
export type GalaxyHoverHandler = (ev: {
  sectorKey: string | null;
  screenX: number;
  screenY: number;
  selectable: boolean;
}) => void;

/**
 * Stable feedback object. The worker overwrites its fields each
 * FEEDBACK message — reference identity is preserved so callers can
 * cache the result of `getFeedback()` without worrying about stale
 * pointers.
 */
function emptyFeedback(): RendererFeedback {
  return {
    mountCounts: new Map<string, number>(),
    haloArrowCount: 0,
    damageNumberActiveCount: 0,
    shieldRingVisibleCount: 0,
    firstFrameRendered: false,
    artReady: false,
    artBakeDone: 0,
    artBakeTotal: 0,
    liveBeamRenderedFromX: null,
    liveBeamRenderedFromY: null,
    placementScreenX: null,
    placementScreenY: null,
    placementChosenWorldX: null,
    placementChosenWorldY: null,
    placementStuck: false,
    placementConfirmSeq: 0,
    helmCourseSeq: 0, helmCourseX: 0, helmCourseY: 0,
    fleetSelSeq: 0,
    fleetSelIds: [],
    orderSeq: 0,
    orderKind: 'move',
    orderX: 0,
    orderY: 0,
    orderTargetId: null,
    takeControlsSeq: 0,
    takeControlsId: null,
    fleetPickPoints: 0,
    fleetPickSeq: 0,
    fleetPickResult: null,
    placementPreviewConnectionCount: 0,
    placementPreviewTooShortCount: 0,
    placementPreviewRejection: null,
    selectedPickId: null,
    selectedPickKind: null,
    hoveredPickId: null,
    miningBeamCount: 0,
    viewX: 0, viewY: 0, viewHalf: 0,
    ...selectionTagFeedbackInit(),
  };
}

export class WorkerRendererClient implements IRenderer {
  /** Touch-device flag (Equinox P6.1) — forwarded to the worker's PixiRenderer
   *  via BOOT so the placement ghost seeds at screen-centre on touch. */
  private readonly _isTouch: boolean;

  private readonly _art: ArtOptions;

  constructor(isTouch = false, art: ArtOptions = ART_OFF) {
    this._isTouch = isTouch;
    this._art = art;
  }

  private worker: Worker | null = null;
  /** The registry version last posted as SET_FACTION_LOOKS (-1 = never). */
  private _postedLookVersion = -1;
  private canvas: HTMLCanvasElement | null = null;
  /** Mirrors the worker renderer's `_placementActive` (set each `update()` from
   *  the RenderMirror) so the main-thread pointer listeners can capture the
   *  pointer during a placement drag (playtest 2026-06-10 Issue 9). */
  private _placementActive = false;
  /** Mirrors `setSpectator` (command view): pointers are captured per gesture. */
  private _commandView = false;
  private readonly feedback: RendererFeedback = emptyFeedback();
  /** Swarm change-set encoder + the reused MIRROR_UPDATE message / transfer
   *  list (no per-frame allocation, #14). */
  private readonly _swarmDelta = new SwarmDeltaEncoder();
  private readonly _mirrorMsg: MirrorUpdateMsg = {
    type: 'MIRROR_UPDATE',
    mirror: null as unknown as RenderMirror,
    swarmDelta: this._swarmDelta.msg,
  };
  private readonly _poseTransfer: Transferable[] = [new ArrayBuffer(0)];
  private onOverlayTap: OverlayTapHandler | null = null;
  private onGalaxyHover: GalaxyHoverHandler | null = null;
  private initResolve: (() => void) | null = null;

  // Event listener handles, kept so `dispose()` removes them cleanly.
  // The canvas survives transferControlToOffscreen — only the rendering
  // context moves to the worker, so DOM event listeners on the canvas
  // still fire on the main thread (this is the whole point of the
  // forwarding pattern).
  private readonly listeners: Array<{ event: string; handler: EventListener; options?: AddEventListenerOptions }> = [];
  // Window/visualViewport-level listeners for viewport rotation +
  // browser-chrome resize. Tracked separately because they live on
  // `window`/`visualViewport`, not the canvas.
  private windowListeners: Array<{ target: Window | VisualViewport | null; event: string; handler: EventListener; options?: boolean | AddEventListenerOptions }> = [];
  private resizeObserver: ResizeObserver | null = null;
  private canvasHost: HTMLElement | null = null;

  /** Subscribe to OVERLAY_TAPPED messages. Called by `App.tsx`. */
  setOverlayTapHandler(handler: OverlayTapHandler | null): void {
    this.onOverlayTap = handler;
  }

  /** Subscribe to GALAXY_HOVER messages (Living Galaxy Phase 6). Called by
   *  `installGalaxyOverlay` — drives the canvas cursor + sector tooltip. */
  setGalaxyHoverHandler(handler: GalaxyHoverHandler | null): void {
    this.onGalaxyHover = handler;
  }

  async init(rawContainer: unknown): Promise<void> {
    const container = rawContainer as HTMLElement;
    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    container.appendChild(this.canvas);

    const dpr = window.devicePixelRatio ?? 1;
    const cssW = container.clientWidth;
    const cssH = container.clientHeight;
    // The OffscreenCanvas backing buffer is PHYSICAL px; Pixi re-derives
    // it as `cssW * resolution` at init/resize, so this pre-size is just
    // a sensible initial allocation. The BOOT message (below) carries
    // LOGICAL (CSS) px + dpr — Pixi's HiDPI contract is buffer =
    // width * resolution. Previously BOOT sent PHYSICAL px AND
    // `resolution: dpr`, double-applying dpr → a ~dpr² oversized buffer
    // (blurry downsample + an oversized compositor-commit every drain on
    // high-DPR devices). See plan: zazzy-engelbart, Phase 1.
    this.canvas.width = Math.floor(cssW * dpr);
    this.canvas.height = Math.floor(cssH * dpr);

    const offscreen = this.canvas.transferControlToOffscreen();

    this.worker = new Worker(new URL('./renderer.worker.ts', import.meta.url), {
      type: 'module',
      // Carries the ship scale into the worker (read at its module load).
      name: shipScaleWorkerName('renderer'),
    });
    this.worker.onmessage = (e: MessageEvent<WorkerToMainMsg>): void => {
      this.handleWorkerMessage(e.data);
    };
    this.worker.onerror = (e: ErrorEvent): void => {
      // eslint-disable-next-line no-console
      console.error('[render-worker] error:', e.message);
    };

    // Promise resolved when READY arrives.
    const ready = new Promise<void>((resolve) => {
      this.initResolve = resolve;
    });

    const zoomParam = new URLSearchParams(window.location.search).get('zoom');
    const zoom = zoomParam !== null ? parseFloat(zoomParam) : undefined;
    this.post({
      type: 'BOOT',
      canvas: offscreen,
      width: cssW,
      height: cssH,
      dpr,
      isTouch: this._isTouch,
      reducedMotion: prefersReducedMotion(),
      ...(zoom !== undefined ? { zoom } : {}),
      artMode: this._art.mode,
      ...(this._art.delayMs ? { artDelayMs: this._art.delayMs } : {}),
      ...(this._art.fx ? { fx: true } : {}),
      ...(this._art.speedFx === false ? { speedFxOff: true } : {}),
      ...(this._art.nebLook ? { nebLook: this._art.nebLook } : {}),
      ...(this._art.lighting ? { lighting: this._art.lighting } : {}),
      ...(this._art.livery ? { livery: this._art.livery } : {}), ...(this._art.ore ? { ore: this._art.ore } : {}),
      ...(this._art.quality ? { quality: this._art.quality } : {}),
      ...(this._art.structLivery ? { structLivery: true } : {}),
      ...(this._art.structStyle ? { structStyle: this._art.structStyle } : {}),
      ...(this._art.lineLook !== undefined ? { lineLook: this._art.lineLook } : {}),
      ...(this._art.rigs !== undefined ? { rigs: this._art.rigs } : {}),
      ...(this._art.deckTex !== undefined ? { deckTex: this._art.deckTex } : {}),
      ...(this._art.fenceLook !== undefined ? { fenceLook: this._art.fenceLook } : {}),
      ...(this._art.edgeLook !== undefined ? { edgeLook: this._art.edgeLook } : {}),
      ...(this._art.zones !== undefined ? { zones: this._art.zones } : {}), ...(this._art.buildSlots !== undefined ? { buildSlots: this._art.buildSlots } : {}),
      ...(this._art.buildRing !== undefined ? { buildRing: this._art.buildRing } : {}),
      approach: this._art.approach ?? readApproachFlag(typeof window !== 'undefined' ? window.location.search : ''), // main thread reads the URL
      // Lit deck spike: resolved here (the worker has no `window`), like the kill switches.
      ...((this._art.deckLit ?? readDeckLitFlag(typeof window !== 'undefined' ? window.location.search : '')) ? { deckLit: true } : {}),
      // The worker has no `window`: resolve `?cleanworld=1` & co. here.
      fxKillSwitches: readFxKillSwitches(),
    }, [offscreen]);

    // F1 — tell the worker once whether to emit per-frame markers.
    // Ordered after BOOT (messages are processed FIFO) and before the
    // first MIRROR_UPDATE, so the gate is set before any frame.
    // Render-jitter-fix Phase 1b (2026-05-21): also enabled under
    // `?autocapture=1` so streamed phone captures carry per-frame
    // renderer / warp / grid cost markers — without them we can't see
    // whether render cost grows monotonically (the user's accumulating-
    // filter hypothesis). Production player sessions (neither flag set)
    // still pay zero IPC cost.
    this.post({ type: 'SET_DIAG_MARKERS', enabled: isDiagEnabled() || isAutoCaptureEnabled() });
    // HUD-mode overlays set before the worker existed (FIFO: after BOOT).
    if (this._hudOverlays) this.post({ type: 'SET_HUD_OVERLAYS', ...this._hudOverlays });
    if (this._tactical !== null) this.post({ type: 'SET_TACTICAL', view: this._tactical });

    this.installEventListeners(this.canvas);
    // Resize listeners — without these, OffscreenCanvas's drawing
    // buffer never updates on rotation / URL-bar hide-show / DPR
    // change. The DOM-mode PixiRenderer has the same listeners
    // (see PixiRenderer.init); the worker path needed them too.
    // User-reported 2026-05-14: rotating the phone left the canvas
    // stretched and thin because the buffer stayed at the original
    // dims while CSS scaled the element. Lock test:
    // tests/e2e/join-warp-screen.spec.ts "viewport rotation resizes
    // the gameplay canvas".
    this.canvasHost = container;
    this.installResizeListeners(container);

    await ready;
  }

  // ---------- Event forwarding ----------
  //
  // The canvas's DOM element (with rendering context transferred) still
  // receives native pointer/wheel/touch events on the main thread. We
  // serialise + forward them to the worker, where `Camera` consumes the
  // synthesised events via its state machine. This is the workaround
  // for pixijs/pixijs#9132 (Pixi events don't work natively in
  // OffscreenCanvas runtime) — confirmed by the Phase 1 spike.

  private installEventListeners(canvas: HTMLCanvasElement): void {
    const onPointer = (e: PointerEvent): void => {
      // During a structure-placement drag, capture the pointer so a fast drag
      // that leaves the canvas keeps delivering move/up here — otherwise the
      // ghost stalls (playtest 2026-06-10 Issue 9). Placement-active is mirrored
      // from the RenderMirror in `update()` (the worker owns the ghost).
      // RTS command view (slice 13a): capture too, so a drag-select box keeps
      // updating when the pointer leaves the canvas.
      if (this._placementActive || this._commandView) setCanvasPointerCapture(canvas, e.type, e.pointerId);
      this.postPointerEvent(serialisePointerEvent(e));
    };
    const onWheel = (e: WheelEvent): void => {
      // Non-passive so we can preventDefault to stop page scroll/zoom.
      e.preventDefault();
      this.postWheelEvent(serialiseWheelEvent(e));
    };
    const onTouchMove = (e: TouchEvent): void => {
      // Stops iOS page-pinch hijacking when the gesture starts on the
      // canvas. Touch coords aren't forwarded directly — pixi-viewport's
      // pinch (and ours) is reconstructed from `pointer*` events with
      // pointerType === 'touch'.
      e.preventDefault();
    };

    this.addListener(canvas, 'pointerdown', onPointer as EventListener);
    this.addListener(canvas, 'pointermove', onPointer as EventListener);
    this.addListener(canvas, 'pointerup', onPointer as EventListener);
    this.addListener(canvas, 'pointercancel', onPointer as EventListener);
    this.addListener(canvas, 'pointerleave', onPointer as EventListener);
    this.addListener(canvas, 'wheel', onWheel as EventListener, { passive: false });
    this.addListener(canvas, 'touchmove', onTouchMove as EventListener, { passive: false });

    // P3.5 — desktop placement drag: while placing, the ghost must keep
    // following the pointer even when it leaves the canvas or crosses an HUD
    // overlay. Canvas `pointermove` + `setPointerCapture` was NOT enough (the
    // user's repeated "desktop drag breaks"), so ALSO listen on the WINDOW and
    // forward window moves — converted to canvas-local offset — while placement
    // is active. The worker's `forwardPointerEvent` routes them to the ghost.
    // GATE on `e.target !== canvas`: moves OVER the canvas are already forwarded
    // by the canvas listener above with the native, canvas-relative `e.offsetX`.
    // Re-forwarding them here with `clientX - rect.left` double-handles the move
    // and the window value wins — the two computations diverge on this path,
    // snapping the chosen point to a wrong world coord (feature E regression).
    // Only handle the off-canvas / over-overlay case. Removed on teardown via
    // `windowListeners`.
    //
    // CAPTURE PHASE (P3.5 follow-still-broken, 2026-06-13): `{ capture: true }`
    // so it fires before any element under the pointer (the MUI speed-dial) can
    // stopPropagation a bubble-phase listener away — `window` is the outermost
    // capture target, so the placement follow can never be intercepted.
    const onWindowPlacementMove = (e: PointerEvent): void => {
      if (!this._placementActive || !this.canvas || e.target === this.canvas) return;
      const rect = this.canvas.getBoundingClientRect();
      this.postPointerEvent({
        ...serialisePointerEvent(e),
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
      });
    };
    window.addEventListener('pointermove', onWindowPlacementMove, true);
    this.windowListeners.push({ target: window, event: 'pointermove', handler: onWindowPlacementMove as EventListener, options: true });
  }

  /** Window-level + container-level resize listeners. Mirrors the
   *  DOM-mode `PixiRenderer.init` resize wiring. Each event reads the
   *  canvas host's `clientWidth`/`clientHeight` and posts a RESIZE
   *  message to the worker so the OffscreenCanvas drawing buffer
   *  stays sized to the visible viewport. */
  private installResizeListeners(host: HTMLElement): void {
    const handler = (): void => this.dispatchResize();
    // `window.resize` covers most viewport changes (including rotation
    // on Android Chrome). `orientationchange` catches iOS Safari edge
    // cases where window.resize fires before the geometry actually
    // settles. `visualViewport.resize` catches URL-bar show/hide on
    // mobile that doesn't trigger window.resize.
    window.addEventListener('resize', handler);
    window.addEventListener('orientationchange', handler);
    this.windowListeners.push({ target: window, event: 'resize', handler });
    this.windowListeners.push({ target: window, event: 'orientationchange', handler });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handler);
      this.windowListeners.push({ target: window.visualViewport, event: 'resize', handler });
    }
    // ResizeObserver on the host catches CSS-driven layout changes
    // (drawer opening, slot anchor reflow, dvh recalc on mobile) that
    // don't fire window resize.
    this.resizeObserver = new ResizeObserver(handler);
    this.resizeObserver.observe(host);
    // One-shot rAF resize so post-mount layout settling is captured.
    requestAnimationFrame(handler);
  }

  /** Read current host dimensions and forward to the worker.
   *  Idempotent — skip the postMessage when dims haven't actually
   *  changed, since `ResizeObserver` fires on EVERY layout pass
   *  (including stable ones during the first paint cycle). */
  private lastResizeW = 0;
  private lastResizeH = 0;
  private dispatchResize(): void {
    if (!this.canvasHost || !this.worker) return;
    const w = this.canvasHost.clientWidth || window.innerWidth;
    const h = this.canvasHost.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    if (w === this.lastResizeW && h === this.lastResizeH) return;
    this.lastResizeW = w;
    this.lastResizeH = h;
    const dpr = window.devicePixelRatio ?? 1;
    logEvent('worker_resize', { w, h, dpr });
    this.resize(w, h, dpr);
  }

  private addListener(
    canvas: HTMLCanvasElement,
    event: string,
    handler: EventListener,
    options?: AddEventListenerOptions,
  ): void {
    canvas.addEventListener(event, handler, options);
    this.listeners.push({ event, handler, options });
  }

  // Pointer/wheel serialisation lives in `./eventSerialisation.ts` —
  // pure DPR-aware functions, no `this`-state.

  update(mirror: RenderMirror): void {
    // Cache placement-active for the main-thread pointer-capture decision
    // (playtest 2026-06-10 Issue 9 — "desktop build-drag breaks"). The worker's
    // PixiRenderer owns `_placementActive`, but the DOM pointer listeners live
    // here on the main thread, so we mirror the active (non-pending) flag from
    // the RenderMirror this frame. A pending (post-Confirm) ghost is inert.
    const pv = mirror.pendingPlacementPreview;
    this._placementActive = pv != null && pv.pending !== true;
    // F1 (warp-spool perf — `docs/HANDOFF-warp-spool-perf-followup.md`).
    // `this.post` → `worker.postMessage` runs the structured-clone of
    // the (KB-scale, entity-count-dependent) RenderMirror SYNCHRONOUSLY
    // on the main thread — a candidate for the in-game-vs-sandbox
    // differential. Bracket it + a size proxy. GATED behind
    // `isDiagEnabled()`: `JSON.stringify(mirror)` every frame is NOT
    // free, so it must be off in production. When off, this is a single
    // `this.post(...)` call exactly as before — zero added cost.
    //
    // Render-mirror post delta (2026-11-13): the swarm map does NOT ride the
    // clone. `SwarmDeltaEncoder` sends only what changed since the last post
    // (a resting wreck piece costs nothing) and the worker's
    // `SwarmMirrorReplica` keeps the full copy. `swarm` is detached from the
    // mirror for the (synchronous) clone and put straight back. No worker ⇒
    // nothing is encoded (the encoder's shadow must match what was SENT).
    if (this.worker) {
      // Claimed faction looks first, so this frame's liveries already match.
      if (factionLookVersion() !== this._postedLookVersion) this.setLayerFactionLooks();
      this.postMirror(mirror);
    }
    // Per-frame drain queues: `pendingDamageNumbers` and
    // `pendingHealthBarHits` are mutated in place by the consumer
    // (`PixiRenderer.update`) in the main-thread path. In the worker
    // path, `PixiRenderer` drains a STRUCTURED-CLONE on the worker
    // side, leaving the main-thread mirror's arrays untouched — if we
    // didn't clear them here, ColyseusClient's events would be
    // re-posted every frame and the worker would re-spawn duplicates
    // until garbage collection. Drain locally to match the
    // main-thread contract. Regression-locked by
    // `tests/e2e/damage-number-lifetime.spec.ts`.
    if (mirror.pendingDamageNumbers) mirror.pendingDamageNumbers.length = 0;
    // weapon-hit-prediction Phase 2 — same worker-path drain contract as
    // pendingDamageNumbers: the worker cancels on its STRUCTURED-CLONE, so
    // the main-thread queue must be cleared here or cancels re-post every
    // frame. (The 2026-05-14 damage-number boundary lesson.)
    if (mirror.pendingDamageNumberCancels) mirror.pendingDamageNumberCancels.length = 0;
    if (mirror.pendingHealthBarHits) mirror.pendingHealthBarHits.length = 0;
    if (mirror.pendingFieldChunks) mirror.pendingFieldChunks.length = 0;
  }

  /** Post one MIRROR_UPDATE: the mirror minus `swarm`, plus the swarm delta. */
  private postMirror(mirror: RenderMirror): void {
    const swarm = mirror.swarm;
    const delta = this._swarmDelta.encode(swarm);
    const msg = this._mirrorMsg;
    msg.mirror = mirror;
    mirror.swarm = undefined;
    const transfer = delta.pose !== null ? this._poseTransfer : undefined;
    if (transfer) transfer[0] = delta.pose!;
    try {
      if (isDiagEnabled()) {
        const cloneStart = performance.now();
        this.post(msg, transfer);
        const costMs = performance.now() - cloneStart;
        logEvent('mirror_clone', {
          costMs,
          approxBytes: JSON.stringify(mirror).length,
          swarmFull: delta.full.length,
          swarmPose: this._swarmDelta.stats.pose,
          swarmPoseFloats: delta.poseLen,
        });
      } else {
        this.post(msg, transfer);
      }
    } finally {
      mirror.swarm = swarm;
      this._swarmDelta.posted();
    }
  }

  /**
   * Read the most recent feedback. Backed by a main-thread cache
   * populated by FEEDBACK messages from the worker. Reference identity
   * stable across calls; field values mutate each frame.
   */
  getFeedback(): RendererFeedback {
    return this.feedback;
  }

  /**
   * Attach a screen-space overlay (Pixi `Container`) to the renderer's
   * stage. CANNOT cross the worker boundary as a Pixi handle — instead,
   * the main thread sends `SET_VISIBLE` / `SET_CURRENT_SECTOR` /
   * `SET_TRANSIT_DOCKED` / `RESIZE` messages and the worker constructs
   * the layer locally on BOOT. The `overlay` argument is unused in this
   * implementation; kept for the `IRenderer` contract.
   *
   * Phase 4 wires the real layer-state messages from `App.tsx`'s
   * existing `useEffect` hooks. For Phase 3 this is a no-op.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  addOverlayContainer(_overlay: unknown): void {
    // No-op in Phase 3. Phase 4 wires SET_VISIBLE / etc.
  }

  /**
   * Pixi ticker FPS cap. See `PixiRenderer.setTickerMaxFPS` for the
   * three-mode semantics. Phase 3 only forwards; Phase 4 hooks the
   * worker side.
   */
  setTickerMaxFPS(fps: number | null | undefined): void {
    this.post({ type: 'SET_TICKER_FPS', fps });
  }

  // Perf scenes (plan prancy-squishing-donut P2): ask the worker renderer.
  private _perfReq = 0;
  private readonly _perfWaiters = new Map<number, (r: RenderPerfReading | null) => void>();

  perfProbe(op: PerfProbeOp): Promise<RenderPerfReading | null> {
    if (!this.worker) return Promise.resolve(null);
    const reqId = ++this._perfReq;
    return new Promise((resolve) => {
      this._perfWaiters.set(reqId, resolve);
      this.post({ type: 'PERF_PROBE', op, reqId });
    });
  }

  /**
   * Sandbox-only: position the camera so a world point sits at screen
   * centre. Production code follows the local ship via the renderer's
   * built-in `Camera.follow`, not this message.
   */
  setCameraCenter(worldX: number, worldY: number): void {
    this.post({ type: 'SET_CAMERA_CENTER', worldX, worldY });
  }

  /**
   * Show or hide the load curtain — an opaque overlay that hides the
   * canvas during the join + transit load periods. Production
   * orchestration in `App.tsx` drives this; the renderer animates the
   * alpha-tween internally.
   */
  setLoadCurtain(active: boolean): void {
    this.post({ type: 'SET_LOAD_CURTAIN', active });
  }

  /**
   * Phase 4 WS-A1 — spectator/construction free-roam camera toggle. See
   * `IRenderer.setSpectator`. Posts to the worker which forwards to its
   * `PixiRenderer.setSpectator(active)` (detach follow + skip per-frame follow).
   */
  /** See `IRenderer.setSector`. No message of its own: the galaxy-layer
   *  `SET_CURRENT_SECTOR` (sent with every sector change) also reaches the
   *  worker's renderer. */
  setSector(_sectorKey: string | null): void { /* covered by SET_CURRENT_SECTOR */ }

  setSpectator(active: boolean): void {
    this._commandView = active;
    this.post({ type: 'SET_SPECTATOR', active });
  }

  /** See `IRenderer.setFleetOverlayModel`. Posts to the worker's renderer. */
  setFleetOverlayModel(model: FleetOverlayModel): void {
    this.post({ type: 'SET_FLEET_OVERLAY_MODEL', model });
  }

  /** See `IRenderer.setFleetPick`. Posts to the worker's renderer. */
  setFleetPick(kind: FleetPickKindWire | null): void {
    this.post({ type: 'SET_FLEET_PICK', kind });
  }

  /** See `IRenderer.commitFleetPick`. Posts to the worker's renderer. */
  commitFleetPick(): void {
    this.post({ type: 'COMMIT_FLEET_PICK' });
  }

  /** See `IRenderer.undoFleetPickPoint`. Posts to the worker's renderer. */
  undoFleetPickPoint(): void {
    this.post({ type: 'UNDO_FLEET_PICK_POINT' });
  }

  /** See `IRenderer.setRadarPrefs`. */
  setRadarPrefs(prefs: RadarPrefs): void {
    this.post({ type: 'SET_RADAR_PREFS', prefs });
  }

  /** See `IRenderer.setRadarInsets`. */
  setRadarInsets(insets: RadarInsets): void {
    this.post({ type: 'SET_RADAR_INSETS', insets });
  }

  /** See `IRenderer.setRadarSuppressed`. */
  setRadarSuppressed(suppressed: boolean): void {
    this.post({ type: 'SET_RADAR_SUPPRESSED', suppressed });
  }

  /** See `IRenderer.setHudOverlays`. */
  setHudOverlays(lockMarks: boolean, radar: boolean): void {
    // Kept so a call made before `init` (App pushes it right after creating
    // the renderer) is re-sent once the worker has booted.
    this._hudOverlays = { lockMarks, radar };
    this.post({ type: 'SET_HUD_OVERLAYS', lockMarks, radar });
  }
  private _hudOverlays: { lockMarks: boolean; radar: boolean } | null = null;

  /** See `IRenderer.setTactical` (kept: re-sent after BOOT, like the HUD overlays). */
  setTactical(view: 'fly' | 'command' | null): void { this._tactical = view; this.post({ type: 'SET_TACTICAL', view }); }
  private _tactical: 'fly' | 'command' | null = null;

  /**
   * Phase 4 WS-A2 — one-shot eased camera glide to a GAME-space point. See
   * `IRenderer.glideCameraTo`. Posts to the worker which forwards to its
   * `PixiRenderer.glideCameraTo` → `Camera.glideTo` (the smooth ship-switch).
   */
  glideCameraTo(gameX: number, gameY: number, durationMs: number, toScale = 0, holdMs = 0): void {
    this.post({ type: 'GLIDE_CAMERA', gameX, gameY, durationMs, toScale, holdMs });
  }

  /** RTS fleet warp (S8) — see `IRenderer.selectFleetShips`. */
  selectFleetShips(ids: readonly string[]): void {
    this.post({ type: 'SELECT_FLEET_SHIPS', ids: [...ids] });
  }

  /** Contacts row tap — see `IRenderer.focusEntity`. */
  focusEntity(id: string, kind: FocusEntityKind): void {
    this.post({ type: 'FOCUS_ENTITY', id, kind });
  }
  /** Tap rule T2 — see `IRenderer.attackFocus`. */
  attackFocus(): void { this.post({ type: 'ATTACK_FOCUS' }); }

  /**
   * Phase 5 — set the spectator WASD free-pan velocity (SCREEN px/sec). Posted
   * on a key state change (not per frame); the worker integrates it in
   * `Camera.tick`. See `IRenderer.setPanVelocity`.
   */
  setPanVelocity(vx: number, vy: number): void {
    this.post({ type: 'PAN_CAMERA', vx, vy });
  }

  /** Cinematic camera — see `IRenderer.setCameraScript`. Posted once per script. */
  setCameraScript(cues: readonly CameraCue[] | null): void {
    this.post({ type: 'SET_CAMERA_SCRIPT', cues });
  }

  /**
   * Effects subsystem (plan `wiggly-puppy` M2): trigger a one-shot effect.
   * Production code rarely calls this directly — most triggers ride
   * `RenderMirror.pendingEffectTriggers` (drained renderer-side per
   * frame). Sandbox + `IFilterEffects.triggerOneShotFilter` use it.
   */
  triggerEffect(effect: TriggerEffectMsg['effect'], worldX: number, worldY: number,
                opts?: { intensity?: number; tint?: number; entityId?: string }): void {
    this.post({
      type: 'TRIGGER_EFFECT',
      effect,
      worldX,
      worldY,
      ...(opts?.intensity !== undefined ? { intensity: opts.intensity } : {}),
      ...(opts?.tint !== undefined ? { tint: opts.tint } : {}),
      ...(opts?.entityId !== undefined ? { entityId: opts.entityId } : {}),
    });
  }

  /**
   * Push an `EffectsBudget` quality tier. Called by the main-thread
   * `PerfMonitor` only on tier transition (≤ once per 500 ms — see
   * `EffectsBudget` hysteresis). NEVER per-frame.
   */
  setEffectQuality(level: EffectQuality): void {
    this.post({ type: 'SET_EFFECT_QUALITY', level });
  }

  /**
   * Sandbox-only live tune for a single effect's params. Production
   * never calls this; per-effect defaults
   * live in `src/client/effects/config/effectDefaults.ts`.
   */
  setEffectParams(effect: SetEffectParamsMsg['effect'], params: Record<string, number | boolean>): void {
    this.post({ type: 'SET_EFFECT_PARAMS', effect, params });
  }

  /** Effects subsystem (plan `wiggly-puppy` M9): wipe per-entity emitters
   *  + in-flight bursts on sector handoff. The worker forwards to
   *  `pixiRenderer.resetEffectsForSectorHandoff()`. */
  resetEffectsForSectorHandoff(): void {
    this.post({ type: 'RESET_EFFECTS_HANDOFF' });
  }

  /** Forward a native pointer event into the worker camera state machine. */
  postPointerEvent(native: SerialisedPointerEvent): void {
    this.post({ type: 'POINTER_EVENT', native });
  }

  /** Forward a native wheel event into the worker camera state machine. */
  postWheelEvent(native: SerialisedWheelEvent): void {
    this.post({ type: 'WHEEL_EVENT', native });
  }

  /** Push GalaxyMapLayer state updates. Called by `App.tsx` useEffects. */
  setLayerVisible(visible: boolean): void {
    this.post({ type: 'SET_VISIBLE', visible });
  }
  setLayerCurrentSector(sectorKey: string | null): void {
    this.post({ type: 'SET_CURRENT_SECTOR', sectorKey });
  }
  setLayerFocus(sectorKey: string | null): void {
    this.post({ type: 'SET_GALAXY_FOCUS', sectorKey });
  }
  setLayerTransitDocked(docked: boolean): void {
    this.post({ type: 'SET_TRANSIT_DOCKED', docked });
  }
  setLayerMode(mode: 'overlay' | 'selector'): void {
    this.post({ type: 'SET_OVERLAY_MODE', mode });
  }
  /** Push live per-sector galaxy stats to the worker-hosted layer (Phase 4b). */
  setLayerGalaxyStats(stats: import('../../../shared-types/galaxySnapshot.js').SectorLiveState[]): void {
    this.post({ type: 'SET_GALAXY_STATS', stats });
  }
  /** Push the logged-in player's per-sector presence (ships + owned structures)
   *  to the worker-hosted layer (Equinox Phase 7). */
  setLayerPlayerPresence(
    presence: import('../../../shared-types/galaxyPresence.js').SectorPresence[],
  ): void {
    this.post({ type: 'SET_PLAYER_PRESENCE', presence });
  }
  /** Push every claimed faction look to the worker's registry copy (sent by
   *  `update` whenever the main thread's registry version moves). */
  setLayerFactionLooks(): void {
    this._postedLookVersion = factionLookVersion();
    this.post({ type: 'SET_FACTION_LOOKS', looks: factionLooksWire() });
  }

  /** Notify the worker of a canvas-host resize. */
  resize(width: number, height: number, dpr: number): void {
    this.post({ type: 'RESIZE', width, height, dpr });
  }

  dispose(): void {
    // Remove event listeners FIRST so any in-flight pointer event
    // doesn't fire postMessage after the worker is terminated.
    if (this.canvas) {
      for (const { event, handler, options } of this.listeners) {
        this.canvas.removeEventListener(event, handler, options);
      }
      this.listeners.length = 0;
    }
    for (const { target, event, handler, options } of this.windowListeners) {
      target?.removeEventListener(event, handler, options);
    }
    this.windowListeners.length = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvasHost = null;
    if (this.worker) {
      this.post({ type: 'DISPOSE' });
      // Give the worker a tick to `self.close()` cleanly; if it
      // doesn't, terminate forcibly.
      const w = this.worker;
      this.worker = null;
      setTimeout(() => {
        w.terminate();
      }, 100);
    }
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
    }
  }

  // ---------- Internal ----------

  private post(msg: MainToWorkerMsg, transfer?: Transferable[]): void {
    if (!this.worker) return;
    if (transfer && transfer.length > 0) {
      this.worker.postMessage(msg, transfer);
    } else {
      this.worker.postMessage(msg);
    }
  }

  private handleWorkerMessage(msg: WorkerToMainMsg): void {
    switch (msg.type) {
      case 'READY': {
        this.initResolve?.();
        this.initResolve = null;
        break;
      }
      case 'FEEDBACK': {
        if (msg.swarmBuf) this._swarmDelta.returnBuffer(msg.swarmBuf);
        // Mutate in place to preserve reference identity.
        this.feedback.haloArrowCount = msg.feedback.haloArrowCount;
        this.feedback.damageNumberActiveCount = msg.feedback.damageNumberActiveCount;
        this.feedback.shieldRingVisibleCount = msg.feedback.shieldRingVisibleCount;
        this.feedback.firstFrameRendered = msg.feedback.firstFrameRendered;
        this.feedback.artReady = msg.feedback.artReady;
        this.feedback.artBakeDone = msg.feedback.artBakeDone;
        this.feedback.artBakeTotal = msg.feedback.artBakeTotal;
        this.feedback.liveBeamRenderedFromX = msg.feedback.liveBeamRenderedFromX;
        this.feedback.liveBeamRenderedFromY = msg.feedback.liveBeamRenderedFromY;
        this.feedback.placementScreenX = msg.feedback.placementScreenX;
        this.feedback.placementScreenY = msg.feedback.placementScreenY;
        this.feedback.placementChosenWorldX = msg.feedback.placementChosenWorldX;
        this.feedback.placementChosenWorldY = msg.feedback.placementChosenWorldY;
        this.feedback.placementStuck = msg.feedback.placementStuck;
        this.feedback.placementConfirmSeq = msg.feedback.placementConfirmSeq;
        this.feedback.helmCourseSeq = msg.feedback.helmCourseSeq;
        this.feedback.helmCourseX = msg.feedback.helmCourseX;
        this.feedback.helmCourseY = msg.feedback.helmCourseY;
        if (msg.feedback.fleetSelSeq !== this.feedback.fleetSelSeq) {
          this.feedback.fleetSelSeq = msg.feedback.fleetSelSeq;
          this.feedback.fleetSelIds = msg.feedback.fleetSelIds;
        }
        this.feedback.orderSeq = msg.feedback.orderSeq;
        this.feedback.orderKind = msg.feedback.orderKind;
        this.feedback.orderX = msg.feedback.orderX;
        this.feedback.orderY = msg.feedback.orderY;
        this.feedback.orderTargetId = msg.feedback.orderTargetId;
        this.feedback.takeControlsSeq = msg.feedback.takeControlsSeq;
        this.feedback.takeControlsId = msg.feedback.takeControlsId;
        this.feedback.fleetPickPoints = msg.feedback.fleetPickPoints;
        if (msg.feedback.fleetPickSeq !== this.feedback.fleetPickSeq) {
          this.feedback.fleetPickSeq = msg.feedback.fleetPickSeq;
          this.feedback.fleetPickResult = msg.feedback.fleetPickResult;
        }
        this.feedback.placementPreviewConnectionCount = msg.feedback.placementPreviewConnectionCount;
        this.feedback.placementPreviewTooShortCount = msg.feedback.placementPreviewTooShortCount;
        this.feedback.placementPreviewRejection = msg.feedback.placementPreviewRejection;
        this.feedback.selectedPickId = msg.feedback.selectedPickId;
        this.feedback.selectedPickKind = msg.feedback.selectedPickKind;
        this.feedback.hoveredPickId = msg.feedback.hoveredPickId;
        this.feedback.miningBeamCount = msg.feedback.miningBeamCount;
        this.feedback.viewX = msg.feedback.viewX; this.feedback.viewY = msg.feedback.viewY; this.feedback.viewHalf = msg.feedback.viewHalf;
        copySelectionTagFeedback(this.feedback, msg.feedback);
        this.feedback.mountCounts.clear();
        for (const [k, v] of msg.feedback.mountCounts) {
          this.feedback.mountCounts.set(k, v);
        }
        break;
      }
      case 'PERF_PROBE_RESULT': {
        const w = this._perfWaiters.get(msg.reqId);
        this._perfWaiters.delete(msg.reqId);
        w?.(msg.reading);
        break;
      }

      case 'FRAME_MARKERS': {
        // F1 — re-emit the worker's per-frame sub-costs onto the
        // main-thread log ring (the worker has no `window.__eqxLogs`).
        // Three tags so the analyzer + capture buckets keep them
        // distinct. Only arrives while diagnostics are enabled (the
        // worker gates the post), so no production-path cost here.
        const m = msg.markers;
        logEvent('renderer_update', { totalMs: m.rendererUpdateMs, spriteCount: m.spriteCount });
        logEvent('warp_tick', { totalMs: m.warpTickMs });
        logEvent('grid_update', {
          labelSpecMs: m.gridLabelSpecMs,
          textCreateMs: m.gridTextCreateMs,
          cleanupMs: m.gridCleanupMs,
          labelCount: m.gridLabelCount,
        });
        break;
      }
      case 'OVERLAY_TAPPED': {
        this.onOverlayTap?.(msg.sectorKey);
        break;
      }
      case 'GALAXY_HOVER': {
        this.onGalaxyHover?.({
          sectorKey: msg.sectorKey,
          screenX: msg.screenX,
          screenY: msg.screenY,
          selectable: msg.selectable,
        });
        break;
      }
      case 'ERROR': {
        // eslint-disable-next-line no-console
        console.error('[render-worker] worker error:', msg.message);
        break;
      }
    }
  }
}

/**
 * Capability check — `OffscreenCanvas` + `transferControlToOffscreen`.
 * Safari < 17 lacks support; `App.tsx` should fall back to
 * `PixiRenderer` on `false`.
 */
export function supportsOffscreenRenderer(): boolean {
  return (
    typeof OffscreenCanvas !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
  );
}
