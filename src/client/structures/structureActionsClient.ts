/**
 * Client-side structure ACTIONS (Phase-1 issue 6) — deconstruct toggle /
 * reconnect / clear-connections for a selected structure the local player owns.
 * Mirrors `structurePlacementClient`'s send pattern; the structure is referenced
 * by its numeric swarm entityId (the selected id). Owner-gated server-side.
 */
import type { RecipeId } from '../../shared-types/recipes';
import type { GateAccess } from '../../shared-types/gateAccess';
import type { TeleportRules, TeleportToll, TollAnswer } from '../../shared-types/teleport';
import type { GoodId } from '../../shared-types/goods';
import { getGameClient } from '../net/clientSingleton.js';

export type StructureAction = 'toggle_deconstruct' | 'reconnect' | 'clear_connections';

/** Send a `structure_action` for the structure with swarm entityId `id`.
 *  Returns true if the message was sent (false when there's no live room). */
export function sendStructureAction(id: number, action: StructureAction): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('structure_action', { type: 'structure_action', id, action });
  return true;
}

/** Phase 4 WS-B4 — send `upgrade_structure` for the structure with swarm
 *  entityId `entityId` (a paid level-up build phase, owner-gated server-side).
 *  Returns true if the message was sent (false when there's no live room). */
export function sendUpgradeStructure(entityId: number): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('upgrade_structure', { type: 'upgrade_structure', entityId });
  return true;
}

/** F3 S1 — send `set_shipyard_output`: a Shipyard launches its finished
 *  hulls or packs them into storage. Owner-gated server-side. */
export function sendSetShipyardOutput(entityId: number, output: 'launch' | 'pack'): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('set_shipyard_output', { type: 'set_shipyard_output', entityId, output });
  return true;
}

/** Gates — send `set_gate_access` (who this gate opens for). Owner-gated
 *  server-side; the inspector only offers it on the owner's own gates. */
export function sendSetGateAccess(entityId: number, access: GateAccess): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('set_gate_access', { type: 'set_gate_access', entityId, access });
  return true;
}

/** Send `set_structure_power`: the owner's On/Off switch and, optionally, the
 *  power throttle in tenths (0..10 = 0..100%). Owner-gated server-side; a kind
 *  with no Off is a silent no-op. */
export function sendSetStructurePower(entityId: number, on: boolean, throttle?: number): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('set_structure_power', throttle === undefined
    ? { type: 'set_structure_power', entityId, on }
    : { type: 'set_structure_power', entityId, on, throttle });
  return true;
}

/** P2b — send `set_recipe` (the owner picks what a processor makes). The
 *  server validates owner + that the kind runs the recipe. `count` (job 2E):
 *  build that many, then stop; absent = repeat forever. */
export function sendSetRecipe(entityId: number, recipe: RecipeId, count?: number): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('set_recipe', count === undefined ? { type: 'set_recipe', entityId, recipe } : { type: 'set_recipe', entityId, recipe, count });
  return true;
}

/** One edit to a processor's recipe queue (building panels B2): append a
 *  recipe, drop entry `index` (0 = the head), or loop the list on / off. */
export type RecipeQueueEditOp =
  | { op: 'add'; recipe: RecipeId }
  | { op: 'remove'; index: number }
  | { op: 'repeat'; on: boolean };

/** Building panels B5 — send `edit_recipe_queue` (EditRecipeQueueSchema).
 *  Owner / kind gated server-side; a refused edit is a silent no-op. */
export function sendEditRecipeQueue(entityId: number, edit: RecipeQueueEditOp): boolean {
  const room = getGameClient()?.getRoom();
  if (!room) return false;
  room.send('edit_recipe_queue', { type: 'edit_recipe_queue', entityId, ...edit });
  return true;
}

/** P2b — load the best matching blueprint from base storage into a processor,
 *  or put its blueprint back. Owner-gated server-side. */
export function sendBlueprintSlot(entityId: number, action: 'load' | 'unload'): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  const type = action === 'load' ? 'load_blueprint' : 'unload_blueprint';
  room.send(type, { type, entityId });
  return true;
}

/** Living World P1a-2 — send `repair_ship` (repair MY active ship to full at my
 *  own storage, paid from the wallet; the server checks range + balance). */
export function sendRepairShip(): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('repair_ship', { type: 'repair_ship' });
  return true;
}

/** Living World P1a-2 — send `refine_salvage` (salvage from the base storage
 *  network → this Capital's mineral bank; owner-gated server-side). Returns
 *  true if the message was sent (false when there's no live room). */
export function sendRefineSalvage(entityId: number, qty: number): boolean {
  const client = getGameClient();
  if (!client) return false;
  const room = client.getRoom();
  if (!room) return false;
  room.send('refine_salvage', { type: 'refine_salvage', entityId, qty });
  return true;
}

// ── v4 T1 — teleporters (owner-gated server-side) ───────────────────────────

function sendTp(type: string, payload: Record<string, unknown>): boolean {
  const room = getGameClient()?.getRoom();
  if (!room) return false;
  room.send(type, { type, ...payload });
  return true;
}

export function sendTeleportPair(entityId: number, partnerEntityId: number): boolean {
  return sendTp('teleport_pair', { entityId, partnerEntityId });
}
/** v4 T3 — ask for your teleporters in every sector (the reply fills the store). */
export function sendTeleportCandidates(entityId: number): boolean {
  return sendTp('teleport_candidates', { entityId });
}
/** v4 T3 — pair with one of your teleporters anywhere, by sector + uid. */
export function sendTeleportPairRemote(entityId: number, sectorKey: string, uid: string): boolean {
  return sendTp('teleport_pair_remote', { entityId, sectorKey, uid });
}
/** v4 T4 — set (or clear with null) your teleporter's toll. */
export function sendSetTeleportToll(entityId: number, toll: TeleportToll | null): boolean {
  return sendTp('set_teleport_toll', { entityId, toll });
}
/** v4 T4 — answer a toll prompt. */
export function sendTollAnswer(padId: number, answer: TollAnswer): boolean {
  return sendTp('teleport_toll_answer', { padId, answer });
}
/** v4 T4 — ask another owner to pair their teleporter with one of yours. */
export function sendTeleportPairRequest(entityId: number, sectorKey: string, uid: string): boolean {
  return sendTp('teleport_pair_request', { entityId, sectorKey, uid });
}
/** v4 T4 — accept or decline someone's request to pair with your teleporter. */
export function sendTeleportPairAnswer(requestId: string, accept: boolean): boolean {
  return sendTp('teleport_pair_answer', { requestId, accept });
}
export function sendTeleportUnpair(entityId: number): boolean {
  return sendTp('teleport_unpair', { entityId });
}
export function sendTeleportFire(entityId: number): boolean {
  return sendTp('teleport_fire', { entityId });
}
export function sendSetTeleportRules(entityId: number, rules: TeleportRules): boolean {
  return sendTp('set_teleport_rules', { entityId, rules });
}
export function sendTeleportPadLoad(entityId: number, good: GoodId, qty: number): boolean {
  return sendTp('teleport_pad_load', { entityId, good, qty });
}
export function sendTeleportPadUnload(entityId: number): boolean {
  return sendTp('teleport_pad_unload', { entityId });
}
