/**
 * Immediate-mode status marks on the connector web's per-frame layer, moved
 * verbatim out of `ConnectorRenderer` (god-file ratchet): the bar above a
 * structure (build fill, reclaim, battery charge), the out-of-power chip,
 * and the Mine Layer's mines. Zero-alloc apart from the style literals the
 * original code already passed (Pixi copies them).
 */
import type { Graphics } from 'pixi.js';
import type { RenderMirror } from '../../../core/contracts/IRenderer.js';
import { MINE_TRIGGER_RANGE } from '../../../shared-types/mines.js';
import { arcSubpath } from '../arcSubpath.js';
import { NO_SUPPLY_RED } from './structureStyleC.power.js';
import { structureBoxInto } from '../SelectionBracket.js';

/** The bar's largest on-screen size (CSS px). Below it the bar is 2r wide and
 *  max(3, 0.18r) thick in world units; a huge structure (a Shipyard, r 567)
 *  used to draw a ~570 x 50 px slab across the HUD and the inspector on a
 *  sideways phone, so its bar is capped to a small on-screen bar. */
export const STATUS_BAR_MAX_W_PX = 120;
export const STATUS_BAR_MAX_H_PX = 8;

/** A bar above a structure of radius `r` at (`ax`, `ay`) (Pixi space),
 *  filled to `frac` (clamped to [0, 1]) in `color` over a dark track,
 *  centred over it and never larger on screen than the caps above at camera
 *  `scale` (world -> screen px). */
export function drawStatusBar(g: Graphics, ax: number, ay: number, r: number, frac: number, color: number, scale: number): void {
  const k = scale > 0 ? scale : 1;
  const barW = Math.min(r * 2, STATUS_BAR_MAX_W_PX / k);
  const barH = Math.min(Math.max(3, r * 0.18), STATUS_BAR_MAX_H_PX / k);
  const bx0 = ax - barW / 2;
  const by0 = ay - r - barH - 4;
  g.rect(bx0, by0, barW, barH);
  g.fill({ color: 0x000000, alpha: 0.5 });
  g.rect(bx0, by0, barW * Math.min(1, Math.max(0, frac)), barH);
  g.fill({ color, alpha: 0.9 });
}

/** The no-power chip's on-screen size (CSS px), at every zoom: readable far
 *  out, never a world-sized glyph across a big building (the old slashed
 *  bolt was 0.56r tall in world units). */
export const NO_POWER_CHIP_PX = 19;
/** One pulse of the chip (ms of effects time). */
export const NO_POWER_PULSE_MS = 2400;
/** The red and dark fill of the power family's own no-supply mark
 *  (`drawNoSupplyMark`, structureStyleC.power.ts), so the two match. */
const NO_POWER_RED = NO_SUPPLY_RED;
const _chipFill = { color: 0x140c0a, alpha: 0.9 };
const _chipStroke = { color: NO_POWER_RED, alpha: 0.95, width: 1 };
const _glyphStroke = { color: NO_POWER_RED, alpha: 0.95, width: 1, cap: 'round' as const };
/** Half the gap at the top of the power ring (radians). */
const RING_GAP = 0.7;

const _box = { hw: 0, hh: 0 };

/** The out-of-power chip above a structure of kind `shipKind` turned by
 *  `angle` (radians) at (`ax`, `ay`) (Pixi space): the standard power symbol
 *  (a ring open at the top, a bar through the gap) in red on a dark rounded
 *  square, `NO_POWER_CHIP_PX` on screen at camera `scale`, its bottom just
 *  above the footprint box's top edge (the bounding circle is the box's
 *  half-diagonal and floated it far above the art), pulsing gently on `nowMs`
 *  (effects time). Allocates nothing (#14). */
export function drawNoPowerChip(g: Graphics, ax: number, ay: number, shipKind: string, angle: number, scale: number, nowMs: number): void {
  const k = scale > 0 ? scale : 1;
  const s = NO_POWER_CHIP_PX / k;
  const half = s / 2;
  structureBoxInto(shipKind, angle, _box);
  const cx = ax;
  const cy = ay - _box.hh - half - 3 / k;
  const p = 0.775 + 0.225 * Math.cos((nowMs / NO_POWER_PULSE_MS) * Math.PI * 2); // 0.55..1
  g.roundRect(cx - half, cy - half, s, s, s * 0.2);
  _chipFill.alpha = 0.9 * (0.6 + 0.4 * p);
  g.fill(_chipFill);
  _chipStroke.width = s * 0.07; _chipStroke.alpha = 0.95 * p;
  g.stroke(_chipStroke);
  // ⏻: a ring open at the top (clockwise from just right of 12 o'clock round
  // to just left of it), then the bar down through the gap.
  arcSubpath(g, cx, cy + s * 0.04, s * 0.26, -Math.PI / 2 + RING_GAP, -Math.PI / 2 - RING_GAP);
  g.moveTo(cx, cy - s * 0.3);
  g.lineTo(cx, cy + s * 0.02);
  _glyphStroke.width = s * 0.1; _glyphStroke.alpha = 0.95 * p;
  g.stroke(_glyphStroke);
}

/** Mine Layer — each mine: a faint trigger ring (a warning to anyone) and a
 *  small canister with a blinking light (cyan = yours, red = anyone else's). */
export function drawMines(g: Graphics, mines: NonNullable<RenderMirror['mines']>, scale: number, nowMs: number): void {
  const w = Math.max(1 / scale, 1);
  for (const m of mines.values()) {
    const x = m.x;
    const y = -m.y;
    const color = m.own ? 0x66ddff : 0xff5544;
    g.circle(x, y, MINE_TRIGGER_RANGE);
    g.stroke({ color, alpha: 0.12, width: w });
    g.circle(x, y, 16);
    g.fill({ color: 0x1b1f27, alpha: 0.95 });
    g.stroke({ color, alpha: 0.6, width: Math.max(1.5 / scale, 1.5) });
    const on = Math.sin(nowMs * 0.006 + x * 0.01) > 0;
    g.circle(x, y, 6);
    g.fill({ color, alpha: on ? 0.95 : 0.3 });
  }
}
