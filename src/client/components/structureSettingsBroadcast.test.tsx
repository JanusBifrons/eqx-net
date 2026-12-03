/**
 * Sensors S9: the main building's Broadcast switch (Manage page). On by
 * default; flipping it sends `set_base_broadcast`, which passes the server's
 * schema (#15). Only the main building has it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setGameClient } from '../net/clientSingleton.js';
import type { ColyseusGameClient } from '../net/ColyseusClient.js';
import { SetBaseBroadcastSchema } from '../../shared-types/messages.js';
import { BroadcastControl } from './structureSettingsBroadcast.js';
import { StructureSettings } from './StructureSettings.js';

function seed(broadcastOff?: boolean, kind = 'capital'): unknown[] {
  const sent: unknown[] = [];
  setGameClient({
    mirror: {
      localPlayerId: 'me',
      structures: new Map([[9, { powered: true, netPower: 0, connTo: [], built: true, buildPct: 1, deconstructPct: 0, owner: 'me', broadcastOff }]]),
      swarm: new Map([[9, { kind: 2, shipKind: kind, radius: 1885, x: 0, y: 0 }]]),
    },
    getRoom: () => ({ send: (_type: string, msg: unknown) => { sent.push(msg); } }),
  } as unknown as ColyseusGameClient);
  return sent;
}

describe('BroadcastControl', () => {
  afterEach(() => { cleanup(); setGameClient(null); });

  it('reads On by default and sends Off through the server schema', () => {
    const sent = seed();
    render(<BroadcastControl entityId={9} pollMs={250} />);
    expect(screen.getByTestId('structure-settings-broadcast')).toHaveAttribute('data-on', '1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Broadcast' }));
    expect(sent.length).toBe(1);
    expect(SetBaseBroadcastSchema.safeParse(sent[0]).success).toBe(true);
    expect((sent[0] as { on: boolean }).on).toBe(false);
  });

  it('reads Off from the row', () => {
    seed(true);
    render(<BroadcastControl entityId={9} pollMs={250} />);
    expect(screen.getByTestId('structure-settings-broadcast')).toHaveAttribute('data-on', '0');
  });

  it('only the main building shows it on the Manage page', () => {
    seed();
    render(<StructureSettings entityId={9} />);
    fireEvent.click(screen.getByTestId('structure-settings-tab-access'));
    expect(screen.getAllByTestId('structure-settings-broadcast').length).toBe(1);
    cleanup();
    seed(undefined, 'cargo_bay');
    render(<StructureSettings entityId={9} />);
    fireEvent.click(screen.getByTestId('structure-settings-tab-access'));
    expect(screen.queryAllByTestId('structure-settings-broadcast').length).toBe(0);
  });
});
