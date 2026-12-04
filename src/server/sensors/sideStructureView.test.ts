/**
 * Sensors B2.4: which structures each side is sent live (`SideStructureView`):
 * own and allied always, enemy only while SEEN or FADING; a reveal is flagged
 * for one beat; the snapshot slices are cut once per side per round.
 * Guide: docs/architecture/sensors.md "B2.4 per-side structure swarm".
 */
import { describe, expect, it } from 'vitest';
import { FADE_SECONDS, SENSOR_GONE, type SensorState } from '../../shared-types/sensors/spotting.js';
import { STRUCTURE_TARGET_NONE, encodeStructureMountAngles } from '../../shared-types/structureStateWire.js';
import { BEAM_LINK_TRACTOR, type BeamLinks } from '../../shared-types/beamLinksWire.js';
import { EYE, FAR, structureWorld, type StructureWorld } from './__fixtures__/structureWorld.js';
import { SideStructureViews, type SideViewHost, type ViewStructure } from './sideStructureView.js';

const near = (w: StructureWorld): void => w.moveMe(FAR - EYE / 2);
const far = (w: StructureWorld): void => w.moveMe(0);

function world(enabled = true): StructureWorld {
  const w = structureWorld(enabled);
  w.addStructure('b1', 1, FAR, 0, 0);
  w.addStructure('b2', 2, FAR + 200, 100, 0);
  w.addStructure('mine', 3, 0, 500, 0, 'me');
  return w;
}

/** Entity ids `side` (as player `pid`) is sent, of 101..103. */
function sent(w: StructureWorld, pid: string): number[] {
  const v = w.s.structureViewFor(pid)!;
  const out: number[] = [];
  for (const r of w.structures.values()) if (!v.hides(r.entityId, r.id)) out.push(r.entityId);
  return out.sort((a, b) => a - b);
}

describe('sensors B2.4: per-side structure view (server)', () => {
  it('own always; an enemy structure never seen is not sent, before and after the first beat', () => {
    const w = world();
    expect(sent(w, 'me')).toEqual([103]);
    w.beat();
    expect(sent(w, 'me')).toEqual([103]);
    // The enemy side gets its own two, not mine (it never saw it).
    expect(sent(w, 'enemy')).toEqual([101, 102]);
  });

  it('SEEN sent; FADING still sent; GONE left out; seen again sent and flagged revealed for one beat', () => {
    const w = world();
    near(w);
    w.beat();
    expect(sent(w, 'me')).toEqual([101, 102, 103]);
    const v = w.s.structureViewFor('me')!;
    expect(v.revealed(101)).toBe(true); // first sight: resend
    expect(v.revealed(103)).toBe(false); // own: never hidden
    w.beat();
    expect(w.s.structureViewFor('me')!.revealed(101)).toBe(false); // one beat only
    far(w);
    for (let k = 0; k < FADE_SECONDS - 1; k++) {
      w.beat();
      expect(sent(w, 'me')).toEqual([101, 102, 103]); // FADING
    }
    for (let k = 0; k < 3; k++) w.beat();
    expect(sent(w, 'me')).toEqual([103]); // GONE: hidden
    expect(w.s.structureViewFor('me')!.revealed(101)).toBe(false);
    near(w);
    w.beat();
    expect(sent(w, 'me')).toEqual([101, 102, 103]);
    expect(w.s.structureViewFor('me')!.revealed(101)).toBe(true);
  });

  it('decides once per side per beat, however many recipients ask', () => {
    const w = world();
    w.beat();
    const v = w.s.structureViewFor('me')!;
    for (let k = 0; k < 50; k++) w.s.structureViewFor('me');
    expect(v.stats.rebuilds).toBe(1);
    w.beat();
    for (let k = 0; k < 50; k++) expect(w.s.structureViewFor('me')).toBe(v);
    expect(v.stats.rebuilds).toBe(2);
    expect(v.stats.structures).toBe(3);
  });

  it('a structure placed since the beat is decided on the spot: own shown, enemy hidden', () => {
    const w = world();
    w.beat();
    const v = w.s.structureViewFor('me')!;
    const e = w.addStructure('late-e', 5, FAR, 300, 0);
    const o = w.addStructure('late-o', 6, 0, 900, 0, 'me');
    expect(v.hides(e.entityId, e.id)).toBe(true);
    expect(v.hides(o.entityId, o.id)).toBe(false);
    expect(v.stats.fallbacks).toBe(2);
  });

  it('a destroyed structure loses its verdict on the next beat', () => {
    const w = world();
    near(w);
    w.beat();
    w.structures.delete('b1');
    w.beat();
    const v = w.s.structureViewFor('me')!;
    // No verdict and no structure: unknown, left as before (not hidden).
    expect(v.hides(101, 'b1')).toBe(false);
    expect(v.stats.structures).toBe(2);
  });

  it('switch off: no view, every stream unchanged', () => {
    const w = world(false);
    w.beat();
    expect(w.s.structureViewFor('me')).toBeUndefined();
  });

  it('allied structures are always sent', () => {
    const structures: ViewStructure[] = [{ id: 'a', owner: 'friend' }, { id: 'e', owner: 'foe' }];
    const eid = new Map([['a', 1], ['e', 2]]);
    const host: SideViewHost = {
      beat: () => 1,
      stateOf: (): SensorState => SENSOR_GONE,
      structures: () => structures,
      entityIdOf: (id) => eid.get(id),
      idOfEntity: (n) => (n === 1 ? 'a' : n === 2 ? 'e' : undefined),
    };
    const views = new SideStructureViews(host, { areAllied: (x, y) => (x === 'me' && y === 'friend') || (x === 'friend' && y === 'me') });
    const v = views.forSide('me');
    expect(v.hides(1, 'a')).toBe(false);
    expect(v.hides(2, 'e')).toBe(true);
  });
});

describe('sensors B2.4: structureTargets and structureMountAngles per side', () => {
  it('drops a hidden structure\'s triple and run, masks a hidden target, keeps tractor links', () => {
    const w = world();
    w.beat(); // 101, 102 hidden for me; 103 mine
    const v = w.s.structureViewFor('me')!;
    const targets: BeamLinks = [
      101, 7, STRUCTURE_TARGET_NONE, // enemy turret I cannot see
      103, 102, STRUCTURE_TARGET_NONE, // my turret on a structure I cannot see (lock kept elsewhere)
      BEAM_LINK_TRACTOR, 'p1', 'm0', 55, 10, 20,
    ];
    expect(v.targets(targets, 1)).toEqual([103, STRUCTURE_TARGET_NONE, STRUCTURE_TARGET_NONE, BEAM_LINK_TRACTOR, 'p1', 'm0', 55, 10, 20]);
    const angles: number[] = [];
    let n = encodeStructureMountAngles(angles, 0, 101, [0.5, 0.25]);
    n = encodeStructureMountAngles(angles, n, 103, [1]);
    angles.length = n;
    expect(v.mountAngles(angles, 1)).toEqual([103, 1, 1000]);
    // The enemy side sees its own aim and not mine (never seen).
    const ve = w.s.structureViewFor('enemy')!;
    expect(ve.mountAngles(angles, 1)).toEqual([101, 2, 500, 250]);
  });

  it('cut once per side per round, into reused arrays; empty cut = absent', () => {
    const w = world();
    w.beat();
    const v = w.s.structureViewFor('me')!;
    const angles: number[] = [];
    angles.length = encodeStructureMountAngles(angles, 0, 103, [1]);
    const a1 = v.mountAngles(angles, 1);
    expect(v.mountAngles(angles, 1)).toBe(a1);
    expect(v.stats.cuts).toBe(1);
    const a2 = v.mountAngles(angles, 2);
    expect(a2).toBe(a1); // same array, refilled (#14)
    expect(v.stats.cuts).toBe(2);
    const hidden: number[] = [];
    hidden.length = encodeStructureMountAngles(hidden, 0, 101, [1]);
    expect(v.mountAngles(hidden, 3)).toBeUndefined();
    expect(v.targets([101, 1, 2], 3)).toBeUndefined();
    expect(v.targets(undefined, 4)).toBeUndefined();
  });
});

describe('sensors B2.5: the netgate hideLive hook (test rooms only)', () => {
  it('SEEN enemy structures are remembered but never sent live; own still sent; off by default', () => {
    const w = world();
    w.s.configure(true, true);
    near(w);
    w.beat();
    expect(sent(w, 'me')).toEqual([103]); // seen, yet withheld
    expect(w.s.rememberedCount('me')).toBe(2); // the memory (B2.3 list) still has both
    expect(w.s.structureViewFor('me')!.revealed(101)).toBe(false);
    const plain = world();
    plain.s.configure(true);
    near(plain);
    plain.beat();
    expect(sent(plain, 'me')).toEqual([101, 102, 103]);
  });

  it('switch off: the hook does nothing (no view at all)', () => {
    const w = world(false);
    w.s.configure(false, true);
    expect(w.s.structureViewFor('me')).toBeUndefined();
    expect(w.s.structureViews.test.hideLive).toBe(false);
  });
});
