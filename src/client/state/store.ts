import { create } from 'zustand';
import { loadSettings, saveSettings, type PersistedSettings } from '../settings/settingsStorage.js';
import { loadShipKind, saveShipKind } from '../settings/shipSelectionStorage.js';
import type { UserId } from '../settings/userPrefs.js';
import { DEFAULT_SHIP_KIND } from '../../shared-types/shipKinds.js';
import { type WeaponId } from '../../core/combat/WeaponCatalogue.js';
import type {
  ConnectionStatus,
  ServerHealth,
  RosterEntry,
  TransitState,
  PilotMode,
  ControlMode,
  Phase,
  DevData,
  UIStore,
  UISelection,
} from './storeTypes.js';
import { closeBuildPanel, rightPanelSlice } from './rightPanel.js';
import { ART_BAKE_REARM, artBakeSlice } from './artBakeUi.js';
import { formationSlice } from './formationUi.js';
import { tacticalPrefs, tacticalSlice } from './tacticalOverlay.js';
export { selectDrawerOpen } from './rightPanel.js';

// Re-export the type surface so existing import sites (40+ files using
// `import { useUIStore, type Phase } from './state/store'`) keep
// resolving without per-site edits.
export type { ArrivalMode } from '../settings/settingsStorage.js';
export type {
  ConnectionStatus,
  ServerHealth,
  RosterEntry,
  TransitState,
  PilotMode,
  ControlMode,
  Phase,
  DevData,
  UIStore,
  UISelection,
};
export type { SelectionFocusKind } from './storeTypes.js';

// The store is constructed before auth resolves, so we hydrate from the
// anonymous slot first. `applyUserPrefs(userId)` is called from App.tsx once
// `useAuthStore.user` is known and re-reads from the per-user slot. If you
// log in for the first time on a device, the legacy `eqxSettings` global key
// migrates into the per-user slot on that re-read (see `userPrefs.ts`).
export { selectControlMode } from './controlMode.js';

const EMPTY_IDS: readonly string[] = Object.freeze([]);
/** Nothing selected (one shared object, so an empty selection never re-renders). */
export const EMPTY_SELECTION: UISelection = Object.freeze({ ids: EMPTY_IDS, focusId: null, focusKind: null });

/** Living World P1a — monotonic id for pickup popups. */
let lootFeedSeq = 0;
const initialPersisted     = loadSettings(null);
const initialShipKind      = loadShipKind(null);
const initialDevOverlay    = initialPersisted.showDevOverlay   ?? true;
const initialLogPanel      = initialPersisted.showLogPanel     ?? true;
const initialServerGhost   = initialPersisted.showServerGhost  ?? false; // debug overlay: off by default
const initialArrivalMode   = initialPersisted.arrivalMode      ?? 'same';
const initialArrivalTargetX = initialPersisted.arrivalTargetX  ?? 0;
const initialArrivalTargetY = initialPersisted.arrivalTargetY  ?? 0;
const initialHomePosX      = initialPersisted.homePosX         ?? 0;
const initialHomePosY      = initialPersisted.homePosY         ?? 0;

/** Tracks which user the store is currently persisting under, so setters can
 *  target the right `localStorage` slot without each setter taking a userId
 *  argument. Updated by `applyUserPrefs`. */
let activeUserId: UserId = null;

function persistSettings(state: PersistedSettings): void {
  saveSettings(activeUserId, {
    showDevOverlay:  state.showDevOverlay,
    showLogPanel:    state.showLogPanel,
    showServerGhost: state.showServerGhost,
    arrivalMode:     state.arrivalMode,
    arrivalTargetX:  state.arrivalTargetX,
    arrivalTargetY:  state.arrivalTargetY,
    homePosX:        state.homePosX,
    homePosY:        state.homePosY,
    tacticalFly:     state.tacticalFly,
    tacticalCommand: state.tacticalCommand,
  });
}

/**
 * Shared WarpScreen join-readiness re-arm. Used by BOTH `setPhase`
 * (enter/leave-`game`) and `rearmJoinReadiness` (committed inter-sector
 * transit) so the overlapping flags + the monotone `joinGeneration`
 * bump (which re-runs the App.tsx 5 s minimum-display timer — a pure
 * transit does NOT remount GameSurface, so its `[]`-dep effect would
 * never otherwise re-fire) stay identical between the two paths.
 * `setPhase` additionally clears `rendererFirstFrameRendered` because a
 * phase change remounts GameSurface and the renderer may re-init (real
 * GPU-init lag); a pure inter-sector transit keeps the SAME live
 * renderer, so that flag stays truthfully true there. This is the
 * UI-readiness analogue of `resetPredictionState()` — the one
 * spatial-seed site, invoked by connect + the `transit_ready` handler.
 *
 * Plan: crispy-kazoo Commit 1 — extends the reset to also cover the new
 * spawn-handshake fields (`clientReadySent`, `arrivalTickFromServer`,
 * `arrivalAcked`, `localPoseResolved`, `maxProgressSeen`). These are
 * the "no arrival yet" defaults — every new join must re-handshake.
 */
function commonReadinessRearm(prevGen: number): {
  firstSnapshotApplied: false;
  joinMinimumElapsed: false;
  joinGeneration: number;
  clientReadySent: false;
  arrivalTickFromServer: null;
  arrivalAcked: false;
  localPoseResolved: false;
  maxProgressSeen: 0;
} & typeof ART_BAKE_REARM {
  return {
    firstSnapshotApplied: false,
    joinMinimumElapsed: false,
    joinGeneration: prevGen + 1,
    clientReadySent: false,
    arrivalTickFromServer: null,
    arrivalAcked: false,
    localPoseResolved: false,
    maxProgressSeen: 0,
    ...ART_BAKE_REARM,
  };
}

export const useUIStore = create<UIStore>((set, get) => ({
  connectionStatus: 'disconnected',
  sectorName: '',
  hullPct: 100,
  shieldPct: 100,
  shieldsLowered: false,
  timeScale: 1,
  ammo: 20,
  sectorAlert: null,
  warpWarnings: [],
  playerId: null,
  showDevOverlay: initialDevOverlay,
  showLogPanel: initialLogPanel,
  showServerGhost: initialServerGhost,
  selectedShipKind: initialShipKind,
  shipCount: 0,
  swarmCount: 0,
  clockRate: 1.0,
  deck: false, freeBuilds: false,
  serverTickHz: 60,
  devData: { rtt: 0, drift: 0, angleDrift: 0, lerping: false, snapshotIntervalMs: 0, ticksAhead: 0, snapshotCount: 0, significantCorrectionCount: 0, significantAngleCorrectionCount: 0, maxDriftUnits: 0, maxAngleDriftRad: 0, ackedTick: 0, inputTick: 0, serverTick: 0, serverX: 0, serverY: 0, beforeX: 0, beforeY: 0, afterX: 0, afterY: 0 },
  healthStats: { serverGc: { count30s: 0, maxMs30s: 0 }, longtask: { count30s: 0, maxMs30s: 0 } },
  correctionRate: 0,
  isDead: false,
  pilotMode: 'pilot',
  buildMode: false,
  pendingCommandStart: false,
  currentSectorKey: null,
  transitState: 'DOCKED',
  transitProgress: 0,
  transitTargetSectorKey: null,
  transitSpoolMs: null,
  travelling: false,
  activeSlotId: 'primary',
  placementKind: null,
  warpHeldTo: null,
  selection: EMPTY_SELECTION,
  fleetPick: null,
  helmAvailable: false,
  helmActive: false,
  helmSpeed: 3,
  commandSpeed: 3,
  energyMax: 100,
  cargo: null,
  cargoCapacity: 0,
  wallet: null,
  freeLaunches: null,
  labState: null,
  teleportCandidates: null,
  tollPrompt: null,
  disabledUntil: 0,
  pairRequests: [],
  cargoState: null,
  bpMarket: null,
  packedStock: null,
  fittedBlueprints: [],
  lootFeed: [],
  tradeToasts: [],
  tradeUnread: 0,
  tradeNoticeSeq: 0,
  depositPct: null,
  fcGroups: [],
  activeGroupId: null,
  pendingLevelUp: null,
  upgradeAck: null,
  lastFireMs: null,
  ...rightPanelSlice(set),
  ...artBakeSlice(set, get),
  ...formationSlice(set),
  ...tacticalSlice(set, () => persistSettings(get()), initialPersisted),
  // Living Galaxy P5 — the live galaxy map is the first screen on load. The
  // `?room=`/`?galaxy=` deep-links still override to 'game' via App's autoJoin
  // effect; `meta` is retired from the default path (kept reachable via
  // Return-to-menu / Logout).
  phase: 'galaxy-map',
  pendingPickSector: null,
  isGalaxyMapOpen: false,
  galaxyStats: [],
  galaxyStatsLoaded: false,
  galaxyPresenceLoaded: false,
  rosterLoaded: false,
  galaxyOwnedStructures: [],
  galaxyHover: null,
  arrivalMode: initialArrivalMode,
  arrivalTargetX: initialArrivalTargetX,
  arrivalTargetY: initialArrivalTargetY,
  homePosX: initialHomePosX,
  homePosY: initialHomePosY,
  shipRoster: [],
  pendingShipSwap: null,
  localShipInstanceId: null,
  firstSnapshotApplied: false,
  rendererFirstFrameRendered: false,
  joinMinimumElapsed: false,
  joinGeneration: 0,
  serverHealth: 'unknown',
  playersOnline: null,
  // ── Spawn handshake (plan: crispy-kazoo Commit 1) ─────────────────
  clientReadySent: false,
  arrivalTickFromServer: null,
  arrivalAcked: false,
  localPoseResolved: false,
  maxProgressSeen: 0,
  loadingCosmeticOnly: false,
  sectorReentryInFlight: false,

  setConnectionStatus: (s) => set({ connectionStatus: s }),
  setSectorName: (name) => set({ sectorName: name }),
  setHullPct: (pct) => set({ hullPct: pct }),
  setShieldPct: (pct) => set({ shieldPct: pct }),
  setShieldsLowered: (lowered) => set({ shieldsLowered: lowered }),
  setTimeScale: (scale) => set({ timeScale: scale }),
  setAmmo: (ammo) => set({ ammo }),
  setSectorAlert: (msg) => set({ sectorAlert: msg }),
  addWarpWarning: (w) =>
    set((s) => ({
      warpWarnings: [
        ...s.warpWarnings.filter((e) => e.id !== w.id),
        {
          ...w,
          // R2.21 — default to 'hostile' (every live producer is a drone wave);
          // a future friendly/neutral producer passes its own relation.
          relation: w.relation ?? 'hostile',
          observedAtMs: (globalThis.performance ?? Date).now(),
        },
      ],
    })),
  removeWarpWarning: (id) =>
    set((s) => ({ warpWarnings: s.warpWarnings.filter((e) => e.id !== id) })),
  setPlayerId: (id) => set({ playerId: id }),
  setShowDevOverlay:  (v) => { set({ showDevOverlay:  v }); persistSettings(get()); },
  setShowLogPanel:    (v) => { set({ showLogPanel:    v }); persistSettings(get()); },
  setShowServerGhost: (v) => { set({ showServerGhost: v }); persistSettings(get()); },
  setSelectedShipKind: (id) => { set({ selectedShipKind: id }); saveShipKind(activeUserId, id); },
  toggleDevOverlay: () => { set((s) => ({ showDevOverlay: !s.showDevOverlay })); persistSettings(get()); },
  setShipCount: (n) => { if (get().shipCount !== n) set({ shipCount: n }); }, // per-snapshot: unchanged = no notify
  setSwarmCount: (n) => { if (get().swarmCount !== n) set({ swarmCount: n }); },
  setClockRate: (n) => { if (get().clockRate !== n) set({ clockRate: n }); },
  setRoomFlags: (deck, freeBuilds) => { const s = get(); if (s.deck !== deck || s.freeBuilds !== freeBuilds) set({ deck, freeBuilds }); },
  setServerTickHz: (n) => { if (get().serverTickHz !== n) set({ serverTickHz: n }); },
  setDevData: (d) => set({
    devData: d,
    correctionRate: d.snapshotCount > 0 ? d.significantCorrectionCount / d.snapshotCount : 0,
  }),
  setHealthStats: (s) => set({ healthStats: s }),
  setDead: (dead) => set({ isDead: dead }),
  // Flying a ship again (welcome) ends Build; any write settles a pending command start.
  setPilotMode: (mode) => set((s) => (mode === 'pilot' ? { pilotMode: mode, buildMode: false, pendingCommandStart: false, ...closeBuildPanel(s) } : { pilotMode: mode, pendingCommandStart: false })),
  setPendingCommandStart: (on) => set({ pendingCommandStart: on }),
  setBuildMode: (on) => set((s) => (on ? { buildMode: on } : { buildMode: on, ...closeBuildPanel(s) })),
  setCurrentSectorKey: (key) => set({ currentSectorKey: key }),
  setTransitState: (s) => set({ transitState: s }),
  setTransitProgress: (p) => set({ transitProgress: p }),
  setTransitTargetSectorKey: (key) => set({ transitTargetSectorKey: key }),
  setTransitSpoolMs: (ms) => set({ transitSpoolMs: ms }),
  setTravelling: (on) => set({ travelling: on }),
  // Switching slot resets the wall-clock cooldown anchor so a fresh slot
  // fires immediately (no carry-over cooldown across slots).
  setActiveSlotId: (id) => set({ activeSlotId: id, lastFireMs: null }),
  setPlacementKind: (k) => set(k === null ? { placementKind: null } : { placementKind: k, buildMode: true }),
  setWarpHeldTo: (label) => set({ warpHeldTo: label }),
  // No ships left to command ⇒ nothing to pick a target for (slice 14b).
  setSelection: (ids, focusId, focusKind) => {
    const selection: UISelection = ids.length === 0 && focusId === null
      ? EMPTY_SELECTION
      : { ids: ids.length === 0 ? EMPTY_IDS : [...ids], focusId, focusKind: focusId === null ? null : focusKind };
    set(ids.length === 0 ? { selection, fleetPick: null } : { selection });
  },
  setFleetPick: (kind) => set(kind === null
    ? { fleetPick: null }
    : { fleetPick: { kind, points: 0, doneSeq: 0, undoSeq: 0 }, rightPanel: null }),
  setFleetPickPoints: (points) => set((s) => (
    s.fleetPick === null || s.fleetPick.points === points ? {} : { fleetPick: { ...s.fleetPick, points } }
  )),
  requestFleetPickDone: () => set((s) => (
    s.fleetPick === null ? {} : { fleetPick: { ...s.fleetPick, doneSeq: s.fleetPick.doneSeq + 1 } }
  )),
  requestFleetPickUndo: () => set((s) => (
    s.fleetPick === null ? {} : { fleetPick: { ...s.fleetPick, undoSeq: s.fleetPick.undoSeq + 1 } }
  )),
  setEnergyMax: (max) => set({ energyMax: max }),
  setHelmState: (available, active, speed) => set({ helmAvailable: available, helmActive: active, helmSpeed: speed }),
  setCommandSpeed: (speed) => set({ commandSpeed: speed }),
  setCargo: (cargo, capacity) => set({ cargo, cargoCapacity: capacity }),
  setWallet: (credits) => set({ wallet: credits }),
  setFreeLaunches: (n) => set({ freeLaunches: n }),
  setLabState: (labState) => set({ labState }),
  setTeleportCandidates: (teleportCandidates) => set({ teleportCandidates }),
  setTollPrompt: (tollPrompt) => set({ tollPrompt }),
  setDisabledUntil: (disabledUntil) => set({ disabledUntil }),
  addPairRequest: (p) => set((s) => ({ pairRequests: [...s.pairRequests.filter((r) => r.requestId !== p.requestId), p].slice(-4) })),
  removePairRequest: (requestId) => set((s) => ({ pairRequests: s.pairRequests.filter((r) => r.requestId !== requestId) })),
  setCargoState: (cargoState) => set({ cargoState }),
  setBpMarket: (bpMarket) => set({ bpMarket }),
  setPackedStock: (packedStock) => set({ packedStock }),
  setFittedBlueprints: (ids) => set({ fittedBlueprints: ids }),
  pushLootFeed: (text) => {
    const id = ++lootFeedSeq;
    // Cap the feed at 4 lines so a vacuum-run over many pods can't grow it.
    set((s) => ({ lootFeed: [...s.lootFeed.slice(-3), { id, text }] }));
    return id;
  },
  expireLootFeed: (id) => set((s) => ({ lootFeed: s.lootFeed.filter((e) => e.id !== id) })),
  pushTradeToast: (text, tone, unread) => {
    const id = ++lootFeedSeq;
    // Cap at 3 visible toasts; a burst of notices can't grow the stack.
    set((s) => ({
      tradeToasts: [...s.tradeToasts.slice(-2), { id, text, tone }],
      tradeUnread: unread ? s.tradeUnread + 1 : s.tradeUnread,
      tradeNoticeSeq: s.tradeNoticeSeq + 1,
    }));
    return id;
  },
  expireTradeToast: (id) => set((s) => ({ tradeToasts: s.tradeToasts.filter((e) => e.id !== id) })),
  clearTradeUnread: () => set({ tradeUnread: 0 }),
  setDepositPct: (pct) => set({ depositPct: pct }),
  setFcGroups: (groups) => set({ fcGroups: groups }),
  setActiveGroupId: (id) => set({ activeGroupId: id }),
  setPendingLevelUp: (level) => set({ pendingLevelUp: level }),
  setUpgradeAck: (ack) => set({ upgradeAck: ack }),
  setLastFireMs: (ms) => set({ lastFireMs: ms }),
  setPhase: (p) => set((prev) => {
    // Join-render readiness reset. `setPhase` re-arms on phase
    // ENTER/LEAVE-`game` (initial join, ship-swap arrival, respawn) —
    // GameSurface remounts there and the renderer may re-init, so
    // `rendererFirstFrameRendered` is correctly cleared too. A pure
    // inter-sector transit keeps `phase==='game'` the whole time, so
    // `setPhase` is intentionally a no-op for the flags then; that path
    // is re-armed by `rearmJoinReadiness()` from the `transit_ready`
    // handler instead (the UI-readiness analogue of
    // `resetPredictionState()` — one ownership concept, two
    // domain-correct variants). Both share `commonReadinessRearm` so
    // the overlapping flags + the `joinGeneration` bump stay identical.
    if (p === 'game' && prev.phase !== 'game') {
      return { phase: p, ...commonReadinessRearm(prev.joinGeneration), rendererFirstFrameRendered: false };
    }
    if (p !== 'game' && prev.phase === 'game') {
      return { phase: p, ...commonReadinessRearm(prev.joinGeneration), rendererFirstFrameRendered: false };
    }
    return { phase: p };
  }),
  setPendingPickSector: (key) => set({ pendingPickSector: key }),
  rearmJoinReadiness: () => set((s) => commonReadinessRearm(s.joinGeneration)),
  setGalaxyMapOpen: (v) => set({ isGalaxyMapOpen: v }),
  setGalaxyStats: (stats) => set({ galaxyStats: stats }),
  setGalaxyStatsLoaded: (v) => set({ galaxyStatsLoaded: v }),
  setGalaxyPresenceLoaded: (v) => set({ galaxyPresenceLoaded: v }),
  setRosterLoaded: (v) => set({ rosterLoaded: v }),
  setGalaxyOwnedStructures: (sectors) => set({ galaxyOwnedStructures: sectors }),
  setGalaxyHover: (hover) => set({ galaxyHover: hover }),
  toggleGalaxyMapOpen: () => set((s) => ({ isGalaxyMapOpen: !s.isGalaxyMapOpen })),
  setArrivalMode:   (m) => { set({ arrivalMode: m }); persistSettings(get()); },
  setArrivalTarget: (xv, yv) => { set({ arrivalTargetX: xv, arrivalTargetY: yv }); persistSettings(get()); },
  setHomePos:       (xv, yv) => { set({ homePosX: xv, homePosY: yv }); persistSettings(get()); },
  setShipRoster:    (ships) => set({ shipRoster: ships }),
  setPendingShipSwap: (req) => set({ pendingShipSwap: req }),
  setLocalShipInstanceId: (id) => set({ localShipInstanceId: id }),
  setFirstSnapshotApplied: (v) => set({ firstSnapshotApplied: v }),
  setRendererFirstFrameRendered: (v) => set({ rendererFirstFrameRendered: v }),
  setJoinMinimumElapsed: (v) => set({ joinMinimumElapsed: v }),
  setServerHealth:  (health, playersOnline) => set((prev) => ({
    serverHealth: health,
    // Preserve the previous count when the caller didn't pass one
    // (e.g. an `unreachable` transition where we still want to show
    // the last-known number is gated behind `serverHealth` anyway).
    // Pass `null` explicitly to clear.
    playersOnline: playersOnline === undefined ? prev.playersOnline : playersOnline,
  })),
  // ── Spawn handshake setters (plan: crispy-kazoo Commit 1) ─────────
  setClientReadySent: (v) => set({ clientReadySent: v }),
  setArrivalTickFromServer: (tick) => set({ arrivalTickFromServer: tick }),
  setArrivalAcked: (v) => set({ arrivalAcked: v }),
  setLocalPoseResolved: (v) => set({ localPoseResolved: v }),
  setMaxProgressSeen: (p) => set({ maxProgressSeen: p }),
  setLoadingCosmeticOnly: (v) => set({ loadingCosmeticOnly: v }),
  setSectorReentryInFlight: (v) => set({ sectorReentryInFlight: v }),
}));

/**
 * Pure helper: BOOTSTRAP-ready predicate.
 *
 * Plan: crispy-kazoo, Commit 2 — true when the client has finished
 * its local setup AND should fire `client_ready` to the server:
 *   - `connectionStatus === 'connected'` — WebSocket up.
 *   - `localShipInstanceId !== null` — server welcomed us.
 *   - `firstSnapshotApplied` — first state snapshot has landed.
 *   - `localPoseResolved` — `tryInitPredWorld` succeeded.
 *   - `rendererFirstFrameRendered` — Pixi has painted a frame.
 *   - `joinMinimumElapsed` — the 3-5 s minimum-display floor.
 *
 * This is the bootstrap-only predicate; the FULL game-ready (which
 * gates the curtain) additionally requires the handshake's
 * `clientReadySent` + `arrivalTickFromServer` + `arrivalAcked`. See
 * `computeGameReadyFromState` below.
 */
export function computeBootstrapReadyFromState(
  s: Pick<
    UIStore,
    | 'connectionStatus'
    | 'localShipInstanceId'
    | 'rendererFirstFrameRendered'
    | 'firstSnapshotApplied'
    | 'joinMinimumElapsed'
    | 'localPoseResolved'
    | 'pilotMode'
  >,
): boolean {
  // Equinox Phase 5 (WS-3) — JOIN-AS-SPECTATOR readiness. A spectator joins with
  // NO ship (`localShipInstanceId === null`, no predWorld pose), so the two
  // ship-dependent gates (`localShipInstanceId !== null`, `localPoseResolved`)
  // can never fire — and `client_ready` is gated on bootstrap-ready, so without
  // this branch a spectator's curtain would hang forever. They are "ready" once
  // connected + rendered + first snapshot + minimum-display elapsed. The
  // discriminator (`pilotMode === 'spectator'` AND no ship) EXCLUDES the
  // death→spectator case (which keeps its original `localShipInstanceId`), so
  // that path is unchanged.
  if (s.pilotMode === 'spectator' && s.localShipInstanceId === null) {
    return (
      s.connectionStatus === 'connected'
      && s.rendererFirstFrameRendered
      && s.firstSnapshotApplied
      && s.joinMinimumElapsed
    );
  }
  return (
    s.connectionStatus === 'connected'
    && s.localShipInstanceId !== null
    && s.rendererFirstFrameRendered
    && s.firstSnapshotApplied
    && s.joinMinimumElapsed
    && s.localPoseResolved
  );
}

/**
 * Pure helper: join-render readiness predicate — true when the
 * player can safely see the game canvas AND interact with the
 * world. The curtain (`computeIsLoadingActive`) is up exactly when
 * this is false in the game phase.
 *
 * Plan: crispy-kazoo, Commit 2 — extends the bootstrap predicate
 * with the synchronised warp-in handshake gates:
 *   - `clientReadySent` — bootstrap reported "I'm loaded".
 *   - `arrivalTickFromServer !== null` — server returned an
 *     arrival tick.
 *   - `arrivalAcked` — local clock reached the arrival tick;
 *     curtain drops + warp-in animation fires.
 *
 * Drop the handshake gates from this predicate (or `?loading=cosmetic`
 * the kill switch) to restore the legacy behaviour where the curtain
 * lifts as soon as the bootstrap completes.
 */
export function computeGameReadyFromState(
  s: Pick<
    UIStore,
    | 'connectionStatus'
    | 'localShipInstanceId'
    | 'rendererFirstFrameRendered'
    | 'firstSnapshotApplied'
    | 'joinMinimumElapsed'
    | 'localPoseResolved'
    | 'clientReadySent'
    | 'arrivalTickFromServer'
    | 'arrivalAcked'
    | 'pilotMode'
  >,
): boolean {
  return (
    computeBootstrapReadyFromState(s)
    && s.clientReadySent
    && s.arrivalTickFromServer !== null
    && s.arrivalAcked
  );
}

/**
 * Join-render readiness selector — true when the player can safely see
 * the game canvas without the partial-mount intermediate states. The
 * WarpScreen overlay is visible exactly when this is `false` (in game
 * phase) and hides when it flips `true`.
 *
 * Delegates to `computeGameReadyFromState`.
 */
export function useGameReady(): boolean {
  return useUIStore(computeGameReadyFromState);
}

/**
 * Pure helper: should the loading curtain be raised right now?
 *
 *   - `loadingCosmeticOnly` kill switch wins above everything → false.
 *   - `phase === 'connecting'` (initial connect, ship swap) → true.
 *   - In game phase but not yet ready → true.
 *   - All other phases (meta / auth / galaxy-map / local) → false.
 * Gates the RAF pause boundary, the input/audio gates and `useShouldRenderHud`.
 */
export function computeIsLoadingActive(s: UIStore): boolean {
  if (s.loadingCosmeticOnly) return false;
  if (s.phase === 'connecting') return true;
  if (s.phase !== 'game') return false;
  return !computeGameReadyFromState(s);
}

export function useIsLoadingActive(): boolean {
  return useUIStore(computeIsLoadingActive);
}

/** Convenience: HUD components return `null` when this is false. */
export function useShouldRenderHud(): boolean {
  // The trip between sectors is a loading period the pilot shouldn't notice:
  // the HUD stays up.
  return useUIStore((s) => s.travelling || !computeIsLoadingActive(s));
}

/** The loading curtain / warp screen show: loading, but never during a
 *  sector-to-sector trip (the trip itself is the loading screen). */
export function computeShowLoadingScreen(s: UIStore): boolean {
  return computeIsLoadingActive(s) && !s.travelling;
}

export function useShowLoadingScreen(): boolean {
  return useUIStore(computeShowLoadingScreen);
}

/**
 * Pure helper: progress 0–100 for the warp-screen progress bar.
 *
 * Weights chosen so the bar advances monotonically across the gate
 * sequence. `maxProgressSeen` is the latch — once the bar reaches a
 * given percentage it cannot regress on a transient gate flip.
 *
 * Plan: crispy-kazoo Commit 1 — the new spawn-handshake gates
 * (`localPoseResolved`, `clientReadySent`, `arrivalTickFromServer`,
 * `arrivalAcked`) are wired into the weight table; until Commit 2
 * actually flips them, the raw progress caps at ~65 for the legacy
 * 5-gate path. Existing `WarpScreen` still drives its visual fill
 * from elapsed-ms; `computeWarpProgress` is a parallel source the
 * future progress bar will consume.
 */
export function computeWarpProgress(s: UIStore): number {
  let p = 0;
  if (s.connectionStatus === 'connected') p += 10;
  if (s.localShipInstanceId !== null) p += 15;
  if (s.firstSnapshotApplied) p += 15;
  if (s.localPoseResolved) p += 10;
  if (s.rendererFirstFrameRendered) p += 15;
  if (s.joinMinimumElapsed) p += 10;
  if (s.clientReadySent) p += 10;
  if (s.arrivalTickFromServer !== null) p += 10;
  if (s.arrivalAcked) p += 5;
  return Math.max(s.maxProgressSeen, p);
}

/**
 * Re-hydrate all per-user preferences (settings + selected ship) for the
 * given authenticated user, and route subsequent setter writes to the same
 * user's `localStorage` slot.
 *
 * Called from `App.tsx` whenever `useAuthStore.user.id` changes (login,
 * logout, account switch). Pass `null` for the anonymous slot.
 */
export function applyUserPrefs(userId: UserId): void {
  activeUserId = userId;
  const persisted = loadSettings(userId);
  const shipKind = loadShipKind(userId);
  useUIStore.setState({
    showDevOverlay:  persisted.showDevOverlay  ?? true,
    showLogPanel:    persisted.showLogPanel    ?? true,
    showServerGhost: persisted.showServerGhost ?? false,
    arrivalMode:     persisted.arrivalMode     ?? 'same',
    arrivalTargetX:  persisted.arrivalTargetX  ?? 0,
    arrivalTargetY:  persisted.arrivalTargetY  ?? 0,
    homePosX:        persisted.homePosX        ?? 0,
    homePosY:        persisted.homePosY        ?? 0,
    ...tacticalPrefs(persisted),
    selectedShipKind: shipKind,
  });
}

// `DEFAULT_SHIP_KIND` is referenced via `selectedShipKind`'s initial value
// already; this re-export lets callers reset to the default without a deep
// import path.
export { DEFAULT_SHIP_KIND };
export type { WeaponId };
