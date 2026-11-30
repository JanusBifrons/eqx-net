/**
 * Teleporter roles R2: the "nothing to pair with" line and the build-card
 * description say where each pad links (small: this sector; large: another).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

const mirror = { structures: new Map<number, unknown>(), swarm: new Map<number, unknown>() };
vi.mock('../net/clientSingleton', () => ({
  getGameClient: () => ({ mirror, getRoom: () => ({ send: vi.fn() }) }),
}));

import { ForeignTeleporterPanel, TeleporterPanel } from './TeleporterPanel';
import { useUIStore } from '../state/store';
import { STRUCTURE_KINDS } from '../../shared-types/structureKinds';
import { TP_PHASE } from '../../shared-types/teleport';

function seedPad(entityId: number, kind: string): void {
  mirror.swarm.set(entityId, { shipKind: kind, x: 0, y: 0 });
  mirror.structures.set(entityId, {
    teleport: { phase: TP_PHASE.IDLE, chargePct: 0, partner: -1, rules: 0, padWeight: 0, toll: 0 },
  });
}

function noCandidates(entityId: number): void {
  act(() => useUIStore.getState().setTeleportCandidates({ type: 'teleport_candidates', entityId, items: [] }));
}

describe('teleporter panel wording by pad reach (teleporter roles R2)', () => {
  afterEach(() => {
    mirror.structures.clear();
    mirror.swarm.clear();
    act(() => useUIStore.getState().setTeleportCandidates(null));
  });

  it('a small teleporter with no partner says to build another small one in this sector', () => {
    seedPad(7, 'teleporter');
    render(<TeleporterPanel entityId={7} />);
    noCandidates(7);
    expect(screen.getByTestId('tp-no-partner').textContent).toBe('Build a second small teleporter in this sector to link them.');
  });

  it('a large teleporter with no partner says to build a large one in another sector', () => {
    seedPad(8, 'teleporter_large');
    render(<TeleporterPanel entityId={8} />);
    noCandidates(8);
    expect(screen.getByTestId('tp-no-partner').textContent).toBe('Build a large teleporter in another sector to link them.');
  });

  it("someone else's pad says which kind to build and where", () => {
    mirror.swarm.set(9, { shipKind: 'teleporter', x: 0, y: 0 });
    mirror.swarm.set(10, { shipKind: 'teleporter_large', x: 0, y: 0 });
    const small = render(<ForeignTeleporterPanel entityId={9} />);
    noCandidates(9);
    expect(screen.getByTestId('tp-no-partner').textContent).toBe('Build a small teleporter of your own in this sector to link with this one.');
    small.unmount();
    render(<ForeignTeleporterPanel entityId={10} />);
    noCandidates(10);
    expect(screen.getByTestId('tp-no-partner').textContent).toBe('Build a large teleporter of your own in another sector to link with this one.');
  });

  it('build cards say where each teleporter links', () => {
    expect(STRUCTURE_KINDS.teleporter!.description).toMatch(/^Links to another small teleporter in this sector\./);
    expect(STRUCTURE_KINDS.teleporter_large!.description).toMatch(/^Links to a large teleporter in another sector\./);
  });
});
