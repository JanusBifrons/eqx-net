/** Sound spike: per-device sound settings (mute + master volume). */
import { loadJSON, saveJSON } from '../settings/userPrefs.js';

export interface SoundPrefs { muted: boolean; volume: number }
const KEY = 'eqx.sound';
export const DEFAULT_SOUND_PREFS: SoundPrefs = { muted: false, volume: 0.8 };

export function loadSoundPrefs(): SoundPrefs {
  return loadJSON<SoundPrefs>(KEY, null, (v) => {
    const o = v as Partial<SoundPrefs> | null;
    if (!o || typeof o !== 'object') return null;
    return {
      muted: o.muted === true,
      volume: typeof o.volume === 'number' && o.volume >= 0 && o.volume <= 1 ? o.volume : DEFAULT_SOUND_PREFS.volume,
    };
  }) ?? { ...DEFAULT_SOUND_PREFS };
}

export function saveSoundPrefs(p: SoundPrefs): void { saveJSON(KEY, null, p); }
