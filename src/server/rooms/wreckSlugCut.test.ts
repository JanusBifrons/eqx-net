/**
 * Railgun follow-up cuts (owner 2026-11-30): a pass-through slug that crosses
 * a wreck piece cuts it along its own line AT ONCE, whatever the piece's
 * integrity and even inside the crack hold, and hands the new pieces' ids to
 * the slug so it never re-hits its own halves. A piece too small to cut is
 * left as it is (never a pod). The kill slice itself is not on this path.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clearAuditRing, setAuditSink, type AuditEvent } from '../audit/GameplayAuditLog.js';
import { CapitalWreckSubsystem, type WreckPieceSpawn } from './CapitalWreckSubsystem.js';
import { wreckCrackTicks } from '../../shared-types/wreckTiming.js';
import { WRECK_RESPLITS_PER_TICK } from '../../core/destruction/wreckIntegrity.js';
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { resolveChildWreckPieces } from '../../core/destruction/wreckDescriptorGeometry.js';

function make(skipHold = true, kind: ShipKindId = 'battleship') {
  let tick = 1000;
  const spawned = new Map<string, WreckPieceSpawn>();
  const live = new Set<string>();
  const drops: number[] = [];
  const sys = new CapitalWreckSubsystem({
    serverTick: () => tick,
    wreckKindOf: (id) => (id === 'cap' ? kind : null),
    positionOf: () => null,
    spawnPiece: (s) => { spawned.set(s.id, s); live.add(s.id); return true; },
    removePiece: (id) => { live.delete(id); sys.pieceGone(id); },
    isLive: (id) => live.has(id),
    pieceAngle: (id) => (live.has(id) ? spawned.get(id)!.angle : null),
    kickPiece: () => {},
    impulsePiece: () => {},
    impulseWreck: () => {},
    piecePose: (id) => {
      const s = spawned.get(id);
      return s !== undefined && live.has(id) ? { x: s.x, y: s.y, vx: s.vx, vy: s.vy, angle: s.angle, angvel: s.angvel } : null;
    },
    dropSalvage: (qty) => { drops.push(qty); return `pod-${drops.length}`; },
  });
  sys.forcedSeed = 11;
  sys.onDeath('cap', kind, { x: 1000, y: -500, vx: 0, vy: 0, angle: 0.7, angvel: 0 }, 10_000);
  if (skipHold) tick += 10_000; else tick += 1;
  const byMass = () => [...live].sort((a, b) => spawned.get(b)!.mass - spawned.get(a)!.mass);
  return { sys, spawned, live, drops, byMass, nextTick: (n = 1) => { tick += n; } };
}

/** A railgun slug crossing piece `s` through its centre along +x. */
function slug(sys: CapitalWreckSubsystem, s: WreckPieceSpawn, passHits?: string[]): boolean {
  return sys.onWreckHit(s.id, s.x, s.y, 1, 0, 7500, 'railgun', 'rail-ship', passHits);
}

describe('railgun slug cuts wreck at once', () => {
  afterEach(() => { setAuditSink(null); clearAuditRing(); });
  it('one slug cuts a big fresh piece along its line (no wear needed): the parent leaves, two children name it', () => {
    const a = make();
    const id = a.byMass()[0]!;
    const s = a.spawned.get(id)!;
    expect(a.sys.pieceIntegrity(id)!).toBeGreaterThan(7500 * 0.1); // one hit could never wear it out
    expect(slug(a.sys, s)).toBe(true);
    expect(a.live.has(id), 'the cut piece left').toBe(false);
    const child = a.sys.descriptors().find((d) => d.parentWreck !== undefined)!;
    expect(child).toBeDefined();
    expect(child.cutKind).toBe('channel');
    const kids = [...a.live].filter((k) => a.spawned.get(k)!.wreckId === child.wreckId);
    expect(kids.length).toBeGreaterThanOrEqual(2);
    expect(a.drops).toEqual([]);
  });

  it('a slug cut is a clean slice: two pieces, snapChance 1 on the wire, the client rebuild matches (#15)', () => {
    const a = make();
    const id = a.byMass()[0]!;
    slug(a.sys, a.spawned.get(id)!);
    // A second slug cuts a half again: the cut of the cut.
    const child = a.sys.descriptors().find((d) => d.parentWreck !== undefined)!;
    const half = [...a.live].filter((k) => a.spawned.get(k)!.wreckId === child.wreckId)
      .sort((x, y) => a.spawned.get(y)!.mass - a.spawned.get(x)!.mass)[0]!;
    a.nextTick();
    expect(slug(a.sys, a.spawned.get(half)!)).toBe(true);
    expect(a.live.has(half), 'the half was cut again').toBe(false);
    const byId = new Map(a.sys.descriptors().map((d) => [d.wreckId, d]));
    const kids = [...byId.values()].filter((d) => d.parentWreck !== undefined);
    expect(kids.length).toBe(2);
    for (const d of kids) {
      expect(d.snapChance).toBe(1);
      const rebuilt = resolveChildWreckPieces(d, (wid) => byId.get(wid));
      expect(rebuilt?.length, 'a clean slice: two pieces').toBe(2);
      // Every live piece the server spawned is one the client rebuilds.
      for (const k of [...a.live].filter((x) => a.spawned.get(x)!.wreckId === d.wreckId)) {
        const sp = a.spawned.get(k)!;
        expect(rebuilt!.some((g) => g.index === sp.pieceIndex && Math.abs(g.mass - sp.mass) < 1e-6)).toBe(true);
      }
    }
  });

  it('a deep re-cut chain rebuilds the same pieces from the descriptor cache as from fresh descriptors (#15)', () => {
    const a = make();
    for (let i = 0; i < 6; i++) { slug(a.sys, a.spawned.get(a.byMass()[0]!)!); a.nextTick(); }
    const live = new Map(a.sys.descriptors().map((d) => [d.wreckId, d]));
    const kids = [...live.values()].filter((d) => d.parentWreck !== undefined);
    expect(kids.length).toBeGreaterThanOrEqual(3);
    // Warm the cache parent first (as the client meets them), then compare
    // each child with a rebuild from deep copies (no cache entry).
    for (const d of kids) resolveChildWreckPieces(d, (w) => live.get(w));
    const copies = new Map([...live].map(([k, d]) => [k, structuredClone(d)]));
    for (const d of kids) {
      const cached = resolveChildWreckPieces(d, (w) => live.get(w));
      const fresh = resolveChildWreckPieces(copies.get(d.wreckId)!, (w) => copies.get(w));
      expect(JSON.stringify(cached)).toBe(JSON.stringify(fresh));
    }
  });

  it('each slug cut writes a wreck_cut audit line, at most one a second (the next counts the swallowed ones)', () => {
    const lines: AuditEvent[] = [];
    setAuditSink((e) => lines.push(e));
    const a = make();
    const [p0, p1] = a.byMass();
    slug(a.sys, a.spawned.get(p0!)!);
    slug(a.sys, a.spawned.get(p1!)!);
    const cuts = () => lines.filter((e) => e.event === 'wreck_cut') as Extract<AuditEvent, { event: 'wreck_cut' }>[];
    expect(cuts().length, 'two cuts in one tick: one line').toBe(1);
    expect(cuts()[0]).toMatchObject({ wreckKind: 'battleship', weaponId: 'railgun', pieces: 2, cuts: 1 });
    a.nextTick(60);
    slug(a.sys, a.spawned.get(a.byMass()[0]!)!);
    expect(cuts().length).toBe(2);
    expect(cuts()[1]!.cuts, 'the swallowed cut is counted').toBe(2);
  });

  it('cuts inside the crack hold too (bolts 2 and 3 of a broadside)', () => {
    const a = make(false);
    const id = a.byMass()[0]!;
    expect(slug(a.sys, a.spawned.get(id)!)).toBe(true);
    expect(a.live.has(id)).toBe(false);
    expect(a.sys.descriptors().some((d) => d.parentWreck !== undefined)).toBe(true);
    expect(wreckCrackTicks()).toBeGreaterThan(1);
  });

  it('hands the new pieces to the slug so it never re-hits its own halves', () => {
    const a = make();
    const id = a.byMass()[0]!;
    const passHits: string[] = [];
    slug(a.sys, a.spawned.get(id)!, passHits);
    const child = a.sys.descriptors().find((d) => d.parentWreck !== undefined)!;
    const kids = [...a.live].filter((k) => a.spawned.get(k)!.wreckId === child.wreckId).sort();
    expect([...passHits].sort()).toEqual(kids);
  });

  it('a piece too small to cut is left as it is: no pod, still live', () => {
    const a = make();
    // Grind the hull down by slug cuts until a piece under the floor exists.
    for (let i = 0; i < 40; i++) {
      const big = a.byMass()[0]!;
      slug(a.sys, a.spawned.get(big)!);
      a.nextTick();
    }
    const tiny = a.byMass().at(-1)!;
    const before = a.drops.length;
    slug(a.sys, a.spawned.get(tiny)!);
    expect(a.live.has(tiny)).toBe(true);
    expect(a.drops.length).toBe(before);
    expect(a.drops).toEqual([]);
  });

  it('a cut over the split budget is held one tick, never lost (bolt 3 of a broadside)', () => {
    const a = make();
    // Bolts 1 and 2 cut the two big pieces (this tick's budget) ...
    const [p0, p1] = a.byMass();
    slug(a.sys, a.spawned.get(p0!)!);
    slug(a.sys, a.spawned.get(p1!)!);
    expect(a.live.has(p0!) || a.live.has(p1!)).toBe(false);
    expect(WRECK_RESPLITS_PER_TICK).toBe(2);
    // ... bolt 3 crosses a half bolt 1 made: held, not lost.
    const half = a.byMass()[0]!;
    expect(slug(a.sys, a.spawned.get(half)!), 'bolt 3 hits').toBe(true);
    expect(a.live.has(half), 'over budget: not cut this tick').toBe(true);
    const before = a.sys.descriptors().length;
    a.nextTick();
    a.sys.tick();
    expect(a.live.has(half), 'cut on the next tick').toBe(false);
    expect(a.sys.descriptors().length).toBe(before + 1);
    expect(a.drops).toEqual([]);
  });

  it('with the battle FIFO full the slug still cuts; the oldest pieces go, never a pod', () => {
    const a = make(true, 'fighter');
    const cap = a.sys.liveSubcapCount();
    a.sys.subcapCapOverride = cap;
    for (const id of a.byMass()) { slug(a.sys, a.spawned.get(id)!); a.nextTick(); }
    expect(a.sys.descriptors().some((d) => d.parentWreck !== undefined), 'a full FIFO did not stop the cut').toBe(true);
    expect(a.sys.liveSubcapCount()).toBeLessThanOrEqual(cap);
    expect(a.drops).toEqual([]);
  });
});
