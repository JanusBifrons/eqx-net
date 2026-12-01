/**
 * A pilot's or AI-flown hull's charge-up (snapshot `states[].chargingMask` /
 * `chargeStartTick` / `chargeOffsets`) onto its render-mirror entry: the same
 * fields a drone's charge decodes to (`snapshotRemoteSync.applyDroneMountAngles`),
 * so `shipSpriteUpdater` draws the railgun's charge with the NPC telegraph.
 * The local ship too: the server's charge is the authority (#16).
 *
 * Writes only on change; allocation-free (#14).
 */
import type { RenderMirror } from '@core/contracts/IRenderer';
import type { SnapshotMessage } from '@shared-types/messages';

export function applyShipCharges(snap: SnapshotMessage, mirror: RenderMirror): void {
  for (const id in snap.states) {
    const ship = mirror.ships.get(id);
    if (!ship) continue;
    const st = snap.states[id]!;
    const mask = st.chargingMask ?? 0;
    if (mask !== 0) {
      ship.chargingMask = mask;
      ship.chargeStartTick = st.chargeStartTick;
      ship.chargeOffsets = st.chargeOffsets;
      ship.chargeTick = snap.serverTick;
    } else if (ship.chargingMask !== undefined) {
      ship.chargingMask = undefined;
      ship.chargeStartTick = undefined;
      ship.chargeOffsets = undefined;
    }
  }
}
