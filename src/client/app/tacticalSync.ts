/**
 * Tactical overlay slice 4: push the Tactical switch for the CURRENT control
 * mode to the renderer (`IRenderer.setTactical`), seeded once and then only on
 * a change (never per frame). The renderer resolves the subject itself: Fly
 * = own ship, Command = the command focus it owns (`rendererCommandRouting`).
 */
import { useUIStore } from '../state/store.js';
import { selectControlMode } from '../state/controlMode.js';
import { tacticalOverlayOn } from '../state/tacticalOverlay.js';
import type { UIStore } from '../state/storeTypes.js';

type TacticalViewOn = 'fly' | 'command' | null;

/** The view whose Tactical switch is on now, or null (off, or Build). Pure. */
export function tacticalViewOf(s: Pick<UIStore, 'pilotMode' | 'buildMode' | 'tacticalFly' | 'tacticalCommand'> & Partial<Pick<UIStore, 'pendingCommandStart'>>): TacticalViewOn {
  const mode = selectControlMode(s);
  return mode !== 'build' && tacticalOverlayOn(mode, s) ? mode : null;
}

/** Keep `renderer` on the store's tactical view; returns the unsubscribe. */
export function installTacticalSync(renderer: { setTactical(view: TacticalViewOn): void }): () => void {
  let last = tacticalViewOf(useUIStore.getState());
  renderer.setTactical(last);
  return useUIStore.subscribe((s) => {
    const next = tacticalViewOf(s);
    if (next === last) return;
    last = next;
    renderer.setTactical(next);
  });
}
