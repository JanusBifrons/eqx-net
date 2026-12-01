/**
 * Renderer Web Worker — Phase 4 final form.
 *
 * Hosts a `PixiRenderer` instance inside a Web Worker via
 * `OffscreenCanvas`. PixiRenderer is canvas-context-agnostic since the
 * 2026-05-14 refactor (commit `03ec09c`): it accepts either an
 * HTMLElement container (main-thread) or a `{ canvas, width, height,
 * dpr }` bag (worker). Same renderer code-path, same sub-managers,
 * same Camera. **No duplication.**
 *
 * Module-top: `DOMAdapter.set(WebWorkerAdapter)` is mandatory BEFORE
 * any other Pixi import is evaluated — Pixi v8 reads the adapter at
 * first `Application` constructor call.
 *
 * Forbidden imports inside this directory (CI-enforced): `react`,
 * `react-dom`, `@mui/*`, `@emotion/*`, `zustand`. The worker has no
 * DOM. State crosses the boundary via the protocol; main thread reads
 * Zustand and posts the resulting messages.
 *
 * See plan `~/.claude/plans/humble-strolling-coral.md`.
 */

import { DOMAdapter, WebWorkerAdapter } from 'pixi.js';

DOMAdapter.set(WebWorkerAdapter);

// Import PixiRenderer AFTER DOMAdapter.set so Pixi v8 picks the
// worker adapter at module-load.
import { PixiRenderer } from '../PixiRenderer';
import { GalaxyMapLayer } from '../galaxy/GalaxyMapLayer';
import type { MainToWorkerMsg, WorkerToMainMsg } from './protocol';
import { rendererArgsFromBoot } from './bootRenderer';
import { SwarmMirrorReplica } from './swarmMirrorDelta';
import { setFactionLooks } from '../../../shared-types/factions.js';

function post(msg: WorkerToMainMsg, transfer?: Transferable[]): void {
  // `self` is typed as Window here (DOM lib); the worker overload takes a
  // transfer list as its second argument.
  if (transfer) self.postMessage(msg, { transfer });
  else self.postMessage(msg);
}

/** The worker's own copy of the swarm map, fed by MIRROR_UPDATE deltas. */
const swarmReplica = new SwarmMirrorReplica();
const swarmBufTransfer: Transferable[] = [new ArrayBuffer(0)];

let renderer: PixiRenderer | null = null;
let galaxyLayer: GalaxyMapLayer | null = null;
/**
 * True once `renderer.init` has resolved (READY posted). `renderer` is set
 * BEFORE the async init so config messages that follow BOOT (HUD overlays,
 * Command view, …) land on it, but the main thread forwards canvas input from
 * the moment it posts BOOT: a pointer or wheel event that arrives mid-init
 * has no Camera to move and is dropped (RTS smoke 2026-11-14: "Cannot read
 * properties of undefined (reading 'onPointerMove')" on every sector load).
 */
let rendererReady = false;

/**
 * F1 (warp-spool perf — `docs/HANDOFF-warp-spool-perf-followup.md`).
 * Default OFF: production posts ZERO extra IPC. Flipped by the main
 * thread's `SET_DIAG_MARKERS` message (sent once at
 * `WorkerRendererClient.init` from `isDiagEnabled()` — `?diag=1` OR
 * `navigator.webdriver`). The cheap `performance.now()` brackets that
 * produce the numbers run unconditionally in `PixiRenderer` /
 * `BackgroundGrid` (sub-µs, uniform); only the `postMessage` below is
 * gated, so the markers-off path is the true production cost.
 */
let diagMarkersEnabled = false;

self.onmessage = async (e: MessageEvent<MainToWorkerMsg>): Promise<void> => {
  const msg = e.data;
  try {
    switch (msg.type) {
      case 'BOOT': {
        renderer = new PixiRenderer(...rendererArgsFromBoot(msg));
        await renderer.init({
          canvas: msg.canvas,
          width: msg.width,
          height: msg.height,
          dpr: msg.dpr,
          ...(msg.zoom !== undefined ? { zoom: msg.zoom } : {}),
        });
        // Construct the in-game galaxy-map overlay worker-side. Its
        // hex `pointertap` listeners don't fire here (no Pixi event
        // system in worker context), so we drive selection via a
        // custom hit-test wired through `renderer.setOnTap`.
        // `selector` mode taps go through the layer's own pan/zoom camera
        // (renderer routes pointer events to it), which resolves a tap via
        // hitTest then calls `onSelect` → post OVERLAY_TAPPED. `overlay` mode
        // (in-game MAP, no pan/zoom) still routes taps via the world camera's
        // `onTap` handler set in `addGalaxyOverlay` below. Both reach the same
        // OVERLAY_TAPPED message.
        galaxyLayer = new GalaxyMapLayer({
          isTouch: msg.isTouch ?? false,
          reducedMotion: msg.reducedMotion ?? false,
          onSelect: (sectorKey) => { post({ type: 'OVERLAY_TAPPED', sectorKey }); },
          // Equinox Phase 9 — empty-space tap → blur/deselect (null sectorKey).
          onDeselect: () => { post({ type: 'OVERLAY_TAPPED', sectorKey: null }); },
          // Living Galaxy Phase 6 — deduped hover → main (cursor + tooltip).
          onHover: (ev) => {
            post({
              type: 'GALAXY_HOVER',
              sectorKey: ev.sectorKey,
              screenX: ev.screenX,
              screenY: ev.screenY,
              selectable: ev.selectable,
            });
          },
        });
        galaxyLayer.resize(msg.width, msg.height);
        renderer.addGalaxyOverlay(galaxyLayer, (sx, sy) => {
          if (!galaxyLayer) return;
          const sectorKey = galaxyLayer.hitTest(sx, sy);
          if (sectorKey !== null) {
            post({ type: 'OVERLAY_TAPPED', sectorKey });
          }
        });
        rendererReady = true;
        post({ type: 'READY' });
        break;
      }

      case 'MIRROR_UPDATE': {
        // Apply the swarm delta even before the renderer exists: the main
        // thread's encoder assumes every post it made was applied.
        const delta = msg.swarmDelta;
        if (delta) msg.mirror.swarm = swarmReplica.apply(delta);
        if (!renderer) return;
        renderer.update(msg.mirror);
        // PixiRenderer's update() populates `feedback` at its tail.
        // Marshal the current snapshot back to the main thread —
        // structured-clone copies the Map by value so the main side
        // owns its own instance.
        const fb = renderer.getFeedback();
        if (delta?.pose) swarmBufTransfer[0] = delta.pose;
        post({
          type: 'FEEDBACK',
          feedback: {
            mountCounts: new Map(fb.mountCounts),
            haloArrowCount: fb.haloArrowCount,
            damageNumberActiveCount: fb.damageNumberActiveCount,
            shieldRingVisibleCount: fb.shieldRingVisibleCount,
            firstFrameRendered: fb.firstFrameRendered,
            artReady: fb.artReady,
            artBakeDone: fb.artBakeDone,
            artBakeTotal: fb.artBakeTotal,
            liveBeamRenderedFromX: fb.liveBeamRenderedFromX,
            liveBeamRenderedFromY: fb.liveBeamRenderedFromY,
            placementScreenX: fb.placementScreenX,
            placementScreenY: fb.placementScreenY,
            placementChosenWorldX: fb.placementChosenWorldX,
            placementChosenWorldY: fb.placementChosenWorldY,
            placementStuck: fb.placementStuck,
            placementConfirmSeq: fb.placementConfirmSeq,
            helmCourseSeq: fb.helmCourseSeq,
            helmCourseX: fb.helmCourseX,
            helmCourseY: fb.helmCourseY,
            fleetSelSeq: fb.fleetSelSeq,
            fleetSelIds: fb.fleetSelIds,
            orderSeq: fb.orderSeq,
            orderKind: fb.orderKind,
            orderX: fb.orderX,
            orderY: fb.orderY,
            orderTargetId: fb.orderTargetId,
            takeControlsSeq: fb.takeControlsSeq,
            takeControlsId: fb.takeControlsId,
            fleetPickPoints: fb.fleetPickPoints,
            fleetPickSeq: fb.fleetPickSeq,
            fleetPickResult: fb.fleetPickResult,
            placementPreviewConnectionCount: fb.placementPreviewConnectionCount,
            placementPreviewTooShortCount: fb.placementPreviewTooShortCount,
            placementPreviewRejection: fb.placementPreviewRejection,
            selectedPickId: fb.selectedPickId,
            selectedPickKind: fb.selectedPickKind,
            hoveredPickId: fb.hoveredPickId,
            miningBeamCount: fb.miningBeamCount,
            viewX: fb.viewX, viewY: fb.viewY, viewHalf: fb.viewHalf,
            focusScreenX: fb.focusScreenX, focusScreenY: fb.focusScreenY,
            focusOnScreen: fb.focusOnScreen, focusScreenDiam: fb.focusScreenDiam,
            selCentroidScreenX: fb.selCentroidScreenX, selCentroidScreenY: fb.selCentroidScreenY,
            selCentroidOnScreen: fb.selCentroidOnScreen,
          },
          // Hand the pose buffer back (transferred) for the next post.
          ...(delta?.pose ? { swarmBuf: delta.pose } : {}),
        }, delta?.pose ? swarmBufTransfer : undefined);
        // F1 — per-frame sub-cost markers. GATED: only post when
        // diagnostics are enabled, so production pays zero extra IPC
        // (the `performance.now()` brackets in PixiRenderer always run
        // — sub-µs — but this postMessage is the only real cost). Copy
        // the struct by value so the main side owns its own snapshot.
        if (diagMarkersEnabled) {
          const m = renderer.getFrameMarkers();
          post({ type: 'FRAME_MARKERS', markers: { ...m } });
        }
        break;
      }

      case 'POINTER_EVENT': {
        if (!renderer || !rendererReady) return;
        renderer.forwardPointerEvent(msg.native);
        break;
      }

      case 'WHEEL_EVENT': {
        if (!renderer || !rendererReady) return;
        renderer.forwardWheelEvent(msg.native.deltaY, msg.native.offsetX, msg.native.offsetY);
        break;
      }

      case 'RESIZE': {
        if (!renderer) return;
        renderer.resize(msg.width, msg.height, msg.dpr);
        galaxyLayer?.resize(msg.width, msg.height);
        break;
      }

      case 'PERF_PROBE': {
        post({ type: 'PERF_PROBE_RESULT', reqId: msg.reqId, reading: renderer ? renderer.perfProbeSync(msg.op) : null });
        break;
      }

      case 'SET_TICKER_FPS': {
        if (!renderer) return;
        renderer.setTickerMaxFPS(msg.fps);
        break;
      }

      case 'SET_CAMERA_CENTER': {
        if (!renderer) return;
        renderer.setCameraCenter(msg.worldX, msg.worldY);
        break;
      }

      case 'SET_LOAD_CURTAIN': {
        if (!renderer) return;
        renderer.setLoadCurtain(msg.active);
        break;
      }

      case 'SET_SPECTATOR': {
        if (!renderer) return;
        renderer.setSpectator(msg.active);
        break;
      }

      case 'SET_FLEET_OVERLAY_MODEL': {
        if (!renderer) return;
        renderer.setFleetOverlayModel(msg.model);
        break;
      }

      case 'SET_FLEET_PICK': {
        if (!renderer) return;
        renderer.setFleetPick(msg.kind);
        break;
      }

      case 'COMMIT_FLEET_PICK': {
        if (!renderer) return;
        renderer.commitFleetPick();
        break;
      }

      case 'UNDO_FLEET_PICK_POINT': {
        if (!renderer) return;
        renderer.undoFleetPickPoint();
        break;
      }

      case 'SET_RADAR_PREFS': {
        if (!renderer) return;
        renderer.setRadarPrefs(msg.prefs);
        break;
      }

      case 'SET_RADAR_INSETS': {
        if (!renderer) return;
        renderer.setRadarInsets(msg.insets);
        break;
      }

      case 'SET_RADAR_SUPPRESSED': {
        if (!renderer) return;
        renderer.setRadarSuppressed(msg.suppressed);
        break;
      }

      case 'SET_HUD_OVERLAYS': {
        if (!renderer) return;
        renderer.setHudOverlays(msg.lockMarks, msg.radar);
        break;
      }

      case 'SET_TACTICAL': {
        renderer?.setTactical(msg.view);
        break;
      }

      case 'GLIDE_CAMERA': {
        if (!renderer) return;
        renderer.glideCameraTo(msg.gameX, msg.gameY, msg.durationMs, msg.toScale ?? 0, msg.holdMs ?? 0);
        break;
      }

      case 'ATTACK_FOCUS': {
        renderer?.attackFocus();
        break;
      }

      case 'SELECT_FLEET_SHIPS': {
        if (!renderer) return;
        renderer.selectFleetShips(msg.ids);
        break;
      }

      case 'FOCUS_ENTITY': {
        if (!renderer) return;
        renderer.focusEntity(msg.id, msg.kind);
        break;
      }

      case 'SET_CAMERA_SCRIPT': {
        if (!renderer) return;
        renderer.setCameraScript(msg.cues);
        break;
      }

      case 'PAN_CAMERA': {
        if (!renderer) return;
        renderer.setPanVelocity(msg.vx, msg.vy);
        break;
      }

      case 'SET_VISIBLE': {
        galaxyLayer?.setVisible(msg.visible);
        break;
      }
      case 'SET_CURRENT_SECTOR': {
        galaxyLayer?.setCurrentSector(msg.sectorKey);
        renderer?.setSector(msg.sectorKey);
        break;
      }
      case 'SET_GALAXY_FOCUS': {
        galaxyLayer?.setFocus(msg.sectorKey);
        break;
      }
      case 'SET_TRANSIT_DOCKED': {
        galaxyLayer?.setTransitDocked(msg.docked);
        break;
      }
      case 'SET_OVERLAY_MODE': {
        galaxyLayer?.setMode(msg.mode);
        break;
      }
      case 'SET_GALAXY_STATS': {
        galaxyLayer?.setGalaxyStats(msg.stats);
        break;
      }
      case 'SET_FACTION_LOOKS': {
        // This thread's own registry copy; the version bump repaints liveries.
        setFactionLooks(msg.looks);
        break;
      }
      case 'SET_PLAYER_PRESENCE': {
        galaxyLayer?.setPlayerPresence(msg.presence);
        break;
      }

      case 'SET_DIAG_MARKERS': {
        // F1 — flip per-frame marker emission. No renderer dependency
        // (the brackets run regardless); this only toggles the gated
        // `FRAME_MARKERS` post in the MIRROR_UPDATE handler.
        diagMarkersEnabled = msg.enabled;
        break;
      }

      case 'TRIGGER_EFFECT':
      case 'SET_EFFECT_QUALITY':
      case 'SET_EFFECT_PARAMS': {
        // Effects subsystem (plan `wiggly-puppy` M2-M9): TRIGGER_EFFECT
        // is delivered via mirror.pendingEffectTriggers (renderer drain
        // path), NOT via direct postMessage in production — sandbox-only.
        // SET_EFFECT_QUALITY / SET_EFFECT_PARAMS are sandbox-only.
        // M11 (sandbox extension) wires these directly to the worker's
        // EffectsService instance. M2 stub kept here so a pre-M11
        // worker against a post-M11 main thread doesn't throw.
        break;
      }

      case 'RESET_EFFECTS_HANDOFF': {
        renderer?.resetEffectsForSectorHandoff();
        break;
      }

      case 'DISPOSE': {
        if (renderer) {
          try {
            renderer.dispose();
          } catch {
            // Best effort — worker is about to close.
          }
          renderer = null;
        }
        rendererReady = false;
        self.close();
        break;
      }

      default: {
        // Default-branch warn (plan `wiggly-puppy` M2): a deployed worker
        // from before a new message variant lands will silently no-op
        // unknown types. Logging it gives partial-rollout + Vite HMR mid-
        // session visibility. The TS exhaustiveness check (compile-time)
        // remains the primary guard; this is the runtime safety net.
        // eslint-disable-next-line no-console
        console.warn('[renderer-worker] unknown msg.type', (msg as { type?: string }).type);
        break;
      }
    }
  } catch (err) {
    post({ type: 'ERROR', message: err instanceof Error ? err.message : String(err) });
  }
};
