/**
 * Point-defence mounts (plan ordnance 1b): every capital class carries `pdc`
 * tubs (2 on a destroyer, 4 on the cruisers, 6 on the big ships), each on the
 * deck and clear of every other gun, its training circle and the
 * superstructure, never under a main turret's barrels at rest; the missile frigate's point-defence mount is a PDC.
 */
import { describe, expect, it } from 'vitest';
import {
  CAPITAL_STYLES, hullHalfWidth, warshipDesign,
} from '../../src/shared-types/shipKinds/capitals/warshipDesign.js';
import { CAPITAL_CLASS_IDS, capitalTargets, CAPITAL_MAPPINGS } from '../../src/shared-types/shipScale/capitalReference.js';
import { CAPITAL_TURRETS, DESTROYER_S_SCALE } from '../../src/shared-types/shipScale/capitalTurrets.js';
import { getShipKind } from '../../src/shared-types/shipKinds.js';
import { isOrdnanceOnlyWeapon } from '../../src/core/combat/pointDefence.js';

type Pt = [number, number];
interface Mount { id: string; localX: number; localY: number; weaponId: string; size: string }
interface Part { points: Pt[]; role: string }

/** Smallest centre-to-centre distance at which a circle of radius r clears an
 *  axis-aligned box (x0..x1, y0..y1). */
function circleClearsBox(cx: number, cy: number, r: number, pts: Pt[]): boolean {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const nx = Math.max(Math.min(...xs), Math.min(cx, Math.max(...xs)));
  const ny = Math.max(Math.min(...ys), Math.min(cy, Math.max(...ys)));
  return Math.hypot(cx - nx, cy - ny) >= r;
}

const EXPECTED: Record<string, number> = {
  destroyer: 2, 'light-cruiser': 4, 'heavy-cruiser': 4, battlecruiser: 6, battleship: 8,
};

describe('point-defence tubs on every capital class', () => {
  for (const style of ['A', 'B', 'C'] as const) {
    for (const map of ['A', 'B', 'C'] as const) {
      for (const id of CAPITAL_CLASS_IDS) {
        it(`${id} style ${style} mapping ${map}: ${EXPECTED[id]} PDCs, on deck, clear of every gun`, () => {
          const d = warshipDesign(id, style, map);
          const s = CAPITAL_STYLES[style];
          const t = capitalTargets(id, CAPITAL_MAPPINGS[map]);
          const L = t.length, B = t.beam * s.beamMul;
          const mounts = d.record['mounts'] as Mount[];
          const parts = (d.record['shape'] as { parts: Part[] }).parts;
          const pdcs = mounts.filter((m) => m.weaponId === 'pdc');
          expect(pdcs.length).toBe(EXPECTED[id]);
          expect(pdcs.every((m) => m.id.startsWith('pdc-') && isOrdnanceOnlyWeapon(m.weaponId))).toBe(true);
          expect(mounts.length).toBeLessThanOrEqual(31);
          const rp = B * CAPITAL_TURRETS.AA.barbette * 0.8;
          const scale = id === 'destroyer' ? DESTROYER_S_SCALE : 1;
          const geo = CAPITAL_TURRETS[d.mainMountSize];
          const mainSweep = Math.hypot(geo.houseW / 2, geo.houseL / 2) * B * scale;
          for (const p of pdcs) {
            // Part space: y = -localY (Pixi-up); t along the hull from the bow.
            const cx = p.localX, cy = -p.localY;
            const tt = (cy + L / 2) / L;
            expect(Math.abs(cx) + rp, `${p.id} on the deck`).toBeLessThanOrEqual(hullHalfWidth(s, tt) * B * 0.86);
            for (const m of mounts) {
              if (m === p) continue;
              const dist = Math.hypot(m.localX - p.localX, m.localY - p.localY);
              const other = m.id.startsWith('main') ? mainSweep * 1.12
                : m.id.startsWith('sec') ? B * CAPITAL_TURRETS.S.barbette
                  : B * CAPITAL_TURRETS.AA.barbette;
              expect(dist, `${p.id} clear of ${m.id}`).toBeGreaterThanOrEqual(rp + other);
            }
            // Not under a main turret's barrels at rest (owner 2026-12-01: the
            // forward pair sat under turret A's guns). Turrets sit on the
            // centreline and rest pointing to the nearer end of the hull; the
            // barrels run from the gunhouse face out to the muzzle.
            for (const m of mounts) {
              if (!m.id.startsWith('main')) continue;
              const toEnd = Math.sign(m.localY) || 1;
              const along = (p.localY - m.localY) * toEnd;
              const reach = (geo.houseL / 2 + geo.len) * B * scale;
              const under = along > 0 && along < reach + rp && Math.abs(p.localX - m.localX) < (geo.houseW / 2) * B * scale + rp;
              expect(under, `${p.id} under ${m.id}'s barrels`).toBe(false);
            }
            for (const part of parts) {
              if (part.role !== 'superstructure' && part.role !== 'stack') continue;
              expect(circleClearsBox(cx, cy, rp, part.points), `${p.id} clear of the ${part.role}`).toBe(true);
            }
          }
        });
      }
    }
  }

  it('groups the PDCs as their own weapon group', () => {
    const k = getShipKind('battleship');
    const g = (k as unknown as { groups?: Array<{ id: string; mountIds: string[] }> }).groups;
    expect(k.mounts.filter((m) => m.weaponId === 'pdc').length).toBe(8);
    if (g !== undefined) {
      const pd = g.find((x) => x.id === 'pd');
      expect(pd?.mountIds.every((m) => m.startsWith('pdc-'))).toBe(true);
    }
  });
});

describe('the missile frigate', () => {
  it('its point-defence mount fires the PDC', () => {
    const k = getShipKind('missile-frigate');
    const pd = k.mounts.filter((m) => isOrdnanceOnlyWeapon(m.weaponId));
    expect(pd.length).toBeGreaterThanOrEqual(1);
    expect(pd.every((m) => m.weaponId === 'pdc')).toBe(true);
  });
});
