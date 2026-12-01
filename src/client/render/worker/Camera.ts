import type { Container } from 'pixi.js';
import { DragGesture } from './camera/dragGesture.js';
import { PinchGesture } from './camera/pinchGesture.js';
import { MomentumDecay } from './camera/momentumDecay.js';
import { classifyTap } from './camera/tapVsDrag.js';
import { zoomAround, wheelZoomFactor } from './camera/zoomAround.js';
import { smoothDamp, type DampState } from '../camera/smoothDamp.js';
import { lookProgress } from './cameraLook.js';

/**
 * Pure camera math, designed to be a drop-in replacement for the
 * `pixi-viewport` `Viewport` we previously used. The migration was
 * triggered by OffscreenCanvas-worker context: `pixi-viewport`'s
 * `Drag` plugin calls `addEventListener` on `events.domElement` —
 * undefined in worker context. Spike-verified 2026-05-14 (commit
 * `2dd11d3`). Replacing it everywhere — main-thread legacy AND
 * worker — gives us one camera implementation to maintain.
 *
 * Operates on a Pixi-like target with `{ x, y, scale: { x, y, set } }`
 * — typically a `pixi.js` `Container`, but the interface is local so
 * the Camera is unit-testable without a Pixi runtime.
 *
 * Features (feature-parity with the subset of `pixi-viewport` we used):
 *
 *   - `drag` — single-pointer pan with momentum decay after release
 *     (`camera/dragGesture.ts` + `camera/momentumDecay.ts`).
 *   - `pinch` — two-finger zoom around the pinch midpoint
 *     (`camera/pinchGesture.ts`).
 *   - `wheel` — zoom around the pointer position with smooth ramp
 *     (`camera/zoomAround.ts`).
 *   - `clampZoom` — `minScale` / `maxScale` bounds.
 *   - `clicked` — tap-vs-drag detection (`camera/tapVsDrag.ts`).
 *   - `moveCenter` — position the camera so a given world point sits
 *     at screen-centre.
 *   - `follow` — per-tick lerp toward a moving target.
 *   - `screenToWorld` — coord conversion for hit-testing.
 *
 * No DOM access. No postMessage. Pure state machine driven by forwarded
 * pointer/wheel events.
 */

/**
 * Minimal contract the Camera mutates. A `pixi.js` `Container` satisfies
 * this directly; tests pass a plain object with the same shape.
 */
export interface CameraTarget {
  x: number;
  y: number;
  scale: {
    x: number;
    y: number;
    /** Set both x and y to the given value (Pixi `Container.scale.set(s)`). */
    set(s: number): void;
  };
}

export interface CameraOptions {
  /** Minimum scale (zoom-out limit). Default 0.4. */
  minScale?: number;
  /** Maximum scale (zoom-in limit). Default 4. */
  maxScale?: number;
  /**
   * Per-tick momentum decay multiplier. `1` = no decay (infinite
   * coast); `0` = instant stop on release. Default 0.9.
   */
  decelFactor?: number;
  /**
   * Tap pixel-distance threshold. A pointerdown→up that moved less
   * than this counts as a tap (not a pan). Default 6 px.
   */
  tapThresholdPx?: number;
  /**
   * Tap duration threshold (ms). A pointerdown→up that took longer
   * than this is NOT a tap, regardless of distance. Default 250 ms.
   */
  tapThresholdMs?: number;
  /**
   * Per-tick lerp factor toward the follow target. `1` = teleport;
   * `0` = no follow. Default 0.15 — soft camera that doesn't snap.
   */
  followLerpFactor?: number;
  /**
   * Below this velocity magnitude (px/tick), momentum stops entirely.
   * Default 0.1.
   */
  momentumEpsilon?: number;
  /**
   * Exponential time-constant (ms) for the wheel-zoom ease applied in
   * `tick()`. Lower = snappier, higher = floatier. Default 90. Pinch is
   * exempt (direct manipulation stays 1:1); follow is a separate path and
   * is unaffected. This decoupling is what lets the zoom feel smooth
   * without reintroducing the zoom-vs-follow vibration that pinned
   * `followLerpFactor` to 1 in production.
   */
  zoomSmoothTimeMs?: number;
}

interface ResolvedOpts {
  minScale: number;
  maxScale: number;
  decelFactor: number;
  tapThresholdPx: number;
  tapThresholdMs: number;
  followLerpFactor: number;
  momentumEpsilon: number;
  zoomSmoothTimeMs: number;
}

/** Floor for scripted (cinematic) zoom, independent of the gameplay minScale.
 *  Below every pilot's own gameplay floor (a battleship's is ~0.0048 on a
 *  phone, `zoomFloorForView`), so a shot or perf scene can show any view a
 *  player can reach. */
export const DIRECTOR_MIN_SCALE = 0.004;

/**
 * The zoom ease snaps to its target and clears once within this FRACTION of
 * the target (0.01 %, a fraction of a pixel). Relative, not absolute: an
 * absolute 0.001 was ~12 % of a battleship's gunnery floor (~0.0085), so the
 * end of every wheel notch landed in one frame and the camera then sat still
 * until the next notch (the long-guns "chug", 2026-11-12). Lock:
 * `Camera.zoomEase.test.ts`.
 */
const ZOOM_SNAP_FRACTION = 1e-4;

/**
 * WASD free-pan ease time: a held key reaches full pan speed over this long,
 * and a released key glides to a stop over the same time (Command view feel,
 * owner pick 2026-11-15). Lock: `Camera.test.ts` "WASD free-pan".
 */
export const PAN_EASE_MS = 200;

/**
 * Take-controls glide curve: cubic ease-in-out (zero slope at both ends, so the
 * camera neither lurches off the start nor brakes hard into the ship).
 * `t` in [0, 1] → eased fraction in [0, 1].
 */
export function glideEase(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

const DEFAULTS: ResolvedOpts = {
  minScale: 0.4,
  maxScale: 4,
  decelFactor: 0.9,
  tapThresholdPx: 6,
  tapThresholdMs: 250,
  followLerpFactor: 0.15,
  momentumEpsilon: 0.1,
  zoomSmoothTimeMs: 90,
};

/** Result of `onPointerUp`. Caller hit-tests `worldX/Y` when `wasTap`. */
export interface PointerUpResult {
  wasTap: boolean;
  worldX: number;
  worldY: number;
}

/** Active-pointer state. Keyed by `pointerId`. */
interface PointerState {
  x: number;
  y: number;
}

export class Camera {
  private readonly opts: ResolvedOpts;
  /** The constructor's zoom-in limit. The gameplay cap (`opts.maxScale`)
   *  follows the hull you fly (`setMaxScale`); a scripted shot keeps this. */
  private readonly directorMaxScale: number;
  private readonly pointers = new Map<number, PointerState>();
  /** True once a gesture has had ≥2 simultaneous pointers (a pinch). Latches for
   *  the WHOLE gesture and only clears when the last finger lifts, so the final
   *  single-finger release of a pinch can never register as a tap/select. Without
   *  it, lifting one pinch finger resumes a single-pointer drag from the remaining
   *  finger with a fresh stamp, and a quick release then classifies as a tap →
   *  the mobile "pinch-to-zoom selects a sector" bug (Equinox Tweaks Phase 2 #1). */
  private hadMultiTouch = false;
  private readonly drag = new DragGesture();
  private readonly pinch = new PinchGesture();
  private readonly momentum: MomentumDecay;

  // Follow state
  private followTarget: { x: number; y: number } | null = null;

  // One-shot glide (WS-A2): the centre eases from glideFrom to glideTo over
  // glideDurMs, overriding follow; driven by elapsed ms, never pose
  // interpolation. glideToScale > 0 also eases the zoom (galaxy focus view).
  private gliding = false;
  private glideFromScale = 1;
  private glideToScale = 0;
  private glideFromX = 0;
  private glideFromY = 0;
  private glideToX = 0;
  private glideToY = 0;
  private glideDurMs = 1;
  private glideElapsedMs = 0;
  /** > 0: a look (`cameraLook.ts`): out, hold this long, back to the ship. */
  private glideHoldMs = 0;

  // Screen size (for follow + moveCenter math)
  private screenW = 0;
  private screenH = 0;

  // Smoothed zoom — onWheel sets targetScale + the anchor; tick() eases
  // the live scale toward it via zoomAround. Decoupled from follow, so it
  // cannot reintroduce the zoom-vs-follow vibration (followLerpFactor:1).
  private targetScale = 1;
  private zoomAnchorX = 0;
  private zoomAnchorY = 0;
  private hasZoomTarget = false;

  // Phase 5 — WASD free-pan velocity in SCREEN px/sec (spectator). The COMMANDED
  // velocity (`panCmdVx/Vy`) is set on key state changes (event-driven, never
  // per-frame) via `setPanVelocity`; `tick` eases the ACTUAL velocity
  // (`panVx/Vy`) toward it at a constant rate (`panAccel`, px/sec²) and
  // integrates that into the camera transform — so a press eases in and a
  // release glides to a stop over `PAN_EASE_MS`. All 0 ⇒ no pan (the common case).
  private panCmdVx = 0;
  private panCmdVy = 0;
  private panVx = 0;
  private panVy = 0;
  private panAccel = 0;

  // Cinematic director target (CameraDirector — docs/architecture/cinematic-camera.md).
  // When set it has TOP precedence in tick(): director > glide > follow > pan.
  // Centre is pixi-world space; each axis is a critically-damped spring, zoom
  // damped in log space so zooming in and out feel symmetric. Alloc-free.
  private directed = false;
  private dirX = 0;
  private dirY = 0;
  private dirZoom = 1;
  private dirSmoothMs = 0;
  private dirSnapNext = false;
  private readonly dampX: DampState = { v: 0 };
  private readonly dampY: DampState = { v: 0 };
  private readonly dampZ: DampState = { v: 0 };

  // Speed zoom-out (plan iridescent-seeking-rainbow v5, C3). The drawn scale
  // is the player's zoom × this factor. Every tick restores the player's zoom
  // first, runs the usual zoom/follow logic on it, then re-applies the factor
  // round the screen centre, so wheel, pinch, glide and clamps never see it
  // and the player's chosen zoom is never changed. Between ticks the target
  // holds the DRAWN scale, so picking (screenToWorld) stays exact.
  private speedReq = 1;
  private speedApplied = 1;
  private baseScale = 1;
  private drawnScale = 1;

  constructor(
    private readonly target: CameraTarget,
    opts: CameraOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
    this.directorMaxScale = this.opts.maxScale;
    this.momentum = new MomentumDecay({
      decelFactor: this.opts.decelFactor,
      epsilon: this.opts.momentumEpsilon,
    });
    this.targetScale = this.target.scale.x;
  }

  // ---------- Screen size ----------

  setScreenSize(width: number, height: number): void {
    this.screenW = width;
    this.screenH = height;
  }

  // ---------- Camera positioning ----------

  /**
   * Position the camera so world coord `(worldX, worldY)` sits at the
   * screen centre. Equivalent to `pixi-viewport`'s `moveCenter(x, y)`.
   */
  moveCenter(worldX: number, worldY: number): void {
    this.target.x = this.screenW / 2 - worldX * this.target.scale.x;
    this.target.y = this.screenH / 2 - worldY * this.target.scale.y;
  }

  /**
   * Set the zoom level immediately (no ease), keeping the world point at
   * screen-centre fixed. For the bootstrap default-gameplay-zoom and any
   * programmatic caller. Clamped to [minScale, maxScale].
   */
  setZoom(scale: number): void {
    const s = this.clampScale(scale);
    zoomAround(this.target, this.screenW / 2, this.screenH / 2, s * this.speedApplied);
    this.targetScale = s;
    this.hasZoomTarget = false;
  }

  /**
   * Subscribe to a moving target. The camera lerps toward
   * `(screenCentre − target * scale)` each `tick()` until target is
   * cleared (pass `null`). Equivalent to `pixi-viewport`'s `follow()`,
   * but with a simpler per-frame lerp instead of acceleration curves.
   */
  follow(target: { x: number; y: number } | null): void {
    this.followTarget = target;
  }

  /** One glide frame; it owns the camera this frame (landing frame included). */
  private tickGlide(): boolean {
    const t = Math.min(1, this.glideElapsedMs / this.glideDurMs);
    const e = glideEase(t); // ease-in-out cubic
    if (this.glideToScale > 0) this.target.scale.set(this.glideFromScale * Math.pow(this.glideToScale / this.glideFromScale, e));
    // Glide to the LIVE follow target when there is one (the ship you just
    // took keeps flying during the glide): a fixed end point left the camera
    // that far behind, and the follow snapped it on at the end (a jump the
    // size of the ship's travel over the glide; RTS Part A seamless hand-over).
    const toX = this.followTarget !== null ? this.followTarget.x : this.glideToX;
    const toY = this.followTarget !== null ? this.followTarget.y : this.glideToY;
    const cx = this.glideFromX + (toX - this.glideFromX) * e;
    const cy = this.glideFromY + (toY - this.glideFromY) * e;
    this.target.x = this.screenW / 2 - cx * this.target.scale.x;
    this.target.y = this.screenH / 2 - cy * this.target.scale.y;
    if (t >= 1) this.gliding = false;
    return true;
  }

  /** One look frame (FOCUS): the centre between the live ship and the look
   *  point. False once over (follow takes it from there). */
  private tickLook(): boolean {
    const p = lookProgress(this.glideElapsedMs, this.glideDurMs, this.glideHoldMs, glideEase);
    if (p < 0) { this.gliding = false; this.glideHoldMs = 0; return false; }
    const bx = this.followTarget !== null ? this.followTarget.x : this.glideFromX;
    const by = this.followTarget !== null ? this.followTarget.y : this.glideFromY;
    this.target.x = this.screenW / 2 - (bx + (this.glideToX - bx) * p) * this.target.scale.x;
    this.target.y = this.screenH / 2 - (by + (this.glideToY - by) * p) * this.target.scale.y;
    return true;
  }

  /**
   * Phase 4 WS-A2 — kick off a ONE-SHOT eased camera glide from the current
   * screen-centre world point to `(worldX, worldY)` over `durationMs` (the
   * smooth ship-switch, the galaxy focus view). While gliding, `tick()` ignores the follow target and
   * drives the centre by the eased fraction of elapsed wall ms (never pose
   * interpolation, so it never trips the snapshot teleport guard). Caller
   * passes the destination in the camera's own (pixi-down) world space.
   * `toScale` > 0 also eases the zoom there (log space, clamped).
   */
  glideTo(worldX: number, worldY: number, durationMs: number, toScale = 0, holdMs = 0): void {
    this.glideHoldMs = Math.max(0, holdMs);
    const c = this.center;
    this.glideFromScale = this.target.scale.x;
    this.glideToScale = toScale > 0 ? this.clampScale(toScale) : 0;
    if (this.glideToScale > 0) { this.targetScale = this.glideToScale; this.hasZoomTarget = false; }
    this.glideFromX = c.x;
    this.glideFromY = c.y;
    this.glideToX = worldX;
    this.glideToY = worldY;
    this.glideDurMs = Math.max(1, durationMs);
    this.glideElapsedMs = 0;
    this.gliding = true;
  }

  /**
   * Cinematic director — set this frame's target (pixi-world centre + zoom).
   * The first call after activation detaches follow, cancels any glide and
   * clears momentum so the director is the sole driver. `smoothMs` 0 = hard cut.
   */
  setDirectorTarget(worldX: number, worldY: number, zoom: number, smoothMs: number): void {
    if (!this.directed) {
      this.directed = true;
      this.followTarget = null;
      this.gliding = false;
      this.hasZoomTarget = false;
      this.momentum.clear();
      this.dampX.v = 0;
      this.dampY.v = 0;
      this.dampZ.v = 0;
    }
    if (smoothMs <= 0) this.dirSnapNext = true;
    this.dirX = worldX;
    this.dirY = worldY;
    // A scripted shot may pull back past the pilot's gameplay floor (a
    // fighter's 0.15 can't fit a 10x capital fleet); it keeps the zoom-in cap.
    this.dirZoom = Math.max(DIRECTOR_MIN_SCALE, Math.min(this.directorMaxScale, zoom));
    this.dirSmoothMs = smoothMs;
  }

  /** Hand the camera back to gameplay control (the renderer re-issues follow). */
  clearDirector(): void {
    if (!this.directed) return;
    this.directed = false;
    this.targetScale = this.target.scale.x;
    // A shot may have zoomed past the gameplay cap: ease back inside it.
    this.easeUnderCap();
  }

  /** True while a cinematic director target owns the camera. */
  isDirected(): boolean {
    return this.directed;
  }

  /** True while a one-shot glide is in progress. */
  isGliding(): boolean {
    return this.gliding;
  }

  /** Abort an in-flight glide and hand the camera back to follow/pan. */
  cancelGlide(): void {
    this.gliding = false;
  }

  // ---------- Pointer / wheel event consumption ----------

  onPointerDown(pointerId: number, screenX: number, screenY: number, stamp: number): void {
    this.pointers.set(pointerId, { x: screenX, y: screenY });

    if (this.pointers.size === 1) {
      this.drag.begin(screenX, screenY, stamp);
      this.momentum.clear();
    } else if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      if (a && b) this.pinch.begin(a, b, this.target.scale.x / this.speedApplied);
      // Pan is suspended during pinch.
      this.drag.suspend();
      // Latch the gesture as multi-touch so no release in it counts as a tap.
      this.hadMultiTouch = true;
    }
  }

  onPointerMove(pointerId: number, screenX: number, screenY: number): void {
    const prev = this.pointers.get(pointerId);
    if (!prev) return;
    prev.x = screenX;
    prev.y = screenY;

    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      if (!a || !b) return;
      const step = this.pinch.step(a, b);
      if (step) {
        const newScale = this.clampScale(this.pinch.startScale() * step.ratio);
        zoomAround(this.target, step.midX, step.midY, newScale * this.speedApplied);
        // Pinch is direct (no ease). Keep targetScale synced + cancel any
        // in-flight wheel ease so the two don't fight.
        this.targetScale = newScale;
        this.hasZoomTarget = false;
      }
    } else if (this.drag.isPanning() && this.pointers.size === 1) {
      const { dx, dy } = this.drag.step(screenX, screenY);
      this.target.x += dx;
      this.target.y += dy;
      this.momentum.seed(dx, dy);
    }
  }

  onPointerUp(pointerId: number, screenX: number, screenY: number, stamp: number): PointerUpResult {
    const sizeBefore = this.pointers.size;
    this.pointers.delete(pointerId);
    // Snapshot the multi-touch latch for this release, then clear it once the
    // gesture is fully over (last finger up) so the NEXT clean single tap works.
    const wasMultiTouch = this.hadMultiTouch;
    if (this.pointers.size === 0) this.hadMultiTouch = false;

    // Was this a single-pointer tap?
    if (sizeBefore === 1 && this.drag.isPanning()) {
      const start = this.drag.startState();
      const cls = classifyTap(
        start.x,
        start.y,
        screenX,
        screenY,
        start.stamp,
        stamp,
        { tapThresholdPx: this.opts.tapThresholdPx, tapThresholdMs: this.opts.tapThresholdMs },
      );
      this.drag.end();

      // A tap only counts if the WHOLE gesture stayed single-touch — a pinch's
      // final release must never select (Phase 2 #1).
      if (cls.isTap && !wasMultiTouch) {
        this.momentum.clear();
        const { x: worldX, y: worldY } = this.screenToWorld(screenX, screenY);
        return { wasTap: true, worldX, worldY };
      }
      return { wasTap: false, worldX: 0, worldY: 0 };
    }

    // Two→one transition: resume single-pointer pan from the remaining
    // pointer's current position. Without this, releasing one of two
    // pinch fingers would leave the camera with stale pan state and
    // the next move would `jump`.
    if (sizeBefore === 2 && this.pointers.size === 1) {
      const [remaining] = [...this.pointers.values()];
      if (remaining) {
        this.drag.begin(remaining.x, remaining.y, stamp);
        this.momentum.clear();
      }
    }

    return { wasTap: false, worldX: 0, worldY: 0 };
  }

  onPointerCancel(pointerId: number): void {
    this.pointers.delete(pointerId);
    if (this.pointers.size === 0) {
      this.drag.end();
      this.momentum.clear();
      this.hadMultiTouch = false;
    }
  }

  /**
   * Wheel scroll → zoom. `deltaY > 0` (wheel down) = zoom out;
   * `deltaY < 0` = zoom in.
   *
   * Anchor behaviour: if a follow target is set (gameplay camera
   * tracking the ship), zoom around screen-centre — the ship stays
   * centered and the world scales around it. Otherwise (free camera,
   * e.g. galaxy overview) zoom around the cursor position so the world
   * point under the cursor stays fixed.
   */
  onWheel(deltaY: number, screenX: number, screenY: number): void {
    // Set a target scale + anchor; the zoom itself eases in tick() so the
    // wheel feels smooth instead of stepping. Accumulate off targetScale
    // (not the live scale) so rapid wheel ticks compound mid-ease.
    this.targetScale = this.clampScale(this.targetScale * wheelZoomFactor(deltaY));
    if (this.followTarget) {
      // Following: zoom around screen-centre (the ship stays centred).
      this.zoomAnchorX = this.screenW / 2;
      this.zoomAnchorY = this.screenH / 2;
    } else {
      // Free camera: keep the world point under the cursor fixed.
      this.zoomAnchorX = screenX;
      this.zoomAnchorY = screenY;
    }
    this.hasZoomTarget = true;
  }

  // ---------- Per-tick update ----------

  /**
   * Apply zoom-ease + momentum + follow. Called by the Pixi ticker each
   * frame. `dtMs` drives the framerate-independent zoom ease; momentum +
   * follow remain per-frame factors (unchanged behaviour).
   */
  tick(dtMs: number = 16.67): void {
    this.applySpeedZoom(1);
    this.tickInner(dtMs);
    // The cinematic director frames its own shots: no speed zoom while it runs.
    this.applySpeedZoom(this.directed ? 1 : this.speedReq);
  }

  /**
   * Speed zoom-out factor for the next ticks (1 = none, clamped to 0.5..1).
   * Set every frame by the renderer from the backdrop's eased speed.
   */
  setSpeedZoom(mul: number): void {
    this.speedReq = mul >= 1 ? 1 : mul <= 0.5 ? 0.5 : mul;
  }

  /** The speed factor currently in the drawn scale (stats / tests). */
  speedZoom(): number {
    return this.speedApplied;
  }

  /** The player's own zoom (the drawn scale without the speed factor). */
  playerScale(): number {
    return this.target.scale.x / this.speedApplied;
  }

  /** Swap the applied speed factor round the screen centre. Going back to 1
   *  restores the exact player zoom when nothing else touched the scale. */
  private applySpeedZoom(mul: number): void {
    if (mul === this.speedApplied) return;
    const cur = this.target.scale.x;
    const base = cur === this.drawnScale ? this.baseScale : cur / this.speedApplied;
    const next = base * mul;
    zoomAround(this.target, this.screenW / 2, this.screenH / 2, next);
    this.speedApplied = mul;
    this.baseScale = base;
    this.drawnScale = this.target.scale.x;
  }

  private tickInner(dtMs: number): void {
    // Cinematic director owns the camera outright while active.
    if (this.directed) {
      this.tickDirector(dtMs);
      return;
    }
    // Zoom ease toward targetScale (framerate-independent via dtMs). Runs
    // first so the follow/momentum below use this frame's scale. zoomAround
    // keeps the stored anchor's world point fixed as the scale changes.
    if (this.hasZoomTarget) {
      const current = this.target.scale.x;
      const k = 1 - Math.exp(-dtMs / this.opts.zoomSmoothTimeMs);
      // In log space: a 25x change (leaving command view) eases as smoothly as
      // one wheel notch, which is the same as before to within a pixel.
      let next = current * Math.pow(this.targetScale / current, k);
      if (Math.abs(this.targetScale - next) < ZOOM_SNAP_FRACTION * this.targetScale) {
        next = this.targetScale;
        this.hasZoomTarget = false;
      }
      zoomAround(this.target, this.zoomAnchorX, this.zoomAnchorY, next);
    }

    // Momentum coasts only when no pointer is active.
    if (!this.drag.isPanning() && this.pointers.size === 0) {
      this.momentum.step(this.target);
    }

    // One-shot glide (WS-A2) — OVERRIDES follow while active; eased by elapsed
    // ms, it snaps exactly to the destination at the end, then clears.
    if (this.gliding && this.screenW > 0 && this.screenH > 0) {
      this.glideElapsedMs += dtMs;
      if (this.glideHoldMs > 0 ? this.tickLook() : this.tickGlide()) return;
    }

    // Follow — lerp toward target, regardless of momentum state.
    if (this.followTarget && this.screenW > 0 && this.screenH > 0) {
      const targetX = this.screenW / 2 - this.followTarget.x * this.target.scale.x;
      const targetY = this.screenH / 2 - this.followTarget.y * this.target.scale.y;
      this.target.x += (targetX - this.target.x) * this.opts.followLerpFactor;
      this.target.y += (targetY - this.target.y) * this.opts.followLerpFactor;
    }

    // Phase 5 — WASD free-pan (spectator). Integrated each tick (px/sec →
    // px-this-frame). Skipped while a pointer drag owns the camera so the two
    // pan sources don't fight; in spectator `followTarget` is null, so this is
    // the only camera driver.
    this.tickPan(dtMs);
  }

  /** Ease the WASD pan velocity toward the commanded one and integrate it. */
  private tickPan(dtMs: number): void {
    if (this.drag.isPanning() || this.pointers.size > 0) {
      // A pointer owns the camera: drop any WASD momentum so it eases in afresh
      // after the drag instead of resuming mid-glide.
      this.panVx = 0;
      this.panVy = 0;
      return;
    }
    if (this.panCmdVx === 0 && this.panCmdVy === 0) {
      // Following a ship with no pan held: no glide-out (it would only nudge
      // the followed view for a few frames).
      if (this.followTarget !== null) this.panVx = this.panVy = 0;
      if (this.panVx === 0 && this.panVy === 0) return;
    }
    const f = dtMs / 1000;
    // Constant-rate approach toward the commanded velocity — a straight line
    // in velocity space, so it never overshoots. Position integrates the exact
    // area under that piecewise-linear velocity (ramp trapezoid + cruise), so
    // the distance covered does not depend on the frame rate.
    const v0x = this.panVx;
    const v0y = this.panVy;
    const dvx = this.panCmdVx - v0x;
    const dvy = this.panCmdVy - v0y;
    const dv = Math.hypot(dvx, dvy);
    const step = this.panAccel * f;
    let tRamp = f;
    if (dv <= step) {
      this.panVx = this.panCmdVx;
      this.panVy = this.panCmdVy;
      tRamp = this.panAccel > 0 ? dv / this.panAccel : 0;
    } else {
      this.panVx = v0x + (dvx / dv) * step;
      this.panVy = v0y + (dvy / dv) * step;
    }
    const cruise = f - tRamp;
    this.target.x += (v0x + this.panVx) * 0.5 * tRamp + this.panVx * cruise;
    this.target.y += (v0y + this.panVy) * 0.5 * tRamp + this.panVy * cruise;
  }

  /** Test/diagnostic: the current (eased) WASD pan velocity, SCREEN px/sec. */
  panVelocityInto(out: { x: number; y: number }): { x: number; y: number } {
    out.x = this.panVx;
    out.y = this.panVy;
    return out;
  }

  private tickDirector(dtMs: number): void {
    if (this.screenW <= 0 || this.screenH <= 0) return;
    const curScale = this.target.scale.x;
    let cx: number;
    let cy: number;
    let scale: number;
    if (this.dirSnapNext) {
      this.dirSnapNext = false;
      cx = this.dirX;
      cy = this.dirY;
      scale = this.dirZoom;
      this.dampX.v = 0;
      this.dampY.v = 0;
      this.dampZ.v = 0;
    } else {
      // Current centre computed inline (the `center` getter allocates).
      const curX = (this.screenW / 2 - this.target.x) / curScale;
      const curY = (this.screenH / 2 - this.target.y) / curScale;
      cx = smoothDamp(curX, this.dirX, this.dampX, this.dirSmoothMs, dtMs);
      cy = smoothDamp(curY, this.dirY, this.dampY, this.dirSmoothMs, dtMs);
      scale = Math.exp(
        smoothDamp(Math.log(curScale), Math.log(this.dirZoom), this.dampZ, this.dirSmoothMs, dtMs),
      );
    }
    this.target.scale.set(scale);
    this.targetScale = scale;
    this.target.x = this.screenW / 2 - cx * scale;
    this.target.y = this.screenH / 2 - cy * scale;
  }

  /**
   * Phase 5 — set the WASD free-pan velocity in SCREEN px/sec (spectator). The
   * main thread computes this from the held WASD/arrow keys and posts it ONLY on
   * a key state change (not per frame); `tick` integrates it. (0, 0) stops the
   * pan. Cleared when leaving spectator. Convention: +vy pans the VIEW up (the
   * world container moves down to reveal content above), matching the drag-pan
   * sign (`target.y += dy`).
   *
   * Eased: this sets the COMMANDED velocity; `tick` ramps the actual velocity
   * toward it, reaching full speed (and gliding back to rest after a release)
   * over `PAN_EASE_MS`. The rate is sized from the larger of the current and
   * new speeds, so both start-up and stop take `PAN_EASE_MS`; top speed is
   * unchanged.
   */
  setPanVelocity(vx: number, vy: number): void {
    this.panCmdVx = vx;
    this.panCmdVy = vy;
    const top = Math.max(Math.hypot(vx, vy), Math.hypot(this.panVx, this.panVy));
    if (top > 0) this.panAccel = top / (PAN_EASE_MS / 1000);
  }

  // ---------- Coord conversion ----------

  /** Screen-space → world-space using the current pan + scale. */
  screenToWorld(screenX: number, screenY: number): { x: number; y: number } {
    return {
      x: (screenX - this.target.x) / this.target.scale.x,
      y: (screenY - this.target.y) / this.target.scale.y,
    };
  }

  /** Allocation-free `center` (Pixi-space world point under the screen centre). */
  centerInto(out: { x: number; y: number }): { x: number; y: number } {
    out.x = (this.screenW / 2 - this.target.x) / this.target.scale.x;
    out.y = (this.screenH / 2 - this.target.y) / this.target.scale.y;
    return out;
  }

  // ---------- IWorldView surface (viewport-API parity) ----------
  //
  // Sub-managers (HaloRadar, BackgroundGrid, StarfieldBackground) read
  // these properties to compute screen-relative positions, visible
  // bounds, and parallax offsets. The Camera derives them all from the
  // target Container's transform + the screen size.

  /** World coord currently at screen-centre. */
  get center(): { x: number; y: number } {
    return this.screenToWorld(this.screenW / 2, this.screenH / 2);
  }

  /** Visible-world width in world units. */
  get worldScreenWidth(): number {
    return this.target.scale.x > 0 ? this.screenW / this.target.scale.x : this.screenW;
  }

  /** Visible-world height in world units. */
  get worldScreenHeight(): number {
    return this.target.scale.y > 0 ? this.screenH / this.target.scale.y : this.screenH;
  }

  get screenWidth(): number {
    return this.screenW;
  }

  get screenHeight(): number {
    return this.screenH;
  }

  /**
   * Read-only proxy of the target's scale. The Camera mutates the
   * target's scale internally (zoom); external readers see the live
   * value here.
   */
  get scale(): { readonly x: number; readonly y: number } {
    return this.target.scale;
  }

  /** Visible world rect [minX, minY, maxX, maxY] (pixi space) written into
   *  `out` — the allocation-free variant for per-frame culling (#14). */
  visibleBoundsInto(out: Float64Array): Float64Array {
    const sx = this.target.scale.x > 0 ? this.target.scale.x : 1;
    const sy = this.target.scale.y > 0 ? this.target.scale.y : 1;
    out[0] = -this.target.x / sx;
    out[1] = -this.target.y / sy;
    out[2] = (this.screenW - this.target.x) / sx;
    out[3] = (this.screenH - this.target.y) / sy;
    return out;
  }

  getVisibleBounds(): { x: number; y: number; width: number; height: number } {
    const halfW = this.worldScreenWidth * 0.5;
    const halfH = this.worldScreenHeight * 0.5;
    const c = this.center;
    return {
      x: c.x - halfW,
      y: c.y - halfH,
      width: this.worldScreenWidth,
      height: this.worldScreenHeight,
    };
  }

  toScreen(worldX: number, worldY: number): { x: number; y: number } {
    return {
      x: this.target.x + worldX * this.target.scale.x,
      y: this.target.y + worldY * this.target.scale.y,
    };
  }

  /** Allocation-free `toScreen` — writes into `out` (WS-9 R2.30: the selection
   *  projection runs EVERY FRAME while something is selected, so the allocating
   *  `toScreen` would violate invariant #14). */
  toScreenInto(worldX: number, worldY: number, out: { x: number; y: number }): void {
    out.x = this.target.x + worldX * this.target.scale.x;
    out.y = this.target.y + worldY * this.target.scale.y;
  }

  /**
   * Pixi parent of the camera's world container — typically `app.stage`.
   * `HaloRadar` etc. attach screen-space children here so they sit
   * above the world without inheriting the camera's pan/zoom transform.
   */
  get parent(): Container | null {
    return (this.target as unknown as { parent: Container | null }).parent;
  }

  /**
   * Add a child into the camera's world container (world-space). Sub-
   * managers that draw in world coords (`BackgroundGrid`,
   * `DamageNumberManager`, `HealthBarManager`, `LabelManager`,
   * `MountVisualManager`) use this exactly as they would `viewport.addChild`.
   */
  addChild<T extends Container>(child: T): T {
    return (this.target as unknown as { addChild<U extends Container>(c: U): U }).addChild(child);
  }

  // ---------- Test / debug accessors ----------

  /** Test-only — current panning state. */
  isPanningNow(): boolean {
    return this.drag.isPanning();
  }

  /** Test-only — current velocity (for momentum tests). */
  getVelocity(): { vx: number; vy: number } {
    return this.momentum.velocity();
  }

  /** Test-only — active pointer count. */
  getPointerCount(): number {
    return this.pointers.size;
  }

  /** The zoom-out floor (it follows the ship you fly: capital-ship round 3 D). */
  setMinScale(min: number): void {
    this.opts.minScale = min;
    this.easeUnderCap();
  }

  /**
   * The zoom-in cap (it follows the ship you fly so the whole hull fits:
   * `zoomCeilingForView`, owner decision 2026-11-12). A lowered cap EASES the
   * player's zoom down through the wheel-zoom ease round the screen centre
   * (the followed ship stays centred), never a snap. The cinematic director
   * keeps the constructor's limit.
   */
  setMaxScale(max: number): void {
    this.opts.maxScale = max;
    this.easeUnderCap();
  }

  /** Player zoom (or its pending ease target) past the cap or under the floor ⇒ ease it to the
   *  cap round the screen centre. Alloc-free. */
  private easeUnderCap(): void {
    if (this.directed) return;
    const max = this.opts.maxScale;
    const min = this.opts.minScale; // a raised floor (leaving command view) eases up the same way
    if ((this.hasZoomTarget ? this.targetScale : this.playerScale()) < min) {
      this.targetScale = min; this.zoomAnchorX = this.screenW / 2; this.zoomAnchorY = this.screenH / 2; this.hasZoomTarget = true; return;
    }
    if (this.targetScale > max) {
      this.targetScale = max;
      this.zoomAnchorX = this.screenW / 2;
      this.zoomAnchorY = this.screenH / 2;
      this.hasZoomTarget = true;
    } else if (!this.hasZoomTarget && this.playerScale() > max) {
      this.targetScale = max;
      this.zoomAnchorX = this.screenW / 2;
      this.zoomAnchorY = this.screenH / 2;
      this.hasZoomTarget = true;
    }
  }

  // ---------- Internal ----------

  private clampScale(s: number): number {
    return Math.max(this.opts.minScale, Math.min(this.opts.maxScale, s));
  }
}
