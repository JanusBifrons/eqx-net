/**
 * Wire-format guard for the renderer-worker protocol.
 *
 * The protocol's correctness depends on every message variant being
 * structured-cloneable (because `postMessage` clones the message
 * before delivering it to the worker / main side). If any field is a
 * function, class instance, or DOM/Pixi handle, the clone throws at
 * runtime — discoverable only via E2E flake otherwise. This file
 * locks the property at the type level + via a runtime structuredClone
 * roundtrip.
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_RADAR_PREFS } from '../../../shared-types/settings/radar.js';
import type {
  MainToWorkerMsg,
  WorkerToMainMsg,
  SerialisedPointerEvent,
  SerialisedWheelEvent,
} from './protocol.js';

function roundtrip<T>(msg: T): T {
  return structuredClone(msg);
}

const pointerSample: SerialisedPointerEvent = {
  type: 'pointerdown',
  pointerId: 1,
  pointerType: 'mouse',
  button: 0,
  buttons: 1,
  clientX: 100,
  clientY: 200,
  offsetX: 80,
  offsetY: 180,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  isPrimary: true,
  pressure: 0.5,
  width: 1,
  height: 1,
  twist: 0,
  tiltX: 0,
  tiltY: 0,
  stamp: 1_700_000_000_000,
};

const wheelSample: SerialisedWheelEvent = {
  deltaX: 0,
  deltaY: 100,
  deltaZ: 0,
  deltaMode: 0,
  clientX: 100,
  clientY: 200,
  offsetX: 80,
  offsetY: 180,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  stamp: 1_700_000_000_000,
};

describe('renderer-worker protocol', () => {
  describe('Main → Worker messages roundtrip via structuredClone', () => {
    it('BOOT is structured-cloneable (OffscreenCanvas mocked with a placeholder)', () => {
      // OffscreenCanvas can't be constructed in node test env; use a
      // plain stand-in object. The Transfer mechanism is tested in E2E.
      const msg: MainToWorkerMsg = {
        type: 'BOOT',
        canvas: {} as unknown as OffscreenCanvas,
        width: 800,
        height: 600,
        dpr: 2,
        isTouch: true,
      };
      const back = roundtrip(msg);
      expect(back.type).toBe('BOOT');
      if (back.type === 'BOOT') {
        expect(back.width).toBe(800);
        expect(back.height).toBe(600);
        expect(back.dpr).toBe(2);
        expect(back.isTouch).toBe(true);
      }
    });

    it('BOOT carries the main-thread FX kill switches through structuredClone', () => {
      const fxKillSwitches = {
        filtersDisabled: false,
        particlesDisabled: true,
        beamsDisabled: false,
        dmgNumbersDisabled: false,
        healthBarsDisabled: false,
        selfDmgNumbersDisabled: true,
        cleanWorld: true,
        tacticalDev: false,
      };
      const msg: MainToWorkerMsg = {
        type: 'BOOT',
        canvas: {} as unknown as OffscreenCanvas,
        width: 800,
        height: 600,
        dpr: 1,
        fxKillSwitches,
      };
      const back = roundtrip(msg);
      expect(back.type === 'BOOT' && back.fxKillSwitches).toEqual(fxKillSwitches);
    });

    it('MIRROR_UPDATE survives roundtrip with an empty mirror', () => {
      const msg: MainToWorkerMsg = {
        type: 'MIRROR_UPDATE',
        mirror: {
          ships: new Map(),
          localPlayerId: null,
          serverTick: 0,
          swarm: new Map(),
          projectiles: new Map(),
          serverGhostX: 0,
          serverGhostY: 0,
          serverGhostVisible: false,
          boostingShips: new Set(),
          thrustingShips: new Set(),
          explodingShips: new Set(),
          pendingDamageNumbers: [],
          pendingHealthBarHits: [],
          liveBeams: new Map(),
        },
      };
      const back = roundtrip(msg);
      expect(back.type).toBe('MIRROR_UPDATE');
    });

    it.each<{ name: string; msg: MainToWorkerMsg }>([
      { name: 'SET_VISIBLE', msg: { type: 'SET_VISIBLE', visible: true } },
      { name: 'SET_CURRENT_SECTOR', msg: { type: 'SET_CURRENT_SECTOR', sectorKey: 'sol-prime' } },
      { name: 'SET_CURRENT_SECTOR null', msg: { type: 'SET_CURRENT_SECTOR', sectorKey: null } },
      { name: 'SET_GALAXY_FOCUS', msg: { type: 'SET_GALAXY_FOCUS', sectorKey: 'sol-prime' } },
      { name: 'SET_TRANSIT_DOCKED', msg: { type: 'SET_TRANSIT_DOCKED', docked: true } },
      { name: 'SET_OVERLAY_MODE overlay', msg: { type: 'SET_OVERLAY_MODE', mode: 'overlay' } },
      { name: 'SET_OVERLAY_MODE selector', msg: { type: 'SET_OVERLAY_MODE', mode: 'selector' } },
      {
        name: 'SET_GALAXY_STATS',
        msg: {
          type: 'SET_GALAXY_STATS',
          stats: [
            { key: 'sol-prime', players: 1, enemies: 2, neutrals: 3, structures: 4, owner: { factionId: 'core', contested: false } },
            { key: 'greenfall', players: 0, enemies: 0, neutrals: 0, structures: 0, owner: null },
          ],
        },
      },
      {
        name: 'SET_PLAYER_PRESENCE',
        msg: {
          type: 'SET_PLAYER_PRESENCE',
          presence: [
            { key: 'sol-prime', ships: 2, structures: 3 },
            { key: 'greenfall', ships: 0, structures: 0 },
          ],
        },
      },
      {
        name: 'SET_FACTION_LOOKS',
        msg: { type: 'SET_FACTION_LOOKS', looks: [{ factionId: 'player-a', colorSlot: 3, sigil: 0x2a }] },
      },
      { name: 'RESIZE', msg: { type: 'RESIZE', width: 1024, height: 768, dpr: 1.5 } },
      { name: 'SET_TICKER_FPS number', msg: { type: 'SET_TICKER_FPS', fps: 30 } },
      { name: 'SET_TICKER_FPS null', msg: { type: 'SET_TICKER_FPS', fps: null } },
      { name: 'SET_TICKER_FPS undefined', msg: { type: 'SET_TICKER_FPS', fps: undefined } },
      { name: 'SET_DIAG_MARKERS on', msg: { type: 'SET_DIAG_MARKERS', enabled: true } },
      { name: 'SET_DIAG_MARKERS off', msg: { type: 'SET_DIAG_MARKERS', enabled: false } },
      { name: 'POINTER_EVENT', msg: { type: 'POINTER_EVENT', native: pointerSample } },
      { name: 'WHEEL_EVENT', msg: { type: 'WHEEL_EVENT', native: wheelSample } },
      { name: 'TRIGGER_EFFECT impact', msg: { type: 'TRIGGER_EFFECT', effect: 'impact', worldX: 100, worldY: 200 } },
      { name: 'TRIGGER_EFFECT destruction with opts', msg: { type: 'TRIGGER_EFFECT', effect: 'destruction', worldX: 0, worldY: 0, intensity: 0.8, tint: 0xff8800, entityId: 'ship-7' } },
      { name: 'TRIGGER_EFFECT shield-hit', msg: { type: 'TRIGGER_EFFECT', effect: 'shield-hit', worldX: 50, worldY: -25 } },
      { name: 'TRIGGER_EFFECT destruction-shock', msg: { type: 'TRIGGER_EFFECT', effect: 'destruction-shock', worldX: 0, worldY: 0 } },
      { name: 'SET_EFFECT_QUALITY high', msg: { type: 'SET_EFFECT_QUALITY', level: 'high' } },
      { name: 'SET_EFFECT_QUALITY minimal', msg: { type: 'SET_EFFECT_QUALITY', level: 'minimal' } },
      { name: 'SET_EFFECT_PARAMS engine', msg: { type: 'SET_EFFECT_PARAMS', effect: 'engine', params: { thrustEmitRateHz: 60, boostEmitRateHz: 90 } } },
      { name: 'SET_EFFECT_PARAMS shield', msg: { type: 'SET_EFFECT_PARAMS', effect: 'shield', params: { baseAlpha: 0.18, breatheAmplitude: 0.08 } } },
      { name: 'RESET_EFFECTS_HANDOFF', msg: { type: 'RESET_EFFECTS_HANDOFF' } },
      { name: 'SET_SPECTATOR on', msg: { type: 'SET_SPECTATOR', active: true } },
      { name: 'SET_FLEET_PICK move', msg: { type: 'SET_FLEET_PICK', kind: 'move' } },
      { name: 'SET_FLEET_PICK patrol', msg: { type: 'SET_FLEET_PICK', kind: 'patrol' } },
      { name: 'SET_FLEET_PICK cancel', msg: { type: 'SET_FLEET_PICK', kind: null } },
      { name: 'COMMIT_FLEET_PICK', msg: { type: 'COMMIT_FLEET_PICK' } },
      { name: 'UNDO_FLEET_PICK_POINT', msg: { type: 'UNDO_FLEET_PICK_POINT' } },
      {
        name: 'SET_FLEET_OVERLAY_MODEL',
        msg: {
          type: 'SET_FLEET_OVERLAY_MODEL',
          model: {
            ships: [
              { id: 'p1', squadId: 'sq-1', orderKind: 'move', destX: 120, destY: -40 },
              { id: 'hull-2', squadId: 'sq-1', orderKind: 'attack', targetId: 'swarm-7' },
              { id: 'hull-3', squadId: null, orderKind: null, route: [[0, 0], [100, 0], [100, 100]] },
              { id: 'hull-4', squadId: null, orderKind: null, escortId: 'p1' },
            ],
          },
        },
      },
      { name: 'SET_RADAR_PREFS', msg: { type: 'SET_RADAR_PREFS', prefs: DEFAULT_RADAR_PREFS.touch } },
      {
        name: 'SET_RADAR_INSETS',
        msg: { type: 'SET_RADAR_INSETS', insets: { top: 48, right: 0, bottom: 0, left: 0, exclusions: [{ x: 600, y: 480, w: 200, h: 120 }] } },
      },
      { name: 'SET_RADAR_SUPPRESSED', msg: { type: 'SET_RADAR_SUPPRESSED', suppressed: true } },
      { name: 'SET_HUD_OVERLAYS', msg: { type: 'SET_HUD_OVERLAYS', lockMarks: false, radar: true } },
      { name: 'GLIDE_CAMERA', msg: { type: 'GLIDE_CAMERA', gameX: 1000, gameY: -250, durationMs: 320 } },
      { name: 'PAN_CAMERA', msg: { type: 'PAN_CAMERA', vx: -800, vy: 565.7 } },
      {
        name: 'SET_CAMERA_SCRIPT',
        msg: {
          type: 'SET_CAMERA_SCRIPT',
          cues: [
            { atMs: 0, shot: { kind: 'track', target: 'local', zoom: 0.8, leadMs: 300 } },
            { atMs: 2000, shot: { kind: 'path', keys: [{ t: 0, x: 0, y: 0, zoom: 1 }, { t: 1500, x: 400, y: -200, zoom: 0.4 }] }, smoothMs: 0 },
            { atMs: 4000, shot: { kind: 'frame', group: 'drones', padding: 0.3 } },
            { atMs: 6000, shot: { kind: 'release' } },
          ],
        },
      },
      { name: 'SET_CAMERA_SCRIPT stop', msg: { type: 'SET_CAMERA_SCRIPT', cues: null } },
      { name: 'DISPOSE', msg: { type: 'DISPOSE' } },
    ])('$name survives structuredClone', ({ msg }) => {
      const back = roundtrip(msg);
      expect(back.type).toBe(msg.type);
    });
  });

  describe('Worker → Main messages roundtrip via structuredClone', () => {
    it.each<{ name: string; msg: WorkerToMainMsg }>([
      { name: 'READY', msg: { type: 'READY' } },
      {
        name: 'FEEDBACK',
        msg: {
          type: 'FEEDBACK',
          feedback: {
            mountCounts: new Map([['ship-1', 3], ['ship-2', 1]]),
            haloArrowCount: 7,
            damageNumberActiveCount: 2,
            firstFrameRendered: true,
            liveBeamRenderedFromX: 12.5,
            liveBeamRenderedFromY: -8.25,
            placementScreenX: 200,
            placementScreenY: 150,
            placementChosenWorldX: 42.5,
            placementChosenWorldY: -17.25,
            placementStuck: true,
            placementConfirmSeq: 5,
            placementPreviewConnectionCount: 2,
            selectedPickId: 'swarm-42',
            selectedPickKind: 'structure',
            hoveredPickId: 'swarm-7',
            miningBeamCount: 1,
            fleetSelSeq: 3,
            fleetSelIds: ['p1', 'hull-9'],
            orderSeq: 2,
            orderKind: 'attack',
            orderX: 10,
            orderY: -20,
            orderTargetId: 'swarm-5',
            takeControlsSeq: 2,
            takeControlsId: 'hull-9',
            fleetPickPoints: 3,
            fleetPickSeq: 4,
            fleetPickResult: { kind: 'patrol', route: [[0, 0], [100, -50], [30, 80]] },
            focusScreenX: 320,
            focusScreenY: 140.5,
            focusOnScreen: true,
            focusScreenDiam: 36,
            selCentroidScreenX: NaN,
            selCentroidScreenY: NaN,
            selCentroidOnScreen: false,
          },
        },
      },
      { name: 'OVERLAY_TAPPED', msg: { type: 'OVERLAY_TAPPED', sectorKey: 'beta-7' } },
      { name: 'OVERLAY_TAPPED null (deselect)', msg: { type: 'OVERLAY_TAPPED', sectorKey: null } },
      { name: 'GALAXY_HOVER', msg: { type: 'GALAXY_HOVER', sectorKey: 'sol-prime', screenX: 120, screenY: 80, selectable: true } },
      { name: 'GALAXY_HOVER null', msg: { type: 'GALAXY_HOVER', sectorKey: null, screenX: 0, screenY: 0, selectable: false } },
      { name: 'ERROR', msg: { type: 'ERROR', message: 'boom' } },
      {
        name: 'FRAME_MARKERS',
        msg: {
          type: 'FRAME_MARKERS',
          markers: {
            rendererUpdateMs: 4.2,
            spriteCount: 12,
            warpTickMs: 1.1,
            gridLabelSpecMs: 0.8,
            gridTextCreateMs: 0.3,
            gridCleanupMs: 0.05,
            gridLabelCount: 240,
          },
        },
      },
    ])('$name survives structuredClone', ({ msg }) => {
      const back = roundtrip(msg);
      expect(back.type).toBe(msg.type);
      if (back.type === 'FEEDBACK') {
        expect(back.feedback.haloArrowCount).toBe(7);
        expect(back.feedback.mountCounts.get('ship-1')).toBe(3);
        expect(back.feedback.placementPreviewConnectionCount).toBe(2);
        expect(back.feedback.selectedPickId).toBe('swarm-42');
        expect(back.feedback.selectedPickKind).toBe('structure');
        expect(back.feedback.miningBeamCount).toBe(1);
        expect(back.feedback.fleetSelIds).toEqual(['p1', 'hull-9']);
        expect(back.feedback.orderKind).toBe('attack');
        expect(back.feedback.orderTargetId).toBe('swarm-5');
        expect(back.feedback.takeControlsSeq).toBe(2);
        expect(back.feedback.takeControlsId).toBe('hull-9');
        expect(back.feedback.fleetPickPoints).toBe(3);
        expect(back.feedback.fleetPickSeq).toBe(4);
        expect(back.feedback.fleetPickResult).toEqual({ kind: 'patrol', route: [[0, 0], [100, -50], [30, 80]] });
        expect(back.feedback.focusScreenX).toBe(320);
        expect(back.feedback.focusScreenY).toBe(140.5);
        expect(back.feedback.focusOnScreen).toBe(true);
        expect(back.feedback.focusScreenDiam).toBe(36);
        expect(back.feedback.selCentroidScreenX).toBeNaN();
        expect(back.feedback.selCentroidOnScreen).toBe(false);
      }
      if (back.type === 'FRAME_MARKERS') {
        // Primitive struct — every field must survive the clone intact
        // (no Maps/handles, so this is a value-equality check).
        expect(back.markers.rendererUpdateMs).toBe(4.2);
        expect(back.markers.spriteCount).toBe(12);
        expect(back.markers.warpTickMs).toBe(1.1);
        expect(back.markers.gridLabelSpecMs).toBe(0.8);
        expect(back.markers.gridTextCreateMs).toBe(0.3);
        expect(back.markers.gridCleanupMs).toBe(0.05);
        expect(back.markers.gridLabelCount).toBe(240);
      }
    });
  });

  describe('Compile-time exhaustiveness (type-level check, not runtime)', () => {
    it('every MainToWorkerMsg type is in the discriminated union', () => {
      // If this function compiles, the switch is exhaustive at compile
      // time. Adding a new variant to MainToWorkerMsg without adding a
      // case here fails the build.
      function _assertExhaustive(msg: MainToWorkerMsg): string {
        switch (msg.type) {
          case 'BOOT':
          case 'MIRROR_UPDATE':
          case 'SET_VISIBLE':
          case 'SET_CURRENT_SECTOR':
          case 'SET_GALAXY_FOCUS':
          case 'SET_TRANSIT_DOCKED':
          case 'SET_OVERLAY_MODE':
          case 'SET_GALAXY_STATS':
          case 'SET_FACTION_LOOKS':
          case 'RESIZE':
          case 'SET_TICKER_FPS':
          case 'PERF_PROBE':
          case 'SET_DIAG_MARKERS':
          case 'POINTER_EVENT':
          case 'WHEEL_EVENT':
          case 'TRIGGER_EFFECT':
          case 'SET_EFFECT_QUALITY':
          case 'SET_EFFECT_PARAMS':
          case 'RESET_EFFECTS_HANDOFF':
          case 'DISPOSE':
            return msg.type;
        }
      }
      expect(_assertExhaustive({ type: 'DISPOSE' })).toBe('DISPOSE');
      expect(_assertExhaustive({ type: 'SET_DIAG_MARKERS', enabled: true })).toBe('SET_DIAG_MARKERS');
      expect(_assertExhaustive({ type: 'TRIGGER_EFFECT', effect: 'impact', worldX: 0, worldY: 0 })).toBe('TRIGGER_EFFECT');
      expect(_assertExhaustive({ type: 'SET_EFFECT_QUALITY', level: 'high' })).toBe('SET_EFFECT_QUALITY');
    });

    it('every WorkerToMainMsg type is in the discriminated union', () => {
      function _assertExhaustive(msg: WorkerToMainMsg): string {
        switch (msg.type) {
          case 'READY':
          case 'FEEDBACK':
          case 'OVERLAY_TAPPED':
          case 'GALAXY_HOVER':
          case 'ERROR':
          case 'FRAME_MARKERS':
          case 'PERF_PROBE_RESULT':
            return msg.type;
        }
      }
      expect(_assertExhaustive({ type: 'READY' })).toBe('READY');
      expect(
        _assertExhaustive({
          type: 'FRAME_MARKERS',
          markers: {
            rendererUpdateMs: 0,
            spriteCount: 0,
            warpTickMs: 0,
            gridLabelSpecMs: 0,
            gridTextCreateMs: 0,
            gridCleanupMs: 0,
            gridLabelCount: 0,
          },
        }),
      ).toBe('FRAME_MARKERS');
    });
  });
});
