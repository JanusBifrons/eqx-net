/** The Tactical overlay's on/off (tactical overlay slice 2; split out of
 *  store.ts / storeTypes.ts, file caps). Remembered SEPARATELY per view (owner
 *  2026-11-28): Fly and Command each keep their own switch, both persisted with
 *  the settings (`PersistedSettings`), both OFF by default. Discrete UI state,
 *  purity-clean: two booleans, never a position or range. The drawing (range
 *  rings, turret swings) reads `tacticalOverlayOn` in a later slice. */
import type { PersistedSettings } from '../settings/settingsStorage.js';

/** The views with their own Tactical switch (Build has none). */
export type TacticalView = 'fly' | 'command';

export interface TacticalUi {
  /** Tactical overlay on in Fly. */
  tacticalFly: boolean;
  /** Tactical overlay on in Command. */
  tacticalCommand: boolean;
  /** Turn one view's Tactical overlay on or off (persisted; the other view keeps its own). */
  setTactical: (view: TacticalView, on: boolean) => void;
}

type TacticalState = Pick<TacticalUi, 'tacticalFly' | 'tacticalCommand'>;

/** The persisted switches, OFF where nothing is stored. */
export function tacticalPrefs(p: Partial<PersistedSettings>): TacticalState {
  return { tacticalFly: p.tacticalFly ?? false, tacticalCommand: p.tacticalCommand ?? false };
}

/** The slice's initial state and setter, spread into the store; `persist`
 *  writes the settings after a change. */
export function tacticalSlice(
  set: (partial: Partial<TacticalUi>) => void,
  persist: () => void,
  initial: Partial<PersistedSettings>,
): TacticalUi {
  return {
    ...tacticalPrefs(initial),
    setTactical: (view, on) => {
      set(view === 'fly' ? { tacticalFly: on } : { tacticalCommand: on });
      persist();
    },
  };
}

/** Is the Tactical overlay on for the control `mode`? Build never (no switch). Pure. */
export function tacticalOverlayOn(mode: TacticalView | 'build', s: TacticalState): boolean {
  return mode === 'fly' ? s.tacticalFly : mode === 'command' ? s.tacticalCommand : false;
}
