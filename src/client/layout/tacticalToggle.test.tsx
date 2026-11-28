/**
 * Tactical overlay slice 2: the Tactical on/off switch behind More in BOTH
 * touch do-hex sets (Fly, Command with own ships), lit while on, remembered
 * SEPARATELY per view and persisted with the settings (default off).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../net/clientSingleton', () => ({
  getGameClient: () => ({ mirror: { localPlayerId: 'me', ships: new Map() }, lockSelected: vi.fn(), cancelLock: vi.fn(), setGroupMode: vi.fn() }),
}));
vi.mock('../components/selectionPanelData', () => ({ useSelectionPanelData: () => null }));

import { applyUserPrefs, useUIStore } from '../state/store';
import { tacticalOverlayOn } from '../state/tacticalOverlay';
import { loadSettings } from '../settings/settingsStorage';
import { resetFleetStatus } from '../fleet/fleetStatus';
import { resetFleetCommands, setFleetCommands } from '../fleet/fleetCommands';
import { LayoutProvider } from './LayoutProvider';
import { DoHexesHost } from './DoHexesHost';

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  setItem(key: string, value: string): void { this.store.set(key, value); }
  removeItem(key: string): void { this.store.delete(key); }
  clear(): void { this.store.clear(); }
}

function stubMedia(): void {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduce'), media: q, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const touch = { setBoostHeld: vi.fn() };
const mount = (): void => { render(<LayoutProvider><DoHexesHost touchInput={touch} /></LayoutProvider>); };
const fly = (): void => { act(() => { useUIStore.setState({ pilotMode: 'pilot', selection: { ids: [], focusId: null, focusKind: null } }); }); };
const command = (): void => {
  act(() => { useUIStore.setState({ pilotMode: 'spectator', selection: { ids: ['a', 'b'], focusId: null, focusKind: null } }); });
};
const inHexes = (testId: string): boolean =>
  screen.getByTestId('do-hexes').querySelector(`[data-testid="${testId}"]`) !== null;
/** Open More, tap Tactical, close More again. */
function toggleTactical(): void {
  fireEvent.click(screen.getByTestId('do-hex-more'));
  fireEvent.click(screen.getByTestId('do-hex-tactical'));
  fireEvent.click(screen.getByTestId('do-hex-back'));
}

beforeEach(() => {
  stubMedia();
  vi.stubGlobal('localStorage', new MemoryStorage());
  applyUserPrefs(null);
  resetFleetStatus();
  setFleetCommands({ setMode: vi.fn(), setStance: vi.fn(), stop: vi.fn(), setSpeed: vi.fn(), salvage: vi.fn() });
  useUIStore.setState({
    phase: 'game', rightPanel: null, travelling: true, pilotMode: 'pilot', isDead: false,
    buildMode: false, placementKind: null, fleetPick: null,
    selection: { ids: [], focusId: null, focusKind: null },
    fcGroups: [{ id: 'g1', name: 'g1', mode: 'auto', colour: 0, capacity: 1, locks: [] }], activeGroupId: 'g1',
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetFleetCommands(); });

describe('Tactical toggle', () => {
  it('defaults off in both views', () => {
    const s = useUIStore.getState();
    expect(tacticalOverlayOn('fly', s)).toBe(false);
    expect(tacticalOverlayOn('command', s)).toBe(false);
    expect(tacticalOverlayOn('build', s)).toBe(false);
  });

  for (const [view, enter] of [['fly', fly], ['command', command]] as const) {
    it(`${view}: the hex is behind More (not in the main set), unlit, and lights when tapped`, () => {
      mount();
      enter();
      expect(inHexes('do-hex-tactical')).toBe(false);
      expect(screen.getByTestId('do-hex-more').getAttribute('data-state')).toBe('menu');
      fireEvent.click(screen.getByTestId('do-hex-more'));
      expect(screen.getByTestId('do-hexes').getAttribute('data-set')).toBe('more');
      expect(screen.getByTestId('do-hex-tactical').getAttribute('data-lit')).toBe('false');
      fireEvent.click(screen.getByTestId('do-hex-tactical'));
      // A toggle keeps the More sub-set open, now lit.
      expect(screen.getByTestId('do-hex-tactical').getAttribute('data-lit')).toBe('true');
      expect(tacticalOverlayOn(view, useUIStore.getState())).toBe(true);
    });
  }

  it('toggling in Fly leaves Command off, and vice versa', () => {
    mount();
    fly();
    toggleTactical();
    let s = useUIStore.getState();
    expect([tacticalOverlayOn('fly', s), tacticalOverlayOn('command', s)]).toEqual([true, false]);
    command();
    fireEvent.click(screen.getByTestId('do-hex-more'));
    expect(screen.getByTestId('do-hex-tactical').getAttribute('data-lit')).toBe('false');
    fireEvent.click(screen.getByTestId('do-hex-tactical'));
    fireEvent.click(screen.getByTestId('do-hex-tactical'));
    s = useUIStore.getState();
    expect([tacticalOverlayOn('fly', s), tacticalOverlayOn('command', s)]).toEqual([true, false]);
    useUIStore.getState().setTactical('command', true);
    useUIStore.getState().setTactical('fly', false);
    s = useUIStore.getState();
    expect([tacticalOverlayOn('fly', s), tacticalOverlayOn('command', s)]).toEqual([false, true]);
  });

  it('both switches survive a reload through the settings storage', () => {
    useUIStore.getState().setTactical('command', true);
    expect(loadSettings(null)).toMatchObject({ tacticalFly: false, tacticalCommand: true });
    useUIStore.setState({ tacticalFly: true, tacticalCommand: false }); // stale in-memory state
    applyUserPrefs(null); // the reload path re-reads storage
    let s = useUIStore.getState();
    expect([s.tacticalFly, s.tacticalCommand]).toEqual([false, true]);
    useUIStore.getState().setTactical('fly', true);
    useUIStore.setState({ tacticalFly: false, tacticalCommand: false });
    applyUserPrefs(null);
    s = useUIStore.getState();
    expect([s.tacticalFly, s.tacticalCommand]).toEqual([true, true]);
  });
});
