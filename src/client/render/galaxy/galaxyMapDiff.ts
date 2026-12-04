import type { SectorLiveState } from '../../../shared-types/galaxySnapshot.js';
import { NEUTRAL_OWNER } from './sectorOwnership';

/**
 * Galaxy feed diff (pure, no Pixi): which sectors' feed lines changed since the
 * last PAINTED value, and which painted parts each change touches. The layer
 * repaints only those sectors and parts instead of every hex on every ~10 s
 * poll. Last values live in per-sector typed slots indexed by entry order
 * (`GALAXY_SECTORS` order, stable across territory re-groups), so a poll
 * allocates nothing and never JSON-compares.
 *
 * Slots start at the layer's freshly built look (neutral, no control, no
 * counts), so the first poll marks only sectors that differ from it.
 */

/** Owner changed: hex fill, sigil, control marks, own + neighbour outlines. */
export const DIFF_OWNER = 1;
/** Control meter changed: hex fill (split), control marks, hot glow, flip ring. */
export const DIFF_CONTROL = 2;
/** Hostile / neutral counts, the recent-combat mark or the broadcasting-base
 *  mark (sensors S9b) changed: badges only. */
export const DIFF_BADGES = 4;

/** What the diff reads of a layer hex entry. */
export interface DiffHex {
  readonly sector: { readonly key: string; readonly hex: { readonly q: number; readonly r: number } };
  readonly territoryIndex: number;
}

const NO_FLIP = -1;

export class GalaxyFeedDiff {
  /** Per-sector change bits of the last `diff` (0 = unchanged). */
  readonly mask: Uint8Array;
  /** Indices with a non-zero mask, in entry order (reused each poll). */
  readonly changed: number[] = [];
  /** Did any owner change in the last `diff`? */
  ownersChanged = false;
  private readonly owner: string[];
  private readonly enemies: Int32Array;
  private readonly neutrals: Int32Array;
  private readonly combat: Uint8Array;
  private readonly base: Uint8Array;
  private readonly hasControl: Uint8Array;
  private readonly holderShare: Float64Array;
  private readonly challenger: (string | null)[];
  private readonly challengerShare: Float64Array;
  private readonly trend: Int8Array;
  private readonly threat: Int8Array;
  private readonly locked: Uint8Array;
  private readonly flippedAt: Float64Array;

  constructor(readonly count: number) {
    this.mask = new Uint8Array(count);
    this.owner = new Array<string>(count).fill(NEUTRAL_OWNER);
    this.enemies = new Int32Array(count);
    this.neutrals = new Int32Array(count);
    this.combat = new Uint8Array(count);
    this.base = new Uint8Array(count);
    this.hasControl = new Uint8Array(count);
    this.holderShare = new Float64Array(count);
    this.challenger = new Array<string | null>(count).fill(null);
    this.challengerShare = new Float64Array(count);
    this.trend = new Int8Array(count);
    this.threat = new Int8Array(count);
    this.locked = new Uint8Array(count);
    this.flippedAt = new Float64Array(count).fill(NO_FLIP);
  }

  /** Compare this poll against the last painted values, record the changed
   *  parts in `mask` / `changed`, and store the new values. Returns how many
   *  sectors changed. */
  diff(hexes: readonly DiffHex[], byKey: ReadonlyMap<string, SectorLiveState>): number {
    const changed = this.changed;
    changed.length = 0;
    this.ownersChanged = false;
    const n = Math.min(this.count, hexes.length);
    for (let i = 0; i < n; i++) {
      const st = byKey.get(hexes[i]!.sector.key);
      let m = 0;
      const owner = st?.owner ? st.owner.factionId : NEUTRAL_OWNER;
      if (owner !== this.owner[i]) { this.owner[i] = owner; m |= DIFF_OWNER; }
      if (this.controlChanged(i, st)) m |= DIFF_CONTROL;
      const enemies = st?.enemies ?? 0;
      const neutrals = st?.neutrals ?? 0;
      const combat = st?.recentCombat != null ? 1 : 0;
      const base = hasBroadcastBase(st) ? 1 : 0;
      if (enemies !== this.enemies[i] || neutrals !== this.neutrals[i] || combat !== this.combat[i] || base !== this.base[i]) {
        this.enemies[i] = enemies;
        this.neutrals[i] = neutrals;
        this.combat[i] = combat;
        this.base[i] = base;
        m |= DIFF_BADGES;
      }
      this.mask[i] = m;
      if (m !== 0) changed.push(i);
      if ((m & DIFF_OWNER) !== 0) this.ownersChanged = true;
    }
    return changed.length;
  }

  /** The owner last stored for sector `i`. */
  ownerOf(i: number): string {
    return this.owner[i] ?? NEUTRAL_OWNER;
  }

  private controlChanged(i: number, st: SectorLiveState | undefined): boolean {
    const c = st?.control;
    if (!c) {
      if (this.hasControl[i] === 0) return false;
      this.hasControl[i] = 0;
      return true;
    }
    const flipped = c.flippedAtMs ?? NO_FLIP;
    const locked = c.locked ? 1 : 0;
    if (this.hasControl[i] === 1 && c.holderShare === this.holderShare[i] && c.challenger === this.challenger[i]
      && c.challengerShare === this.challengerShare[i] && c.trend === this.trend[i] && c.threat === this.threat[i]
      && locked === this.locked[i] && flipped === this.flippedAt[i]) return false;
    this.hasControl[i] = 1;
    this.holderShare[i] = c.holderShare;
    this.challenger[i] = c.challenger;
    this.challengerShare[i] = c.challengerShare;
    this.trend[i] = c.trend;
    this.threat[i] = c.threat;
    this.locked[i] = locked;
    this.flippedAt[i] = flipped;
    return true;
  }
}

/** Where a diff's repaint goes: one call per changed part, never a full pass. */
export interface FeedRepaintSink {
  /** Sector `i` changed owner (update its cached owner + sigil). */
  owner(i: number, ownerId: string): void;
  /** Redraw sector `i`'s hex fill. */
  paint(i: number): void;
  /** Re-apply sector `i`'s hostile/neutral counts and combat mark. */
  badges(i: number): void;
  /** Redraw the control marks of the territories flagged in `dirty`. */
  overlays(dirty: Uint8Array): void;
  /** Redraw the outlines of the territories flagged in `dirty`. */
  outlines(dirty: Uint8Array): void;
}

/**
 * Drive the repaint for the last `diff`: per changed sector only the parts its
 * mask names; control marks for the territories holding a changed owner or
 * control; outlines for the territories holding a flipped hex or one of its
 * neighbours. `overlayDirty` / `outlineDirty` are reused per-territory flags
 * (length ≥ territory count; cleared here).
 */
export function applyFeedDiff(
  d: GalaxyFeedDiff, hexes: readonly DiffHex[], sink: FeedRepaintSink,
  overlayDirty: Uint8Array, outlineDirty: Uint8Array,
): void {
  overlayDirty.fill(0);
  outlineDirty.fill(0);
  let anyOverlay = false;
  for (const i of d.changed) {
    const m = d.mask[i]!;
    const h = hexes[i]!;
    if ((m & DIFF_OWNER) !== 0) {
      // The owner sink may move the hex to another hover group: both groups redraw.
      const before = h.territoryIndex;
      markNeighbourTerritories(hexes, h, outlineDirty);
      sink.owner(i, d.ownerOf(i));
      outlineDirty[h.territoryIndex] = 1;
      overlayDirty[before] = 1;
    }
    if ((m & (DIFF_OWNER | DIFF_CONTROL)) !== 0) {
      sink.paint(i);
      overlayDirty[h.territoryIndex] = 1;
      anyOverlay = true;
    }
    if ((m & (DIFF_BADGES | DIFF_OWNER)) !== 0) sink.badges(i);
  }
  if (anyOverlay) sink.overlays(overlayDirty);
  if (d.ownersChanged) sink.outlines(outlineDirty);
}

/** What the in-place re-group reads and moves of a layer hex entry. */
export interface RegroupHex {
  readonly sector: { readonly key: string; readonly neighbours: readonly string[] };
  readonly x: number;
  readonly y: number;
  readonly ownerId: string;
  territoryIndex: number;
}

/** The hover groups (territories) the re-group edits in place. */
export interface RegroupTerritory {
  readonly ownerId: string;
  readonly sectorKeys: string[];
  readonly centroid: { x: number; y: number };
}

/**
 * Hex `i` just flipped to `hexes[i].ownerId`: move it out of its old hover
 * group into a linked (`neighbours`, as `computeTerritories` groups) group of
 * its new owner, or a new one-hex group appended to `territories` when none
 * touches it. Only those two groups change; writes the old and new group
 * index into `out` (equal when nothing moved). Feed cadence, owner flips only.
 */
export function regroupFlippedHex(
  i: number, hexes: readonly RegroupHex[], territories: RegroupTerritory[], out: { from: number; to: number },
): void {
  const h = hexes[i]!;
  const from = h.territoryIndex;
  out.from = from;
  out.to = from;
  if (territories[from]?.ownerId === h.ownerId) return;
  let to = -1;
  for (const o of hexes) {
    if (o === h || o.ownerId !== h.ownerId || territories[o.territoryIndex]?.ownerId !== h.ownerId) continue;
    if (h.sector.neighbours.includes(o.sector.key)) { to = o.territoryIndex; break; }
  }
  if (to < 0) {
    to = territories.length;
    territories.push({ ownerId: h.ownerId, sectorKeys: [], centroid: { x: h.x, y: h.y } });
  }
  const keys = territories[from]?.sectorKeys;
  const at = keys ? keys.indexOf(h.sector.key) : -1;
  if (keys && at >= 0) keys.splice(at, 1);
  territories[to]!.sectorKeys.push(h.sector.key);
  h.territoryIndex = to;
  out.to = to;
}

/** Sensors S9b: does the feed list a broadcasting base in this sector? */
export function hasBroadcastBase(st: SectorLiveState | undefined): boolean {
  return st?.bases !== undefined && st.bases.length > 0;
}

/** Copy one sector's hostile / neutral counts (badges 0 + 1), its
 *  broadcasting-base mark (S9b) and its
 *  recent-combat mark from the feed (a razed sector can be recent combat with
 *  zero counts). Ships + structures (badges 2 + 3) come from presence. */
export function applyFeedCounts(
  e: { readonly sector: { readonly key: string }; counts: number[]; combat: boolean; base: boolean },
  byKey: ReadonlyMap<string, SectorLiveState>,
): void {
  const st = byKey.get(e.sector.key);
  e.combat = st?.recentCombat != null;
  e.base = hasBroadcastBase(st);
  e.counts[0] = st?.enemies ?? 0;
  e.counts[1] = st?.neutrals ?? 0;
}

/** Flag the territory of `h` and of every hex next to it (its border and
 *  theirs face each other). */
export function markNeighbourTerritories(hexes: readonly DiffHex[], h: DiffHex, out: Uint8Array): void {
  const q = h.sector.hex.q;
  const r = h.sector.hex.r;
  for (const o of hexes) {
    const dq = o.sector.hex.q - q;
    const dr = o.sector.hex.r - r;
    if (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr) <= 2) out[o.territoryIndex] = 1;
  }
}
