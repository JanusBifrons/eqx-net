/**
 * WS-5 (R2.17) multi-connect lock — a freshly-placed structure auto-connects to
 * ALL in-range, legal hubs (not just the nearest), bounded by its own
 * `maxConnections` AND the global `PLACEMENT_MAX_CONNECTIONS = 6` cap, in a
 * deterministic (distance, id) order.
 *
 * Failing-first vehicle (RED on PR-1's nearest-only `autoConnectStructure`):
 * place a Connector (cap 6) among 6 in-range Connectors and assert it links to
 * all 6 — pre-PR-2 only the single nearest connects (`connectionCount === 1`).
 *
 * Backward-compat lock: a leaf (Solar, cap 1) placed among 3 hubs still links to
 * exactly ONE (the nearest) — multi-connect must not change leaf behaviour.
 */
import { describe, it, expect } from 'vitest';
import { StructureRegistry, type StructureRecord } from './StructureRegistry.js';
import { autoConnectStructure, buildGridNodes, connectExplicit, linkReachBox, reconnectRefusalNotice, structureToGridNode } from './structureGridView.js';
import { getStructureKind, structureHalfExtents, structureSockets, type StructureKindId } from '../../shared-types/structureKinds.js';
import { canConnect } from '../../core/structures/Grid.js';
import { CABLE_NO_SOCKET, CABLE_TAIL_MAX, makeCableSocketPick } from '../../core/structures/cableCurve.js';

const OWNER = 'owner-1';

function record(id: string, kind: StructureKindId, x: number, y: number, built = true): StructureRecord {
  const k = getStructureKind(kind);
  return {
    id,
    owner: OWNER,
    kind,
    subtypeIndex: 0,
    x,
    y,
    radius: k.radius,
    // Phase V — the footprint box every rule reads (as the placement path sets
    // it): a live B kind's real box (the Solar's 1000×880); the Capital keeps
    // its catalogue box here (its fortress anchors a deck plate, not tested here).
    halfW: kind === 'capital' ? k.footprint.w / 2 : structureHalfExtents(kind, 0).hw,
    halfH: kind === 'capital' ? k.footprint.h / 2 : structureHalfExtents(kind, 0).hh,
    isConstructed: built,
    constructionProgress: built ? k.constructionCost : 0,
    constructionCost: k.constructionCost,
    isDeconstructing: false,
    minerals: 0,
    storedPower: 0,
  };
}

/** Seed `count` built connectors around the origin on distinct angles (radial
 *  spokes never cross another hub) at STRICTLY INCREASING radii (`baseDist +
 *  i*40`) so `hub-0` is unambiguously the nearest by edge-distance — the AABB
 *  `edgeDistance` makes equal-radius diagonal hubs closer than axis-aligned ones,
 *  so a symmetric ring has no well-defined "nearest". Then drop the placed
 *  connector at the origin. */
function seedConnectorsAround(
  count: number,
  baseDist: number,
): { registry: StructureRegistry; placedId: string; hubIds: string[] } {
  const registry = new StructureRegistry();
  const hubIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const r = baseDist + i * 40;
    const id = `hub-${i}`;
    registry.add(record(id, 'connector', Math.cos(angle) * r, Math.sin(angle) * r));
    hubIds.push(id);
  }
  const placedId = 'placed';
  registry.add(record(placedId, 'connector', 0, 0));
  return { registry, placedId, hubIds };
}

describe('autoConnectStructure — WS-5 (R2.17) multi-connect', () => {
  it('connects a placed Connector to ALL 6 in-range Connector hubs', () => {
    // 6 connectors on distinct 60° angles, radii 200..400 (all edge-distances
    // well within the global 600 u). hub-0 is nearest (smallest radius + axis-
    // aligned).
    const { registry, placedId, hubIds } = seedConnectorsAround(6, 200);

    const nearest = autoConnectStructure(registry, placedId);

    expect(registry.connectionCount(placedId)).toBe(6);
    for (const hubId of hubIds) {
      expect(registry.hasConnection(placedId, hubId)).toBe(true);
    }
    // Returns the NEAREST connected id (backward-compat with the old single
    // return) — hub-0 by edge-distance.
    expect(nearest).toBe('hub-0');
  });

  it('caps the auto-connect fan-out at PLACEMENT_MAX_CONNECTIONS (6) even with 7 hubs in range', () => {
    // 7 in-range connectors; the placed connector links to at most 6 (its own cap
    // AND the global cap coincide at 6 — no kind exceeds 6 today, so this locks
    // the ≤ 6 ceiling both enforce).
    const { registry, placedId } = seedConnectorsAround(7, 200);

    autoConnectStructure(registry, placedId);

    expect(registry.connectionCount(placedId)).toBe(6);
  });

  it('a leaf (Solar, cap 1) still connects to exactly the NEAREST hub (no multi-connect)', () => {
    const registry = new StructureRegistry();
    // 3 connectors at distinct angles + distances from the origin (all in range,
    // no mutual LOS blocking). The solar (cap 1) must pick ONLY the nearest.
    // (The Solar is a 1000×880 box, the connectors 64×64; every gap is over
    // MIN_CABLE_LENGTH, box edge to box edge.)
    registry.add(record('hub-near', 'connector', 0, 558)); // edge dist 68
    registry.add(record('hub-c', 'connector', -650, 0)); // edge dist 98
    registry.add(record('hub-b', 'connector', 0, -608)); // edge dist 118
    const placedId = 'solar';
    registry.add(record(placedId, 'solar', 0, 0));

    const nearest = autoConnectStructure(registry, placedId);

    expect(registry.connectionCount(placedId)).toBe(1);
    expect(registry.hasConnection(placedId, 'hub-near')).toBe(true);
    expect(nearest).toBe('hub-near');
  });
});

describe('structureToGridNode — mid-upgrade Capital stays operational (must-fix #2)', () => {
  it('projects a MID-UPGRADE Capital as built (traversable source + power-generating)', () => {
    // Review must-fix #2: an Upgrade flips the Capital's `isConstructed` false to
    // run a visible re-build, but in the GRID VIEW it must stay BUILT so it
    // remains the routable funder (else the whole grid bricks). Fail-first: on
    // the pre-fix projection a mid-upgrade capital projects isConstructed=false /
    // 0 power, so Grid.route can't use it as a source.
    const cap = record('cap', 'capital', 0, 0, /* built */ false);
    cap.upgradeTargetLevel = 2; // mid-upgrade

    const node = structureToGridNode(cap);

    expect(node.isConstructed).toBe(true);
    expect(node.powerOutput).toBe(getStructureKind('capital').powerOutput);
  });

  it('still projects a fresh (not-yet-built) Capital blueprint as inert', () => {
    // A capital that is genuinely a fresh blueprint (no upgradeTargetLevel) stays
    // a dead-end blueprint — the mid-upgrade carve-out must not leak to it.
    const cap = record('cap', 'capital', 0, 0, /* built */ false);

    const node = structureToGridNode(cap);

    expect(node.isConstructed).toBe(false);
    expect(node.powerOutput).toBe(0);
  });

  it('does NOT extend the carve-out to a mid-upgrade LEAF (turret stays a dead-end blueprint)', () => {
    // The carve-out is Capital-only — a mid-upgrade leaf (turret) re-builds as a
    // normal dead-end blueprint (it is not a funder / relay).
    const turret = record('t', 'turret', 0, 0, /* built */ false);
    turret.upgradeTargetLevel = 2;

    const node = structureToGridNode(turret);

    expect(node.isConstructed).toBe(false);
  });
});

describe('linkReachBox — the box auto-connect asks obstacles over (macro terrain C5g)', () => {
  it('bounds the same-owner structures in link range, each padded by its extent plus the cable tail; false when none', () => {
    const registry = new StructureRegistry();
    registry.add(record('a', 'connector', 0, 0));
    const box = { x0: 0, y0: 0, x1: 0, y1: 0 };
    expect(linkReachBox(registry, 'a', box), 'nothing else ⇒ no link to make').toBe(false);
    registry.add(record('near', 'connector', 400, -100));
    registry.add(record('far', 'connector', -5_000, 0)); // out of range
    registry.add({ ...record('foreign', 'connector', 0, 300), owner: 'owner-2' }); // another grid
    expect(linkReachBox(registry, 'a', box)).toBe(true);
    // Cables bend out from sockets on each outline: pad by half extent + CABLE_TAIL_MAX.
    const e = getStructureKind('connector').footprint.w / 2 + CABLE_TAIL_MAX;
    const f = getStructureKind('connector').footprint.h / 2 + CABLE_TAIL_MAX;
    expect(box).toEqual({ x0: -e, y0: -100 - f, x1: 400 + e, y1: f });
  });
});

describe('links store the cable sockets canConnect picked (0d slice 5)', () => {
  function pickFor(registry: StructureRegistry, aId: string, bId: string): { a: number; b: number } {
    const nodes = buildGridNodes(registry);
    const pick = makeCableSocketPick();
    expect(canConnect(nodes.get(aId)!, nodes.get(bId)!, registry.adjacencyMap(), nodes, undefined, pick).ok).toBe(true);
    return { a: pick.a, b: pick.b };
  }

  it('auto-connect stores the new structure socket as socketA, the hub socket as socketB', () => {
    const registry = new StructureRegistry();
    registry.add(record('hub', 'connector', 700, 40));
    registry.add(record('sol', 'solar', 0, 0));
    const want = pickFor(registry, 'sol', 'hub');
    expect(want.a).toBeGreaterThanOrEqual(0);
    expect(want.b).toBeGreaterThanOrEqual(0);
    expect(autoConnectStructure(registry, 'sol')).toBe('hub');
    const [c] = registry.connectionsOf('sol');
    expect(c!.aId).toBe('sol');
    expect([c!.socketA, c!.socketB]).toEqual([want.a, want.b]);
    expect(c!.socketAt('sol')).toBe(want.a);
    expect(c!.socketAt('hub')).toBe(want.b);
  });

  it('connectExplicit maps the pick to nodeA / nodeB in either argument order', () => {
    const make = (): StructureRegistry => {
      const r = new StructureRegistry();
      r.add(record('hub', 'connector', 700, 40));
      r.add(record('sol', 'solar', 0, 0));
      return r;
    };
    const fwd = make();
    const wantFwd = pickFor(fwd, 'sol', 'hub');
    expect(connectExplicit(fwd, 'sol', 'hub')).toBe(true);
    const cf = fwd.connectionsOf('sol')[0]!;
    expect([cf.aId, cf.socketA, cf.bId, cf.socketB]).toEqual(['sol', wantFwd.a, 'hub', wantFwd.b]);

    const rev = make();
    const wantRev = pickFor(rev, 'hub', 'sol');
    expect(connectExplicit(rev, 'hub', 'sol')).toBe(true);
    const cr = rev.connectionsOf('sol')[0]!;
    expect([cr.aId, cr.socketA, cr.bId, cr.socketB]).toEqual(['hub', wantRev.a, 'sol', wantRev.b]);
    // Each index belongs to its own end socket list, whichever order.
    expect(cr.socketAt('sol')).toBeLessThan(structureSockets('solar').length);
    expect(cr.socketAt('hub')).toBeLessThan(structureSockets('connector').length);
    expect(cr.socketAt('sol')).toBeGreaterThanOrEqual(0);
  });

  it('a fence link (pylon to pylon) stores CABLE_NO_SOCKET at both ends', () => {
    const registry = new StructureRegistry();
    registry.add(record('p1', 'shield_pylon', 0, 0));
    registry.add(record('p2', 'shield_pylon', 300, 0));
    expect(connectExplicit(registry, 'p1', 'p2')).toBe(true);
    const c = registry.connectionsOf('p1')[0]!;
    expect([c.socketA, c.socketB]).toEqual([CABLE_NO_SOCKET, CABLE_NO_SOCKET]);
  });
});

describe('one cable per socket: a battery, solar and turret share one connector', () => {
  // The breakIn layout: a battery west of a connector (at -230: the option-B
  // battery is 634 wide, structure shapes A-power; the Capital stood here
  // until its ring fortress went live: it now fills a whole deck plate and
  // links by deck only), solar east, turret below
  // (a cable length clear, box edge to box edge). Each cable takes its own
  // connector face. (With the turret 140 below, the old stud-to-stud minimum
  // made the straight-down face too short and a held face had to move; the
  // edge-to-edge rule refuses that whole link instead.)
  it('battery, solar and a turret 180 below all link to one connector', () => {
    const registry = new StructureRegistry();
    for (const [id, kind, x, y] of [
      ['bat', 'battery', -230, 0], ['con', 'connector', 400, 0], ['sol', 'solar', 1050, 0], ['tur', 'turret', 400, 180],
    ] as const) {
      registry.add(record(id, kind, x, y));
      autoConnectStructure(registry, id);
    }
    for (const id of ['bat', 'sol', 'tur']) expect(registry.hasConnection('con', id), id).toBe(true);
    // Still one cable per connector socket.
    expect(new Set(registry.connectionsOf('con').map((c) => c.socketAt('con'))).size).toBe(3);
    // Every stored cable is a legal pick on its own two sockets (all others held).
    const nodes = buildGridNodes(registry);
    const pick = makeCableSocketPick();
    for (const c of registry.connectionsOf('con')) {
      const a = { ...nodes.get(c.aId)!, usedSockets: ~(1 << c.socketA) >>> 0 };
      const b = { ...nodes.get(c.bId)!, usedSockets: ~(1 << c.socketB) >>> 0 };
      expect(canConnect(a, b, new Map(), nodes, undefined, pick).ok, c.getOtherNode('con')!).toBe(true);
      expect([pick.a, pick.b]).toEqual([c.socketA, c.socketB]);
    }
  });
});

describe('auto-connect skips a hub whose cable would cross another cable (owner rule)', () => {
  it('links every non-crossing hub and leaves the crossing one, with the plain notice', () => {
    const registry = new StructureRegistry();
    registry.add(record('w', 'connector', -300, 0));
    registry.add(record('e', 'connector', 300, 0));
    expect(connectExplicit(registry, 'w', 'e')).toBe(true); // a cable across the middle
    registry.add(record('far', 'connector', 0, 250)); // across that cable from the new one
    registry.add(record('near', 'connector', 0, -560)); // same side, clear
    registry.add(record('placed', 'connector', 0, -250));
    autoConnectStructure(registry, 'placed');
    const linked = registry.connectionsOf('placed').map((c) => c.getOtherNode('placed')).sort();
    // w and e share an end with the w–e cable (a fan-out, not a crossing).
    expect(linked).toEqual(['e', 'near', 'w']);
    // The existing cable is untouched.
    expect(registry.connectionsOf('w').some((c) => c.getOtherNode('w') === 'e')).toBe(true);
    const nodes = buildGridNodes(registry);
    expect(canConnect(nodes.get('placed')!, nodes.get('far')!, registry.adjacencyMap(), nodes))
      .toEqual({ ok: false, reason: 'crosses-cable' });
    expect(reconnectRefusalNotice('crosses-cable')).toBe("Can't link: crosses another cable");
  });
});
