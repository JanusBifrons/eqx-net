/**
 * F3 S1: the Shipyard's Launch / Pack switch reads the row's `packOutput`
 * and sends a `set_shipyard_output` the server schema accepts; the wire
 * `settings` bit decodes to `packOutput`.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { setGameClient } from '../net/clientSingleton.js';
import type { ColyseusGameClient } from '../net/ColyseusClient.js';
import { ShipyardOutputRow, readShipyardOutput } from './structureSettingsOutput.js';
import { SetShipyardOutputSchema } from '../../shared-types/messages.js';
import { STRUCTURE_SETTING_PACK } from '../../shared-types/structureStateWire.js';
import { decodeStructureState, emptyStructureRow } from '../net/structureStateDecode.js';

const NO_LINKS = { length: 0, at: (): number | undefined => undefined };

function seed(row: Record<string, unknown>): ReturnType<typeof vi.fn> {
  const send = vi.fn();
  setGameClient({ getRoom: () => ({ send }), mirror: { structures: new Map([[9, row]]) } } as unknown as ColyseusGameClient);
  return send;
}

describe('shipyard Launch / Pack switch (F3 S1)', () => {
  afterEach(() => { setGameClient(null); });

  it('shows the current setting and sends the other one', () => {
    const send = seed({ packOutput: true });
    expect(readShipyardOutput(9)).toBe('pack');
    render(<ShipyardOutputRow entityId={9} pollMs={1000} />);
    fireEvent.click(screen.getByTestId('shipyard-output-launch'));
    const msg = { type: 'set_shipyard_output', entityId: 9, output: 'launch' };
    expect(send).toHaveBeenCalledWith('set_shipyard_output', msg);
    expect(SetShipyardOutputSchema.safeParse(msg).success).toBe(true);
  });

  it('a row with no setting reads Launch', () => {
    seed({});
    expect(readShipyardOutput(9)).toBe('launch');
  });

  it('the wire settings bit decodes to packOutput', () => {
    const out = emptyStructureRow();
    const owners = { ids: ['p1'], names: ['Ada'] };
    decodeStructureState({ settings: STRUCTURE_SETTING_PACK, connTo: NO_LINKS }, owners, out);
    expect(out.packOutput).toBe(true);
    decodeStructureState({ connTo: NO_LINKS }, owners, out);
    expect(out.packOutput).toBeUndefined();
  });
});
