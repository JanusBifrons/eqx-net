/**
 * Structure shapes SCAP: the Capital is its plate's anchor, and it places by
 * its ring fortress, not its old box.
 *  - A player's packed starter Capital unpacks in open space on a deck room:
 *    on a plate centre with no plates yet it is accepted and lays the plate
 *    (`isPlateAnchorKind` at the source: `PlateSet`, `deckStanding`,
 *    `deckLinkKind` all follow). The next plate's Connector links to it as
 *    to any anchor.
 *  - Its footprint is the bounding box of its parts and zones, its collider
 *    its parts;
 *    placement tests its parts plus its yard and gate mouths
 *    (`structurePlacementParts`), so a building on a neighbouring plate that
 *    only the box's corner reaches is legal, and nothing fits on its plate.
 *  - No generated deck base puts anything on its parts (real polygons).
 */
import { describe, expect, it } from 'vitest';
import { getStructureKind, isConnectorKind, isPlateAnchorKind, structureFootprintHalf, structureHalfExtents, STRUCTURE_KINDS_LIST } from '../../shared-types/structureKinds.js';
import { growBase } from '../bases/growBase.js';
import type { BaseProfile, BaseRole, BaseTier } from '../bases/baseProfile.js';
import { PlateSet } from '../hex/plateSet.js';
import { deckHexCentreInto, plateCentreWorldInto, plateHexes, plateNeighbours } from '../hex/plates.js';
import { rhombusCentroidInto } from '../hex/deckSnap.js';
import { canConnect, type GridNode } from './Grid.js';
import { DECK_LINK_NEIGHBOUR, deckLinkKind } from './deckLinks.js';
import { placementRejection } from './placementRules.js';
import { structureColliderPolygons, structurePlacementParts, structureShapeParts } from './structureHitParts.js';

type P = { readonly x: number; readonly y: number };

function node(id: string, kind: string, x: number, y: number): GridNode {
  const k = getStructureKind(kind);
  return {
    id, kind, x, y, rot: 0, radius: k.radius, halfW: k.footprint.w / 2, halfH: k.footprint.h / 2,
    isHub: k.isHub, isCapital: kind === 'capital', isConnector: isConnectorKind(kind), isShieldPylon: kind === 'shield_pylon',
    maxConnections: k.maxConnections, powerOutput: 0, powerConsumption: 0, isConstructed: true,
  };
}

/** Separating-axis test: does convex polygon `a` overlap convex polygon `b`
 *  (touching is not overlap)? */
function convexOverlap(a: readonly P[], b: readonly P[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const ax = -(q.y - p.y), ay = q.x - p.x;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const v of a) { const d = v.x * ax + v.y * ay; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
      for (const v of b) { const d = v.x * ax + v.y * ay; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
      if (a0 >= b1 - 1e-6 || b0 >= a1 - 1e-6) return false;
    }
  }
  return true;
}

/** A placement's turned footprint box as a world polygon. */
function boxPoly(kind: string, x: number, y: number, rotDeg: number): P[] {
  const { hw, hh } = structureHalfExtents(kind, 0);
  const t = (rotDeg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as const).map(([lx, ly]) => ({ x: x + lx * c - ly * s, y: y + lx * s + ly * c }));
}

/** A kind-frame part placed at (x, y) turned `rotDeg`. */
function placed(part: readonly P[], x: number, y: number, rotDeg: number): P[] {
  const t = (rotDeg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return part.map((v) => ({ x: x + v.x * c - v.y * s, y: y + v.x * s + v.y * c }));
}

describe('the Capital anchors its plate (structure shapes SCAP)', () => {
  const at = plateCentreWorldInto(0, 0, { x: 0, y: 0 });

  it('a player Capital with deck on and no plates is accepted on a plate centre and starts the plate', () => {
    const plates = new PlateSet();
    const deck = { plates, owner: 'player:p1' };
    expect(placementRejection('capital', at.x, at.y, [], null, 0, undefined, deck)).toBeNull();
    // Off a plate centre it lays nothing, so it stands on no deck.
    expect(placementRejection('capital', at.x + 300, at.y, [], null, 0, undefined, deck)).toBe('off-deck');
    plates.upsert('cap', 'player:p1', 'capital', at.x, at.y);
    expect(plates.plateCount('player:p1')).toBe(1);
    expect(plates.plateAtWorld('player:p1', at.x, at.y)).toBe(true);
    // The next plate: a Connector on the neighbouring plate centre stands
    // (it lays that plate) and links to the Capital as plate neighbours.
    const next = plateCentreWorldInto(1, 0, { x: 0, y: 0 });
    const cap = { x: at.x, y: at.y, radius: getStructureKind('capital').radius, halfW: structureHalfExtents('capital').hw, halfH: structureHalfExtents('capital').hh, kind: 'capital' };
    expect(placementRejection('connector', next.x, next.y, [cap], null, 0, undefined, deck)).toBeNull();
    const a = node('cap', 'capital', at.x, at.y), b = node('c1', 'connector', next.x, next.y);
    expect(deckLinkKind(a, b)).toBe(DECK_LINK_NEIGHBOUR);
    expect(canConnect(a, b, new Map(), new Map([['cap', a], ['c1', b]]), undefined, undefined, undefined, true).ok).toBe(true);
    expect(isPlateAnchorKind('capital')).toBe(true);
    expect(isConnectorKind('capital')).toBe(false);
  });

  it('its footprint is the bounding box of its parts and zones, its collider its parts, not the old 560 box', () => {
    const half = structureFootprintHalf('capital');
    let hw = 0, hh = 0;
    // The slot covers the yard and the gate aprons too (`zones`).
    for (const p of structurePlacementParts('capital')!) for (const v of p) { hw = Math.max(hw, Math.abs(v.x)); hh = Math.max(hh, Math.abs(v.y)); }
    expect(half.hw).toBeCloseTo(hw, 6);
    expect(half.hh).toBeCloseTo(hh, 6);
    expect(half.hw).toBeGreaterThan(1800);
    expect(half.hh).toBeGreaterThan(1650);
    expect(structureColliderPolygons('capital')!.length).toBe(structureShapeParts('capital').length);
    // Placement adds the yard and the three gate mouths to the solid parts.
    expect(structurePlacementParts('capital')!.length).toBeGreaterThanOrEqual(structureShapeParts('capital').length + 4);
    expect(structurePlacementParts('solar')).toBeNull();
  });

  it('places by its parts: a building the old box corner reaches on a neighbouring plate is legal', () => {
    const cap = { x: at.x, y: at.y, radius: getStructureKind('capital').radius, halfW: structureHalfExtents('capital').hw, halfH: structureHalfExtents('capital').hh, kind: 'capital' };
    const pt = { x: 0, y: 0 }, cen = { x: 0, y: 0 };
    const bat = structureHalfExtents('battery');
    let inBox = 0;
    for (const n of plateNeighbours(0, 0)) {
      for (const h of plateHexes(n.i, n.j)) {
        deckHexCentreInto(h.q, h.r, pt);
        for (let rh = 0; rh < 3; rh++) {
          rhombusCentroidInto(pt.x, pt.y, rh, cen);
          // Only spots the old box reached (box against box overlaps).
          if (Math.abs(cen.x - at.x) >= cap.halfW + bat.hw || Math.abs(cen.y - at.y) >= cap.halfH + bat.hh) continue;
          inBox++;
          expect(placementRejection('battery', cen.x, cen.y, [cap]), `battery at ${h.q},${h.r} rhombus ${rh}`).toBeNull();
          // And the other way round: the Capital placed beside the battery.
          const b = { x: cen.x, y: cen.y, radius: getStructureKind('battery').radius, halfW: bat.hw, halfH: bat.hh, kind: 'battery' };
          expect(placementRejection('capital', at.x, at.y, [b]), `capital beside ${h.q},${h.r} rhombus ${rh}`).toBeNull();
        }
      }
    }
    expect(inBox, 'neighbour spots the old box reached').toBeGreaterThan(0);
  });

  it('nothing fits on its plate: every hex kind on each of its seven hexes, every small kind in each rhombus', () => {
    const cap = { x: at.x, y: at.y, radius: getStructureKind('capital').radius, halfW: structureHalfExtents('capital').hw, halfH: structureHalfExtents('capital').hh, kind: 'capital' };
    const pt = { x: 0, y: 0 }, cen = { x: 0, y: 0 };
    for (const k of STRUCTURE_KINDS_LIST) {
      if (k.deckSlot !== 'hex' && k.deckSlot !== 'small') continue;
      for (const h of plateHexes(0, 0)) {
        deckHexCentreInto(h.q, h.r, pt);
        if (k.deckSlot === 'hex') {
          expect(placementRejection(k.id, pt.x, pt.y, [cap]), `${k.id} on ${h.q},${h.r}`).not.toBeNull();
          continue;
        }
        for (let rh = 0; rh < 3; rh++) {
          rhombusCentroidInto(pt.x, pt.y, rh, cen);
          expect(placementRejection(k.id, cen.x, cen.y, [cap]), `${k.id} on ${h.q},${h.r} rhombus ${rh}`).not.toBeNull();
        }
      }
    }
  });
});

function profile(tier: BaseTier, role: BaseRole): BaseProfile {
  const wealth = { outpost: 5_000, settlement: 16_000, stronghold: 50_000, citadel: 120_000 }[tier];
  return { tier, role, ownerFaction: 'traders', wealth, levelCap: tier === 'citadel' ? 5 : 2, fenced: true };
}

const CASES: ReadonlyArray<readonly [BaseTier, BaseRole, number]> = [
  ['outpost', 'mining', 1], ['settlement', 'refinery', 7], ['stronghold', 'military', 42], ['citadel', 'workshop', 1234],
];

describe('generated deck bases leave the Capital\'s parts clear (structure shapes SCAP)', () => {
  for (const dense of [false, true]) for (const [tier, role, seed] of CASES) {
    it(`${dense ? 'dense ' : ''}${tier} ${role} #${seed}: the Capital anchors the origin plate, nothing overlaps a part`, () => {
      const b = growBase(profile(tier, role), seed, ['asteroid', 'nebula', 'minerals'], dense ? { deck: true, dense: true } : { deck: true });
      const capital = b.placements[0]!;
      expect(capital.kind).toBe('capital');
      const parts = structureShapeParts('capital').map((p) => placed(p, capital.x, capital.y, capital.rot ?? 0));
      for (const p of b.placements.slice(1)) {
        expect(p.kind, 'one Capital').not.toBe('capital');
        // No separate anchor under the Capital.
        if (isPlateAnchorKind(p.kind)) expect(Math.hypot(p.x - capital.x, p.y - capital.y), `${p.kind} on the Capital's plate centre`).toBeGreaterThan(1);
        const box = boxPoly(p.kind, p.x, p.y, p.rot ?? 0);
        for (const part of parts) expect(convexOverlap(box, part), `${p.kind} at ${Math.round(p.x)},${Math.round(p.y)} on a Capital part`).toBe(false);
      }
    });
  }
});
