/** The base generator's placement checker (`growBase.ts`, step 2: "Lay
 *  out"): every placement passes the real `placementRejection` and every
 *  edge the real `canConnect`, AS the base is built. */
import { getStructureKind, isConnectorKind, structureHalfExtents, type StructureKindId } from '../../shared-types/structureKinds.js';
import { canConnect, type GridNode } from '../structures/Grid.js';
import { Connection } from '../structures/Connection.js';
import {
  CABLE_CURVE_FLOATS, cablePolylineHitsAabb, flattenLinkCable, makeCableBox, makeCableSocketPick,
} from '../structures/cableCurve.js';
import { keepClearBox, placementRejection, type PlacementDeck } from '../structures/placementRules.js';
import type { PlateSet } from '../hex/plateSet.js';
import { isShieldEmitterKind } from '../structures/gateGeometry.js';
import type { RecipeId } from '../../shared-types/recipes.js';

export interface GrownPlacement {
  kind: StructureKindId;
  x: number;
  y: number;
  rot?: number;
  /** Selected recipe (processors). */
  recipe?: RecipeId;
  level?: number;
  /** v4 H — the transit link this teleporter ends (paired at run time). */
  link?: string;
}

interface Node extends GridNode {
  kind: StructureKindId;
}

// Scratch for the cable socket pick and the curve test (seed-time, but reused
// all the same: root invariant #14).
const linkPick = makeCableSocketPick();
/** The owner a deck base's own plate set is kept under (one base per Builder). */
const DECK_BASE_OWNER = 'base';
const linkPoly = new Float64Array(CABLE_CURVE_FLOATS);
const linkBox = makeCableBox();

export class Builder {
  readonly placements: GrownPlacement[] = [];
  readonly edges: Array<readonly [number, number]> = [];
  readonly placed: Array<{ x: number; y: number; radius: number; halfW: number; halfH: number; kind: StructureKindId; rot: number }> = [];
  readonly nodes = new Map<string, Node>();
  readonly adj = new Map<string, Connection[]>();
  /** Per edge (same order as `edges`): the socket pair its cable runs
   *  between (`Connection.socketA` / `socketB`). */
  readonly edgeSockets: Array<readonly [number, number]> = [];
  private cid = 0;
  /** Base platforms: the deck rule for this base's own plates, or null. */
  private readonly deck: PlacementDeck | null;

  /** `plates` given = a deck base (`growDeck.ts`): once its first plate is
   *  laid, every placement passes the player's deck rule (`placementRejection`
   *  with `deck`), every link the deck `canConnect` rule, and placements skip
   *  the cable check (deck cables ride the seams; a player's placement on the
   *  server has no cable check either). */
  readonly plates: PlateSet<number> | null;
  constructor(plates: PlateSet<number> | null = null) {
    this.plates = plates;
    this.deck = plates === null ? null : { plates, owner: DECK_BASE_OWNER };
  }

  /** Place if the real overlap rule allows; returns the index or -1. */
  tryPlace(p: GrownPlacement): number {
    const rot = p.rot ?? 0;
    const deck = this.plates !== null && this.plates.plateCount(DECK_BASE_OWNER) > 0 ? this.deck : null;
    if (placementRejection(p.kind, p.x, p.y, this.placed, null, rot, undefined, deck) !== null) return -1;
    const k = getStructureKind(p.kind);
    const { hw, hh } = structureHalfExtents(p.kind, rot);
    // Never on top of an existing link's cable: the curve between the
    // sockets it was linked with (0d slice 5), as `canConnect` tested it.
    // Its landing pad (`keepClear`) is solid to cables too: never over one.
    const x0 = p.x - hw, y0 = p.y - hh, x1 = p.x + hw, y1 = p.y + hh;
    const pad = keepClearBox(p.kind, p.x, p.y, rot);
    const px0 = pad === null ? 0 : pad.x - pad.hw, px1 = pad === null ? 0 : pad.x + pad.hw;
    const py0 = pad === null ? 0 : pad.y - pad.hh, py1 = pad === null ? 0 : pad.y + pad.hh;
    for (let e = 0; this.plates === null && e < this.edges.length; e++) {
      const [ea, eb] = this.edges[e]!;
      const s = this.edgeSockets[e]!;
      flattenLinkCable(this.nodes.get(`s${ea}`)!, s[0], this.nodes.get(`s${eb}`)!, s[1], linkPoly, linkBox);
      if (!(linkBox.x1 < x0 || linkBox.x0 > x1 || linkBox.y1 < y0 || linkBox.y0 > y1)
        && cablePolylineHitsAabb(linkPoly, x0, y0, x1, y1)) return -1;
      if (pad !== null && !(linkBox.x1 < px0 || linkBox.x0 > px1 || linkBox.y1 < py0 || linkBox.y0 > py1)
        && cablePolylineHitsAabb(linkPoly, px0, py0, px1, py1)) return -1;
    }
    const i = this.placements.length;
    this.placements.push(p);
    this.placed.push({ x: p.x, y: p.y, radius: k.radius, halfW: hw, halfH: hh, kind: p.kind, rot });
    this.nodes.set(`s${i}`, {
      id: `s${i}`, kind: p.kind, x: p.x, y: p.y, rot: (rot * Math.PI) / 180, radius: k.radius, halfW: hw, halfH: hh,
      isHub: k.isHub, isCapital: p.kind === 'capital', isConnector: isConnectorKind(p.kind),
      isShieldPylon: isShieldEmitterKind(p.kind), maxConnections: k.maxConnections,
      connectionRange: k.connectionRange, powerOutput: k.powerOutput, powerConsumption: k.powerConsumption,
      isConstructed: true,
    });
    this.plates?.upsert(i, DECK_BASE_OWNER, p.kind, p.x, p.y);
    return i;
  }

  /** Link if the real connection rule allows (the deck rule on a deck base). */
  tryLink(a: number, b: number): boolean {
    const na = this.nodes.get(`s${a}`)!, nb = this.nodes.get(`s${b}`)!;
    const r = canConnect(na, nb, this.adj, this.nodes, undefined, linkPick, undefined, this.plates !== null);
    if (!r.ok) return false;
    const c = new Connection(this.cid++, na.id, nb.id, 1, linkPick.a, linkPick.b);
    (this.adj.get(na.id) ?? this.adj.set(na.id, []).get(na.id)!).push(c);
    (this.adj.get(nb.id) ?? this.adj.set(nb.id, []).get(nb.id)!).push(c);
    this.edges.push([a, b]);
    this.edgeSockets.push([linkPick.a, linkPick.b]);
    return true;
  }

  /** Remove the last placement (a leaf that couldn't be linked). */
  undoLast(): void {
    const i = this.placements.length - 1;
    this.placements.pop();
    this.placed.pop();
    this.nodes.delete(`s${i}`);
    this.plates?.remove(i);
  }
}
