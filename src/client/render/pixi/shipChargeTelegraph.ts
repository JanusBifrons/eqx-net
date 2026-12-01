/**
 * A pilot's or AI-flown hull's charge telegraph (the railgun's slot fill and
 * glow): THE drone telegraph (`chargeTelegraph.ts`), driven from the ship's
 * mirror entry (`chargingMask` / `chargeStartTick` / `chargeOffsets`, decoded
 * by `net/shipChargeSync.ts`), so a player's rail battleship charges on every
 * screen exactly like an NPC's. Game clock (#20), allocation-free per frame
 * (#14): built once per sprite, on its first charge.
 */
import type { Container } from 'pixi.js';
import type { ShipRenderState } from '@core/contracts/render/ShipRenderState';
import { getShipKind } from '../../../shared-types/shipKinds';
import type { MountVisualManager } from '../MountVisualManager';
import { buildChargeTelegraph, updateChargeTelegraph, type ChargeTelegraph } from './chargeTelegraph.js';

/** Per sprite: its telegraph, or null for a kind with no charge weapon
 *  (dies with the sprite; a rebuilt sprite starts over). */
const shipTelegraphs = new WeakMap<Container, ChargeTelegraph | null>();

/** Draw this frame's charge on ship `key`'s `sprite` (built as `kindId`). */
export function updateShipChargeTelegraph(
  sprite: Container, key: string, kindId: string, ship: ShipRenderState,
  mountVisuals: Pick<MountVisualManager, 'lastShotsMs'>, fxNowMs: number,
): void {
  const mask = ship.chargingMask ?? 0;
  let tele = shipTelegraphs.get(sprite);
  if (tele === undefined) {
    if (mask === 0) return; // never charged: build nothing
    tele = buildChargeTelegraph(kindId, getShipKind(kindId).radius);
    shipTelegraphs.set(sprite, tele);
  }
  if (tele === null) return;
  // Kept above the guns while it shows.
  if (mask !== 0 && sprite.children[sprite.children.length - 1] !== tele.root) sprite.addChild(tele.root);
  // A full charge holds until its gun's shot shows: read the guns' last shots.
  if (mask !== 0 || tele.prevMask !== 0 || tele.heldMask !== 0) mountVisuals.lastShotsMs(key, tele.mountIds, tele.shotMs);
  updateChargeTelegraph(tele, mask, ship.chargeStartTick, ship.chargeTick ?? 0, fxNowMs, ship.mountAngles, ship.chargeOffsets, tele.shotMs);
}
