/**
 * Freight dock D3: the live word painted on a crane bay's deck (UNLOADING,
 * LOADING, DOCKED, FREE). The rule is the shared `craneBayWord`
 * (core/articulation/craneBayWord.ts); this is only its paint.
 *
 * One Pixi `Text` per dock, a child of the rig view's `under` group (deck
 * level, under every hull), on the free deck on the far side of the island
 * from the park point so a parked ship never covers it. The text and colour
 * change only when the word does; the "ship on the bay" test (every ship and
 * AI hull near the dock, `onStructureCraneBay` + `isStillForDock`) runs only
 * while the arm is not out, at most every `SHIP_CHECK_TICKS`. Allocation-free
 * per frame (invariant #14).
 */
import { Text, TextStyle, type Container } from 'pixi.js';
import { craneBayFor, craneBaysOf, isStillForDock, onStructureCraneBay, type CraneBay } from '../../../core/articulation/craneRig.js';
import { BAY_DOCKED, BAY_FREE, BAY_LOADING, BAY_UNLOADING, BAY_WORD_TEXT, craneBayWord, type BayWord } from '../../../core/articulation/craneBayWord.js';
import type { ShipRenderState } from '../../../core/contracts/render/ShipRenderState.js';
import type { SwarmRenderState } from '../../../core/contracts/render/SwarmRenderState.js';
import type { StructureRigInput } from './structureRigs.js';

/** Host-frame spot of the word (game units, y-up): the deck below the island. */
export const BAY_WORD_Y = -330;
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

/** One dock's deck word. */
export class DockBayWord {
  readonly text: Text;
  /** The word shown (-1: none yet). */
  word = -1;
  private shipOn = false;
  private lastCheck = Number.NEGATIVE_INFINITY;

  constructor(readonly bay: CraneBay, readonly kindId: string, private readonly coreScale: number) {
    style ??= new TextStyle({
      fontFamily: 'system-ui, sans-serif', fontSize: BAY_WORD_FONT, fontWeight: '800',
      letterSpacing: BAY_WORD_SPACING, fill: 0xffffff, stroke: { color: 0x14161c, width: 8 },
    });
    this.text = new Text({ text: '', style });
    this.text.anchor.set(0.5);
    this.text.label = 'bay-word';
    this.text.position.set(0, -BAY_WORD_Y / coreScale); // Pixi y-down, in the scaled group
    this.text.scale.set(1 / coreScale);
  }

  /**
   * Show the word for this frame. `input` = the playing clip (null: none),
   * `nowTick` the rig tick clock, (hx, hy, ha) the host's game pose, `mirror`
   * the build mirror, `ships` the mirror's ships (undefined: none known).
   */
  update(
    input: StructureRigInput | null, nowTick: number, hx: number, hy: number, ha: number,
    mirror: boolean | undefined, ships: DockShipSource | undefined,
  ): BayWord {
    const clipId = input === null ? null : input.clipId;
    const elapsed = input === null ? 0 : nowTick - input.startTick;
    let w = craneBayWord(this.bay, clipId, elapsed, input?.holdTicks, input?.cargo, this.shipOn);
    if ((w === BAY_FREE || w === BAY_DOCKED) && nowTick - this.lastCheck >= SHIP_CHECK_TICKS) {
      this.lastCheck = nowTick;
      this.shipOn = shipOnBay(this.kindId, hx, hy, ha, mirror, ships);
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
const q = { kindId: '', hx: 0, hy: 0, rotDeg: 0, mirror: undefined as boolean | undefined, hit: false };
function testShip(s: ShipRenderState): void {
  if (!q.hit && isStillForDock(s.vx, s.vy) && onStructureCraneBay(q.kindId, q.hx, q.hy, q.rotDeg, s.x, s.y, q.mirror)) q.hit = true;
}
function testSwarm(e: SwarmRenderState): void {
  if (!q.hit && e.kind === 1 && isStillForDock(e.vx, e.vy) && onStructureCraneBay(q.kindId, q.hx, q.hy, q.rotDeg, e.x, e.y, q.mirror)) q.hit = true;
}

/** Is any ship (or AI hull) sitting still on the bay of the `kindId` dock at (hx, hy, ha)? */
export function shipOnBay(
  kindId: string, hx: number, hy: number, ha: number, mirror: boolean | undefined, src: DockShipSource | undefined,
): boolean {
  if (src === undefined) return false;
  q.kindId = kindId; q.hx = hx; q.hy = hy; q.rotDeg = (ha * 180) / Math.PI; q.mirror = mirror; q.hit = false;
  src.ships?.forEach(testShip);
  if (!q.hit) src.swarm?.forEach(testSwarm);
  return q.hit;
}

/** A deck word for a `kindId` view (added to `under`), or null for a kind with no crane bay. */
export function dockBayWordFor(kindId: string | undefined, under: Container, coreScale: number): DockBayWord | null {
  // Freight dock D6: one word per bay comes with per-bay service (D6b); a
  // several-bay kind (the Freight Terminal) shows none until then.
  if (kindId !== undefined && craneBaysOf(kindId).length > 1) return null;
  const bay = kindId !== undefined ? craneBayFor(kindId) : null;
  if (bay === null || kindId === undefined) return null;
  const w = new DockBayWord(bay, kindId, coreScale);
  under.addChild(w.text);
  return w;
}

export { BAY_DOCKED, BAY_FREE, BAY_LOADING, BAY_UNLOADING };
