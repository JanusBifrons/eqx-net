/**
 * Client-side ship ACTIONS (Phase 4 WS-A2) — the in-world "Pilot" action for an
 * OWNED in-sector ship. Mirrors `structureActionsClient`'s send pattern, but the
 * actual swap (the `pilot_ship` send + the spectator-clear + camera-glide +
 * self-prediction re-anchor) is owned by `ColyseusGameClient.pilotInSectorShip`
 * so all the transition state lives in one place (the client owns its own
 * prediction). This is the thin UI→client bridge.
 */
import { getGameClient } from '../net/clientSingleton.js';
import type { FleetCommandMessage } from '../net/ColyseusClient.js';
import type { FleetFormationShape, FleetMode, FleetOrder, FleetStance } from '@shared-types/messages/fleetStatusMessages';
import { useUIStore } from '../state/store.js';

/**
 * Pilot the OWNED in-sector ship with shipInstanceId `shipId` — a same-sector
 * instant swap (no spool, no curtain; the camera smooth-lerps to the new ship).
 * Returns true when the swap was dispatched (false when there's no live room).
 */
export function sendPilotShip(shipId: string): boolean {
  const client = getGameClient();
  if (!client) return false;
  return client.pilotInSectorShip(shipId);
}

/**
 * STOP PILOTING → command view (RTS slice 10; was `sendSpectate`). The inverse
 * of {@link sendPilotShip}: tell the server to park our active hull as an
 * AI-flown lingering hull (`command`, an alias of `spectate`) so it stays
 * in-world AND appears in our own parked hulls for the Fly menu. No-op
 * server-side when we have no active hull (death / command-view join).
 * Returns true when dispatched.
 */
export function sendCommand(): boolean {
  const client = getGameClient();
  if (!client) return false;
  return client.sendCommand();
}

// ── RTS command layer (slice 6a): fleet command senders ──────────────────
// Thin UI→client bridges over `ColyseusGameClient.sendFleetCommand`. Each
// returns true when dispatched (false with no live room). Owner-gating and
// validation of the ship ids happen server-side.

function dispatchFleet(msg: FleetCommandMessage): boolean {
  const client = getGameClient();
  if (!client) return false;
  return client.sendFleetCommand(msg);
}

/** One-off order: `move` to (x, y) (at the Command `speed`, a fraction of
 *  each ship's top speed; absent = full) in formation `shape` (absent =
 *  Wedge), `attack` targetId, or `stop`. */
export function sendFleetOrder(shipIds: string[], order: FleetOrder): boolean {
  if (order.kind === 'move') {
    return dispatchFleet({
      type: 'fleet_order', shipIds, kind: 'move', x: order.x, y: order.y,
      ...(order.speed !== undefined ? { speed: order.speed } : {}),
      ...(order.shape !== undefined ? { shape: order.shape } : {}),
    });
  }
  if (order.kind === 'attack') {
    return dispatchFleet({ type: 'fleet_order', shipIds, kind: 'attack', targetId: order.targetId });
  }
  if (order.kind === 'salvage') {
    return dispatchFleet({ type: 'fleet_order', shipIds, kind: 'salvage', targetId: order.targetId });
  }
  return dispatchFleet({ type: 'fleet_order', shipIds, kind: 'stop' });
}

/** Clear (ship intent S1): drop the ships' Target; their Course flies on. */
export function sendFleetClearTarget(shipIds: string[]): boolean {
  return dispatchFleet({ type: 'fleet_order', shipIds, kind: 'clear' });
}

/** Optional per-mode parameters for {@link sendSetMode}. */
export interface SetModeParams {
  route?: [number, number][];
  guardRadius?: number;
  escortId?: string;
  /** Retreat point, game space (sent only when both are set). */
  x?: number;
  y?: number;
}

/** Set the standing wingman mode for the given ships. */
export function sendSetMode(shipIds: string[], mode: FleetMode, params: SetModeParams = {}): boolean {
  return dispatchFleet({
    type: 'set_mode',
    shipIds,
    mode,
    ...(params.route !== undefined ? { route: params.route } : {}),
    ...(params.guardRadius !== undefined ? { guardRadius: params.guardRadius } : {}),
    ...(params.escortId !== undefined ? { escortId: params.escortId } : {}),
    ...(params.x !== undefined && params.y !== undefined ? { x: params.x, y: params.y } : {}),
  });
}

/** Command speed: re-pace the ships' running Moves to `speed` (a fraction
 *  of each ship's top speed; 0 halts them in place, keeping the point). */
export function sendFleetSpeed(shipIds: string[], speed: number): boolean {
  return dispatchFleet({ type: 'fleet_order', shipIds, kind: 'speed', speed });
}

/** Set the fire stance for the given ships. */
export function sendSetStance(shipIds: string[], stance: FleetStance): boolean {
  return dispatchFleet({ type: 'set_stance', shipIds, stance });
}

/** Group 2..24 owned ships into a squad, flying the picked formation
 *  (`formationShape`, as a group Move sends it: `fleetOrderSends.ts`). */
export function sendFormSquad(shipIds: string[], shape: FleetFormationShape = useUIStore.getState().formationShape): boolean {
  return dispatchFleet({ type: 'form_squad', shipIds, shape });
}

/** Break up a squad. */
export function sendDisbandSquad(squadId: string): boolean {
  return dispatchFleet({ type: 'disband_squad', squadId });
}
