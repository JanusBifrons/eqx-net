/**
 * Sound spike: UI taps. One capture-phase `pointerdown` listener on the
 * document plays `ui_tap` for any button-like control (so every HUD button,
 * rail item, toggle and switch gets one without touching each component), and
 * `ui_confirm` for the primary confirms (Launch, Place, Build, Confirm). The
 * canvas itself is never a button, so flying makes no UI noise.
 * Also applies the saved mute / volume on install.
 */
import type { IAudio } from '@core/contracts/IAudio';
import { Howler } from 'howler';
import { loadSoundPrefs } from './soundPrefs.js';

const BUTTONISH = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], a[href], .MuiSwitch-root, .MuiToggleButton-root';
const CONFIRM = /launch|place|confirm|build|engage|warp-go|deploy/i;

export function installUiSounds(audio: IAudio): () => void {
  const prefs = loadSoundPrefs();
  Howler.mute(prefs.muted);
  Howler.volume(prefs.volume);
  const onDown = (e: PointerEvent): void => {
    const t = e.target as Element | null;
    const el = t?.closest?.(BUTTONISH) as HTMLElement | null;
    if (!el || (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return;
    const tag = `${el.dataset['testid'] ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`;
    audio.play(CONFIRM.test(tag) ? 'ui_confirm' : 'ui_tap');
  };
  document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
  return () => document.removeEventListener('pointerdown', onDown, { capture: true });
}
