/**
 * Per-frame swarm-entity sprite update (asteroids + drones) — lifted
 * out of `PixiRenderer.update()`.
 *
 * Sprites are keyed by `swarm-${entityId}` so they can't collide with
 * playerIds in the shared `sprites` Map. Sleeping entries simply stop
 * receiving pose updates; the sprite stays parked at the last
 * server-shipped pose (no client-side dead reckoning).
 *
 * DRONES (kind=1) read the SINGLE per-frame display pose
 * `ColyseusClient.updateMirror` already resolved (one
 * `interpolateSwarmPose` per frame, written into `entry.x/y/angle` —
 * the same value the predWorld collision body, turret aim, and laser
 * beam use). Re-interpolating at render-`now` was a 2026-05-19 jitter
 * bug: the variable raf-jitter amplification made the sprite occupy
 * a different pose than the collision body/beam every frame.
 *
 * ASTEROIDS (kind=0) keep render-now interpolation off the poseRing —
 * they're locked/static server-side and `syncSwarmIntoPredWorld`
 * still poses their bodies from the raw decoded `entry.x/y`.
 *
 * Phase 4c — drones with rotating mounts get the same mount-cluster
 * treatment as player ships: turret sprites parented to the drone
 * body, rotated per-mount via `entry.mountAngles` from the slim
 * `snap.drones[]` slice. Legacy single-mount drone kinds have zero-
 * arc mounts so `applyMountAngles` is a no-op.
 */

import { npcFactionDef } from '../../../shared-types/factions.js';
import { isSpriteInView } from '../spriteUpdateDecisions.js';
import { FOG_LIVE, structureFog } from '../../sensors/sensorFogView.js';
import type { Container, Graphics } from 'pixi.js';
import type { RenderMirror } from '@core/contracts/IRenderer';
import { getShipKind, type WeaponMount } from '../../../shared-types/shipKinds';
import { getStructureKind } from '../../../shared-types/structureKinds';
import { wrapPi, rotateMountToward } from '../../../core/ai/WeaponMountController';
import {
  DAMAGE_FLASH_COLOR,
  buildShipGfxFromShape,
  shapeForKind,
  buildAsteroidGfx,
  buildDroneGfx,
  buildStructureGfx,
  buildScrapGfx,
  buildMinerRangeRingGfx,
  buildCapitalResourceText,
  buildBatteryChargeText,
  formatResources,
  buildEliteRingGfx,
} from './spriteBuilders.js';
import { buildBuildEtaText, buildEtaBaseY, formatBuildEta, fitBuildEtaLabel } from './buildEtaLabel.js';
import { applyStructureMirror, counterFlipStructureParts, uprightReadout } from './structureMirrorFlip.js';
import { BUILD_AWAITING_CLEAR_LABEL, isBuildAwaitingClear } from '../../structures/buildAwaitingClear.js';
import { buildChargeTelegraph, updateChargeTelegraph, type ChargeTelegraph } from './chargeTelegraph.js';
import type { Text } from 'pixi.js';
/** A store's charge readout, with the numbers it last showed (change check). */
type BatteryText = Text & { shownStored?: number; shownMax?: number };
import { minerRangeForKind } from '../minerRangeRing.js';
import {
  buildArtShipSprite, isMachinedSprite, scrapHandleFor, shipArtSwap, structHandleFor,
  updateArtShipLight, shipArtHandleForEntity,
} from '../art/shipArtSprites.js';
import { MachinedShipSprite } from '../art/MachinedShipSprite.js';
import {
  interpolateSwarmPose,
} from '../../net/swarmInterpolation';
import { resolveEntityDisplayPose } from '../../net/swarmDisplayPose';
import { wreckSourceKindOf } from '../../net/wreckRootSource';
import { mainThreadNowMs } from '../mainThreadNow.js';
import { WreckPieceSprite, coolWreckInfo, wreckPieceSpeckColor } from './wreckArt.js';
import { wreckGunArts, wreckPieceArtHandle, wreckPieceArtOf } from './wreckPieceArtHandle.js';
import { buildRockPieceArt, classicRockTint, isRockWreck } from './rockPieceArt.js';
import { isFieldRockMesh } from '../field/CutFieldLayer.js';
import { placedRockMeshData } from '../field/placedRockMesh.js';

/** S2b: an empty wreck map for frames whose mirror carries none. */
const NO_WRECKS: ReadonlyMap<number, unknown> = new Map();

import type { SpriteBuildSig, SwarmSpriteCtx } from './swarmSpriteCtx.js';
import { RIG_TICKS_PER_SEC, type StructureRigView } from './structureRigs.js';
import { cullRadiusForStructure, underZForStructure } from './structureDeckZones.js';
import { hasBodyStatus, updateSocketNubs } from './structureSocketNubs.js';
import { syncRoadJoins } from './roadJoins.js';
import { holoRingOut, isUnderConstruction, syncStructureHologram } from './structureHologram.js';
export type { SpriteBuildSig, SwarmSpriteCtx };

/** Module-scope scratch for a structure's per-mount arc-local angles passed
 *  into `applyMountAngles`. Structures carry exactly ONE mount today (the
 *  turret 'barrel' / the miner 'drill'), but the array is shaped to the
 *  catalogue mount list and CLEARED per structure (`.length = 0` then push)
 *  so a prior structure's angle can never contaminate the next (invariant
 *  #14 — no per-frame allocation; reused in place). */
const _structureMountAngles: number[] = [];
/** A defence structure's drawn barrel eases toward the server's angle this
 *  much faster than its traverse, so it catches up within a turret tick. */
const SERVER_AIM_CATCH_UP = 1.5;

/** Shared frozen empty mount-list. `?? EMPTY_MOUNTS` is the fallback for a
 *  kind with no mounts (capital / connector / solar structures, mountless
 *  drone kinds) — it avoids allocating a fresh `[]` literal every frame in
 *  this render-loop hot path (invariant #14). */
const EMPTY_MOUNTS: readonly WeaponMount[] = [];

/** Drone sprite → its charge telegraph (weak: dies with the sprite). */
const chargeTelegraphs = new WeakMap<Container, ChargeTelegraph>();
/** P4a — a named elite's gold ring, created lazily the first frame the sprite
 *  is known to be an elite (once per sprite, #14), then shown/hidden. */
const eliteRings = new WeakMap<Container, Graphics>();

/** A6 — fresh wreckage glows hot and cools to its own colour over this long. */
export const SCRAP_COOL_MS = 5000;
/** When each scrap sprite was first drawn (dies with the sprite). */
const scrapBorn = new WeakMap<Container, number>();
/** The heat tint of wreckage `ageMs` after it broke off: hot orange easing to
 *  none (undefined = cool). Pure; allocation-free. */
export function scrapHeatTint(ageMs: number): number | undefined {
  if (!(ageMs >= 0) || ageMs >= SCRAP_COOL_MS) return undefined;
  const h = 1 - ageMs / SCRAP_COOL_MS, k = h * h;
  const g = Math.round(255 - (255 - 0x7a) * k), b = Math.round(255 - (255 - 0x30) * k);
  return (0xff << 16) | (g << 8) | b;
}

// Classic-look rocks: `classicRockTint` (rockPieceArt.ts, shared with a cut
// rock's pieces). W3: it used to be set once at build, and the reset below
// wiped it every frame.

export function updateSwarmSprites(mirror: RenderMirror, ctx: SwarmSpriteCtx): void {
  // Base platforms: the deck floor follows the plate set (one version compare per frame).
  ctx.deckPlates?.sync(mirror.deckPlates, ctx.fxNowMs, ctx.viewBounds, ctx); // + gate approach strobe (effect time); ctx = lit deck view
  // Slice 31: road joins, rebuilt only when a road or gate changed.
  if (ctx.socketNubs === true) syncRoadJoins(mirror.structures, mirror.swarm);
  if (!mirror.swarm) return;
  const now = performance.now();
  // Pose-ring arrivals are main-thread stamps: interpolate on that clock.
  const poseNow = mainThreadNowMs(mirror, now);
  const fxNow = ctx.fxNowMs ?? now; // game-speed presentation clock (wreck glow / death clock)
  const slewDtSec = ctx.slewDtSec; // P3.8 — structure-mount slew rate input
  const wreckDescs = mirror.wrecks;
  ctx.wrecks?.setField(mirror.wreckField ?? null); // value-compared: no-op unless the field changed
  ctx.wrecks?.retain(wreckDescs ?? NO_WRECKS);
  ctx.wreckArt?.retain(wreckDescs ?? NO_WRECKS);
  const rigs = ctx.structureRigs; // restyle 2c (on unless `?rigs=0`); undefined = off
  rigs?.begin();
  if (rigs !== undefined && ctx.cameraScale !== undefined) rigs.zoom = ctx.cameraScale; // 3e: pulse sized like a cable's
  // Aiming rig parts (solar panels) face the sector's sun: the art light rig's.
  if (rigs !== undefined) { rigs.sunAz = ctx.art.art !== null ? ctx.art.sunAz : undefined; rigs.ships = mirror; } // D3: bay words read the ships
  // External spin clocks (the Ancients' gate rings) read the sector and game time.
  if (rigs !== undefined) { rigs.clockFrame.sectorKey = ctx.sectorKey ?? null; rigs.clockFrame.fxNowMs = fxNow; }
  // Restyle 2e: rig clips run on the client tick clock against their server
  // start tick (no clock in tests / before welcome: the fx clock, in ticks).
  const rigTick = mirror.rigTick ?? fxNow / (1000 / RIG_TICKS_PER_SEC);
  for (const [entityId, entry] of mirror.swarm) {
    // S2b: a wreck piece is drawn only once its wreck's descriptor is known
    // (its geometry comes from it); until then it has no sprite at all.
    if (entry.kind === 4 && (entry.wreckId === undefined || wreckDescs === undefined || !wreckDescs.has(entry.wreckId) || ctx.wrecks === undefined)) continue;
    const spriteKey = `swarm-${entityId}`;
    if (entry.fieldKey !== undefined) ctx.fieldRocks?.noteAwake(entry.fieldKey);
    let sprite = ctx.sprites.get(spriteKey);
    // A ship killed by an event shell is still drawn alive until the drawn
    // shell reaches it (ColyseusClient deferred kills): its new wreck's
    // pieces get no sprite until then (pieces already drawn stay).
    if (entry.kind === 4 && sprite === undefined && mirror.wreckRevealFromTick !== undefined) {
      const deathTick = wreckDescs!.get(entry.wreckId!)!.deathTick;
      if (deathTick !== undefined && deathTick >= mirror.wreckRevealFromTick) continue;
    }
    ctx.seenScratch.add(spriteKey);
    // Equinox Phase 3 #20 — a recycled entityId can flip kind (a destroyed
    // structure's slot reused by a new drone). The sprite is cached by entityId;
    // if the kind changed since it was built, the cached visual is the WRONG
    // type — tear it down (sprite + barrel cluster + slew state) so the create
    // path below rebuilds it. Without this the drone renders as the connector/
    // turret it recycled.
    // Campaign 3.2 (review B4) — the rebuild guard compares the FULL build
    // signature, not just the pose-core kind: a recycled id that stays the
    // same kind but flips SUBTYPE (connector→turret, fighter→heavy, another
    // scrap componentIndex) or radius is equally the wrong picture.
    const sig = ctx.spriteBuildSigs.get(spriteKey);
    if (
      sprite &&
      (ctx.spriteKinds.get(spriteKey) !== entry.kind ||
        sig === undefined ||
        sig.shipKind !== (entry.shipKind ?? null) ||
        sig.componentIndex !== (entry.componentIndex ?? 0) ||
        sig.radius !== entry.radius ||
        sig.wreckId !== (entry.wreckId ?? 0) ||
        sig.fieldKey !== (entry.fieldKey ?? -1))
    ) {
      ctx.shipContainer.removeChild(sprite);
      ctx.mountVisuals.removeShip(spriteKey);
      ctx.structureMountAngles.delete(spriteKey);
      ctx.spriteBuildSigs.delete(spriteKey);
      sprite.destroy({ children: true });
      ctx.sprites.delete(spriteKey);
      sprite = undefined;
    }
    // Machined art: each kind swaps to its Machined sprite once the art is
    // ready (A3 drones, A4 structures / scrap). A patrol bakes in its
    // faction's paint (tinting a lit sprite would muddy it); structures bake
    // their turn so the sun stays put. Rocks draw the field rock shader.
    const artHandle = !ctx.art.art
      ? null
      : entry.kind === 1 && entry.shipKind
        ? shipArtHandleForEntity(ctx.art, spriteKey, entry.shipKind, entry.faction)
        : entry.kind === 2 && entry.shipKind
          ? structHandleFor(ctx.art, spriteKey, entry.shipKind, -entry.angle, ctx.art.structLivery === true ? mirror.structures?.get(entityId)?.owner : undefined, entityId)
          : entry.kind === 3 && entry.shipKind
            ? scrapHandleFor(ctx.art, spriteKey, entry.shipKind, entry.componentIndex ?? 0)
            : null;
    // S3: a wreck piece draws its PARENT kind's baked art. A capital's is the
    // handle the live hull used (no re-bake); a sub-cap's is the parent's DEAD
    // bake (`fx.deadArt`: no glowing robot core, canopy, engines or running
    // lights; take 10 review, "keeps the robot's glowing eye"). Swap the plain
    // piece once it is ready. Under a livery the owner is the descriptor's
    // (the live hull's livery), so the capital's bake is the one it wore.
    const wreckDesc = entry.kind === 4 ? wreckDescs!.get(entry.wreckId!)! : undefined;
    // By its SOURCE: a rock's or a structure's wreck has no ship kind (its wire shipKind byte is junk) and no ship art.
    const wreckShip = wreckDesc !== undefined && wreckSourceKindOf(wreckDesc.parentKind) === 'ship';
    const wreckRock = isRockWreck(wreckDesc);
    const wreckParent = wreckDesc !== undefined ? (wreckShip ? entry.shipKind ?? wreckDesc.parentKind : wreckDesc.parentKind) : '';
    // A structure's piece wears the structure's own bake (its root's kind, at the live structure's turn: `wreckPieceArtHandle`).
    const wreckSrc = wreckDesc !== undefined && !wreckShip && !wreckRock ? ctx.wrecks!.sourceOf(entry.wreckId!) : undefined; // no alloc (a rock's keys a string: build time only)
    const wreckArtHandle = wreckDesc !== undefined ? wreckPieceArtHandle(ctx.art, spriteKey, wreckDesc, wreckParent, entry.faction, wreckSrc, -entry.angle) : null;
    const pieceArt = wreckPieceArtOf(wreckArtHandle);
    // A rock's piece draws the uncut rock's surface (the field rock shader,
    // in the root rock's rest frame); built once, no bake to wait for.
    const pieceRock = wreckRock ? ctx.wrecks!.rockOf(entry.wreckId!) : undefined;
    if (
      sprite instanceof WreckPieceSprite &&
      pieceArt !== null && sprite.art !== pieceArt
    ) {
      ctx.shipContainer.removeChild(sprite);
      ctx.spriteBuildSigs.delete(spriteKey);
      sprite.destroy({ children: true });
      ctx.sprites.delete(spriteKey);
      sprite = undefined;
    }
    if (sprite && artHandle && shipArtSwap(ctx.art, sprite, artHandle) !== 'keep') {
      ctx.shipContainer.removeChild(sprite);
      ctx.mountVisuals.removeShip(spriteKey);
      ctx.spriteBuildSigs.delete(spriteKey);
      sprite.destroy({ children: true });
      ctx.sprites.delete(spriteKey);
      sprite = undefined;
    }
    if (!sprite) {
      if (entry.kind === 1) {
        // Drones use the same procedural shape as player ships of that
        // kind, so a Heavy drone visibly reads as a Heavy. Falls back
        // to the legacy magenta dart silhouette when the wire didn't
        // carry a kind (older snapshots / pre-v2 packets).
        const sk = entry.shipKind;
        sprite = sk
          ? buildArtShipSprite(artHandle, () => buildShipGfxFromShape(shapeForKind(sk)))
          : buildDroneGfx(entry.radius);
        // A kind with a CHARGE weapon gets its (hidden) charge telegraph,
        // built once here and driven per frame from `entry.chargingMask`.
        const tele = buildChargeTelegraph(entry.shipKind, entry.radius);
        if (tele !== null) {
          sprite.addChild(tele.root);
          chargeTelegraphs.set(sprite, tele);
        }
      } else if (entry.kind === 2) {
        // Structures (pose-core kind 2): a per-subtype tinted polygon read from
        // the shared shipKind byte (structures plan, Phase 2).
        const stKind = entry.shipKind, stRadius = entry.radius;
        sprite = buildArtShipSprite(artHandle, () => buildStructureGfx(stKind, stRadius, 1, ctx.art.structStyle));
        // Decks ships fly over (pad chambers, the gate's light pool, roads) sit in a floor band.
        const underZ = underZForStructure(stKind);
        if (underZ !== null) sprite.zIndex = underZ;
        // WS-4 Phase 5 (R2.16) — a Miner shows a faint dashed mining-range ring
        // at its `miningRange` radius. Built HERE (the once-per-sprite create
        // path, invariant #14 — never per-frame) and parented to the body so it
        // tracks the structure. Only the Miner has a miningRange; others skip.
        const miningRange = minerRangeForKind(entry.shipKind);
        if (miningRange) sprite.addChild(buildMinerRangeRingGfx(miningRange));
        // WS-9 (R2.12) — the Capital shows its mineral bank as a world-space
        // number below the body. Built ONCE here (invariant #14).
        if (entry.shipKind === 'capital') sprite.addChild(buildCapitalResourceText(entry.radius));
        // Phase-1 issue 7 — a power store (Battery, Battery Bank) shows its
        // stored power as a world-space number (the doc's "actual numbers for
        // the stored capacity"). Not with the new look on: its cells light
        // up on the body instead (socket-nub overlay, Stage 4 F1 step C).
        if ((getStructureKind(entry.shipKind).powerStorageCapacity ?? 0) > 0 && !(ctx.socketNubs === true && hasBodyStatus(entry.shipKind))) {
          sprite.addChild(buildBatteryChargeText(entry.radius));
        }
        // Phase-1 issue 2 — every structure carries an (initially empty)
        // build-ETA countdown child, shown only while it's an unbuilt blueprint.
        sprite.addChild(buildBuildEtaText(entry.radius));
      } else if (entry.kind === 3) {
        // Scrap (pose-core kind 3, scrap-on-death): one component of a dead
        // ship. Renders that component's recentred sub-shapes from the parent
        // ship-kind (entry.shipKind) + componentIndex, so the piece looks like
        // the part it broke off. Pose path below reads the resolved
        // single-per-frame pose (the drone kinematic-follower branch) so the
        // sprite matches the predWorld collision body (Phase-5 desync fix).
        const parentKind = entry.shipKind, component = entry.componentIndex ?? 0;
        sprite = buildArtShipSprite(artHandle, () => buildScrapGfx(parentKind, component));
        // A6 — wreckage starts hot (loot pods ride this channel too: they don't).
        if (parentKind !== 'cargo-pod') scrapBorn.set(sprite, now);
      } else if (entry.kind === 4) {
        // Capital wreck piece (S2b/S3): its shape from the shared deterministic
        // geometry (the server's body is built from the same), textured with
        // the dead ship's own baked art once ready (else the plain polygon),
        // its cut edges glowing from the wreck's death tick. Built once per
        // piece; the first piece of a fresh wreck plays the break-up.
        const desc = wreckDescs!.get(entry.wreckId!)!;
        const pieces = ctx.wrecks!.geometryFor(desc);
        const index = entry.componentIndex ?? 0;
        const g = pieces?.[index];
        if (pieces == null || g === undefined) continue; // unusable descriptor / bad index: not drawn
        const pose = resolveEntityDisplayPose(entry, ctx.swarmPoseScratch);
        const info = ctx.wreckArt !== undefined
          ? ctx.wreckArt.infoFor(desc, pieces, index, pose, entry.firstTick ?? entry.lastUpdateTick, fxNow) // age at first receipt, not this (maybe stalled) frame
          : coolWreckInfo(desc);
        if (wreckRock && pieceRock === undefined) continue; // rock piece without its rock: not drawn
        sprite = new WreckPieceSprite(
          g, wreckParent, pieceArt, info, index, pieceRock !== undefined ? buildRockPieceArt(g, pieceRock, ctx.fieldRocks ?? null) : null,
          pieceArt !== null ? wreckPieceSpeckColor(wreckParent, wreckArtHandle!.job) : null, wreckShip ? null : wreckSrc ?? ctx.wrecks!.sourceOf(entry.wreckId!) ?? null,
          pieceArt !== null ? wreckGunArts(ctx.art, wreckArtHandle, wreckShip, wreckShip ? wreckParent : wreckSrc?.structure?.k) : null, wreckShip ? ctx.wrecks!.rootOf(entry.wreckId!)?.aim : undefined, // its guns and their last aim (build time)
        );
      } else {
        // An awake cut-field rock keeps its cut shape and rock surface; a
        // placed rock draws the same field rock shader from its own outline.
        const fr = ctx.fieldRocks;
        const field = fr === undefined ? null
          : entry.fieldKey !== undefined ? fr.buildRockSprite(entry.fieldKey)
          : fr.buildRockMesh(placedRockMeshData({ shape: entry.shapeSeed ?? 0, r: entry.radius, res: entry.asteroidResource }));
        // No field layer (headless tests) or no chunk: the plain polygon,
        // resource-tinted in the per-frame tint block below (the one tint site).
        sprite = field ?? buildAsteroidGfx(entry.shapeSeed ?? 0, entry.radius);
      }
      ctx.shipContainer.addChild(sprite);
      ctx.sprites.set(spriteKey, sprite);
      ctx.spriteKinds.set(spriteKey, entry.kind); // #20 — track kind for recycle detection
      // Campaign 3.2 — full build signature (create-path alloc only, #14).
      ctx.spriteBuildSigs.set(spriteKey, {
        shipKind: entry.shipKind ?? null,
        componentIndex: entry.componentIndex ?? 0,
        radius: entry.radius,
        wreckId: entry.wreckId ?? 0,
        fieldKey: entry.fieldKey ?? -1,
      });
    }
    // Drones (kind 1) AND scrap (kind 3): read the already-resolved
    // single-per-frame pose that `ColyseusClient.updateMirror` wrote (the
    // kinematic-follower path — so the sprite matches the predWorld collision
    // body, one-pose-per-frame). Asteroids (0) + structures (2): render-now
    // interpolation off the poseRing (they are static server-side — see the
    // file docstring).
    let structMirrored = false; // build mirror (4C), set for structures below
    let structCluster: Container | null = null;
    const lerped = entry.kind === 1 || entry.kind === 3 || entry.kind === 4
      ? resolveEntityDisplayPose(entry, ctx.swarmPoseScratch)
      : interpolateSwarmPose(entry, poseNow, ctx.swarmPoseScratch);
    sprite.x = lerped.x;
    sprite.y = -lerped.y;
    // A3 — off-screen structures are not drawn (static: the bounding radius is a safe margin; barrels hide with it).
    const sFog = entry.kind === 2 ? structureFog(mirror, entityId) : FOG_LIVE; // sensors S8: not live = memory draws it (or nothing)
    if (entry.kind === 2) sprite.visible = sFog === FOG_LIVE && isSpriteInView(sprite.x, sprite.y, cullRadiusForStructure(entry.shipKind, entry.radius), ctx.viewBounds);
    // W2a — an NPC on its warp run is out of the world: hidden (WarpFx draws
    // the departure from its spool pose), like a remote pilot's ship.
    else if (entry.kind === 1) sprite.visible = entry.warp !== 2;
    sprite.rotation = -lerped.angle;
    if (entry.kind === 1 || entry.kind === 3) updateArtShipLight(ctx.art, sprite); // ships + tumbling scrap
    else if (entry.kind === 4 && sprite instanceof WreckPieceSprite) {
      if (ctx.cameraScale !== undefined) sprite.setFarZoom(ctx.cameraScale, ctx.wreckFarLayer ?? null); // far-zoom LOD (before update)
      sprite.update(fxNow, ctx.art.sunAz); // S3 light frame + cut-edge glow (game clock)
      // A held dying hull hands over to its pieces the frame ALL of them are
      // drawn; until then the hold hides the ones that have arrived (so it is
      // shown again here every frame). Sub-capital debris (permanent, ~100×
      // as many) is not drawn off screen; a capital wreck keeps today's
      // behaviour (every piece drawn).
      sprite.visible = sprite.info.profile === 'capital' || isSpriteInView(sprite.x, sprite.y, entry.radius, ctx.viewBounds);
      if (ctx.dyingHulls !== undefined) {
        const desc = wreckDescs!.get(entry.wreckId!)!;
        const total = ctx.wrecks!.geometryFor(desc)?.length ?? 0;
        ctx.dyingHulls.notePiece(wreckParent, entry.wreckId!, total, sprite);
      }
    }
    if (entry.kind === 1) {
      // The charge telegraph (game clock, #20): the robot's ring + line, or a
      // glow on each charging gun. Kept above the guns while it shows.
      const tele = chargeTelegraphs.get(sprite);
      if (tele !== undefined) {
        const mask = entry.chargingMask ?? 0;
        if (mask !== 0 && sprite.children[sprite.children.length - 1] !== tele.root) sprite.addChild(tele.root);
        // A full charge holds until its gun's shot shows (drawn a display
        // delay after the mask clears): read the guns' last shots then.
        if (mask !== 0 || tele.prevMask !== 0 || tele.heldMask !== 0) ctx.mountVisuals.lastShotsMs(spriteKey, tele.mountIds, tele.shotMs);
        updateChargeTelegraph(tele, mask, entry.chargeStartTick, entry.lastUpdateTick, fxNow, entry.displayMountAngles ?? entry.mountAngles, entry.chargeOffsets, tele.shotMs);
      }
      // P4a — a named elite wears a slowly-pulsing gold ring.
      let ring = eliteRings.get(sprite);
      if (entry.eliteName !== undefined && ring === undefined) {
        ring = buildEliteRingGfx(entry.radius);
        sprite.addChild(ring);
        eliteRings.set(sprite, ring);
      }
      if (ring !== undefined) {
        ring.visible = entry.eliteName !== undefined;
        if (ring.visible) ring.alpha = 0.7 + 0.3 * Math.sin(now / 400);
      }
    }
    if (entry.kind === 1 && entry.shipKind) {
      ctx.mountVisuals.ensureForShip(spriteKey, entry.shipKind, sprite);
      const swarmKind = getShipKind(entry.shipKind);
      const swarmMounts = swarmKind.mounts ?? EMPTY_MOUNTS;
      if (swarmMounts.length > 0) {
        ctx.mountVisuals.applyMountAngles(spriteKey, swarmMounts, entry.displayMountAngles ?? entry.mountAngles);
      }
    } else if (entry.kind === 2) {
      // Build mirror (4C): flip in the local frame before the rig follows it.
      structMirrored = applyStructureMirror(sprite, mirror.structures?.get(entityId)?.mirror === true);
      ctx.deckPlates?.note(entityId, entry.shipKind, lerped.x, lerped.y, lerped.angle, isUnderConstruction(mirror.structures?.get(entityId)), sFog); // floor paint (none while building) + gate lights; S8 fog
      // Restyle 2c: pose the structure's rig (visible structures only); its
      // parts hang off this sprite and `shipContainer` (structureRigs.ts).
      let rigView: StructureRigView | null = null;
      if (rigs !== undefined) {
        if (sprite.visible) {
          const row = mirror.structures?.get(entityId);
          rigView = rigs.update(spriteKey, entry.shipKind, sprite, lerped.x, lerped.y, lerped.angle, row?.rigClip, rigTick, row);
        } else rigs.hide(spriteKey);
      }
      // 0d slice 10: socket nubs, redrawn only when the used sockets change.
      if (ctx.socketNubs === true && sprite.visible) updateSocketNubs(sprite, entry.shipKind, mirror.structures?.get(entityId), rigTick, entityId);
      // Structures (turret 'barrel' / miner 'drill') carry a mounts entry in
      // the catalogue but NO mountAngles on any wire — the snapshot
      // `structures[]` slice ships only turretTargetId / miningTargetId. So
      // the barrel angle is DERIVED here from the target id + that target
      // entity's resolved pose, and aimed via the SAME pure controller +
      // Y-flip the player/drone mounts use (Invariant #12 consistency).
      const sk = getStructureKind(entry.shipKind);
      const structMounts = sk.mounts ?? EMPTY_MOUNTS;
      const mountCluster = ctx.mountVisuals.ensureForMounts(spriteKey, sk.id, structMounts, sk.color, sprite);
      structCluster = mountCluster;
      // A pop-up turret's mount rides its rig's slide part (angle unchanged, #12).
      if (rigView !== null) rigView.placeMount(mountCluster);
      if (structMounts.length > 0) {
        const st = mirror.structures?.get(entityId);
        const targetId = st?.turretTargetId ?? st?.miningTargetId;
        // B2 — an NPC turret can aim at a player ship (no swarm entity).
        const targetEntry = targetId !== undefined
          ? mirror.swarm.get(targetId)
          : st?.turretTargetPlayerId !== undefined
            ? mirror.ships.get(st.turretTargetPlayerId)
            : undefined;
        _structureMountAngles.length = 0;
        // Body pose = the resolved sprite pose (game-space, from `lerped`).
        const bodyX = lerped.x;
        const bodyY = lerped.y;
        const bodyAngle = lerped.angle;
        // P3.8 — persistent SLEWED arc-local angle per mount, created once + reused
        // (invariant #14). The barrel SLEWS toward its target via the shared
        // `rotateMountToward` instead of SNAPPING in one frame — the user's
        // "structures place at a weird angle then snap to the right position":
        // a blueprint turret/miner has no target so the barrel sits at base
        // (arc-local 0, "up"); the instant it acquired one it jumped to the
        // bearing. Now it eases over `rotationSpeed * dt`. No target ⇒ slew back
        // to base (0).
        let slew = ctx.structureMountAngles.get(spriteKey);
        if (!slew) {
          slew = [];
          for (let i = 0; i < structMounts.length; i++) slew.push(0);
          ctx.structureMountAngles.set(spriteKey, slew);
        }
        // Coastal defences — a DEFENCE structure's guns are aimed by the
        // server's fire control (per-mount targets, lead, traverse) and their
        // angles ride the snapshot (`row.mountAngles`; the server is the only
        // writer, #12): ease toward those, a little faster than the traverse so
        // the drawn barrel never lags a 100 ms turret tick. Only the Miner's
        // drill still aims from its target here.
        const serverAngles = sk.weaponRange !== undefined ? st?.mountAngles : undefined;
        const defence = sk.weaponRange !== undefined;
        for (let i = 0; i < structMounts.length; i++) {
          const mount = structMounts[i]!;
          // Desired bearing in the mount's arc-local frame (canonical aim
          // convention forward = +y, right = +x ⇒ worldBearing = atan2(-dx, dy)),
          // or 0 (base) with no target. `rotateMountToward` clamps to the arc +
          // limits per-frame travel; `applyMountAngles` draws -(baseAngle+arc).
          let desiredArc = 0;
          if (defence) {
            desiredArc = serverAngles !== undefined && i < serverAngles.length ? serverAngles[i]! : 0;
            const nextArc = rotateMountToward(slew[i] ?? 0, desiredArc, mount, slewDtSec * SERVER_AIM_CATCH_UP);
            slew[i] = nextArc;
            _structureMountAngles.push(nextArc);
            continue;
          }
          if (targetEntry) {
            // Mount pivot in world space (structure mounts sit at the body
            // centre, localX=localY=0, but compute generally for correctness).
            const cosA = Math.cos(bodyAngle);
            const sinA = Math.sin(bodyAngle);
            const mountWorldX = bodyX + (mount.localX * cosA - mount.localY * sinA);
            const mountWorldY = bodyY + (mount.localX * sinA + mount.localY * cosA);
            const dx = targetEntry.x - mountWorldX;
            const dy = targetEntry.y - mountWorldY;
            const worldBearing = Math.atan2(-dx, dy);
            desiredArc = wrapPi(worldBearing - bodyAngle - mount.baseAngle);
          }
          const nextArc = rotateMountToward(slew[i] ?? 0, desiredArc, mount, slewDtSec);
          slew[i] = nextArc;
          _structureMountAngles.push(nextArc);
        }
        // Off screen: the slew above keeps running (it comes back in view at
        // the same angle) but the hidden guns are not re-posed or animated.
        if (sprite.visible) ctx.mountVisuals.applyMountAngles(spriteKey, structMounts, _structureMountAngles);
      }
    }
    // Damage flash + beam-hit tint (both render as the damage colour so
    // a drone clearly registers a hit even when no beam is currently on it).
    // A capital never washes its whole hull red: a fighter's bolt on a 5,000 u
    // battleship read as the battleship itself flashing (review 2026-11-07).
    const capital = entry.kind === 1 && entry.shipKind !== undefined && getShipKind(entry.shipKind).sizeClass === 'capital';
    const flashing = !capital && (
      mirror.damagedShips?.has(spriteKey) ||
      ctx.localHitTargets.has(spriteKey) ||
      ctx.remoteHitTargets.has(spriteKey));
    if (sprite instanceof WreckPieceSprite && sprite.artFlash) {
      // Sub-cap debris: the flash goes on the dead art only (never brighter
      // than dead, and the warm glow keeps its own colour; round-2 review).
      sprite.setHitTint(flashing ? DAMAGE_FLASH_COLOR : 0xffffff);
    } else if (flashing) {
      sprite.tint = DAMAGE_FLASH_COLOR;
    } else {
      // v4 M2 — a patrol ship wears its faction's colour (set here, the one
      // tint site, so the reset below a hit can't wipe it).
      // A Machined patrol has its faction paint baked in, so it stays untinted.
      const fc = entry.kind === 1 && entry.faction !== undefined && !(sprite instanceof MachinedShipSprite)
        ? npcFactionDef(entry.faction)?.color
        : entry.kind === 0 && !isMachinedSprite(sprite) && !isFieldRockMesh(sprite)
          ? classicRockTint(entry.asteroidResource)
          : entry.kind === 3
            ? scrapHeatTint(now - (scrapBorn.get(sprite) ?? -Infinity))
            : undefined;
      const tint = fc ?? 0xffffff;
      // A wreck piece's tint is white unless hit: write it only on a change,
      // so settled debris does no per-frame tint work (sub-cap slice 4).
      if (entry.kind !== 4 || sprite.tint !== tint) sprite.tint = tint;
    }
    // Base loop 3O — a blueprint (not yet built) draws as a cyan hologram that
    // a print line fills in with its build fraction (structureHologram.ts);
    // the fill-bar (ConnectorRenderer) shows the number, or (build ring on, the default) a progress hexagon (buildRing.ts).
    // Off screen (hidden by the A3 view test) none of this shows: skip the
    // hologram and readout child scans until it scrolls back into view.
    if (entry.kind === 2 && sprite.visible) {
      const st = mirror.structures?.get(entityId);
      syncStructureHologram(sprite, entry.shipKind, entry.radius, ctx.art.structStyle, st, now, ctx.buildRing === true ? ctx.cameraScale ?? 1 : 0);
      // WS-9 (R2.12) — update the Capital's mineral readout on CHANGE only (no
      // per-frame Text re-raster). Tagged child; capitals only, so the lookup is rare.
      if (entry.shipKind === 'capital') {
        const capText = sprite.getChildByLabel('capitalResource') as Text | null;
        if (capText) {
          const next = st?.minerals !== undefined ? formatResources(st.minerals) : '';
          if (capText.text !== next) capText.text = next;
          if (next !== '') uprightReadout(sprite, capText, entry.radius + 4);
        }
      }
      // Phase-1 issue 2 — the in-world build-ETA countdown (CHANGE-only update;
      // the 1 Hz pulse re-supplies etaMs so the seconds tick without per-frame
      // re-raster). Empty once built.
      const etaText = sprite.getChildByLabel('buildEta') as Text | null;
      if (etaText) {
        // A finished blueprint with a ship inside waits to turn solid: say so.
        const nextEta = !st || st.built ? '' : isBuildAwaitingClear(st) ? BUILD_AWAITING_CLEAR_LABEL : formatBuildEta(st.etaMs);
        if (etaText.text !== nextEta) etaText.text = nextEta;
        // Readable on a phone: a constant on-screen size at any zoom.
        if (nextEta !== '' && ctx.cameraScale !== undefined) fitBuildEtaLabel(etaText, ctx.cameraScale, sprite.scale.y);
        // Upright and above the body on screen, whatever the structure's angle.
        if (nextEta !== '') uprightReadout(sprite, etaText, holoRingOut.labelY < 0 ? holoRingOut.labelY : buildEtaBaseY(entry.radius)); // above the hexagon, if any
      }
      // Phase-1 issue 7 — a power store's stored-power number (CHANGE-only).
      if ((getStructureKind(entry.shipKind).powerStorageCapacity ?? 0) > 0) {
        const batText = sprite.getChildByLabel('batteryCharge') as BatteryText | null;
        if (batText) {
          // Compare the rounded numbers first; build the string only on a change (#14).
          const has = st?.storedPowerMax !== undefined && st.storedPowerMax > 0;
          const stored = has ? Math.round(st.storedPower ?? 0) : -1;
          const max = has ? Math.round(st.storedPowerMax!) : -1;
          if (batText.shownStored !== stored || batText.shownMax !== max) {
            batText.shownStored = stored;
            batText.shownMax = max;
            batText.text = has ? `${stored}/${max}` : '';
          }
          if (has) uprightReadout(sprite, batText, entry.radius + 4);
        }
      }
    }
    if (entry.kind === 2) {
      sprite.alpha = 1;
      // Build mirror (4C): readouts and guns stay unmirrored on screen.
      if (structMirrored) counterFlipStructureParts(sprite, structCluster);
    }
    // Sleeping entries stop interpolating; their pose is whatever the
    // server last shipped.
  }
  rigs?.sweep(); // free the rigs of structures gone this frame
}
