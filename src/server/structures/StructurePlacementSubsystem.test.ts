import { describe, it, expect, beforeEach } from 'vitest';
import { StructurePlacementSubsystem, type StructurePlacementHooks } from './StructurePlacementSubsystem.js';
import { StructureRegistry } from './StructureRegistry.js';
import { getStructureKind } from '../../shared-types/structureKinds.js';
import { SCAFFOLDING_HP_FRACTION } from '../../core/structures/structureGridConstants.js';
import { effectiveStructureMaxHealth } from '../../core/leveling/structureLevel.js';
import type { GridObstacle } from '../../core/structures/Grid.js';
import { SectorObstacles } from '../rooms/SectorObstacles.js';
import type { SwarmEntityRecord } from '../net/SwarmEntityRegistry.js';
import { SAB_TOTAL_BYTES, SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import { deckHexCentreInto, plateCentreHex, plateCentreWorldInto } from '../../core/hex/plates.js';

interface Spawned {
  id: string;
  x: number;
  y: number;
  radius: number;
  shipKind: string;
}

function makeHarness(
  opts: { spawnOk?: boolean; clampTo?: { x: number; y: number }; obstacles?: GridObstacle[] } = {},
) {
  const registry = new StructureRegistry();
  const spawned: Spawned[] = [];
  const seeded = new Map<string, number>();
  const despawned: string[] = [];
  let counter = 0;
  const hooks: StructurePlacementHooks = {
    spawnStructure: (s) => {
      if (opts.spawnOk === false) return false;
      spawned.push(s);
      return true;
    },
    seedHealth: (id, hp) => seeded.set(id, hp),
    despawn: (id) => despawned.push(id),
    clamp: (x, y) => opts.clampTo ?? { x, y },
    nextId: () => `pstruct-${counter++}`,
    registry,
    // Phase-4 C2 — asteroid/obstacle poses, the same hook the room populates from
    // `SectorObstacles.rocks()`. Absent ⇒ legacy structures-only validation.
    ...(opts.obstacles ? { getObstacles: () => opts.obstacles! } : {}),
  };
  const sub = new StructurePlacementSubsystem(hooks);
  return { sub, registry, spawned, seeded, despawned };
}

describe('StructurePlacementSubsystem', () => {
  let h: ReturnType<typeof makeHarness>;
  beforeEach(() => {
    h = makeHarness();
  });

  it('places the Capital as a PRE-BUILT structure (full HP, isConstructed)', () => {
    const id = h.sub.place('player-1', 'capital', 1000, -500);
    expect(id).not.toBeNull();
    const rec = h.registry.get(id!)!;
    expect(rec.owner).toBe('player-1');
    expect(rec.kind).toBe('capital');
    expect(rec.isConstructed).toBe(true);
    expect(rec.constructionProgress).toBe(0); // capital cost is 0
    expect(rec.constructionCost).toBe(0);
    // Seeded at full hull.
    expect(h.seeded.get(id!)).toBe(getStructureKind('capital').maxHealth);
    // Subtype rode through to the spawn call (drives the wire byte).
    expect(h.spawned[0]!.shipKind).toBe('capital');
  });

  it('places a non-Capital as a BLUEPRINT (10% HP, not constructed, 0 progress)', () => {
    const id = h.sub.place('player-1', 'connector', 0, 0);
    expect(id).not.toBeNull();
    const rec = h.registry.get(id!)!;
    expect(rec.isConstructed).toBe(false);
    expect(rec.constructionProgress).toBe(0);
    expect(rec.constructionCost).toBe(getStructureKind('connector').constructionCost);
    const expectedHp = Math.floor(getStructureKind('connector').maxHealth * SCAFFOLDING_HP_FRACTION);
    expect(h.seeded.get(id!)).toBe(expectedHp);
  });

  it('rejects an unknown kind without spawning', () => {
    const id = h.sub.place('player-1', 'deathstar', 0, 0);
    expect(id).toBeNull();
    expect(h.spawned.length).toBe(0);
    expect(h.registry.size).toBe(0);
  });

  it('rejects an overlapping placement', () => {
    const first = h.sub.place('player-1', 'capital', 0, 0);
    expect(first).not.toBeNull();
    // Second within (capital.radius + connector.radius) of the first → reject.
    const overlap = h.sub.place('player-1', 'connector', 10, 10);
    expect(overlap).toBeNull();
    // The refusal carries the reason for the player's notice.
    expect(h.sub.lastRefusal).toBe("Can't build here: too close to another structure");
    // Far away → accepted.
    const far = h.sub.place('player-1', 'connector', 5000, 5000);
    expect(far).not.toBeNull();
    expect(h.registry.size).toBe(2);
  });

  // ── Phase-4 C2 — placement must reject overlapping an ASTEROID, not just
  // another structure. Pre-fix the overlap loop iterated structures ONLY, so a
  // capital dropped on a rock LANDED ("places on an asteroid"). ──
  it('rejects a placement overlapping an ASTEROID obstacle (C2)', () => {
    // An asteroid (radius 120) parked at the origin; the capital (radius 80)
    // dropped centred on it overlaps (0 < 200) → must be rejected, nothing spawned.
    const withRock = makeHarness({ obstacles: [{ x: 0, y: 0, radius: 120 }] });
    const onRock = withRock.sub.place('player-1', 'capital', 0, 0);
    expect(onRock).toBeNull();
    expect(withRock.sub.lastRefusal).toBe("Can't build here: blocked by an asteroid or wreck");
    expect(withRock.spawned.length).toBe(0);
    expect(withRock.registry.size).toBe(0);
    // Well clear of the rock → accepted.
    const clear = withRock.sub.place('player-1', 'capital', 5000, 5000);
    expect(clear).not.toBeNull();
    expect(withRock.sub.lastRefusal).toBeNull(); // a success clears the reason
    expect(withRock.registry.size).toBe(1);
  });

  it('still places normally when no obstacle hook is supplied (legacy back-compat)', () => {
    const id = h.sub.place('player-1', 'capital', 0, 0); // h has no obstacles
    expect(id).not.toBeNull();
    expect(h.registry.size).toBe(1);
  });

  it('returns null and records nothing when the slot pool is exhausted', () => {
    const full = makeHarness({ spawnOk: false });
    const id = full.sub.place('player-1', 'solar', 0, 0);
    expect(id).toBeNull();
    expect(full.registry.size).toBe(0);
    expect(full.seeded.size).toBe(0);
  });

  it('clamps the requested position before recording it', () => {
    const clamped = makeHarness({ clampTo: { x: 5000, y: -5000 } });
    const id = clamped.sub.place('player-1', 'solar', 999999, -999999);
    const rec = clamped.registry.get(id!)!;
    expect(rec.x).toBe(5000);
    expect(rec.y).toBe(-5000);
    expect(clamped.spawned[0]!.x).toBe(5000);
  });

  it('remove: owner can remove (despawns + drops record); others cannot', () => {
    const id = h.sub.place('player-1', 'turret', 0, 0)!;
    expect(h.sub.remove('player-2', id)).toBe(false); // not the owner
    expect(h.registry.has(id)).toBe(true);
    expect(h.sub.remove('player-1', id)).toBe(true);
    expect(h.registry.has(id)).toBe(false);
    expect(h.despawned).toContain(id);
    // Removing an unknown id is a no-op false.
    expect(h.sub.remove('player-1', 'nope')).toBe(false);
  });
});

describe('StructurePlacementSubsystem — packed placement seam (P2b)', () => {
  function gated(ok: boolean, spawnOk = true, sectorKey: string | null = 'A1') {
    const h = makeHarness({ spawnOk });
    const calls: string[] = [];
    let commits = 0;
    const hooks = (h.sub as unknown as { hooks: StructurePlacementHooks }).hooks;
    hooks.sectorKey = () => sectorKey;
    hooks.packedGateForBuild = (_owner, kind) => {
      calls.push(kind);
      return { ok, commit: () => { commits++; return { product: `structure:${kind}`, quality: 42 }; } };
    };
    return { ...h, calls, commits: () => commits };
  }

  it('a room with no sector places a Capital without a crate', () => {
    // Engineering / test sandboxes have no roster and no hold, so nobody
    // there can hold a crate: the Capital builds as it did before crates.
    const g = gated(false, true, null);
    const id = g.sub.place('alice', 'capital', 0, 0, { requirePacked: true });
    expect(id).not.toBeNull();
    const rec = g.registry.get(id!)!;
    expect(rec.prepaid).toBeUndefined();
    expect(rec.isConstructed).toBe(true);
    expect(g.calls).toEqual([]);
    expect(g.commits()).toBe(0);
  });

  it('only a player placement (requirePacked) of a non-starter kind or the Capital is checked', () => {
    const g = gated(true);
    g.sub.place('alice', 'smelter', 0, 0); // scenario / generated path
    g.sub.place('alice', 'solar', 2000, 0, { requirePacked: true }); // starter kind
    expect(g.calls).toEqual([]);
    g.sub.place('alice', 'smelter', 4000, 0, { requirePacked: true });
    g.sub.place('alice', 'capital', 8000, 0, { requirePacked: true });
    expect(g.calls).toEqual(['smelter', 'capital']);
  });

  it('a refinery places with no crate: a bank build, nothing consumed', () => {
    const g = gated(false);
    const id = g.sub.place('alice', 'refinery', 0, 0, { requirePacked: true });
    expect(id).not.toBeNull();
    const rec = g.registry.get(id!)!;
    expect(rec.prepaid).toBeUndefined();
    expect(rec.packedQuality).toBeUndefined();
    expect(rec.isConstructed).toBe(false);
    expect(g.commits()).toBe(0);
  });

  it('a held refinery crate is used first (a free, prepaid build)', () => {
    const g = gated(true);
    const id = g.sub.place('alice', 'refinery', 0, 0, { requirePacked: true });
    const rec = g.registry.get(id!)!;
    expect(rec.prepaid).toBe(true);
    expect(rec.packedQuality).toBe(42);
    expect(g.commits()).toBe(1);
  });

  it('a Capital needs its crate and repacks: refused without one; with one it is prepaid', () => {
    const none = gated(false);
    expect(none.sub.place('alice', 'capital', 0, 0, { requirePacked: true })).toBeNull();
    expect(none.spawned).toHaveLength(0);
    expect(none.commits()).toBe(0);
    // Several Capitals are allowed, one crate each. Prepaid + quality is what
    // the grid pulse's deconstruct reads to give the crate back (onRepack).
    const g = gated(true);
    for (const x of [0, 8000]) {
      const rec = g.registry.get(g.sub.place('alice', 'capital', x, 0, { requirePacked: true })!)!;
      expect(rec.prepaid).toBe(true);
      expect(rec.packedQuality).toBe(42);
    }
    expect(g.commits()).toBe(2);
  });

  it('a Capital from a crate is born at its full QUALITY hull (no repair bill on the new bank)', () => {
    // The crate's quality raises the max hull; seeding only the base hull left
    // a gap the repair pulse paid for out of the Capital's starting minerals.
    const g = gated(true);
    const id = g.sub.place('alice', 'capital', 0, 0, { requirePacked: true })!;
    const max = effectiveStructureMaxHealth(getStructureKind('capital').maxHealth, 1, 42);
    expect(max).toBeGreaterThan(getStructureKind('capital').maxHealth);
    expect(g.seeded.get(id)).toBe(max);
    // A blueprint from a crate still starts as scaffolding (it builds up).
    const bp = g.sub.place('alice', 'refinery', 8000, 0, { requirePacked: true })!;
    expect(g.seeded.get(bp)).toBe(Math.max(1, Math.floor(getStructureKind('refinery').maxHealth * SCAFFOLDING_HP_FRACTION)));
  });

  it('a packed item is consumed once, after the structure is registered', () => {
    const g = gated(true);
    const id = g.sub.place('alice', 'smelter', 0, 0, { requirePacked: true });
    expect(id).not.toBeNull();
    expect(g.registry.get(id!)).toBeDefined();
    expect(g.commits()).toBe(1);
  });

  it('a failed spawn consumes nothing', () => {
    const g = gated(true, false);
    expect(g.sub.place('alice', 'smelter', 0, 0, { requirePacked: true })).toBeNull();
    expect(g.commits()).toBe(0);
  });

  it('without the hook (until packed structures can be bought) everything builds', () => {
    const h = makeHarness();
    expect(h.sub.place('alice', 'missile_turret', 0, 0, { requirePacked: true })).not.toBeNull();
  });
});

describe('wreck pieces block placement, never links (wreck fields 7, plan R13)', () => {
  /** A room's gatherer over one swarm body of `kind` at `at` (default
   *  (300, 0)): an 80 u wide box, `halfH` tall each way. */
  function rig(kind: number, halfH = 40, at = { x: 300, y: 0 }) {
    const registry = new StructureRegistry();
    registry.deck = true;
    const sab = new Float32Array(SAB_TOTAL_BYTES / 4);
    sab[slotBase(0) + SLOT_X_OFF] = at.x; sab[slotBase(0) + SLOT_Y_OFF] = at.y;
    const square = [{ x: -40, y: -halfH }, { x: 40, y: -halfH }, { x: 40, y: halfH }, { x: -40, y: halfH }];
    const radius = halfH === 40 ? 57 : Math.ceil(Math.hypot(40, halfH));
    const swarm = [{ id: 'w', kind, slot: 0, radius, wreckParts: [square] } as unknown as SwarmEntityRecord];
    const g = new SectorObstacles({
      structures: registry, swarm: { all: () => swarm }, sab: () => sab,
      forEachHull: () => {}, clearanceOf: () => 0, extentOf: () => undefined,
    });
    let n = 0;
    const sub = new StructurePlacementSubsystem({
      spawnStructure: () => true, seedHealth: () => {}, despawn: () => {}, clamp: (x, y) => ({ x, y }),
      nextId: () => `pstruct-${n++}`, registry,
      getObstacles: (near, wrecks) => g.rocks(near, wrecks),
    });
    return { sub, registry };
  }

  it('placing on a loaded wreck piece is refused; clear beside it is accepted', () => {
    const { sub } = rig(4);
    expect(sub.place('player-1', 'connector', 300, 0)).toBeNull();
    expect(sub.place('player-1', 'connector', 300, 400)).not.toBeNull();
  });

  it('the link line of sight is unchanged with a wreck piece in the way (a rock there still cuts it)', () => {
    // A deck base: the Capital anchors plate (0, 0), a connector anchors
    // plate (1, 0). An anchor's deck links follow the seam and ignore line of
    // sight, so the cable under test runs between two plain connectors 500 u
    // apart on plate (1, 0), either side of the edge between two side-by-side
    // outer hexes (same row: a horizontal line), with the piece on that edge.
    const p0 = plateCentreWorldInto(0, 0, { x: 0, y: 0 });
    const p1 = plateCentreWorldInto(1, 0, { x: 0, y: 0 });
    const c1 = plateCentreHex(1, 0);
    const west = deckHexCentreInto(c1.q, c1.r - 1, { x: 0, y: 0 });
    const east = deckHexCentreInto(c1.q + 1, c1.r - 1, { x: 0, y: 0 });
    const mid = { x: (west.x + east.x) / 2, y: (west.y + east.y) / 2 };
    const linked = (kind: number, halfH?: number): number => {
      const { sub, registry } = rig(kind, halfH, mid);
      expect(sub.place('player-1', 'capital', p0.x, p0.y), 'capital').not.toBeNull();
      expect(sub.place('player-1', 'connector', p1.x, p1.y), 'anchor').not.toBeNull();
      const a = sub.place('player-1', 'connector', mid.x - 250, mid.y)!;
      const b = sub.place('player-1', 'connector', mid.x + 250, mid.y)!;
      expect(a).not.toBeNull(); expect(b).not.toBeNull();
      return registry.connectionsOf(b).filter((c) => c.aId === a || c.bId === a).length;
    };
    expect(linked(4)).toBe(linked(99)); // a wreck piece: the same links as nothing there
    expect(linked(4)).toBeGreaterThan(0);
    // Control: an asteroid on the path blocks it. A cable curves socket to
    // socket and bends round a small rock, so the control rock is a tall bar
    // (80 u wide, y ±500 about the edge) that every curve between them must cross.
    expect(linked(0, 500)).toBe(0);
  });
});
