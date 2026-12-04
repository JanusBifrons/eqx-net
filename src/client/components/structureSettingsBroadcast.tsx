/**
 * Sensors S9: the Broadcast switch on a base's main building (Manage page of
 * the building settings, StructureSettings.tsx). On (the default): the main
 * building is KNOWN to every side, a marker everyone sees; the rest of the
 * base is learned by visiting. Sent on `set_base_broadcast` (owner-only);
 * the value is read from the structure's room-state row (`broadcastOff`) at
 * the window's 4 Hz cadence, so the switch follows the server.
 */
import { useEffect, useState } from 'react';
import { EqxSwitch } from '../../ui/index.js';
import { getGameClient } from '../net/clientSingleton';
import { sendSetBaseBroadcast } from '../structures/structureActionsClient';

function readBroadcastOn(entityId: number): boolean | null {
  const st = getGameClient()?.mirror.structures?.get(entityId);
  return st ? st.broadcastOff !== true : null;
}

export interface BroadcastControlProps {
  entityId: number;
  pollMs: number;
}

export function BroadcastControl({ entityId, pollMs }: BroadcastControlProps): JSX.Element | null {
  const [on, setOn] = useState<boolean | null>(() => readBroadcastOn(entityId));
  useEffect(() => {
    const h = window.setInterval(() => setOn(readBroadcastOn(entityId)), pollMs);
    return () => window.clearInterval(h);
  }, [entityId, pollMs]);
  if (on === null) return null;
  return (
    <div data-testid="structure-settings-broadcast" data-on={on ? '1' : '0'}>
      <EqxSwitch checked={on} label="Broadcast" data-testid="settings-broadcast-toggle"
        onChange={(next) => { if (next !== on) sendSetBaseBroadcast(entityId, next); }} />
    </div>
  );
}
