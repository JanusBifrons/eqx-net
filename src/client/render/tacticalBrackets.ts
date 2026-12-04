/**
 * Tactical overlay, in-range brackets (owner 2026-11-28): while Tactical is
 * on, every HOSTILE ship (a swarm ship, `isHostileToLocal`; never neutrals or
 * pilots) that at least one of the subject's gun groups can hit right now
 * gets four small corner brackets, in the colour of the LONGEST-reach group
 * that can. "Can hit" is the turrets' own engage test (`turretCanEngage`:
 * from each mount, within its gun's reach of the target's hit shape AND
 * inside its swing), the one fire control uses to share locks out. A target
 * the local pilot locks (or is locking) keeps its lock ring instead: no
 * brackets on it.
 *
 * Reads the subject's ONE gun-group model (`TacticalOverlayGeom.model`) and
 * the mirror's resolved swarm poses; keeps no targeting state of its own.
 * Screen-constant sizes, 1 device px lines (`pixelLine`). Per frame it
 * allocates nothing (#14): scratch arrays grow only to the most targets seen.
 * Game space is Y-up, Pixi Y-down: points at (x, -y).
 */
import type { SwarmRenderState } from '../../core/contracts/render/SwarmRenderState.js';
import type { RenderMirror } from '../../core/contracts/IRenderer.js';
import { fogHidesSwarm } from '../sensors/sensorFogView.js';
import { fillRangeShape } from '../../core/combat/fireControlBearing.js';
import type { MountRangeTarget } from '../../core/combat/mountReach.js';
import { turretCanEngage } from '../../core/combat/turretLockPick.js';
import { isOrdnanceOnlyWeapon } from '../../core/combat/pointDefence.js';
import type { TacticalOverlayGeom, TacticalSink, TacticalStroke } from './tacticalOverlay.js';

/** The brackets' look (owner 2026-11-28), screen px. */
export const TACTICAL_BRACKET_LOOK = {
  alpha: 0.6,
  /** Length of each bracket arm. */
  armPx: 6,
  /** The box's half-size is the target's hull radius on screen plus this. */
  padPx: 4,
  /** Smallest box half-size. */
  minHalfPx: 14,
} as const;

type RangeShape = { -readonly [K in keyof MountRangeTarget]: MountRangeTarget[K] };

/** Reused scratch for `drawTacticalBrackets` (hold one, #14). */
export class TacticalBracketScratch {
  readonly shape: RangeShape = { kindId: null, angle: 0, shieldUp: false, radius: 0 };
  readonly stroke: TacticalStroke = { color: 0, alpha: TACTICAL_BRACKET_LOOK.alpha, width: 1, pixelLine: true };
  /** Swarm ids the local pilot locks or is locking (filled by the host each frame). */
  readonly locked: number[] = [];
  lockedCount = 0;
  /** This frame's bracketed targets: Pixi centre, half-size (world), group index. */
  readonly tx: number[] = [];
  readonly ty: number[] = [];
  readonly half: number[] = [];
  readonly group: number[] = [];
  /** Targets bracketed last frame (tests / debug). */
  count = 0;
}

/**
 * The longest-reach group of `geom` that can hit a target at game (tx, ty)
 * with hit shape `shape`, from a subject at game (sx, sy) heading `sa`; -1
 * when none can. Point defence (ordnance-only guns) never counts: it shoots
 * missiles, not ships. Allocation-free.
 */
export function bracketGroup(
  geom: TacticalOverlayGeom, sx: number, sy: number, sa: number, tx: number, ty: number, shape: MountRangeTarget,
): number {
  const model = geom.model;
  if (!model) return -1;
  const ca = Math.cos(sa), sn = Math.sin(sa);
  // `order` is shortest reach first: walk it backwards, first hit wins.
  for (let oi = geom.groupCount - 1; oi >= 0; oi--) {
    const gi = geom.order[oi]!;
    const mounts = model.groups[gi]!.mounts;
    for (let k = 0; k < mounts.length; k++) {
      const gm = mounts[k]!;
      if (gm.reach <= 0) continue;
      const m = gm.mount;
      if (isOrdnanceOnlyWeapon(m.weaponId)) continue;
      const mx = sx + m.localX * ca - m.localY * sn;
      const my = sy + m.localX * sn + m.localY * ca;
      if (turretCanEngage(m, sa, tx - mx, ty - my, gm.reach, shape)) return gi;
    }
  }
  return -1;
}

/**
 * Brackets on every hostile swarm ship in `swarm` that a group of `geom` can
 * hit, from a subject at game (sx, sy) heading `sa`, at camera `scale`
 * (screen px per world unit). `skipId`: the subject's own swarm id (-1 none).
 * Locked targets (`s.locked`) are skipped. One stroke per group colour.
 */
export function drawTacticalBrackets(
  g: TacticalSink, geom: TacticalOverlayGeom, swarm: ReadonlyMap<number, SwarmRenderState> | undefined,
  sx: number, sy: number, sa: number, scale: number, skipId: number, s: TacticalBracketScratch,
  mirror?: RenderMirror,
): void {
  s.count = 0;
  if (!swarm || geom.groupCount === 0 || !geom.model) return;
  const px = 1 / (scale > 0 ? scale : 1);
  const L = TACTICAL_BRACKET_LOOK;
  let n = 0;
  for (const [id, e] of swarm) {
    // Hostile swarm ships on screen (a warping-out hull, `warp === 2`, has no sprite).
    if (e.kind !== 1 || e.isHostileToLocal !== true || id === skipId || e.warp === 2) continue;
    if (isLocked(s, id)) continue;
    if (mirror !== undefined && fogHidesSwarm(mirror, id, e)) continue; // sensors S2: no bracket on a hidden or ghost hull
    fillRangeShape(s.shape, e.angle, true, e.shipKind ?? null, e.shieldDown !== true, e.radius);
    const gi = bracketGroup(geom, sx, sy, sa, e.x, e.y, s.shape);
    if (gi < 0) continue;
    s.tx[n] = e.x; s.ty[n] = -e.y;
    s.half[n] = Math.max(L.minHalfPx * px, e.radius + L.padPx * px);
    s.group[n] = gi;
    n++;
  }
  s.count = n;
  if (n === 0) return;
  const arm = L.armPx * px, stroke = s.stroke;
  stroke.alpha = L.alpha; stroke.width = 1; stroke.pixelLine = true;
  for (let gi = 0; gi < geom.groupCount; gi++) {
    let any = false;
    for (let i = 0; i < n; i++) {
      if (s.group[i] !== gi) continue;
      any = true;
      const x = s.tx[i]!, y = s.ty[i]!, h = s.half[i]!;
      for (let c = 0; c < 4; c++) {
        const kx = c & 1 ? 1 : -1, ky = c & 2 ? 1 : -1;
        const cx = x + kx * h, cy = y + ky * h;
        g.moveTo(cx - kx * arm, cy); g.lineTo(cx, cy); g.lineTo(cx, cy - ky * arm);
      }
    }
    if (!any) continue;
    stroke.color = geom.groups[gi]!.colour;
    g.stroke(stroke);
  }
}

function isLocked(s: TacticalBracketScratch, id: number): boolean {
  for (let i = 0; i < s.lockedCount; i++) if (s.locked[i] === id) return true;
  return false;
}
