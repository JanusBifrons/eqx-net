/** Test-only: re-check a grown deck base against the player's own rules
 *  (shared by growDeck.test.ts and growBase.test.ts; deck only 10 moved the
 *  growBase checks off the row rules onto this), and the fence ring's inside
 *  (growDeckFence.test.ts, military.test.ts). */
import { expect } from 'vitest';
import { getStructureKind, isConnectorKind, structureHalfExtents } from '../../shared-types/structureKinds.js';
import { canConnect, type GridNode } from '../structures/Grid.js';
import { Connection } from '../structures/Connection.js';
import { placementRejection, type PlacementFootprint } from '../structures/placementRules.js';
import { snapPlacementToDeck } from '../structures/deckPlacement.js';
import { isShieldEmitterKind } from '../structures/gateGeometry.js';
import { PlateSet } from '../hex/plateSet.js';
import { HEX_DIRS, pixelToAxialInto, type AxialHex } from '../hex/hex.js';
import { DECK_HEX_SIZE, deckHexCentreInto } from '../hex/plates.js';
import { isDeckSeam } from '../hex/deckCorners.js';
import type { DeckSnap } from '../hex/deckSnap.js';
import type { GrownBase } from './growBase.js';

function node(id: string, kind: string, x: number, y: number, rot = 0): GridNode {
  const k = getStructureKind(kind);
  const { hw, hh } = structureHalfExtents(kind, rot);
  return {
    id, kind, x, y, rot: (rot * Math.PI) / 180, radius: k.radius, halfW: hw, halfH: hh, isHub: k.isHub,
    isCapital: kind === 'capital', isConnector: isConnectorKind(kind), isShieldPylon: isShieldEmitterKind(kind),
    maxConnections: k.maxConnections, connectionRange: k.connectionRange,
    powerOutput: k.powerOutput, powerConsumption: k.powerConsumption, isConstructed: true,
  };
}

/** Re-check a deck base independently: the first placement lays the origin
 *  plate; every later one passes the player's deck rule against the plates
 *  laid so far, sits exactly where the player's snap puts it, and every edge
 *  passes the deck `canConnect`. Returns the plates and how many structures
 *  the Capital reaches. */
export function verifyDeck(b: GrownBase): { plates: PlateSet<number>; reached: number } {
  const plates = new PlateSet<number>();
  const deck = { plates, owner: 'o' };
  const placed: PlacementFootprint[] = [];
  const nodes = new Map<string, GridNode>();
  const snap: DeckSnap = { x: 0, y: 0, q: 0, r: 0, rhombus: -1, rot: -1, slot: 'hex' };
  b.placements.forEach((p, i) => {
    const rot = p.rot ?? 0;
    expect(placementRejection(p.kind, p.x, p.y, placed, null, rot, undefined, i === 0 ? null : deck), `placement ${i} ${p.kind}`).toBeNull();
    snapPlacementToDeck(p.kind, p.x, p.y, snap, rot);
    expect([snap.x, snap.y, snap.rot], `${i} ${p.kind} on its deck slot`).toEqual([p.x, p.y, rot]);
    const nd = node('s' + i, p.kind, p.x, p.y, rot);
    placed.push({ x: p.x, y: p.y, radius: nd.radius, halfW: nd.halfW!, halfH: nd.halfH!, kind: p.kind, rot });
    nodes.set(nd.id, nd);
    plates.upsert(i, 'o', p.kind, p.x, p.y);
  });
  const adj = new Map<string, Connection[]>();
  let cid = 0;
  for (const [a, c] of b.edges) {
    const na = nodes.get('s' + a)!, nc = nodes.get('s' + c)!;
    expect(canConnect(na, nc, adj, nodes, undefined, undefined, undefined, true), `edge ${a}-${c}`).toEqual({ ok: true });
    const con = new Connection(cid++, na.id, nc.id, 1, -1, -1);
    (adj.get(na.id) ?? adj.set(na.id, []).get(na.id)!).push(con);
    (adj.get(nc.id) ?? adj.set(nc.id, []).get(nc.id)!).push(con);
  }
  const capId = 's' + b.placements.findIndex((p) => p.kind === 'capital');
  const seen = new Set([capId]);
  const q = [capId];
  while (q.length) {
    const id = q.pop()!;
    for (const c of adj.get(id) ?? []) {
      const o = c.getOtherNode(id)!;
      if (!seen.has(o)) { seen.add(o); q.push(o); }
    }
  }
  return { plates, reached: seen.size };
}

export const hk = (q: number, r: number): string => `${q},${r}`;
/** A seam's key: its midpoint, rounded. */
export const sk = (x: number, y: number): string => `${Math.round(x)},${Math.round(y)}`;

/** The hex holding a world point. */
export function hexOf(x: number, y: number): AxialHex {
  return pixelToAxialInto(x, y, DECK_HEX_SIZE, { q: 0, r: 0 });
}

/** Seams the fence covers (walls between two posts, gates on theirs). */
export function fencedSeams(b: GrownBase): Set<string> {
  const out = new Set<string>();
  for (const [i, j] of b.edges) {
    const p = b.placements[i]!, q = b.placements[j]!;
    if (p.kind === 'shield_pylon' && q.kind === 'shield_pylon') {
      expect(isDeckSeam(p.x, p.y, q.x, q.y), `wall ${i}-${j} on a seam`).toBe(true);
      out.add(sk((p.x + q.x) / 2, (p.y + q.y) / 2));
    }
  }
  for (const g of b.placements) if (g.kind === 'shield_gate') out.add(sk(g.x, g.y));
  return out;
}

/** Hexes reachable from the Capital's hex without crossing the fence, out to
 *  `reach` steps (a closed ring keeps it bounded). */
export function insideHexes(b: GrownBase, fenced: Set<string>, reach: number): { inside: Set<string>; escaped: boolean } {
  const cap = b.placements.find((p) => p.kind === 'capital')!;
  const start = hexOf(cap.x, cap.y);
  const inside = new Set([hk(start.q, start.r)]);
  const q: AxialHex[] = [start];
  const c = { x: 0, y: 0 }, n = { x: 0, y: 0 };
  let escaped = false;
  while (q.length) {
    const h = q.pop()!;
    deckHexCentreInto(h.q, h.r, c);
    for (const d of HEX_DIRS) {
      const o = { q: h.q + d.q, r: h.r + d.r };
      if (inside.has(hk(o.q, o.r))) continue;
      deckHexCentreInto(o.q, o.r, n);
      if (fenced.has(sk((c.x + n.x) / 2, (c.y + n.y) / 2))) continue;
      if (Math.abs(o.q) + Math.abs(o.r) > reach) { escaped = true; continue; }
      inside.add(hk(o.q, o.r));
      q.push(o);
    }
  }
  return { inside, escaped };
}
