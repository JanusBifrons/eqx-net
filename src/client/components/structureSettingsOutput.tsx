/**
 * F3 S1: the Shipyard's Launch / Pack switch on its Build tab. Launch flies
 * each finished hull out as today; Pack stores it as a packed ship in the
 * network's storage, like any other item. The value is read from the
 * structure row (`packOutput`) at the window's poll, so it follows the server.
 */
import { useEffect, useState } from 'react';
import { EqxSegmented } from '../../ui/index.js';
import { getGameClient } from '../net/clientSingleton';
import { sendSetShipyardOutput } from '../structures/structureActionsClient';

export type ShipyardOutput = 'launch' | 'pack';

export function readShipyardOutput(entityId: number): ShipyardOutput {
  return getGameClient()?.mirror.structures?.get(entityId)?.packOutput === true ? 'pack' : 'launch';
}

const OPTIONS = [
  { id: 'launch', label: 'Launch', ariaLabel: 'Launch finished ships', testId: 'shipyard-output-launch' },
  { id: 'pack', label: 'Pack', ariaLabel: 'Pack finished ships into storage', testId: 'shipyard-output-pack' },
] as const;

export function ShipyardOutputRow({ entityId, pollMs }: { entityId: number; pollMs: number }): JSX.Element {
  const [out, setOut] = useState<ShipyardOutput>(() => readShipyardOutput(entityId));
  useEffect(() => {
    const h = window.setInterval(() => setOut(readShipyardOutput(entityId)), pollMs);
    return () => window.clearInterval(h);
  }, [entityId, pollMs]);
  return (
    <EqxSegmented
      value={out}
      onChange={(id) => { if (id === 'launch' || id === 'pack') sendSetShipyardOutput(entityId, id); }}
      label="Finished ships: launch them, or pack them into storage"
      data-testid="shipyard-output"
      options={OPTIONS}
    />
  );
}
