/**
 * Base platforms slice 23 — a generated base on the hex deck (plan
 * `.resume/base-platforms-plan.md`, "Generated bases"). The growth generator
 * (`growBase.ts`) plans what a base buys; this lays it out on plates (every
 * base is a deck base, deck only 10):
 *  1. The Capital on the centre of the ORIGIN plate (0, 0) anchors the first
 *     plate (structure shapes SCAP: its ring fortress fills the whole plate,
 *     so it IS the plate's anchor, `isPlateAnchorKind`; no connector under
 *     it). It starts the deck in open space by the player's own rule (a
 *     plate-anchor kind on a plate centre lays a new plate), and the origin
 *     plate holds nothing else.
 *  2. Each building, biggest first, takes the first free slot on a laid plate
 *     (plates in lay order, then the plate's outer hexes in `RING_ORDER`,
 *     every other hex first; the middle hex is the anchor's yard): a `'hex'`
 *     kind the hex centre, a `'small'` kind one of its three rhombi. Space is
 *     cheap (slice 24): a plate takes buildings on at most
 *     `DECK_HEXES_PER_PLATE` of its 6 outer hexes, so most deck is open floor. Every point goes
 *     through the player's own snap (`snapPlacementToDeck`), so position and
 *     turn are exactly where a player's ghost would put it, and links to its
 *     plate's anchor (the deck on-plate link).
 *  3. When no laid plate has room, the next plate is laid: a connector on the
 *     centre of the nearest unlaid plate to the origin that borders the deck,
 *     seam-linked to every laid neighbour's anchor.
 * Every placement passes the player's deck rule (`placementRejection` with
 * the base's own plate set: on its deck; a new plate borders it and is
 * clear) and every link the deck `canConnect` rule, through `Builder`.
 *
 * The seeder sites the base by its plate extent (`deckExtent`) on a plate
 * centre (`chooseBaseSite` with `deck`), so the whole deck is clear of rock.
 *
 * Dense (slice 25): a base in an asteroid-field clearing (growth option
 * `dense`, the seeder's field signal) fills all `DECK_HEXES_PER_PLATE_DENSE`
 * outer hexes of a plate, so it lays fewer plates and clears less rock; the
 * same layout, only the per-plate cap differs.
 *
 * Fenced (slice 26, `growDeckFence.ts`): a fenced profile's deck encloses
 * itself once its buildings are laid: shield pylons on every corner round the
 * OUTER boundary of the laid plates, linked seam by seam into a closed ring,
 * and road gates. Its guns then go OUTSIDE the fence (user ruling: a fence
 * blocks its own side's shots too) on bastion plates laid past the ring.
 */
import { getStructureKind, structureFootprintHalf } from '../../shared-types/structureKinds.js';
import { HEX_DIRS, pixelToAxialInto, type AxialHex, type HexPoint } from '../hex/hex.js';
import { DECK_HEX_SIZE, PLATE_DIRS, deckHexCentreInto, plateCentreHexInto, plateCentreWorldInto, plateOfHexInto, type PlateIndex } from '../hex/plates.js';
import { rhombusCentroidInto, type DeckSnap } from '../hex/deckSnap.js';
import { PlateSet } from '../hex/plateSet.js';
import { snapPlacementToDeck } from '../structures/deckPlacement.js';
import { Builder, type GrownPlacement } from './growBuilder.js';
import { layDeckFence, type DeckFence } from './growDeckFence.js';
import { gatesJoined, reserveDeckRoads } from './growDeckRoads.js';
import { DECK_ROAD_KIND } from '../structures/deckGateRoad.js';
import type { Want } from './roleUnits.js';

/** Growth options (`growBase`). Every base grows on the hex deck. */
export interface GrowBaseOptions {
  /** A dense base (asteroid-field clearing) fills every outer hex of a plate
   *  (`DECK_HEXES_PER_PLATE_DENSE`) instead of the sparse cap. */
  dense?: boolean;
}

/** Most plates a generated base lays (a citadel needs well under this). */
export const DECK_MAX_PLATES = 96;
/** Turns tried for a `'hex'`-slot building (the snap rounds each to the
 *  kind's own rule); a `'small'` slot's turn is the rhombus's. */
const HEX_TURNS = [0, 90, 180, 270, 30, 60, 120, 150, 210, 240, 300, 330] as const;
/** Scratch: `HEX_TURNS` reordered nearest-first to a wanted facing (seed-time). */
const turnOrder: number[] = [];

/** Does `kind` fire through an arc (not all round)? Such a gun faces out. */
function firesThroughArc(kind: string): boolean {
  const m = getStructureKind(kind).mounts?.[0];
  return m !== undefined && m.arcMax - m.arcMin < 2 * Math.PI - 1e-6;
}

/** `HEX_TURNS` into `turnOrder`: as listed, or for a gun with an arc nearest
 *  first to facing away from the origin (rotation 0 = +y, game convention). */
function orderTurns(arc: boolean, x: number, y: number): void {
  turnOrder.length = 0;
  for (const t of HEX_TURNS) turnOrder.push(t);
  if (!arc) return;
  const out = (Math.atan2(-x, y) * 180) / Math.PI;
  const off = (t: number): number => Math.abs(((((t - out) % 360) + 540) % 360) - 180);
  turnOrder.sort((a, b) => off(a) - off(b));
}
/** "Mostly empty" (plan: space is cheap): the most outer hexes of one plate
 *  that hold buildings (small kinds share a hex). 3 of 6 leaves every other
 *  hex open floor; 6 packs a plate full (the dense variant, slice 25). */
export const DECK_HEXES_PER_PLATE = 3;
/** A dense (asteroid-field) deck base's cap: every outer hex (slice 25). */
export const DECK_HEXES_PER_PLATE_DENSE = 6;

/** The per-plate outer-hex cap the growth options ask for. */
export function deckHexesPerPlate(opts: GrowBaseOptions): number {
  return opts.dense === true ? DECK_HEXES_PER_PLATE_DENSE : DECK_HEXES_PER_PLATE;
}
/** Outer-hex fill order, as indices into `HEX_DIRS`: every other hex first,
 *  so the hexes a plate leaves empty are spread round it. */
const RING_ORDER = [0, 2, 4, 1, 3, 5] as const;
/** Anchors whose solid parts fill their whole plate (the Capital's ring
 *  fortress, the Large Teleporter's plate chamber, the Freight Terminal's hub
 *  and six bays): no building or road takes any of the plate's seven hexes. */
const PLATE_FILLING_ANCHORS: ReadonlySet<string> = new Set(['capital', 'teleporter_large', 'freight_terminal']);
/** Buildings that lay a plate of their own (`layAnchorPlate`): the Large
 *  Teleporter (teleporter roles R4), the Freight Terminal (freight dock D6). */
export const PLATE_BUILDINGS: ReadonlySet<string> = new Set(['teleporter_large', 'freight_terminal']);

const snap: DeckSnap = { x: 0, y: 0, q: 0, r: 0, rhombus: -1, rot: -1, slot: 'hex' };
const pt: HexPoint = { x: 0, y: 0 };
const hex: AxialHex = { q: 0, r: 0 };
const plate: PlateIndex = { i: 0, j: 0 };

/** Allocation-free: the world centre of the plate nearest (x, y), written
 *  into `out` (a deck base's Capital plate goes on the lattice). */
export function deckBaseOriginInto(x: number, y: number, out: HexPoint): HexPoint {
  pixelToAxialInto(x, y, DECK_HEX_SIZE, hex);
  plateOfHexInto(hex.q, hex.r, plate);
  return plateCentreWorldInto(plate.i, plate.j, out);
}

/** Every plate within `DECK_MAX_PLATES`-ish reach, nearest the origin first
 *  (ties by angle), so each laid plate borders one laid before it. */
const PLATE_ORDER: ReadonlyArray<Readonly<PlateIndex>> = (() => {
  const all: Array<{ i: number; j: number; d: number; a: number }> = [];
  const p: HexPoint = { x: 0, y: 0 };
  for (let i = -8; i <= 8; i++) {
    for (let j = -8; j <= 8; j++) {
      plateCentreWorldInto(i, j, p);
      all.push({ i, j, d: Math.round(Math.hypot(p.x, p.y)), a: Math.atan2(p.y, p.x) });
    }
  }
  all.sort((u, v) => u.d - v.d || u.a - v.a);
  return all.map(({ i, j }) => ({ i, j }));
})();

/** One laid plate: its anchor's index and centre hex. */
export interface Laid {
  i: number;
  j: number;
  anchor: number;
  q: number;
  r: number;
}

export class DeckLayout {
  readonly B = new Builder(new PlateSet<number>());
  readonly laid: Laid[] = [];
  private next = 0;
  /** Hexes holding a `'hex'` building; per hex, the rhombi held (bit mask). */
  private readonly hexFull = new Set<string>();
  private readonly smallHeld = new Map<string, number>();
  /** Per laid plate (index into `laid`), outer hexes holding a building. */
  private readonly used: number[] = [];

  /** `reserved`: hexes kept as open floor for roads (`growDeckRoads.ts`);
   *  no building takes one. */
  private readonly perPlate: number;
  private readonly reserved: ReadonlySet<string>;
  /** Plain fields, not parameter properties: e2e specs load this file through
   *  Node's type stripping, which rejects parameter properties. */
  constructor(perPlate: number, reserved: ReadonlySet<string> = new Set()) {
    this.perPlate = perPlate;
    this.reserved = reserved;
  }

  /** Lay plate (i, j): an anchor of `kind` (a plate-anchor kind: a
   *  connector, or the Capital on the origin plate) snapped to its centre,
   *  linked to every laid neighbour's anchor. An anchor whose parts fill the
   *  plate (`PLATE_FILLING_ANCHORS`) leaves none of its hexes free. Returns
   *  false (nothing left) when refused. */
  layPlate(i: number, j: number, kind: GrownPlacement['kind'] = 'connector', link?: string, rotDeg?: number): boolean {
    plateCentreWorldInto(i, j, pt);
    snapPlacementToDeck(kind, pt.x, pt.y, snap, rotDeg);
    const p: GrownPlacement = { kind, x: snap.x, y: snap.y };
    if (snap.rot !== 0) p.rot = snap.rot;
    if (link !== undefined) p.link = link;
    const a = this.B.tryPlace(p);
    if (a < 0) return false;
    let linked = this.laid.length === 0;
    for (const d of PLATE_DIRS) {
      const n = this.laid.find((l) => l.i === i + d.i && l.j === j + d.j);
      if (n !== undefined && this.B.tryLink(n.anchor, a)) linked = true;
    }
    if (!linked) { this.B.undoLast(); return false; }
    plateCentreHexInto(i, j, hex);
    this.laid.push({ i, j, anchor: a, q: hex.q, r: hex.r });
    const fills = PLATE_FILLING_ANCHORS.has(kind);
    this.used.push(fills ? Infinity : 0);
    if (fills) {
      this.hexFull.add(`${hex.q},${hex.r}`);
      for (const d of HEX_DIRS) this.hexFull.add(`${hex.q + d.q},${hex.r + d.r}`);
    }
    return true;
  }

  /** Lay the next plate in `PLATE_ORDER` that the deck rule accepts (and
   *  `skip`, when given, does not pass over for good). */
  layNext(skip?: (i: number, j: number) => boolean): boolean {
    while (this.laid.length < DECK_MAX_PLATES && this.next < PLATE_ORDER.length) {
      const p = PLATE_ORDER[this.next++]!;
      if (this.laid.some((l) => l.i === p.i && l.j === p.j)) continue;
      if (skip?.(p.i, p.j) === true) continue;
      if (this.layPlate(p.i, p.j)) return true;
    }
    return false;
  }

  /** A plate-anchor building (`w`, `PLATE_BUILDINGS`) laying a fresh plate of its own: the nearest unlaid plate in
   *  `PLATE_ORDER` that borders the deck and takes it, turned so its doorway
   *  axis points away from the origin where it can. Does not advance the
   *  connectors' `layNext` cursor (a plate it is refused stays open to them). */
  layAnchorPlate(w: Want): boolean {
    for (const p of PLATE_ORDER) {
      if (this.laid.length >= DECK_MAX_PLATES) return false;
      if (this.laid.some((l) => l.i === p.i && l.j === p.j)) continue;
      if (!this.laid.some((l) => PLATE_DIRS.some((d) => l.i === p.i + d.i && l.j === p.j + d.j))) continue;
      plateCentreWorldInto(p.i, p.j, pt);
      orderTurns(true, pt.x, pt.y);
      for (const t of turnOrder) if (this.layPlate(p.i, p.j, w.kind, w.link, t)) return true;
    }
    return false;
  }

  /** Place `w` on the first free slot of a laid plate (from the
   *  `fromPlate`-th laid), linked to its anchor. Returns its index or -1. */
  place(w: Want, fromPlate: number): number {
    const small = getStructureKind(w.kind).deckSlot === 'small';
    for (let n = fromPlate; n < this.laid.length; n++) {
      const l = this.laid[n]!;
      for (const k of RING_ORDER) {
        const d = HEX_DIRS[k]!;
        const q = l.q + d.q, r = l.r + d.r, key = `${q},${r}`;
        if (this.hexFull.has(key) || this.reserved.has(key)) continue;
        const held = this.smallHeld.get(key) ?? 0;
        if (!small && held !== 0) continue;
        // An empty hex on a plate at its cap stays open floor.
        if (held === 0 && this.used[n]! >= this.perPlate) continue;
        deckHexCentreInto(q, r, pt);
        const cx = pt.x, cy = pt.y;
        if (!small) orderTurns(firesThroughArc(w.kind), cx, cy);
        for (let s = 0; s < (small ? 3 : turnOrder.length); s++) {
          if (small && (held & (1 << s)) !== 0) continue;
          if (small) rhombusCentroidInto(cx, cy, s, pt);
          const li = this.tryAt(w, small ? pt.x : cx, small ? pt.y : cy, small ? 0 : turnOrder[s]!, l.anchor);
          if (li < 0) continue;
          if (held === 0) this.used[n] = this.used[n]! + 1;
          if (small) this.smallHeld.set(key, held | (1 << s));
          else this.hexFull.add(key);
          return li;
        }
      }
    }
    return -1;
  }

  /** Lay every unlaid plate holding one of `hexes` (keys "q,r") that
   *  borders the deck (repeated while one more borders it). */
  layPlatesUnder(hexes: ReadonlySet<string>): void {
    const want: PlateIndex[] = [];
    for (const k of hexes) {
      const [q, r] = k.split(',').map(Number) as [number, number];
      plateOfHexInto(q, r, plate);
      if (!want.some((p) => p.i === plate.i && p.j === plate.j) && !this.laid.some((l) => l.i === plate.i && l.j === plate.j)) want.push({ i: plate.i, j: plate.j });
    }
    for (let grew = true; grew && want.length > 0;) {
      grew = false;
      for (let n = 0; n < want.length; n++) {
        if (!this.layPlate(want[n]!.i, want[n]!.j)) continue;
        want.splice(n--, 1);
        grew = true;
      }
    }
  }

  /** Is deck hex (q, r) free of buildings? */
  isHexFree(q: number, r: number): boolean {
    const key = `${q},${r}`;
    return !this.hexFull.has(key) && (this.smallHeld.get(key) ?? 0) === 0;
  }

  /** A `'hex'` kind on the centre of hex (q, r), turned `rotDeg`, linked to
   *  `anchor` (-1: no link, a road takes no cable). Returns its index or -1. */
  placeOnHex(w: Want, q: number, r: number, rotDeg: number, anchor: number): number {
    deckHexCentreInto(q, r, pt);
    const li = this.tryAt(w, pt.x, pt.y, rotDeg, anchor);
    if (li >= 0) this.hexFull.add(`${q},${r}`);
    return li;
  }

  /** `w` at the player's snap of (x, y) turned `rotDeg`, linked to `anchor` (-1: none). */
  private tryAt(w: Want, x: number, y: number, rotDeg: number, anchor: number): number {
    snapPlacementToDeck(w.kind, x, y, snap, rotDeg);
    const p: GrownPlacement = { kind: w.kind, x: snap.x, y: snap.y };
    if (snap.rot !== 0) p.rot = snap.rot;
    if (w.recipe) p.recipe = w.recipe;
    if (w.link) p.link = w.link;
    const li = this.B.tryPlace(p);
    if (li < 0) return -1;
    if (anchor >= 0 && !this.B.tryLink(anchor, li)) { this.B.undoLast(); return -1; }
    return li;
  }
}

/**
 * Lay a planned base on the deck (see the header). `wants` is everything the
 * base bought plus its power, in any order; the Capital is added as the origin
 * plate's anchor. Returns the filled `Builder` (index 0 is that Capital); `hexesPerPlate`
 * caps the outer hexes holding buildings per plate; a building that
 * fits neither a laid plate nor one fresh plate is left out.
 *
 * `guns` given (null = unfenced) = a fenced base: once `wants` are laid, the
 * fence rings the deck (`layDeckFence`) and `guns` go on bastion plates laid
 * outside it, never on a plate inside the ring.
 *
 * `base.capital` false (a test room's kinds list with no Capital): a
 * connector anchors the origin plate instead.
 *
 * `base.last` (F3 S3, a military base's garrison Shipyard) is laid after
 * everything else, in its order: on a bastion outside a fence (its ships fly
 * out of the bay, and a fence's gates open only for pilots), else on a laid
 * plate or one fresh one. Nothing laid before it moves.
 */
export function layDeckBase(wants: readonly Want[], hexesPerPlate: number = DECK_HEXES_PER_PLATE, guns: readonly Want[] | null = null, base: { capital?: false; last?: readonly Want[] } = {}): DeckBase {
  const origin = base.capital === false ? 'connector' : 'capital';
  const last = base.last ?? [];
  const a = layDeckOnce(wants, hexesPerPlate, guns, { origin, last });
  // Roads (slice 32, `growDeckRoads.ts`): the gates' road network is planned
  // on this layout and its hexes kept open in the next one, which also lays
  // the plates those roads run over and keeps this layout's gate hexes. While
  // a gate is still unjoined the network is reserved again on the newest
  // layout (hexes added up, `DECK_ROAD_PASSES` at most). A layout is a
  // candidate when it loses no building or gate, for at most two more inside
  // plates (`DECK_ROAD_EXTRA_PLATES`: a plate's open floor is every other
  // outer hex, so a road round its anchor can push a building onto a new
  // plate); the one joining the most gates is kept.
  if (a.fence === null || a.fence.gateEnds.length < 2) return a.base;
  const reserved = new Set<string>();
  let best = a, bestJoined = gatesJoined(a.base.B, a.fence.gateEnds), prev = a;
  for (let n = 0; n < DECK_ROAD_PASSES && bestJoined < best.base.fenceGates; n++) {
    for (const k of reserveDeckRoads(prev.L, prev.inside, prev.fence!.gateEnds)) reserved.add(k);
    const opts: PassOptions = { origin, last, reserved: new Set(reserved), preferGates: new Set(prev.fence!.gateEnds.map((e) => `${e.q},${e.r}`)) };
    const b = layDeckOnce(wants, hexesPerPlate, guns, opts);
    if (b.fence === null || b.fence.gateEnds.length === 0) break;
    prev = b;
    if (b.inside > a.inside + DECK_ROAD_EXTRA_PLATES || b.base.fenceGates < a.base.fenceGates || deckBuildings(b.base.B) < deckBuildings(a.base.B)) continue;
    const jb = gatesJoined(b.base.B, b.fence.gateEnds);
    if (jb > bestJoined || (jb === bestJoined && b.inside <= best.inside && roads(b.base.B) > roads(best.base.B))) { best = b; bestJoined = jb; }
  }
  // No lone gate road (owner: "Join every gate"): the kept layout once more,
  // laying only the gates its network joins.
  if (bestJoined < best.base.fenceGates) return layDeckOnce(wants, hexesPerPlate, guns, { ...best.opts, joinAll: true }).base;
  return best.base;
}

/** Most re-layouts spent joining every gate (`layDeckBase`). */
const DECK_ROAD_PASSES = 3;
/** Most extra inside plates a re-layout may lay for its roads. */
const DECK_ROAD_EXTRA_PLATES = 2;

/** A layout pass's options: the `origin` plate's anchor, `reserved` hexes
 *  kept open (their plates laid), the fence's `preferGates` and `joinAll`
 *  (`layDeckFence`). */
interface PassOptions {
  origin: 'capital' | 'connector';
  /** Laid after everything else (`layDeckBase`'s `base.last`). */
  last?: readonly Want[];
  reserved?: ReadonlySet<string>;
  preferGates?: ReadonlySet<string>;
  joinAll?: boolean;
}

/** One deck layout (see `layDeckBase`). */
function layDeckOnce(wants: readonly Want[], hexesPerPlate: number, guns: readonly Want[] | null, opts: PassOptions): DeckPass {
  const reserved = opts.reserved ?? new Set<string>();
  const L = new DeckLayout(hexesPerPlate, reserved);
  const pass = (fence: DeckFence | null): DeckPass => ({
    L, fence, opts, inside: L.laid.length, base: { B: L.B, fencePylons: fence?.pylons ?? 0, fenceGates: fence?.gates ?? 0 },
  });
  if (!L.layPlate(0, 0, opts.origin)) return pass(null);
  const sized = (ws: readonly Want[]): Want[] => ws.filter((w) => {
    const s = getStructureKind(w.kind).deckSlot;
    return s === 'hex' || s === 'small';
  }).sort((a, b) => area(b) - area(a));
  for (const w of sized(wants)) {
    // Past the laid plates, one fresh plate: a building that fits no empty
    // plate never will, so it is left out rather than laying plate after plate.
    if (L.place(w, 0) < 0 && L.layNext()) L.place(w, L.laid.length - 1);
  }
  // Plate buildings (a transit hub's Large Teleporter, teleporter roles R4;
  // a Freight Terminal, freight dock D6) lay a plate of their own at the
  // deck's edge, inside any fence.
  for (const w of wants) if (PLATE_BUILDINGS.has(w.kind)) L.layAnchorPlate(w);
  if (guns === null) {
    for (const w of opts.last ?? []) if (L.place(w, 0) < 0 && L.layNext()) L.place(w, L.laid.length - 1);
    return pass(null);
  }
  // The plates the reserved roads run over (the earlier layout laid them).
  L.layPlatesUnder(reserved);
  const fence = layDeckFence(L, opts);
  const out = pass(fence);
  // Bastions: plates laid from here on are outside the ring. A gun takes a
  // slot on a bastion plate (never an inside one), or one fresh bastion; no
  // bastion goes on a plate a gate opens onto.
  const inside = L.laid.length;
  for (const w of [...sized(guns), ...(opts.last ?? [])]) {
    if (L.place(w, inside) < 0 && L.layNext(fence.blocksBastion)) L.place(w, L.laid.length - 1);
  }
  return out;
}

/** One layout pass: the layout, its fence (null = unfenced) and how many
 *  plates are inside the ring. */
interface DeckPass {
  L: DeckLayout;
  fence: DeckFence | null;
  opts: PassOptions;
  inside: number;
  base: DeckBase;
}

/** Placements that are not anchors, fence or roads (what the base bought). */
function deckBuildings(B: Builder): number {
  let n = 0;
  for (const p of B.placements) if (p.kind !== 'connector' && p.kind !== 'shield_pylon' && p.kind !== 'shield_gate' && p.kind !== DECK_ROAD_KIND) n++;
  return n;
}

/** Road tiles laid. */
function roads(B: Builder): number {
  let n = 0;
  for (const p of B.placements) if (p.kind === DECK_ROAD_KIND) n++;
  return n;
}

/** Biggest first (they need the room). */
function area(w: Want): number {
  return w.kind === 'capital' ? Infinity : structureFootprintHalf(w.kind).hw * structureFootprintHalf(w.kind).hh;
}

/** A laid deck base: its builder and fence tally. */
export interface DeckBase {
  B: Builder;
  fencePylons: number;
  fenceGates: number;
}

/** Deck fence pieces in `placements` (posts, gates and gate roads). The tier
 *  structure cap leaves them out (slice 26): a deck's seam ring runs round
 *  plates 1300 u a hex, about twice the posts of a row base's rectangle, and
 *  counting them gutted fenced outposts and settlements (the cap's wealth cut
 *  ran to its last pass). */
export function deckFencePieces(placements: readonly GrownPlacement[]): number {
  let n = 0;
  for (const p of placements) if (p.kind === 'shield_pylon' || p.kind === 'shield_gate' || p.kind === 'road') n++;
  return n;
}
