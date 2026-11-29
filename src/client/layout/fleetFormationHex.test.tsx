/**
 * Formations F4: the Formation picker in Command's touch do-hexes. Two or
 * more own ships: a Formation hex behind More (its icon the current shape);
 * a tap opens the four shapes plus Back IN the honeycomb, the current one
 * lit; a pick holds the shape in the store and returns to the orders. One
 * ship: no Formation (a lone ship flies to the point).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../net/clientSingleton', () => ({
  getGameClient: () => ({ mirror: { localPlayerId: 'me', ships: new Map() }, lockSelected: vi.fn(), cancelLock: vi.fn(), setGroupMode: vi.fn() }),
}));
vi.mock('../components/selectionPanelData', () => ({ useSelectionPanelData: () => null }));

import { FLEET_FORMATION_SHAPES } from '@shared-types/messages/fleetStatusMessages';
import { useUIStore } from '../state/store';
import { resetFleetStatus } from '../fleet/fleetStatus';
import { resetFleetCommands, setFleetCommands } from '../fleet/fleetCommands';
import { LayoutProvider } from './LayoutProvider';
import { DoHexesHost } from './DoHexesHost';

function stubMedia(): void {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce'), media: q, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const touch = { setBoostHeld: vi.fn() };
const mount = (): void => { render(<LayoutProvider><DoHexesHost touchInput={touch} /></LayoutProvider>); };
const select = (ids: string[]): void => {
  act(() => { useUIStore.setState({ selection: { ids, focusId: null, focusKind: null } }); });
};
const hexes = (): HTMLElement => screen.getByTestId('do-hexes');
const inHexes = (testId: string): boolean => hexes().querySelector(`[data-testid="${testId}"]`) !== null;

beforeEach(() => {
  stubMedia();
  resetFleetStatus();
  setFleetCommands({ setMode: vi.fn(), setStance: vi.fn(), stop: vi.fn(), setSpeed: vi.fn(), salvage: vi.fn() });
  useUIStore.setState({
    phase: 'game', rightPanel: null, travelling: true, pilotMode: 'spectator', isDead: false,
    buildMode: false, placementKind: null, fleetPick: null, formationShape: 'wedge',
    selection: { ids: [], focusId: null, focusKind: null },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetFleetCommands(); });

describe('Formation picker (formations F4)', () => {
  it('one ship: no Formation, even behind More', () => {
    mount();
    select(['a']);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    expect(hexes().getAttribute('data-set')).toBe('more');
    expect(inHexes('do-hex-formation')).toBe(false);
  });

  it('two ships: Formation sits behind More, not in the orders set', () => {
    mount();
    select(['a', 'b']);
    expect(inHexes('do-hex-formation')).toBe(false);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    expect(screen.getByTestId('do-hex-formation').getAttribute('data-state')).toBe('wedge');
  });

  it('a tap opens the four shapes plus Back, the current one lit', () => {
    useUIStore.setState({ formationShape: 'column' });
    mount();
    select(['a', 'b']);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    fireEvent.click(screen.getByTestId('do-hex-formation'));
    expect(hexes().getAttribute('data-set')).toBe('formation');
    expect(hexes().getAttribute('aria-label')).toBe('Formation');
    for (const f of FLEET_FORMATION_SHAPES) {
      expect(screen.getByTestId(`do-hex-formation-${f}`).getAttribute('data-lit'), f).toBe(f === 'column' ? 'true' : 'false');
    }
    expect(screen.getByTestId('do-hex-back')).toBeInTheDocument();
    const ids = new Set([...hexes().querySelectorAll('[data-testid^="do-hex-"]')].map((e) => e.getAttribute('data-testid')).filter((t) => !t?.endsWith('-word')));
    expect([...ids].sort()).toEqual(['do-hex-back', ...FLEET_FORMATION_SHAPES.map((f) => `do-hex-formation-${f}`)].sort());
  });

  it('a pick holds the shape and returns to the orders; the hex then shows it', () => {
    mount();
    select(['a', 'b']);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    fireEvent.click(screen.getByTestId('do-hex-formation'));
    fireEvent.click(screen.getByTestId('do-hex-formation-lineAbreast'));
    expect(useUIStore.getState().formationShape).toBe('lineAbreast');
    expect(hexes().getAttribute('data-set')).toBe('orders');
    fireEvent.click(screen.getByTestId('do-hex-more'));
    expect(screen.getByTestId('do-hex-formation').getAttribute('data-state')).toBe('lineAbreast');
  });

  it('Back returns to the orders without changing the shape', () => {
    mount();
    select(['a', 'b']);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    fireEvent.click(screen.getByTestId('do-hex-formation'));
    fireEvent.click(screen.getByTestId('do-hex-back'));
    expect(hexes().getAttribute('data-set')).toBe('orders');
    expect(useUIStore.getState().formationShape).toBe('wedge');
  });

  it('the choices close when the selection drops to one ship', () => {
    mount();
    select(['a', 'b']);
    fireEvent.click(screen.getByTestId('do-hex-more'));
    fireEvent.click(screen.getByTestId('do-hex-formation'));
    select(['a']);
    expect(hexes().getAttribute('data-set')).toBe('orders');
  });
});
