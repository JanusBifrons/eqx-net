/**
 * Filmed bug (trailer rail-follow take 7): when a capital died, every one of
 * its turrets became an empty socket in the one frame its wreck pieces
 * replaced the hull. The hull bake has the sockets; the guns are the live
 * mount cluster drawn over it, and a ship's wreck piece wore the bake alone.
 * A ship's piece now carries the guns that sit on it, as a structure's does.
 */
import { describe, expect, it } from 'vitest';
import { Texture, TextureSource } from 'pixi.js';
import type { ShipArt } from '../art/ArtService.js';
import { WreckArtState, WreckPieceSprite } from './wreckArt.js';
import { shipWreckGunArt } from './structureWreckRigArt.js';
import { rebuildWreckPieces } from '../../../core/destruction/wreckDescriptorGeometry.js';
import { FRACTURE_ALGO_VERSION } from '../../../core/destruction/fractureHull.js';
import { shipTurrets } from '../art/turretLayout.js';
import { wreckAimFromU16, wreckAimToU16, type WreckDescriptor } from '../../../shared-types/messages/wreckDescriptor.js';
import { pointInRing } from './wreckGlowStrip.js';

function bakedArt(): ShipArt {
  const frames: Texture[] = [];
  for (let s = 0; s < 16; s++) frames.push(new Texture({ source: new TextureSource({ width: 64, height: 64 }) }));
  return { frames, w: 64, h: 64, tiles: 1, tileH: 64, density: 1, nozzles: [], navLights: [] };
}
function wreck(kind: string, seed: number): WreckDescriptor {
  return {
    wreckId: 1, parentKind: kind, seed, killX: 40, killY: -30, killBlowDamage: 0.6, recentDamageRate: 0.3, snapChance: 0,
    algoVersion: FRACTURE_ALGO_VERSION,
  } as WreckDescriptor;
}

describe('ship wreck pieces carry the dead hull\'s guns', () => {
  for (const kind of ['battleship-rail', 'heavy-cruiser', 'light-cruiser']) {
    it(`${kind}: every gun rides whole on the one piece its pivot sits on, at its rest angle, unmasked`, () => {
      const places = shipTurrets(kind);
      expect(places.length).toBeGreaterThan(0);
      for (const seed of [5, 23]) {
        const d = wreck(kind, seed);
        const pieces = rebuildWreckPieces(d)!;
        expect(pieces.length).toBeGreaterThan(1);
        const info = new WreckArtState().infoFor(d, pieces, 0, { x: 0, y: 0, angle: 0 }, 0, 1000);
        const art = bakedArt();
        const at = (c: { x: number; y: number }, p: { px: number; py: number }): boolean => Math.abs(c.x - p.px) < 1e-6 && Math.abs(c.y - p.py) < 1e-6;
        const drawn = pieces.map((g) => {
          const rig = new WreckPieceSprite(g, kind, art, info, g.index).getChildByLabel('wreck-rig');
          expect(rig?.mask ?? null, 'no stencil mask (pieces keep batching)').toBeNull();
          return rig?.children ?? [];
        });
        let owned = 0;
        for (const p of places) {
          // The piece holding the pivot (hull Pixi frame → piece's: (px - cx, py + cy)).
          const holder = pieces.find((g) => pointInRing(g.outline.map((v) => ({ x: v.x, y: -v.y })), p.px - g.cx, p.py + g.cy));
          const carriers = drawn.filter((ch) => ch.some((c) => at(c, p))).length;
          if (holder === undefined) { expect(carriers).toBe(0); continue; } // on a cut line: gone with the hull
          owned++;
          expect(carriers, `${kind} seed ${seed}: mount ${p.mount.id} drawn on ${carriers} pieces`).toBe(1);
          const pv = drawn[pieces.indexOf(holder)]!.find((c) => at(c, p));
          expect(pv, `${kind} seed ${seed}: mount ${p.mount.id} missing on its piece`).toBeDefined();
          expect(pv!.label).toBe('wreck-gun');
          expect(pv!.rotation).toBeCloseTo(-p.mount.baseAngle);
        }
        expect(owned).toBeGreaterThan(places.length / 2);
      }
    });
  }

  it('the guns keep their last aim: the root descriptor\'s `aim` turns each gun off its rest angle', () => {
    // Owner pick: "the barrels freeze where they were pointing when the ship died".
    const kind = 'heavy-cruiser';
    const places = shipTurrets(kind);
    const offsets = places.map((_, i) => ((i % 5) - 2) * 0.4); // radians off baseAngle, as `mountAngles`
    const aim = offsets.map(wreckAimToU16);
    const d = wreck(kind, 5);
    const pieces = rebuildWreckPieces(d)!;
    const info = new WreckArtState().infoFor(d, pieces, 0, { x: 0, y: 0, angle: 0 }, 0, 1000);
    const art = bakedArt();
    let checked = 0;
    for (const g of pieces) {
      const rig = new WreckPieceSprite(g, kind, art, info, g.index, null, null, null, null, aim).getChildByLabel('wreck-rig');
      for (const c of rig?.children ?? []) {
        const i = places.findIndex((p) => Math.abs(c.x - p.px) < 1e-6 && Math.abs(c.y - p.py) < 1e-6);
        if (i < 0) continue;
        checked++;
        expect(c.rotation, `mount ${places[i]!.mount.id}`).toBeCloseTo(-(places[i]!.mount.baseAngle + offsets[i]!), 3);
      }
    }
    expect(checked).toBeGreaterThan(places.length / 2);
  });

  it('a wire aim survives the u16 round trip within a hundredth of a degree', () => {
    for (const r of [0, 0.5, -0.5, 3, -3, Math.PI]) {
      const back = wreckAimFromU16(wreckAimToU16(r));
      expect(Math.abs(Math.atan2(Math.sin(back - r), Math.cos(back - r)))).toBeLessThan(2e-4);
    }
  });

  it('a gunless kind or the plain piece (no art yet) adds nothing', () => {
    expect(shipWreckGunArt('not-a-kind', { cx: 0, cy: 0, outline: [] })).toBeNull();
    const d = wreck('heavy-cruiser', 5);
    const pieces = rebuildWreckPieces(d)!;
    const info = new WreckArtState().infoFor(d, pieces, 0, { x: 0, y: 0, angle: 0 }, 0, 1000);
    expect(new WreckPieceSprite(pieces[0]!, 'heavy-cruiser', null, info, 0).getChildByLabel('wreck-rig')).toBeNull();
  });
});
