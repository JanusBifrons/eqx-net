/**
 * Coastal defences — the 80 cm siege shell bursts where it stops (plan
 * coastal-defences): the ship it strikes takes the full hit, everything else
 * in the blast takes inverse-square splash. A shell that hits nothing just
 * ends at the end of its flight: no burst, no splash (owner, 2026-11-10:
 * "hit anything in-between if it's there, but only explode on target").
 * A plain shell never splashes.
 */
import { describe, expect, it } from 'vitest';
import { ProjectilePipeline } from './ProjectilePipeline.js';
import { SLOT_X_OFF, SLOT_Y_OFF, slotBase } from '../../shared-types/sabLayout.js';
import { getWeapon } from '../../core/combat/WeaponCatalogue.js';
import { shellBlastDamage } from '../../shared-types/shellBlast.js';
import { shipBubbleRadius } from '../../core/combat/shipHitShape.js';

interface Ent { id: string; slot: number; x: number; y: number; kind: number }

function makePipeline(ents: Ent[]) {
  const sab = new Float32Array(8192);
  for (const e of ents) {
    const b = slotBase(e.slot);
    sab[b + SLOT_X_OFF] = e.x;
    sab[b + SLOT_Y_OFF] = e.y;
  }
  let tick = 0;
  const hits: Array<{ target: string; damage: number }> = [];
  const blasts: Array<{ x: number; y: number; r: number }> = [];
  const pipe = new ProjectilePipeline({
    sabF32: sab,
    serverTick: () => tick,
    playerToSlot: [],
    getActiveShip: () => undefined,
    shipPoseCache: new Map(),
    playerSweep: () => null,
    swarmRegistry: { all: () => ents.map((e) => ({ id: e.id, slot: e.slot, radius: 12, kind: e.kind, shipKind: 'fighter' })) },
    lingeringSlots: new Map(),
    applyDamage: (target, _s, damage) => { hits.push({ target, damage }); },
    onBlast: (x, y, r) => { blasts.push({ x, y, r }); },
  });
  const fly = (n: number) => { for (let i = 0; i < n; i++) { pipe.advance(); tick++; } };
  return { pipe, hits, blasts, fly };
}

const SIEGE = getWeapon('naval_siege');
const splash = SIEGE.mode === 'projectile' ? SIEGE.splash! : { radius: 0, falloffMin: 0 };

describe('siege shell blast (coastal defences)', () => {
  it('the struck ship takes the full hit; a neighbour inside the blast takes splash; one outside takes none', () => {
    const { pipe, hits, blasts, fly } = makePipeline([
      { id: 'gun', slot: 0, x: 0, y: 0, kind: 2 },
      { id: 'target', slot: 1, x: 300, y: 0, kind: 1 },
      { id: 'near', slot: 2, x: 300, y: 80, kind: 1 },
      { id: 'far', slot: 3, x: 300, y: splash.radius + 200, kind: 1 },
    ]);
    pipe.spawn('gun', 20, 0, 1900, 0, 4200, 12, 160, 'naval_siege');
    fly(20);
    const direct = hits.find((h) => h.target === 'target');
    expect(direct?.damage).toBe(4200);
    const near = hits.find((h) => h.target === 'near');
    expect(near).toBeDefined();
    expect(near!.damage).toBeGreaterThan(0);
    expect(near!.damage).toBeLessThan(4200);
    expect(hits.some((h) => h.target === 'far')).toBe(false);
    expect(hits.some((h) => h.target === 'gun')).toBe(false); // never the firer
    expect(blasts).toHaveLength(1);
  });

  it('a shell that hits nothing ends silently at the end of its flight: no burst, no splash', () => {
    // Owner's rule (2026-11-10): heavy shells hit anything in-between, but only
    // explode on target. A miss just ends; no fireball, no splash where it falls.
    const { pipe, hits, blasts, fly } = makePipeline([
      { id: 'gun', slot: 0, x: 0, y: 0, kind: 2 },
      // Flight ends at 1900 × 10 / 60 ≈ 317 u; this ship sits just off the line,
      // 60 u from the end of the flight, well inside the blast radius.
      { id: 'by', slot: 1, x: 337, y: 60, kind: 1 },
    ]);
    pipe.spawn('gun', 20, 0, 1900, 0, 4200, 12, 10, 'naval_siege');
    fly(12);
    expect(pipe.size()).toBe(0);
    expect(blasts).toHaveLength(0);
    expect(hits).toEqual([]);
  });

  it('a shell detonates on the first thing it meets mid-path, and splashes there', () => {
    const { pipe, hits, blasts, fly } = makePipeline([
      { id: 'gun', slot: 0, x: 0, y: 0, kind: 2 },
      // In the line of fire, far short of full range (1900 × 160 / 60 ≈ 5067 u).
      { id: 'inway', slot: 1, x: 600, y: 0, kind: 1 },
      // Further along the same line: never reached.
      { id: 'beyond', slot: 2, x: 2000, y: 0, kind: 1 },
      // Beside the ship in the way, inside the blast.
      { id: 'beside', slot: 3, x: 600, y: 100, kind: 1 },
    ]);
    pipe.spawn('gun', 20, 0, 1900, 0, 4200, 12, 160, 'naval_siege');
    fly(60);
    expect(pipe.size()).toBe(0);
    expect(hits.find((h) => h.target === 'inway')?.damage).toBe(4200);
    expect(hits.some((h) => h.target === 'beyond')).toBe(false);
    expect(hits.find((h) => h.target === 'beside')?.damage).toBeGreaterThan(0);
    expect(blasts).toHaveLength(1);
    // The ship in the way is hit on its fighter shield bubble (its kind's
    // radius + pad, `shipHitShape.ts`), as a player fighter would be, not on
    // the record's 12 u circle (owner's rule 2026-11-13).
    expect(blasts[0]!.x).toBeGreaterThan(600 - shipBubbleRadius('fighter') - 12 - 20);
    expect(blasts[0]!.x).toBeLessThan(600);
    expect(blasts[0]!.r).toBe(splash.radius);
  });

  it('a plain shell neither splashes nor bursts', () => {
    const { pipe, hits, blasts, fly } = makePipeline([
      { id: 'gun', slot: 0, x: 0, y: 0, kind: 2 },
      { id: 'target', slot: 1, x: 300, y: 0, kind: 1 },
      { id: 'near', slot: 2, x: 300, y: 40, kind: 1 },
    ]);
    pipe.spawn('gun', 20, 0, 2300, 0, 1400, 6, 110, 'naval_xl');
    fly(20);
    expect(hits).toEqual([{ target: 'target', damage: 1400 }]);
    expect(blasts).toHaveLength(0);
  });

  it('a structure the blast kills and the room replaces on the spot (a plate blueprint) is not hit again: the blast ends', () => {
    // Trailer B6 (2026-12-04): a plate anchor killed by a siege blast is put
    // back as a blueprint on the same spot (`leavePlateBlueprint`), INSIDE the
    // blast. The blast walked the live registry Map, which visits entries
    // added mid-walk: it hit the new blueprint, killed it, the room put back
    // another, forever (the room hung).
    const sab = new Float32Array(8192);
    const reg = new Map<string, { id: string; slot: number; radius: number; kind: number }>();
    const put = (id: string, slot: number, x: number, y: number, kind: number): void => {
      const b = slotBase(slot);
      sab[b + SLOT_X_OFF] = x; sab[b + SLOT_Y_OFF] = y;
      reg.set(id, { id, slot, radius: 12, kind });
    };
    put('gun', 0, 0, 0, 2);
    put('target', 1, 300, 0, 1);
    put('anchor-0', 2, 300, 60, 2);
    let n = 0, tick = 0;
    const hits: string[] = [];
    const pipe = new ProjectilePipeline({
      sabF32: sab, serverTick: () => tick, playerToSlot: [], getActiveShip: () => undefined, shipPoseCache: new Map(),
      playerSweep: () => null, swarmRegistry: { all: () => reg.values() }, lingeringSlots: new Map(),
      applyDamage: (target) => {
        hits.push(target);
        if (target.startsWith('anchor-') && n < 50) { reg.delete(target); n++; put(`anchor-${n}`, 2 + n, 300, 60, 2); }
      },
    });
    pipe.spawn('gun', 20, 0, 1900, 0, 4200, 12, 160, 'naval_siege');
    for (let i = 0; i < 20; i++) { pipe.advance(); tick++; }
    expect(hits.filter((h) => h.startsWith('anchor-')), 'the blast hits the anchor once, never its replacement').toEqual(['anchor-0']);
  });

  it('blast damage is full inside the falloff, inverse-square beyond it, nothing outside', () => {
    expect(shellBlastDamage(1000, 10, 160, 30)).toBe(1000);
    expect(shellBlastDamage(1000, 60, 160, 30)).toBeCloseTo(250);
    expect(shellBlastDamage(1000, 161, 160, 30)).toBe(0);
  });
});
