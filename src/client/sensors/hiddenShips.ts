/**
 * Sensors B1 (client): ships the server leaves out of this side's stream.
 * Guide: docs/architecture/sensors.md "B1 ships per side".
 *
 * In a sensors room the server sends a ship's live data only while the
 * recipient's side may see it (own, side's, allied, a capital, or SEEN /
 * FADING). A ship that leaves the stream is NOT a death: no destroy event
 * comes, so nothing explodes. It leaves quietly:
 *  - a parked / AI-flown hull leaves `mirror.ships` through the router's
 *    eviction (the one quiet drop path, `dropRemoteShip`), and comes back
 *    through the router when it is sent again (`roomHullKind` gives the new
 *    entry its kind at once, so its body and sprite are built right away);
 *  - an ACTIVE pilot's mirror entry is the room-state row's, so it stays,
 *    drawn by nobody (the S2 fog hides it, GONE), but its prediction body
 *    goes (`dropUnsentShipBodies`): the client never predicts a collision
 *    with a ship it cannot see. `spawnRemoteShipBodies` builds it again at
 *    the snapshot pose when the ship is sent again;
 *  - an NPC drone leaves `mirror.swarm` on the next full swarm packet (the
 *    decoder's quiet sweep); its body goes at once (`predWorldSync`, fog
 *    HIDDEN).
 * Switch off: nothing here runs.
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '@shared-types/messages';

/**
 * Drop the prediction body ('outOfWorld': the mirror entry stays) of every
 * remote ship that has one but is not in this (routed, mirror-keyed)
 * snapshot. Sensors rooms only; per snapshot, alloc-free (`scratch` reused).
 */
export function dropUnsentShipBodies(
  snap: SnapshotMessage, mirror: RenderMirror, bodies: ReadonlySet<string>, scratch: string[], drop: (key: string) => void,
): void {
  if (mirror.sensors !== true || bodies.size === 0) return;
  const local = mirror.localPlayerId;
  scratch.length = 0;
  for (const key of bodies) if (key !== local && snap.states[key] === undefined) scratch.push(key);
  for (let i = 0; i < scratch.length; i++) drop(scratch[i]!);
  scratch.length = 0;
}

/** A parked hull's kind from the room-state row (`state.ships`, keyed by
 *  shipInstanceId); undefined without one. Rare path: a hull entry the
 *  snapshot router (re)creates. */
export function roomHullKind(state: unknown, shipInstanceId: string): string | undefined {
  const ships = (state as { ships?: { get(id: string): unknown } } | null | undefined)?.ships;
  const kind = (ships?.get(shipInstanceId) as { kind?: unknown } | undefined)?.kind;
  return typeof kind === 'string' && kind !== '' ? kind : undefined;
}
