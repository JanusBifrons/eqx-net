/**
 * Connection-range PREVIEW lock (structures follow-up Item C, plan:
 * i-want-you-to-majestic-pie; Invariant #9/#13 — failing test FIRST).
 *
 * While the player positions a blueprint ghost (`mirror.pendingPlacementPreview`
 * set), the ConnectorRenderer draws preview lines from the ghost to the hubs it
 * WOULD connect to, using the SAME obstacle-aware `canConnect` the server runs
 * on placement. This test reads the REAL computed count the renderer publishes
 * (`placementPreviewConnectionCount`) — NOT a recompute (feedback-test-observable
 * lesson) — and asserts:
 *
 *   1. ghost in-range of a hub, asteroid OFF the segment  → count >= 1
 *   2. an asteroid sitting ON the only segment            → count === 0 (blocked,
 *      same as the server's obstacle-aware autoConnect)
 *   3. no preview (pendingPlacementPreview null)          → count === 0
 *
 * Before the feature exists this FAILS: `ConnectorRenderer` has no preview pass
 * and `placementPreviewConnectionCount` is undefined.
 *
 * Harness mirrors swarmSpriteUpdater.structureMounts.test.ts: a headless
 * RenderMirror + Pixi Graphics (no GL needed for `clear()`/`moveTo`/`stroke`).
 */
import { describe, it, expect } from 'vitest';
import { ConnectorRenderer } from './ConnectorRenderer.js';
import { getStructureKind, structureFootprintHalf } from '../../../shared-types/structureKinds.js';
import type {
  RenderMirror,
  SwarmRenderState,
  StructureRenderState,
} from '../../../core/contracts/IRenderer.js';

function structureEntry(shipKind: string, x: number, y: number): SwarmRenderState {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    angle: 0,
    angvel: 0,
    prevX: x,
    prevY: y,
    prevAngle: 0,
    prevArrivalMs: 0,
    latestArrivalMs: 0,
    poseRing: [],
    ringHead: 0,
    radius: getStructureKind(shipKind).radius,
    kind: 2,
    shipKind,
    sleeping: true,
    lastUpdateTick: 0,
  };
}

function asteroidEntry(x: number, y: number, radius: number): SwarmRenderState {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    angle: 0,
    angvel: 0,
    prevX: x,
    prevY: y,
    prevAngle: 0,
    prevArrivalMs: 0,
    latestArrivalMs: 0,
    poseRing: [],
    ringHead: 0,
    radius,
    kind: 0,
    sleeping: true,
    lastUpdateTick: 0,
  };
}

function structureState(over: Partial<StructureRenderState> = {}): StructureRenderState {
  return {
    powered: true,
    netPower: 50,
    connTo: [],
    built: true,
    buildPct: 1,
    deconstructPct: 0,
    ...over,
  };
}

describe('ConnectorRenderer — placement connection preview', () => {
  it('counts >= 1 when the ghost would connect to an in-range hub (asteroid off the segment)', () => {
    const capitalId = 1;
    const swarm = new Map<number, SwarmRenderState>([
      // Capital hub at origin (built, has a free slot).
      [capitalId, structureEntry('capital', 0, 0)],
      // Asteroid far off to the side — does NOT block the ghost→capital segment.
      [2, asteroidEntry(0, 5000, 40)],
    ]);
    const structures = new Map<number, StructureRenderState>([
      [capitalId, structureState({ connTo: [] })],
    ]);
    // Ghost connector 400 u below the capital (a cable length clear, edge to edge) (its +y side is the landing
    // pad: no sockets, solid); edge distance well within 600.
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'connector', x: 0, y: -400, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBeGreaterThanOrEqual(1);
  });

  it('counts 0 when an asteroid sits ON the only ghost→hub segment (blocked, server-faithful)', () => {
    // 0d cable sockets: the cable runs socket to socket (capital's top face,
    // y ≈ 220..247, to the connector's bottom post), not centre to centre.
    // The capital's footprint is 560 square, so the old fixture (ghost at
    // y=300, rock at y=150) had the rock INSIDE the capital and the ghost
    // touching it: the cable ran above the rock. Here the ghost sits 538 u
    // edge to edge below the capital (off its +y pad) and the rock fills the gap, so every
    // facing socket pair in reach crosses it.
    const capitalId = 1;
    const clear = new Map<number, SwarmRenderState>([[capitalId, structureEntry('capital', 0, 0)]]);
    const swarm = new Map<number, SwarmRenderState>([
      [capitalId, structureEntry('capital', 0, 0)],
      // Asteroid squarely between the capital's -y face and the ghost.
      [2, asteroidEntry(0, -540, 200)],
    ]);
    const structures = new Map<number, StructureRenderState>([
      [capitalId, structureState({ connTo: [] })],
    ]);
    const preview = { kind: 'connector', x: 0, y: -850, angle: 0 };
    const r = new ConnectorRenderer();
    r.update({ swarm: clear, structures, pendingPlacementPreview: preview } as unknown as RenderMirror, 1, 0);
    expect(r.placementPreviewConnectionCount, 'control: without the rock it links').toBe(1);

    r.update({ swarm, structures, pendingPlacementPreview: preview } as unknown as RenderMirror, 1, 0);
    expect(r.placementPreviewConnectionCount).toBe(0);
    expect(r.previewVerdictCount).toBe(1);
    expect(r.previewVerdicts[0]!.reason).toBe('blocked');
  });

  it('refuses a ghost link whose cable would cross a stored cable (crosses-cable), as the server', () => {
    // A stored w–e cable across the middle (no sockets on the wire: drawn and
    // tested straight); hub n sits across it from the ghost.
    const swarm = new Map<number, SwarmRenderState>([
      [1, structureEntry('connector', -300, 0)],
      [2, structureEntry('connector', 300, 0)],
      [3, structureEntry('connector', 0, 250)],
    ]);
    const structures = new Map<number, StructureRenderState>([
      [1, structureState({ connTo: [2], connSockSelf: [-1], connSockOther: [-1] })],
      [2, structureState({ connTo: [1], connSockSelf: [-1], connSockOther: [-1] })],
      [3, structureState({ connTo: [] })],
    ]);
    const r = new ConnectorRenderer();
    r.update({ swarm, structures, pendingPlacementPreview: { kind: 'connector', x: 0, y: -250, angle: 0 } } as unknown as RenderMirror, 1, 0);
    const reasons = Object.fromEntries(r.previewVerdicts.slice(0, r.previewVerdictCount).map((v) => [v.id, v.reason]));
    // w and e share an end with the stored cable: a fan-out, not a crossing.
    expect(reasons).toEqual({ 1: null, 2: null, 3: 'crosses-cable' });
  });

  it('counts 0 when there is no placement preview', () => {
    const capitalId = 1;
    const swarm = new Map<number, SwarmRenderState>([[capitalId, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([
      [capitalId, structureState({ connTo: [] })],
    ]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: null,
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBe(0);
  });

  it('counts 0 when the only hub is out of range (ghost too far)', () => {
    const capitalId = 1;
    const swarm = new Map<number, SwarmRenderState>([[capitalId, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([
      [capitalId, structureState({ connTo: [] })],
    ]);
    // 5000 u away — edge distance far beyond CONNECTION_MAX_RANGE (600).
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'connector', x: 0, y: 5000, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBe(0);
  });

  it('caps green preview lines at 6 and classes the 7th+ as RED overflow (WS-5 R2.17)', () => {
    // 8 in-range, legal connector hubs around the ghost on distinct 45° angles
    // (radial spokes never cross another hub; edge distances well within 600).
    // The placement cap is PLACEMENT_MAX_CONNECTIONS = 6, so the preview must
    // class exactly 6 as green (counted) and the remaining 2 as overflow.
    const swarm = new Map<number, SwarmRenderState>();
    const structures = new Map<number, StructureRenderState>();
    const HUB_COUNT = 8;
    for (let i = 0; i < HUB_COUNT; i++) {
      const angle = (i / HUB_COUNT) * Math.PI * 2;
      const id = i + 1; // entityIds 1..8
      swarm.set(id, structureEntry('connector', Math.cos(angle) * 200, Math.sin(angle) * 200));
      structures.set(id, structureState({ connTo: [] }));
    }
    const mirror: RenderMirror = {
      swarm,
      structures,
      // Ghost connector at the origin — equidistant-ish to all 8 hubs, all legal.
      pendingPlacementPreview: { kind: 'connector', x: 0, y: 0, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    // Read the REAL published counts (not a recompute — feedback-test-observable
    // lesson): 6 green + 2 overflow.
    expect(r.placementPreviewConnectionCount).toBe(6);
    expect(r.placementPreviewOverflowCount).toBe(2);
  });

  it('caps GREEN at the PLACED kind\'s own maxConnections — a leaf shows 1 green + the rest RED (P3.7)', () => {
    // A leaf (battery, maxConnections 1; a Solar's option-B box now covers the
    // ring) near 3 in-range connectors: the server's
    // autoConnectStructure links it to just ONE (its own cap), so the preview
    // must class exactly 1 GREEN + 2 RED overflow — NOT 3 green ("they show 4
    // connections and then only connect to 1"). Pre-fix greenCount was
    // min(okHubs, PLACEMENT_MAX_CONNECTIONS=6) = 3, which this asserts against.
    const swarm = new Map<number, SwarmRenderState>();
    const structures = new Map<number, StructureRenderState>();
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      const id = i + 1;
      swarm.set(id, structureEntry('connector', Math.cos(angle) * 500, Math.sin(angle) * 500));
      structures.set(id, structureState({ connTo: [] }));
    }
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'battery', x: 0, y: 0, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(getStructureKind('battery').maxConnections).toBe(1); // precondition: leaf cap
    expect(r.placementPreviewConnectionCount).toBe(1);
    expect(r.placementPreviewOverflowCount).toBe(2);
  });

  // ── WS-10 (R2.3) — connection-range ring radius ──────────────────────────
  // The ring radius is the kind's per-kind connectionRange (capped at the
  // global 600) PLUS the ghost's own radius (centre-out reach to a zero-radius
  // partner edge). Reads the REAL renderer field, not a recompute.
  it('draws the range ring at the UNIFORM global range + ghost radius (capital = 600+80, P3.2)', () => {
    const swarm = new Map<number, SwarmRenderState>([[1, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([[1, structureState({ connTo: [] })]]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      // P3.2 — the Capital no longer has a shorter per-kind range; it uses the
      // global 600 like every kind. Ring = 600 + radius 80 (was 300+80).
      pendingPlacementPreview: { kind: 'capital', x: 0, y: 1000, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.lastRangeCircleRadius).toBe(600 + getStructureKind('capital').radius);
  });

  it('falls back to the global CONNECTION_MAX_RANGE (600) + radius for a kind with no per-kind range (solar = 600+40)', () => {
    const swarm = new Map<number, SwarmRenderState>([[1, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([[1, structureState({ connTo: [] })]]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      // Solar has no connectionRange → global 600 + radius 40.
      pendingPlacementPreview: { kind: 'solar', x: 0, y: 1000, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.lastRangeCircleRadius).toBe(600 + getStructureKind('solar').radius);
  });

  it('range ring radius is 0 when there is no placement preview', () => {
    const swarm = new Map<number, SwarmRenderState>([[1, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([[1, structureState({ connTo: [] })]]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: null,
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.lastRangeCircleRadius).toBe(0);
  });

  // ── Phase-4 C4 — collapse the candidate web on click-to-place ─────────────
  // After Confirm, the preview is swapped to a dim `pending:true` ghost held for
  // up to PENDING_PLACEMENT_TIMEOUT_MS (the Issue-7 anti-vanish bridge). The user
  // wants "when you click to place it should remove all but the green" — so the
  // candidate green/red/overflow web AND the range ring must collapse the instant
  // the ghost goes pending (the real green edge then re-appears via the placed
  // structure's `connTo` web once the server echoes it). Pre-fix
  // `drawPlacementPreview` ignored `preview.pending`, so a pending ghost still ran
  // the full pass and these counts were NON-zero → this FAILS on current main.
  it('collapses ALL candidate lines + the range ring once the ghost is PENDING (C4)', () => {
    // 8 in-range legal connector hubs → without the pending gate this is 6 green
    // + 2 overflow + a non-zero range ring (the steady-state asserted above).
    const swarm = new Map<number, SwarmRenderState>();
    const structures = new Map<number, StructureRenderState>();
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const id = i + 1;
      swarm.set(id, structureEntry('connector', Math.cos(angle) * 200, Math.sin(angle) * 200));
      structures.set(id, structureState({ connTo: [] }));
    }
    const mirror: RenderMirror = {
      swarm,
      structures,
      // pending:true ⇒ the committed/awaiting-server ghost, NOT a live positioning ghost.
      pendingPlacementPreview: { kind: 'connector', x: 0, y: 0, angle: 0, pending: true },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBe(0);
    expect(r.placementPreviewOverflowCount).toBe(0);
    expect(r.lastRangeCircleRadius).toBe(0);
  });

  it('STILL draws the candidate web for a LIVE (non-pending) positioning ghost', () => {
    // The collapse is pending-only — the live positioning preview (pending absent
    // / false) keeps its green-chosen + red-candidate behaviour the user wants to
    // KEEP before the click.
    const swarm = new Map<number, SwarmRenderState>([[1, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([[1, structureState({ connTo: [] })]]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'connector', x: 0, y: -400, angle: 0, pending: false },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBeGreaterThanOrEqual(1);
    expect(r.lastRangeCircleRadius).toBeGreaterThan(0);
  });

  it('no overflow when in-range hubs are at or below the 6 cap', () => {
    // 4 legal hubs → all green, zero overflow.
    const swarm = new Map<number, SwarmRenderState>();
    const structures = new Map<number, StructureRenderState>();
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2;
      const id = i + 1;
      swarm.set(id, structureEntry('connector', Math.cos(angle) * 200, Math.sin(angle) * 200));
      structures.set(id, structureState({ connTo: [] }));
    }
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'connector', x: 0, y: 0, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBe(4);
    expect(r.placementPreviewOverflowCount).toBe(0);
  });

  // ── Cross-owner filter — never preview a would-connect line to ANOTHER
  // player's structure. The grid is per-owner server-side (you can't connect to
  // someone else's base), so the candidate web must skip a cross-owner hub
  // entirely — no green, no red overflow, no line of any kind ("don't even SHOW
  // connections to another player's structure"). ──
  it("skips a CROSS-owner hub entirely — no green, no overflow", () => {
    const capitalId = 1;
    const swarm = new Map<number, SwarmRenderState>([[capitalId, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([
      // In-range + legal, but owned by a DIFFERENT player than the local one.
      [capitalId, structureState({ connTo: [], owner: 'other-player' })],
    ]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      localPlayerId: 'me',
      pendingPlacementPreview: { kind: 'connector', x: 0, y: -400, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBe(0);
    expect(r.placementPreviewOverflowCount).toBe(0);
  });

  // ── SHOWSTOPPER (Equinox Phase-5 audit, 2026-06-21) — placing a connector or
  // shield_pylon near a CONNECTED shield_pylon crashed the whole renderer. The
  // preview adjacency was LENGTH-ONLY (`adj.length = st.connTo.length`, a sparse
  // array of `undefined` holes). The shield-pylon dual-cap check iterates that
  // array (`for (const c of adjacency.get(P.id)) c.getOtherNode(...)`) → TypeError
  // on the `undefined` element, thrown AFTER `gfx.clear()` → every connection line
  // vanished, no ghost drew, placement was impossible (the lines only reappeared on
  // right-click, which cancels placement). EVERY existing test above uses
  // `connTo: []`, so the hole is never iterated — the canonical FALSE-GREEN. These
  // two cases put a CONNECTED pylon (connTo length > 0) in the scene; they FAIL
  // (throw) on the pre-fix code.
  it('does NOT throw placing a CONNECTOR ghost near a connected shield_pylon (showstopper)', () => {
    const pylonId = 1;
    const connectorId = 2;
    const swarm = new Map<number, SwarmRenderState>([
      [pylonId, structureEntry('shield_pylon', 0, 0)],
      [connectorId, structureEntry('connector', 0, 200)],
    ]);
    const structures = new Map<number, StructureRenderState>([
      // The pylon ALREADY has a link (to the connector) → connTo length 1 = the
      // sparse-hole the dual-cap check iterates.
      [pylonId, structureState({ connTo: [connectorId] })],
      [connectorId, structureState({ connTo: [pylonId] })],
    ]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'connector', x: 120, y: 0, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    expect(() => r.update(mirror, 1, 0)).not.toThrow();
    // The pass completed (count published, not aborted mid-clear).
    expect(typeof r.placementPreviewConnectionCount).toBe('number');
  });

  it('does NOT throw placing a SHIELD_PYLON ghost near a connected shield_pylon (showstopper)', () => {
    const pylonId = 1;
    const connectorId = 2;
    const swarm = new Map<number, SwarmRenderState>([
      [pylonId, structureEntry('shield_pylon', 0, 0)],
      [connectorId, structureEntry('connector', 0, 200)],
    ]);
    const structures = new Map<number, StructureRenderState>([
      [pylonId, structureState({ connTo: [connectorId] })],
      [connectorId, structureState({ connTo: [pylonId] })],
    ]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind: 'shield_pylon', x: 150, y: 0, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    expect(() => r.update(mirror, 1, 0)).not.toThrow();
    expect(typeof r.placementPreviewConnectionCount).toBe('number');
  });

  it("STILL previews a SAME-owner hub (control for the cross-owner skip)", () => {
    const capitalId = 1;
    const swarm = new Map<number, SwarmRenderState>([[capitalId, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([
      [capitalId, structureState({ connTo: [], owner: 'me' })],
    ]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      localPlayerId: 'me',
      pendingPlacementPreview: { kind: 'connector', x: 0, y: -400, angle: 0 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    expect(r.placementPreviewConnectionCount).toBeGreaterThanOrEqual(1);
  });
});

describe('ConnectorRenderer placement preview: the ghost keeps its rotation (0d)', () => {
  it('a rotated non-square ghost is checked with its rotated box, kind and rot', () => {
    const kind = (['shipyard', 'shield_gate', 'solar'] as const).find((k) => {
      const fp = structureFootprintHalf(k);
      return fp.hw !== fp.hh;
    })!;
    const fp = structureFootprintHalf(kind); // the footprint box (a live B shape's parts bbox)
    const swarm = new Map<number, SwarmRenderState>([[1, structureEntry('capital', 0, 0)]]);
    const structures = new Map<number, StructureRenderState>([[1, structureState({ connTo: [] })]]);
    const mirror: RenderMirror = {
      swarm,
      structures,
      pendingPlacementPreview: { kind, x: 0, y: 300, angle: Math.PI / 2 },
    } as unknown as RenderMirror;

    const r = new ConnectorRenderer();
    r.update(mirror, 1, 0);

    // Before the fix the preview dropped the angle: an unrotated box, rot 0.
    const ghost = (r as unknown as { _ghostNode: { kind: string; rot: number; halfW: number; halfH: number } })._ghostNode;
    expect(ghost.kind).toBe(kind);
    expect(ghost.rot).toBeCloseTo(Math.PI / 2, 12);
    expect(ghost.halfW).toBe(fp.hh);
    expect(ghost.halfH).toBe(fp.hw);
  });
});
