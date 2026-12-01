/**
 * Sound spike: the one live `SoundDirector`, set by App's bootstrap with the
 * audio service and stepped by the RAF loop (`stepSound`). Module singleton so
 * the loop needs no new dependency.
 */
import type { IAudio } from '@core/contracts/IAudio';
import type { RenderMirror } from '@core/contracts/render/RenderMirror';
import { SoundDirector } from './soundDirector.js';

let director: SoundDirector | null = null;

export function installSound(audio: IAudio | null): void {
  director = audio ? new SoundDirector(audio) : null;
}

/** Once per frame, before the one-frame triggers are cleared. */
export function stepSound(m: RenderMirror, didRender: boolean, viewX: number, viewY: number, viewHalf: number): void {
  if (!director || !didRender) return;
  director.step(m, viewX, viewY, viewHalf);
}

/** `?sfx=<pack>` picks the pack (`off` = none); default `sonniss` (spike; `kenney` = the CC0 arcade pack). */
export function soundPackFromUrl(): string | null {
  try {
    const q = new URLSearchParams(window.location.search).get('sfx');
    if (q === 'off' || q === '0') return null;
    return q && /^[a-z0-9_-]+$/i.test(q) ? q : 'sonniss';
  } catch { return 'sonniss'; }
}
