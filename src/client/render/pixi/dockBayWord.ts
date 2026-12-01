/**
 * Freight dock D3: the live word painted on a crane bay's deck (UNLOADING,
 * LOADING, DOCKED, FREE). The rule is the shared `craneBayWord`
 * (core/articulation/craneBayWord.ts); this is only its paint.
 *
 * One Pixi `Text` per bay, a child of the rig view's `under` group (deck
 * level, under every hull). The small dock's one word sits on the free deck
 * on the far side of the island from the park point; each Freight Terminal
 * bay's word sits on the outer part of its bay (freight dock D6b), clear of
 * the ship parked on the bay centre. Each word follows its own arm's
 * movement slot (`craneArmSlotOfClip`: slot 0 the main clip, slot k the
 * row's `rigArms[k - 1]`) and its own bay's ship. The text and colour
 * change only when the word does; the "ship on the bay" test (every ship and
 * AI hull near the dock, `structureCraneBayAt` + `isStillForDock`) runs only
 * while the arm is not out, at most every `SHIP_CHECK_TICKS`. Allocation-free
 * per frame (invariant #14).
 */
import { Text, TextStyle, type Container } from 'pixi.js';
import { craneBaysOf, isStillForDock, structureCraneBayAt, type CraneBay } from '../../../core/articulation/craneRig.js';
import { BAY_DOCKED, BAY_FREE, BAY_LOADING, BAY_UNLOADING, BAY_WORD_TEXT, craneBayWord, type BayWord } from '../../../core/articulation/craneBayWord.js';
import type { ShipRenderState } from '../../../core/contracts/render/ShipRenderState.js';
import type { SwarmRenderState } from '../../../core/contracts/render/SwarmRenderState.js';
import type { StructureRenderState } from '../../../core/contracts/render/StructureRenderState.js';

/** Host-frame spot of the word (game units, y-up): the deck below the island. */
export const BAY_WORD_Y = -330;
/** A several-bay kind's word: this far out from its bay centre, as a share of
 *  the bay's inradius (on the outer part of the bay, away from the hub). */
export const BAY_WORD_OUT = 0.6;
/** Word size on the deck, game units. */
export const BAY_WORD_FONT = 72;
/** Letter spacing, game units. */
const BAY_WORD_SPACING = 10;
/** Word colours by `BayWord`: FREE grey, DOCKED pale, UNLOADING amber, LOADING cyan. */
export const BAY_WORD_COLOR: readonly number[] = [0x8a93a3, 0xc9d3e0, 0xf2b233, 0x4fd8ea];
/** Re-test the ships on the bay at most this often (game ticks). */
export const SHIP_CHECK_TICKS = 10;

/** The ships the word looks at: the render mirror's own and remote ships and
 *  its swarm (AI hulls, `kind === 1`). */
export interface DockShipSource {
  ships?: ReadonlyMap<string, ShipRenderState>;
  swarm?: ReadonlyMap<number, SwarmRenderState>;
}

let style: TextStyle | undefined;

/** What a word reads of an arm's clip (a `StructureRigInput` or a row's
 *  `rigClip` / `rigArms` entry). */
export type BayWordClip = Pick<NonNullable<StructureRenderState['rigClip']>, 'clipId' | 'startTick' | 'holdTicks' | 'cargo'>;

/** One bay's deck word. */
export class DockBayWord {
  readonly text: Text;
  /** The word shown (-1: none yet). */
  word = -1;
  private shipOn = false;
  private lastCheck = Number.NEGATIVE_INFINITY;

  /**
   * `slot`: the movement slot of the bay's arm (0: the main clip). `lx, ly`:
   * the word's host-frame spot (game units, y-up; default the dock's).
   */
  constructor(
    readonly bay: CraneBay, readonly kindId: string, private readonly coreScale: number,
    readonly slot = 0, lx = 0, ly = BAY_WORD_Y,
  ) {
    style ??= new TextStyle({
      fontFamily: 'system-ui, sans-serif', fontSize: BAY_WORD_FONT, fontWeight: '800',
      letterSpacing: BAY_WORD_SPACING, fill: 0xffffff, stroke: { color: 0x14161c, width: 8 },
    });
    this.text = new Text({ text: '', style });
    this.text.anchor.set(0.5);
    this.text.label = 'bay-word';
    this.text.position.set(lx / coreScale, -ly / coreScale); // Pixi y-down, in the scaled group
    this.text.scale.set(1 / coreScale);
  }

  /**
   * Show the word for this frame. `input` = this bay's arm clip (null: none),
   * `nowTick` the rig tick clock, (hx, hy, ha) the host's game pose, `mirror`
   * the build mirror, `ships` the mirror's ships (undefined: none known).
   */
  update(
    input: BayWordClip | null | undefined, nowTick: number, hx: number, hy: number, ha: number,
    mirror: boolean | undefined, ships: DockShipSource | undefined,
  ): BayWord {
    const clipId = input == null ? null : input.clipId;
    const elapsed = input == null ? 0 : nowTick - input.startTick;
    let w = craneBayWord(this.bay, clipId, elapsed, input?.holdTicks, input?.cargo, this.shipOn);
    if ((w === BAY_FREE || w === BAY_DOCKED) && nowTick - this.lastCheck >= SHIP_CHECK_TICKS) {
      this.lastCheck = nowTick;
      this.shipOn = shipOnBay(this.kindId, hx, hy, ha, mirror, ships, this.bay);
      w = this.shipOn ? BAY_DOCKED : BAY_FREE;
    }
    // Keep the word readable on a mirrored dock (the group flips with the host).
    const sx = (mirror === true ? -1 : 1) / this.coreScale;
    if (this.text.scale.x !== sx) this.text.scale.x = sx;
    if (w !== this.word) {
      this.word = w;
      this.text.text = BAY_WORD_TEXT[w]!;
      this.text.tint = BAY_WORD_COLOR[w]!;
    }
    return w;
  }
}

/** Scratch for `shipOnBay`'s forEach callbacks (no closure per call, #14). */
const q = { kindId: '', hx: 0, hy: 0, rotDeg: 0, mirror: undefined as boolean | undefined, bay: null as CraneBay | null, hit: false };
function onQBay(x: number, y: number): boolean {
  const b = structureCraneBayAt(q.kindId, q.hx, q.hy, q.rotDeg, x, y, q.mirror);
  return b !== null && (q.bay === null || b === q.bay);
}
function testShip(s: ShipRenderState): void {
  if (!q.hit && isStillForDock(s.vx, s.vy) && onQBay(s.x, s.y)) q.hit = true;
}
function testSwarm(e: SwarmRenderState): void {
  if (!q.hit && e.kind === 1 && isStillForDock(e.vx, e.vy) && onQBay(e.x, e.y)) q.hit = true;
}

/** Is any ship (or AI hull) sitting still on a bay of the `kindId` dock at
 *  (hx, hy, ha)? `bay`: that bay only (default: any of its bays). */
export function shipOnBay(
  kindId: string, hx: number, hy: number, ha: number, mirror: boolean | undefined, src: DockShipSource | undefined,
  bay: CraneBay | null = null,
): boolean {
  if (src === undefined) return false;
  q.kindId = kindId; q.hx = hx; q.hy = hy; q.rotDeg = (ha * 180) / Math.PI; q.mirror = mirror; q.bay = bay; q.hit = false;
  src.ships?.forEach(testShip);
  if (!q.hit) src.swarm?.forEach(testSwarm);
  return q.hit;
}

const NO_WORDS: readonly DockBayWord[] = Object.freeze([]);

/** The deck words of a `kindId` view, one per crane bay (added to `under`);
 *  empty for a kind with no crane bay. A one-bay kind's word sits at the
 *  dock's spot; a several-bay kind's (the Freight Terminal) on the outer part
 *  of each bay (`BAY_WORD_OUT`). Built once per view. */
export function dockBayWordsFor(kindId: string | undefined, under: Container, coreScale: number): readonly DockBayWord[] {
  if (kindId === undefined) return NO_WORDS;
  const bays = craneBaysOf(kindId);
  if (bays.length === 0) return NO_WORDS;
  const words: DockBayWord[] = [];
  let slot = 0;
  for (const bay of bays) {
    let w: DockBayWord;
    if (bays.length === 1) w = new DockBayWord(bay, kindId, coreScale, slot);
    else {
      const d = Math.hypot(bay.ox, bay.oy) || 1;
      const out = bay.apronInradius * BAY_WORD_OUT;
      w = new DockBayWord(bay, kindId, coreScale, slot, bay.ox + (bay.ox / d) * out, bay.oy + (bay.oy / d) * out);
    }
    under.addChild(w.text);
    words.push(w);
    slot += bay.arms.length;
  }
  return words;
}

/** Update every word of a view: word i reads its arm's slot (slot 0 the
 *  view's `input`, slot k the row's `rigArms[k - 1]`). Alloc-free. */
export function updateDockBayWords(
  words: readonly DockBayWord[], input: BayWordClip | null, arms: StructureRenderState['rigArms'], nowTick: number,
  hx: number, hy: number, ha: number, mirror: boolean | undefined, ships: DockShipSource | undefined,
): void {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const clip = w.slot === 0 ? input : arms?.[w.slot - 1];
    w.update(clip, nowTick, hx, hy, ha, mirror, ships);
  }
}

export { BAY_DOCKED, BAY_FREE, BAY_LOADING, BAY_UNLOADING };
