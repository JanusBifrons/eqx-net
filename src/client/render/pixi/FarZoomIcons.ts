/**
 * Far-zoom ship icons (owner decision 2026-11-12; replaces the capital-ship
 * R&D round 3 E1 "LOD dots").
 *
 * When the camera pulls far back (a capital pilot's floor reaches ~0.03 and
 * below) a fighter is a few pixels across. The old LOD dots drew it as a 3 px
 * square, which vanished on a phone. Now every ship and drone whose true
 * sprite gets small on screen gains a CONSTANT-SCREEN-SIZE chevron
 * (`FAR_ICON.sizePx`, like an RTS unit marker) pointing along its heading and
 * tinted by relationship (you / friendly pilots / hostile / neutral / trader,
 * the radar's category colours). It FADES IN as the sprite shrinks from
 * `fadeStartPx` to `solidPx`, so nothing pops; once it is solid the sprite
 * stops rendering (`renderable = false`, so its children — turrets — go
 * with it) and comes back with hysteresis.
 *
 * Scope: player ships (`mirror.ships`) and drones (swarm kind 1). Asteroids,
 * structures and scrap keep their art. Every player sees it.
 *
 * Cost: one sprite per entity, created on first sight and swept by a
 * generation stamp; all icons share ONE texture, so they batch into one draw
 * call. Steady state allocates nothing (#14).
 *
 * Sensors S2 (docs/architecture/sensors.md "S2 client fog"): this pass is
 * THE world gate for the fog, as it already runs over every ship and drone
 * right after their sprites are posed. A GONE enemy's sprite is hidden; a
 * FADING one's sprite is hidden and its icon is drawn as a GHOST instead: the
 * same chevron, frozen at the last-seen pose, fading out, plus a one-pixel
 * "could be here" ring (`sensorFogView.ts`). Switch off: untouched.
 *
 * Sensors S8 ("S8 structure memory"): another side's structure your side
 * does not see now is hidden here too (its key joins `fogged`, so hits and
 * death blasts stay hidden), and `structureGhosts` draws the remembered
 * snapshot in its place.
 *
 * Sensors S10 ("S10 base blips"): a base known only from far away is one
 * blip (`baseBlips`; buildOverlays puts its container on top, over the fog).
 */
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { RenderMirror, SwarmRenderState } from '../../../core/contracts/IRenderer.js';
import { getShipKind } from '../../../shared-types/shipKinds.js';
import { DEFAULT_RADAR_PREFS, OWN_SHIP_COLOUR, type RadarPrefs } from '../../../shared-types/settings/radar.js';
import { isOwnedByMe } from '../shipOwnership.js';
import { farIconRelation, type FarIconRelation } from '../relationToLocal.js';
import { FAR_ICON, isIconOnly } from '../farIconRule.js';
import { FOG_GHOST, FOG_LIVE } from '../../../shared-types/sensors/sensorFog.js';
import { fogOfShip, fogOfSwarm, newFogLook, type FogLook } from '../../sensors/sensorFogView.js';
import { StructureGhostLayer } from './structureGhosts.js';
import { BaseBlipLayer } from './baseBlips.js';

/** The ghost ring is drawn once at this radius and scaled (a pixelLine stays 1 px). */
const GHOST_RING_UNIT = 100;

/** The thresholds + the icon-only rule live in `../farIconRule.ts` (pure, shared with the world tag). */
export { FAR_ICON, isIconOnly };

/** Icon opacity for a true on-screen diameter: 0 at/above `fadeStartPx`,
 *  1 at/below `solidPx`, linear between. Pure. */
export function farIconAlpha(screenDiamPx: number): number {
  if (screenDiamPx >= FAR_ICON.fadeStartPx) return 0;
  if (screenDiamPx <= FAR_ICON.solidPx) return 1;
  return (FAR_ICON.fadeStartPx - screenDiamPx) / (FAR_ICON.fadeStartPx - FAR_ICON.solidPx);
}

/** The cut field's median rock size (world u), for the far-zoom switch. */
export const FIELD_MEDIAN_ROCK_U = 650;
/** Camera scale below which the cut field draws its coarse far-zoom tiles
 *  only (macro terrain B4): the median rock is `fadeStartPx` across, the size
 *  at which a ship gets its icon. ≈ 0.0215. */
export const FAR_FIELD_SWITCH_SCALE = FAR_ICON.fadeStartPx / FIELD_MEDIAN_ROCK_U;

/** The coarse tiles' share of the cut field's draw at camera `scale`: 1 at or
 *  below `FAR_FIELD_SWITCH_SCALE`, 0 at or above it × `FAR_ICON.hysteresis`,
 *  linear between (the rock chunks take the rest). Continuous, so it cannot
 *  flicker at an edge. Pure. */
export function farFieldMix(scale: number): number {
  const lo = FAR_FIELD_SWITCH_SCALE, hi = FAR_FIELD_SWITCH_SCALE * FAR_ICON.hysteresis;
  if (scale <= lo) return 1;
  if (scale >= hi) return 0;
  return (hi - scale) / (hi - lo);
}

// The relation rule lives in the pure `render/relationToLocal.ts` (shared with
// the contacts list); re-exported here for existing callers.
export { farIconRelation, type FarIconRelation } from '../relationToLocal.js';

export interface FarIconColours {
  hostile: number;
  friendly: number;
  neutral: number;
  trader: number;
}

const D = DEFAULT_RADAR_PREFS.desktop.categories;
/** The radar's default category colours (hostile red, pilot green, neutral
 *  amber, trader teal). */
export const DEFAULT_FAR_ICON_COLOURS: Readonly<FarIconColours> = {
  hostile: D.hostile.color,
  friendly: D.player.color,
  neutral: D.neutral.color,
  trader: D.trader.color,
};
/** Your own ships (the one you fly and your fleet): white, apart from every
 *  relationship colour (shared with the radar, `OWN_SHIP_COLOUR`). */
export const FAR_ICON_SELF_COLOUR = OWN_SHIP_COLOUR;

/** Texture size (px) the chevron is painted at; scaled down to `sizePx`. */
const ICON_TEX_PX = 32;

/** One shared white chevron (nose up = local −y, the ship's forward), built
 *  once on a canvas; Texture.WHITE where there is no canvas (unit tests). */
let iconTex: Texture | null = null;
export function farIconTexture(): Texture {
  if (iconTex) return iconTex;
  try {
    const C = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvas }).OffscreenCanvas;
    const canvas = C
      ? new C(ICON_TEX_PX, ICON_TEX_PX)
      : typeof document !== 'undefined'
        ? Object.assign(document.createElement('canvas'), { width: ICON_TEX_PX, height: ICON_TEX_PX })
        : null;
    const ctx = canvas?.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
    if (!canvas || !ctx) { iconTex = Texture.WHITE; return iconTex; }
    const s = ICON_TEX_PX;
    ctx.beginPath();
    ctx.moveTo(s * 0.5, s * 0.08); // nose
    ctx.lineTo(s * 0.88, s * 0.9);
    ctx.lineTo(s * 0.5, s * 0.68); // notch
    ctx.lineTo(s * 0.12, s * 0.9);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    // Dark rim: stays dark under any tint, so the icon reads on bright art.
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(5,7,13,0.75)';
    ctx.stroke();
    iconTex = Texture.from(canvas as unknown as HTMLCanvasElement);
    return iconTex;
  } catch {
    iconTex = Texture.WHITE;
    return iconTex;
  }
}

interface IconRec {
  icon: Sprite;
  /** Sensors S2: the ghost's "could be here" ring, built on first need. */
  ring: Graphics | null;
  iconOnly: boolean;
  gen: number;
}

export class FarZoomIcons {
  readonly container = new Container();
  private readonly ships = new Map<string, IconRec>();
  private readonly swarm = new Map<number, IconRec>();
  /** `swarm-<id>` sprite keys, built once per entity id. */
  private readonly swarmKeys = new Map<number, string>();
  /** Sensors S8: `swarm-<id>` keys of structures, built once per id. */
  private readonly structureKeys = new Map<number, string>();
  /** Sensors S8: remembered other-side structures, drawn stale (under the
   *  ships; its container is placed by initScene). */
  readonly structureGhosts = new StructureGhostLayer();
  /** Sensors S10: far-known base clusters, one blip each (container placed by initScene). */
  readonly baseBlips = new BaseBlipLayer();
  private readonly colours: FarIconColours = { ...DEFAULT_FAR_ICON_COLOURS };
  private gen = 0;
  private readonly fog: FogLook = newFogLook();
  /** Sensors S2: sprite keys the fog hid (hidden or ghost) in the last
   *  `update`. Reused, never reallocated (#14); empty with the switch off. */
  private readonly fogged = new Set<string>();
  /** Entities whose sprite is replaced by its icon (diagnostic / E2E,
   *  `__eqxArtStats().lodDots`). */
  iconCount = 0;

  /** Follow the player's radar colours (Settings → Radar). */
  setColours(c: FarIconColours): void {
    this.colours.hostile = c.hostile;
    this.colours.friendly = c.friendly;
    this.colours.neutral = c.neutral;
    this.colours.trader = c.trader;
  }

  setColoursFromRadar(prefs: RadarPrefs): void {
    const cats = prefs.categories;
    this.colours.hostile = cats.hostile.color;
    this.colours.friendly = cats.player.color;
    this.colours.neutral = cats.neutral.color;
    this.colours.trader = cats.trader.color;
  }

  private colourOf(rel: FarIconRelation): number {
    return rel === 'self' ? FAR_ICON_SELF_COLOUR : this.colours[rel];
  }

  /** RTS Part A seamless hand-over: a ship changed key. Its icon is dropped
   *  and its (moved, still drawn) sprite made renderable again, so a hull no
   *  longer drawn as an icon (parked hulls have none) is never left hidden;
   *  the next update re-applies the icon under the new key if it needs one. */
  forgetShip(from: string, sprite: Container | undefined): void {
    const rec = this.ships.get(from);
    if (rec === undefined) return;
    rec.icon.destroy();
    rec.ring?.destroy();
    this.ships.delete(from);
    if (sprite !== undefined) sprite.renderable = true;
  }

  /** Sensors S2: did the last `update` hide this sprite key for the fog?
   *  Read by the death blasts (`spawnShipExplosions`), which run before this
   *  frame's update and after the dead entry left the mirror, so the last
   *  frame's verdict is the only one there is. */
  hidByFog(key: string): boolean {
    return this.fogged.has(key);
  }

  /** Call after the ship + swarm sprites are posed this frame. */
  update(mirror: RenderMirror, sprites: Map<string, Container>, scale: number): void {
    const g = ++this.gen;
    this.fogged.clear();
    let n = 0;
    for (const [id, ship] of mirror.ships) {
      // Every ship, ACTIVE and LINGERING (#17): a ship an AI pilot flies gets
      // an icon like any ship (RTS Part A owner decision). Yours (the one you
      // fly and your fleet) in the own colour, anyone else's as a pilot.
      const sprite = sprites.get(id);
      if (!sprite) continue;
      const radius = getShipKind(ship.kind ?? null).radius;
      const own = isOwnedByMe(mirror, id, ship);
      const colour = this.colourOf(farIconRelation(own, !own, false, ship.kind));
      const fog = fogOfShip(mirror, id, ship, this.fog); // sensors S2
      if (fog !== FOG_LIVE) { sprite.visible = false; this.fogged.add(id); }
      if (fog === FOG_GHOST) this.ghost(this.ships, id, scale, colour, g);
      else if (this.apply(this.ships, id, sprite, radius, scale, colour, g)) n++;
    }
    if (mirror.swarm) {
      for (const [eid, e] of mirror.swarm) {
        if (e.kind === 2) { if (mirror.sensors === true) this.fogStructure(mirror, eid, e, sprites); continue; }
        if (e.kind !== 1) continue; // drones only (rocks, structures, scrap keep their art)
        let key = this.swarmKeys.get(eid);
        if (key === undefined) { key = `swarm-${eid}`; this.swarmKeys.set(eid, key); }
        const sprite = sprites.get(key);
        if (!sprite) continue;
        const colour = this.colourOf(farIconRelation(false, false, e.isHostileToLocal === true, e.shipKind));
        const fog = fogOfSwarm(mirror, eid, e, this.fog); // sensors S2
        if (fog !== FOG_LIVE) { sprite.visible = false; this.fogged.add(key); }
        if (fog === FOG_GHOST) this.ghost(this.swarm, eid, scale, colour, g);
        else if (this.apply(this.swarm, eid, sprite, e.radius, scale, colour, g)) n++;
      }
    }
    this.sweep(this.ships, g);
    this.sweep(this.swarm, g);
    for (const eid of this.swarmKeys.keys()) if (!this.swarm.has(eid)) this.swarmKeys.delete(eid);
    if (this.structureKeys.size > 0 && mirror.swarm) {
      for (const eid of this.structureKeys.keys()) if (!mirror.swarm.has(eid)) this.structureKeys.delete(eid);
    }
    this.structureGhosts.update(mirror);
    this.baseBlips.update(mirror, scale);
    this.iconCount = n;
  }

  /** Sensors S8: hide a structure the fog covers (never seen, or drawn from
   *  memory by `structureGhosts`). Structures keep their art: no icon. */
  private fogStructure(mirror: RenderMirror, eid: number, e: SwarmRenderState, sprites: Map<string, Container>): void {
    if (fogOfSwarm(mirror, eid, e, this.fog) === FOG_LIVE) return;
    let key = this.structureKeys.get(eid);
    if (key === undefined) { key = `swarm-${eid}`; this.structureKeys.set(eid, key); }
    this.fogged.add(key);
    const sprite = sprites.get(key);
    if (sprite) sprite.visible = false;
  }

  private rec<K>(map: Map<K, IconRec>, key: K, g: number): IconRec {
    let rec = map.get(key);
    if (!rec) {
      const icon = new Sprite(farIconTexture());
      icon.anchor.set(0.5);
      icon.visible = false;
      this.container.addChild(icon);
      rec = { icon, ring: null, iconOnly: false, gen: g };
      map.set(key, rec);
    }
    rec.gen = g;
    return rec;
  }

  /** Sensors S2: a FADING contact's ghost (`this.fog` holds its pose). Its
   *  live sprite is already hidden; the chevron is drawn at any zoom. */
  private ghost<K>(map: Map<K, IconRec>, key: K, scale: number, colour: number, g: number): void {
    const rec = this.rec(map, key, g);
    const f = this.fog;
    const icon = rec.icon;
    icon.visible = f.alpha > 0;
    icon.alpha = f.alpha;
    icon.tint = colour;
    icon.position.set(f.x, -f.y);
    icon.rotation = -f.angle;
    icon.scale.set(FAR_ICON.sizePx / (icon.texture.width * scale));
    let ring = rec.ring;
    if (ring === null) {
      ring = new Graphics().circle(0, 0, GHOST_RING_UNIT).stroke({ width: 1, color: 0xffffff, pixelLine: true });
      this.container.addChild(ring);
      rec.ring = ring;
    }
    ring.visible = icon.visible;
    ring.alpha = f.alpha * 0.6;
    ring.tint = colour;
    ring.position.set(f.x, -f.y);
    ring.scale.set(f.ring / GHOST_RING_UNIT);
  }

  private apply<K>(map: Map<K, IconRec>, key: K, sprite: Container, radius: number, scale: number, colour: number, g: number): boolean {
    const rec = this.rec(map, key, g);
    if (rec.ring !== null) rec.ring.visible = false;
    const icon = rec.icon;
    const diam = 2 * radius * scale;
    const onlyNow = isIconOnly(diam, rec.iconOnly);
    if (onlyNow !== rec.iconOnly) {
      rec.iconOnly = onlyNow;
      if (!onlyNow) sprite.renderable = true;
    }
    // Every frame: an art swap can replace the sprite object.
    if (onlyNow) sprite.renderable = false;
    // A hidden sprite (e.g. mid warp run) hides its icon too.
    const alpha = sprite.visible ? (onlyNow ? 1 : farIconAlpha(diam)) : 0;
    if (alpha <= 0) {
      icon.visible = false;
      return false;
    }
    icon.visible = true;
    icon.alpha = alpha;
    icon.tint = colour;
    icon.position.set(sprite.x, sprite.y);
    icon.rotation = sprite.rotation;
    icon.scale.set(FAR_ICON.sizePx / (icon.texture.width * scale));
    return onlyNow;
  }

  private sweep<K>(map: Map<K, IconRec>, g: number): void {
    for (const [k, rec] of map) {
      if (rec.gen === g) continue;
      rec.icon.destroy();
      rec.ring?.destroy();
      map.delete(k);
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.ships.clear();
    this.swarm.clear();
    this.swarmKeys.clear();
    this.structureKeys.clear();
    this.structureGhosts.destroy();
    this.baseBlips.destroy();
  }
}
