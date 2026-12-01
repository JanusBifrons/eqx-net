/**
 * Sound spike: the one live `SoundDirector`, set by App's bootstrap with the
 * audio service and stepped by the RAF loop (`stepSound`). Module singleton so
 * the loop needs no new dependency.
 */
import type { IAudio } from '@core/contracts/IAudio';
import type { RenderMirror } from '@core/contracts/render/RenderMirror';
import { SoundDirector } from './soundDirector.js';

let director: SoundDirector | null = null;
let debugEl: HTMLPreElement | null = null;
let debugFrame = 0;

export function installSound(audio: IAudio | null): void {
  director = audio ? new SoundDirector(audio) : null;
  if (audio) installSoundDebug();
}

/** Once per frame, before the one-frame triggers are cleared. */
export function stepSound(m: RenderMirror, didRender: boolean, viewX: number, viewY: number, viewHalf: number): void {
  if (!director || !didRender) return;
  director.step(m, viewX, viewY, viewHalf);
  if (debugEl && ++debugFrame % 15 === 0) {
    const e = (globalThis as { __eqxSfx?: { debugLines(): string[] } }).__eqxSfx;
    if (e) debugEl.textContent = e.debugLines().join('\n'); // TODO: alloc-debt (spike): debug view only, 4 Hz
  }
}

/** `?<name>=1` on the page URL (spike flags: `sfxrec`, `sfxdebug`). */
export function sfxFlag(name: string): boolean {
  try { return new URLSearchParams(window.location.search).get(name) === '1'; } catch { return false; }
}

/** `?sfxdebug=1`: a live list of what is sounding (spike debug view, not a HUD widget). */
export function installSoundDebug(): void {
  if (!sfxFlag('sfxdebug') || debugEl) return;
  debugEl = document.createElement('pre');
  debugEl.dataset.testid = 'sfx-debug';
  debugEl.style.cssText = 'position:fixed;left:4px;top:40px;z-index:99999;margin:0;padding:4px 6px;font:10px/1.25 monospace;color:#cfe;background:rgba(0,0,0,.6);pointer-events:none;white-space:pre';
  document.body.appendChild(debugEl);
}

/** `?sfx=<pack>` picks the pack (`off` = none); default `sonniss` (spike; `kenney` = the CC0 arcade pack). */
export function soundPackFromUrl(): string | null {
  try {
    const q = new URLSearchParams(window.location.search).get('sfx');
    if (q === 'off' || q === '0') return null;
    return q && /^[a-z0-9_-]+$/i.test(q) ? q : 'sonniss';
  } catch { return 'sonniss'; }
}
