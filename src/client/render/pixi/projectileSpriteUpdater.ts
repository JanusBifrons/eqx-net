/**
 * Per-frame projectile + ghost-projectile sprite update — lifted out
 * of `PixiRenderer.update()`.
 *
 * Each projectile in `mirror.projectiles` gets a sprite the first
 * time we see its id; the sprite's appearance is driven by:
 *   - `proj.beam`     — a hitscan beam (line); built from the (x,y)
 *                       → (toX, toY) delta with Y flipped for Pixi.
 *   - `isBoltWeapon(proj.weaponId)` — a rotating bolt sprite, rotated
 *                       to face its velocity heading.
 *   - default         — a procedural projectile sprite (ghost variant
 *                       when `proj.isGhost`).
 *
 * Sprites missing from this frame's map are destroyed.
 */

import type { Container, Graphics } from 'pixi.js';
import { fxProjectileStyle, fxShellWidth, isBoltWeapon, fxStreakLen, fxStreakWidth, PDC_MIN_GLOW_PX, PDC_MIN_LEN_PX, type FxProjectiles } from '../art/fx/FxWeapons.js';
import { NAVAL_SHELL_WEAPON_IDS } from '@core/combat/shellFlight';
import { getWeapon, isWeaponId, type WeaponId } from '@core/combat/WeaponCatalogue';
import type { RenderMirror } from '@core/contracts/IRenderer';
import {
  buildBeamGfx,
  buildLaserBoltGfx,
  buildProjectileGfx,
  buildPulseOrbGfx,
} from './spriteBuilders.js';
import { minScreenSizeMul, minStreakSizeMul, shellMinScreenPx } from '../incoming/incomingFire.js';
import { beginShotFog, shotHidden, shotShooterHidden } from '../../sensors/sensorShotFog.js';

/** The classic dot's diameter (`buildProjectileGfx`): what the min-size
 *  floor measures (FxProjectiles shells: `fxShellWidth`). */
const CLASSIC_DOT_DIAMETER = 8;
/** The classic laser bolt's outer stroke (`buildLaserBoltGfx`): 24 u long, 5 u wide. */
const CLASSIC_BOLT_LEN = 24;
const CLASSIC_BOLT_WIDTH = 5;

/** A shell's drawn size is its gun's shell radius (FxProjectiles SHELL). */
function shellSize(id: WeaponId): number {
  const w = getWeapon(id);
  return w.mode === 'hitscan' ? 1 : w.radius;
}

export interface ProjectileSpriteCtx {
  shipContainer: Container;
  projectileSprites: Map<string, Graphics>;
  projSeenScratch: Set<string>;
  /** New bolt / tracer look (`?fx=new`, plan iridescent-seeking-rainbow v3
   *  B3); null or not ready = today's shapes. */
  fx?: FxProjectiles | null;
  /** Camera scale (px per u) this frame: far naval shells are drawn at least
   *  `shellMinScreenPx` wide, by calibre (a 6 u shell is ~0.2 px at a battleship's
   *  zoom-out floor); bolts and tracers keep `PROJECTILE_MIN_SCREEN_PX` long
   *  and `PROJECTILE_MIN_SCREEN_WIDTH_PX` wide (`minStreakSizeMul`). Absent = 1. */
  cameraScale?: number;
}

export function updateProjectileSprites(
  mirror: RenderMirror,
  ctx: ProjectileSpriteCtx,
): void {
  if (!mirror.projectiles) return;
  const projSeen = ctx.projSeenScratch;
  projSeen.clear();
  const fx = ctx.fx && ctx.fx.ready() ? ctx.fx : null;
  fx?.beginFrame();
  beginShotFog(mirror.frameTimeMs);
  for (const [projId, proj] of mirror.projectiles) {
    projSeen.add(projId);
    // Sensors S2: a fogged shooter's shot draws only inside my side's eyes;
    // a hitscan line starts at the shooter, so it never draws (sensorShotFog).
    const fogged = shotShooterHidden(mirror, proj.ownerId);
    const hidden = fogged && (proj.beam !== undefined || shotHidden(mirror, proj.ownerId, proj.x, proj.y));
    let ps = ctx.projectileSprites.get(projId);
    if (!ps) {
      if (proj.beam) {
        const dx = proj.beam.toX - proj.x;
        const dy = -(proj.beam.toY - proj.y); // Y-flip for Pixi
        ps = buildBeamGfx(dx, dy);
      } else if (isBoltWeapon(proj.weaponId)) {
        ps = buildLaserBoltGfx();
      } else if (proj.weaponId === 'pulse-orb') {
        ps = buildPulseOrbGfx();
      } else {
        ps = buildProjectileGfx(proj.isGhost ?? false);
      }
      ctx.shipContainer.addChild(ps);
      ctx.projectileSprites.set(projId, ps);
    }
    ps.x = proj.x;
    ps.y = -proj.y;
    ps.alpha = proj.alpha ?? 1;
    const naval = !proj.beam && proj.weaponId !== undefined && NAVAL_SHELL_WEAPON_IDS.has(proj.weaponId);
    const camScale = ctx.cameraScale ?? 1;
    const style = fx ? fxProjectileStyle(proj.weaponId, !!proj.beam) : null;
    ps.visible = style === null && !hidden;
    if (hidden) continue;
    if (style) {
      let size = (style === 'shell' || style === 'slug') && isWeaponId(proj.weaponId) ? shellSize(proj.weaponId) : 1;
      if (naval) size *= minScreenSizeMul(fxShellWidth(style) * size, camScale, shellMinScreenPx(proj.weaponId));
      else if (style === 'bolt' || style === 'tracer') size = minStreakSizeMul(fxStreakLen(style), fxStreakWidth(style), camScale);
      // PDC: length and glow width floor apart, so the glow reads at play
      // zoom; the length floor is three glow widths so a dash never reads
      // wider than long (owner take 10).
      let wsize = size;
      if (style === 'pdc') {
        size = minScreenSizeMul(fxStreakLen(style), camScale, PDC_MIN_LEN_PX);
        wsize = minScreenSizeMul(fxStreakWidth(style), camScale, PDC_MIN_GLOW_PX);
      }
      // A fogged shooter's shot: no streak or slug wake back toward its gun.
      fx!.draw(projId, style, proj.x, proj.y, proj.vx, proj.vy, proj.alpha ?? 1, size, fogged ? Infinity : proj.flown, wsize);
    } else if (naval) {
      ps.scale.set(minScreenSizeMul(CLASSIC_DOT_DIAMETER, camScale, shellMinScreenPx(proj.weaponId)));
    } else if (!proj.beam && proj.weaponId !== 'pulse-orb') {
      // Classic bolts and dots: the same floor as the fx bolts and tracers.
      ps.scale.set(isBoltWeapon(proj.weaponId)
        ? minStreakSizeMul(CLASSIC_BOLT_LEN, CLASSIC_BOLT_WIDTH, camScale)
        : minStreakSizeMul(CLASSIC_DOT_DIAMETER, CLASSIC_DOT_DIAMETER, camScale));
    }
    // Rotate laser bolts to face their velocity heading.
    if (isBoltWeapon(proj.weaponId) && !proj.beam) {
      ps.rotation = -Math.atan2(proj.vy, proj.vx) + Math.PI / 2;
    }
  }
  fx?.endFrame();
  for (const [projId, ps] of ctx.projectileSprites) {
    if (!projSeen.has(projId)) {
      ctx.shipContainer.removeChild(ps);
      ps.destroy();
      ctx.projectileSprites.delete(projId);
    }
  }
}
