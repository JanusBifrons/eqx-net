/**
 * Machined art — the one place an entity sprite switches between today's
 * vector look and the Machined look: ships, drones, lingering hulls and scrap
 * (cross-faded sun frames), structures and asteroids (one lit frame).
 *
 * Each sprite key keeps its art handle; the handle is re-acquired only when
 * what it was built from changes (rare), so the per-frame check is a map
 * lookup and a few compares (invariant #14).
 */
import { factionLookVersion, LIVERY_EDGES, npcFactionDef, teamColorOf, teamEdgeOf, teamSigilOf, type LiveryEdge } from '../../../shared-types/factions.js';
import { isUnownedOwner } from '../../../shared-types/relations.js';
import { DEFAULT_FACTION_COLOR } from '../galaxy/galaxyTerritories.js';
import { allegianceOfKind } from '../../../shared-types/shipKinds.js';
import type { Container } from 'pixi.js';
import { decideArtSwap, type ArtSwap } from '../spriteUpdateDecisions.js';
import type { ArtHandle, ArtService } from './ArtService.js';
import { quarterTurns } from './bake.js';
import { MachinedFlatSprite } from './MachinedFlatSprite.js';
import { MachinedShipSprite } from './MachinedShipSprite.js';
import { hasTurrets } from './turretLayout.js';
import { isCapitalKindId } from './capitalKind.js';
import { DECK_ROAD_KIND } from '../../../core/structures/deckGateRoad.js';
import { structureStyleDrawer } from '../pixi/structureStyles.js';
import { roadLitArmsOf } from '../pixi/roadJoins.js';
import { DECK_LIT_LABEL } from '../pixi/structureMirrorFlip.js';

export interface ShipArtCtx {
  /** Null when the Machined look is off: everything draws today's look. */
  art: ArtService | null;
  /** Each sprite key's current art handle (deleted with the sprite). */
  handles: Map<string, ArtHandle>;
  /** The sun's world azimuth (Pixi space) the art was lit by. */
  sunAz: number;
  /** Machined turrets (new effects): ringed hull / deck bakes and baked guns. */
  turrets?: boolean;
  /** Ship livery treatment (`?livery=`, look R&D); absent = today's paint. */
  livery?: import('./fields.js').LiveryTreatment;
  /** Structure livery (on by default, `?structLivery=0` = off, owner's colours + sigil on
   *  structures; off by default until the owner signs the look off). */
  structLivery?: boolean;
  /** Structure style (`?restyle=a`, `structureStyles.ts`); absent = today's art. */
  structStyle?: string;
  /** Lit deck spike (`?deckLit=on`): a road bakes its carriageway (arm mask) into its art. */
  deckLit?: boolean;
}

/** The handle a ship should use now (re-acquired only on a kind/paint change).
 *  `dead`: a wreck piece's bake (no live lights; see `BakeJob`).
 *  `team`/`sigil`/`edge` (owner colours): with `actx.livery` set and a team
 *  given, the hull is liveried (sigil defaults to the team colour). The change check
 *  compares scalars only; the Livery object is built only on re-acquire. */
export function shipHandleFor(
  actx: ShipArtCtx, key: string, kindId: string, paint: number | undefined, dead = false, team?: number, sigil?: number, edge?: LiveryEdge,
): ArtHandle | null {
  if (!actx.art) return null;
  let h = actx.handles.get(key);
  const rings = actx.turrets === true && hasTurrets(kindId, false);
  const treat = team !== undefined ? actx.livery : undefined;
  const sig = sigil ?? team ?? 0;
  const lv = h?.job.type === 'ship' ? h.job.livery : undefined;
  const liveryChanged = treat === undefined
    ? lv !== undefined
    : lv === undefined || lv.treatment !== treat || lv.team !== team || lv.sigil !== sig || lv.edge !== edge;
  if (!h || h.stale === true || h.job.type !== 'ship' || h.job.id !== kindId || h.job.paint !== paint || (h.job.rings === true) !== rings || (h.job.dead === true) !== dead || liveryChanged) {
    h = actx.art.ship(kindId, paint, true, rings, dead, treat !== undefined && team !== undefined ? { treatment: treat, team, sigil: sig, ...(edge !== undefined ? { edge } : {}) } : undefined);
    actx.handles.set(key, h);
  }
  return h;
}

/** A structure's handle; its quarter turn is part of the bake.
 *  `owner` (the structure's owning player): with `actx.structLivery` on, the
 *  bake takes the owner's colours and sigil (`ownerLivery`), like ships;
 *  off, or with no owner, it is today's catalogue-colour bake.
 *  `id` (the entity id): with `actx.deckLit`, a styled road bakes its arm mask. */
export function structHandleFor(actx: ShipArtCtx, key: string, kindId: string, rot: number, owner?: string, id?: number): ArtHandle | null {
  if (!actx.art) return null;
  let h = actx.handles.get(key);
  const arms = actx.deckLit === true && id !== undefined && kindId === DECK_ROAD_KIND && structureStyleDrawer(actx.structStyle, kindId) !== undefined
    ? roadLitArmsOf(id) : undefined;
  const rings = actx.turrets === true && hasTurrets(kindId, true);
  const lv = actx.structLivery === true && owner !== undefined ? ownerLivery(owner) : undefined;
  const jl = h?.job.type === 'struct' ? h.job.livery : undefined;
  const liveryChanged = lv === undefined ? jl !== undefined : jl === undefined || jl.team !== lv.team || jl.sigil !== lv.sigil;
  if (!h || h.stale === true || h.job.type !== 'struct' || h.job.id !== kindId || (!h.job.lit && quarterTurns(h.job.rot ?? 0) !== quarterTurns(rot)) || (h.job.rings === true) !== rings || liveryChanged || h.job.style !== actx.structStyle || h.job.arms !== arms) {
    // The owner's team colour is the plan's accent; the livery adds bands + sigil slots.
    h = lv
      ? actx.art.struct(kindId, 1, rot, lv.team, true, rings, { team: lv.team, sigil: lv.sigil }, actx.structStyle, arms)
      : actx.art.struct(kindId, 1, rot, undefined, true, rings, undefined, actx.structStyle, arms);
    // A base's Capital never goes bare, like the pilot's own ship: past the
    // page budget it gets textures of its own. In a big base (sol-prime's
    // 154-structure military base) on-screen art fills a phone's pages and
    // the Capital, one of the last and biggest frames, failed "over the
    // texture memory budget" and drew the stand-in for good.
    if (kindId === CAPITAL_STRUCTURE_KIND) actx.art.prioritize(h);
    actx.handles.set(key, h);
  }
  return h;
}

/** The base's heart (`structureKinds`): its art is never left bare. */
const CAPITAL_STRUCTURE_KIND = 'capital';

/** A scrap piece's handle (parent ship kind + component). */
export function scrapHandleFor(actx: ShipArtCtx, key: string, parentKind: string, component: number): ArtHandle | null {
  if (!actx.art) return null;
  let h = actx.handles.get(key);
  if (!h || h.stale === true || h.job.type !== 'scrap' || h.job.id !== parentKind || h.job.component !== component) {
    h = actx.art.scrap(parentKind, component);
    actx.handles.set(key, h);
  }
  return h;
}

/** True when the sprite already shows this handle's art. */
function showsArt(sprite: Container | undefined, h: ArtHandle | null): boolean {
  if (sprite instanceof MachinedShipSprite) return h === null || sprite.art === h.ship;
  if (sprite instanceof MachinedFlatSprite) return h === null || sprite.art === h.struct;
  return false;
}

/** What to do with the cached sprite this frame. */
export function shipArtSwap(actx: ShipArtCtx, sprite: Container | undefined, h: ArtHandle | null): ArtSwap {
  return decideArtSwap(actx.art !== null, h ? h.state : null, showsArt(sprite, h));
}

/** A new sprite for a swap or a first build: Machined if its art is ready. */
export function buildArtShipSprite(h: ArtHandle | null, classic: () => Container): Container {
  if (h && h.state === 'ready') {
    if (h.ship) return new MachinedShipSprite(h.ship, h.job.type === 'ship' && isCapitalKindId(h.job.id));
    if (h.struct) {
      const s = new MachinedFlatSprite(h.struct);
      // Lit deck spike: the road's arm bake is drawn unmirrored (counterFlipStructureParts).
      if (h.job.type === 'struct' && h.job.arms !== undefined) (s.lit ?? s.body).label = DECK_LIT_LABEL;
      return s;
    }
  }
  return classic();
}

/** True for a sprite drawing the Machined look (either kind). */
export function isMachinedSprite(sprite: Container): boolean {
  return sprite instanceof MachinedShipSprite || sprite instanceof MachinedFlatSprite;
}

/** Per-frame: slide a Machined ship's light to match its rotation. */
export function updateArtShipLight(actx: ShipArtCtx, sprite: Container): void {
  if (sprite instanceof MachinedShipSprite) sprite.updateLight(actx.sunAz);
}

/** A faction's livery (team colour, sigil seed, section-edge shape), cached
 *  per owner id so the frame loop never re-hashes; the entry is allocated
 *  once on first sight. A change to the claimed looks (`factionLookVersion`)
 *  drops the cache, so a claim repaints that faction's ships. */
export interface OwnerLivery { team: number; sigil: number; edge: LiveryEdge }
const ownerLiveries = new Map<string, OwnerLivery>();
let ownerLiveriesVersion = factionLookVersion();
/** An ownerless base (capture 4E, `none:` owner) has no faction: every one
 *  wears the same neutral grey (the galaxy map's neutral-ground colour) and
 *  plain markings, never its old faction's colour or a hashed player slot. */
const UNOWNED_LIVERY: OwnerLivery = Object.freeze({ team: DEFAULT_FACTION_COLOR, sigil: 0, edge: LIVERY_EDGES[0]! });
export function ownerLivery(owner: string): OwnerLivery {
  if (isUnownedOwner(owner)) return UNOWNED_LIVERY;
  const v = factionLookVersion();
  if (v !== ownerLiveriesVersion) { ownerLiveries.clear(); ownerLiveriesVersion = v; }
  let l = ownerLiveries.get(owner);
  if (!l) { l = { team: teamColorOf(owner), sigil: teamSigilOf(owner), edge: teamEdgeOf(owner) }; ownerLiveries.set(owner, l); }
  return l;
}

/** A live swarm ship's art. Classic look: a patrol bakes its faction paint.
 *  Livery (`actx.livery`): the owner (faction, else the kind's allegiance)
 *  supplies team + sigil instead; cargo pods keep their tier colours. */
export function shipArtHandleForEntity(actx: ShipArtCtx, key: string, kind: string, faction: string | undefined): ReturnType<typeof shipHandleFor> {
  if (actx.livery !== undefined && kind !== 'cargo-pod') {
    const lv = ownerLivery(faction ?? allegianceOfKind(kind));
    return shipHandleFor(actx, key, kind, undefined, false, lv.team, lv.sigil, lv.edge);
  }
  return shipHandleFor(actx, key, kind, faction !== undefined ? npcFactionDef(faction)?.color : undefined);
}

/** A wreck piece's parent art: the bake its live hull wore (no new bake),
 *  so under a livery the owner resolves as `shipArtHandleForEntity` does
 *  (the entry's faction, else the kind's allegiance). A neutral "unknown
 *  owner" livery was a NEW capital bake (~10 s of forging), and the pieces
 *  drew as flat grey polygons until it landed. `dead` (a sub-cap's dead
 *  bake, `fx.deadArt`) keeps its own job. */
export function wreckArtHandleFor(actx: ShipArtCtx, key: string, kind: string, faction: string | undefined, dead: boolean): ReturnType<typeof shipHandleFor> {
  if (actx.livery === undefined) return shipHandleFor(actx, key, kind, undefined, dead);
  const lv = ownerLivery(faction ?? allegianceOfKind(kind));
  return shipHandleFor(actx, key, kind, undefined, dead, lv.team, lv.sigil, lv.edge);
}
