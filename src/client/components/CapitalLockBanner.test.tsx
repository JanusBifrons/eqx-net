/**
 * Sensors S11a: "Screen locked until capital placed" shows while a new
 * Capital is placed in Build in a sensors room; ✕ (placement cleared) hides it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const mirror = { sensors: true };
vi.mock('../net/clientSingleton', () => ({ getGameClient: () => ({ mirror }) }));

import { useUIStore } from '../state/store';
import { CAPITAL_LOCK_TEXT, CapitalLockBanner } from './CapitalLockBanner';

afterEach(() => {
  cleanup();
  mirror.sensors = true;
  act(() => { useUIStore.getState().setPlacementKind(null); useUIStore.getState().setBuildMode(false); });
});

describe('CapitalLockBanner', () => {
  it('shows while a Capital is placed, and goes on ✕', () => {
    act(() => { useUIStore.getState().setBuildMode(true); useUIStore.getState().setPlacementKind('capital'); });
    render(<CapitalLockBanner />);
    expect(screen.getByTestId('capital-lock-banner').textContent).toContain(CAPITAL_LOCK_TEXT);
    act(() => useUIStore.getState().setPlacementKind(null));
    expect(screen.queryByTestId('capital-lock-banner')).toBeNull();
  });

  it('is absent for other kinds and with the sensors switch off', () => {
    act(() => { useUIStore.getState().setBuildMode(true); useUIStore.getState().setPlacementKind('solar'); });
    const r = render(<CapitalLockBanner />);
    expect(screen.queryByTestId('capital-lock-banner')).toBeNull();
    r.unmount();
    mirror.sensors = false;
    act(() => useUIStore.getState().setPlacementKind('capital'));
    render(<CapitalLockBanner />);
    expect(screen.queryByTestId('capital-lock-banner')).toBeNull();
  });
});
