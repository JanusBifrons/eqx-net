/**
 * Sound spike: the sound pack + the voice manager behind `HowlerAudioService`.
 *
 * - A PACK is a folder `public/sfx/<pack>/` with `manifest.json` mapping sound
 *   ids to files (each encoded twice: Opus `.ogg` and AAC `.m4a`, Howler picks
 *   what the browser plays), gain, pitch jitter, audible radius (view halves,
 *   0 = UI sound, not placed in the world), per-sound voice cap, and `loop` /
 *   `held` (kept alive frame by frame by `hold`). Swap packs with `?sfx=<pack>`.
 * - ONE-SHOTS (`play`): at most `MAX_VOICES` at once. A new sound that would
 *   be too quiet to hear is never started; one over its own cap or the total
 *   cap steals the quietest voice if it is louder, else is dropped. Two of the
 *   same sound started in one frame close together merge into one, louder.
 * - HELD sounds (`hold`, engines and the railgun charge): the caller re-asks
 *   each frame for everything that should be sounding; `endFrame` keeps the
 *   loudest `cap` of each, moves them with their source, and fades out the rest.
 */
import { Howl, Howler } from 'howler';
import { distanceGain, panFor, type Listener } from './spatial.js';

export interface SfxDef {
  files: string[];
  gain: number;
  jitter: number;
  radius: number;
  cap: number;
  loop?: boolean;
  held?: boolean;
  ui?: boolean;
  /** A hero sound (railgun charge/fire/hit, break-up): the battle bed ducks under it. */
  hero?: boolean;
}
interface Manifest { name: string; sounds: Record<string, SfxDef> }

/** Most one-shots sounding at once (a phone mixer stays cheap well past this). */
export const MAX_VOICES = 24;
/** Quieter than this and a sound is not started at all. */
const MIN_GAIN = 0.02;
/** Same sound, same frame, this close (view halves): one louder voice instead. */
const MERGE_HALVES = 0.25;
const FADE_MS = 120;
/** Bed gain while a hero one-shot rings (about -10 dB), and under a heard charge (-16 dB: the battle recedes as the gun builds). */
const DUCK_SHOT = 0.32;
const DUCK_CHARGE = 0.16;
/** A hero one-shot holds the duck this long, then the bed comes back over DUCK_RELEASE_MS. */
const DUCK_HOLD_MS = 1100;
const DUCK_RELEASE_MS = 700;
/** Only a hero sound at least this loud (after distance) ducks the bed. */
const DUCK_MIN_GAIN = 0.25;

interface Sound { def: SfxDef; howls: Howl[]; kept: number }
interface Voice { sound: Sound; soundId: string; howl: Howl; id: number; gain: number; x: number; y: number; frame: number }
interface Held { sound: Sound; howl: Howl; id: number; seen: number }
interface Ask { key: string; soundId: string; x: number; y: number; scale: number; rate: number; gain: number; offset: number }

export class SfxEngine {
  private readonly sounds = new Map<string, Sound>();
  private readonly voices: Voice[] = [];
  private readonly held = new Map<string, Held>();
  private readonly asks: Ask[] = [];
  private askCount = 0;
  private frame = 0;
  private clockRate = 1;
  private duckUntil = -1e9;
  private chargeHeard = false;
  readonly listener: Listener = { x: 0, y: 0, half: 900 };
  /** Plays per sound id since load (diagnostics + the film's cue list). */
  readonly counts = new Map<string, number>();
  /** Starts and releases with their time (ms, `performance.now`), for the film's timing review. Capped. */
  readonly log: Array<[number, string]> = [];
  private note(what: string): void { if (this.log.length < 4000) this.log.push([performance.now(), what]); }

  async load(pack: string, base = '/sfx'): Promise<void> {
    const res = await fetch(`${base}/${pack}/manifest.json`);
    if (!res.ok) throw new Error(`sfx pack ${pack}: ${res.status}`);
    const m = (await res.json()) as Manifest;
    for (const [sid, def] of Object.entries(m.sounds)) {
      const howls = def.files.map((f) => new Howl({
        src: [`${base}/${pack}/${f}.ogg`, `${base}/${pack}/${f}.m4a`],
        loop: !!def.loop, preload: true,
      }));
      this.sounds.set(sid, { def, howls, kept: 0 });
    }
  }

  setListener(x: number, y: number, half: number): void {
    this.listener.x = x; this.listener.y = y; this.listener.half = half;
  }

  setClockRate(rate: number): void { this.clockRate = Math.max(0.5, rate); }

  private gainAt(def: SfxDef, x: number, y: number, scale: number): number {
    if (def.radius <= 0) return def.gain * scale;
    const g = def.gain * scale * distanceGain(this.listener, x, y, def.radius);
    return def.hero ? g : g * this.duck();
  }

  /** The bed gain now: down under a hero one-shot or a heard charge, else 1. */
  private duck(): number {
    const t = performance.now() - this.duckUntil;
    const shot = t <= 0 ? DUCK_SHOT : t >= DUCK_RELEASE_MS ? 1 : DUCK_SHOT + (1 - DUCK_SHOT) * (t / DUCK_RELEASE_MS);
    return this.chargeHeard && shot > DUCK_CHARGE ? DUCK_CHARGE : shot;
  }

  private rateFor(def: SfxDef, base = 1): number {
    return base * this.clockRate * (1 + (Math.random() * 2 - 1) * def.jitter);
  }

  /** A one-shot at world (x, y); UI sounds ignore the position. */
  play(soundId: string, x = 0, y = 0, scale = 1): void {
    const s = this.sounds.get(soundId);
    if (!s) return;
    const g = this.gainAt(s.def, x, y, scale);
    if (g < MIN_GAIN) return;
    if (s.def.hero && g >= DUCK_MIN_GAIN) { this.duckUntil = performance.now() + DUCK_HOLD_MS; this.duckVoices(); }
    // Same-frame merge.
    const mergeD = MERGE_HALVES * this.listener.half;
    let same = 0; let quietestSame: Voice | null = null;
    for (const v of this.voices) {
      if (v.soundId !== soundId) continue;
      if (v.frame === this.frame && Math.abs(v.x - x) < mergeD && Math.abs(v.y - y) < mergeD) {
        v.gain = Math.min(1, Math.max(v.gain, g) * 1.15);
        v.howl.volume(v.gain, v.id);
        return;
      }
      same++;
      if (!quietestSame || v.gain < quietestSame.gain) quietestSame = v;
    }
    if (same >= s.def.cap) {
      if (!quietestSame || quietestSame.gain >= g) return;
      this.stopVoice(quietestSame);
    } else if (this.voices.length >= MAX_VOICES) {
      let q = this.voices[0]!;
      for (const v of this.voices) if (v.gain < q.gain) q = v;
      if (q.gain >= g) return;
      this.stopVoice(q);
    }
    const howl = s.howls[(Math.random() * s.howls.length) | 0]!;
    const id = howl.play();
    howl.volume(g, id);
    howl.rate(this.rateFor(s.def), id);
    if (s.def.radius > 0) howl.stereo(panFor(this.listener, x), id);
    const voice: Voice = { sound: s, soundId, howl, id, gain: g, x, y, frame: this.frame };
    this.voices.push(voice);
    howl.once('end', () => this.dropVoice(voice), id);
    this.counts.set(soundId, (this.counts.get(soundId) ?? 0) + 1);
    this.note(soundId);
  }

  /** Keep a held sound (keyed by its source) alive this frame. */
  hold(key: string, soundId: string, x: number, y: number, scale = 1, rate = 1, offsetSec = 0): void {
    const s = this.sounds.get(soundId);
    if (!s) return;
    let a = this.asks[this.askCount];
    if (!a) { a = { key: '', soundId: '', x: 0, y: 0, scale: 1, rate: 1, gain: 0, offset: 0 }; this.asks.push(a); }
    a.key = key; a.soundId = soundId; a.x = x; a.y = y; a.scale = scale; a.rate = rate; a.offset = offsetSec;
    a.gain = this.gainAt(s.def, x, y, scale);
    this.askCount++;
  }

  /** Settle the held sounds for this frame; call once per frame after all `hold`s. */
  endFrame(): void {
    const n = this.askCount;
    // Loudest first, then each sound keeps its first `cap`.
    const asks = this.asks;
    for (let i = 1; i < n; i++) { // insertion sort: n is small, no allocation
      const a = asks[i]!; let j = i - 1;
      while (j >= 0 && asks[j]!.gain < a.gain) { asks[j + 1] = asks[j]!; j--; }
      asks[j + 1] = a;
    }
    this.frame++;
    const seen = this.frame;
    let heard = false;
    for (let i = 0; i < n; i++) { const a = asks[i]!; if (a.gain >= DUCK_MIN_GAIN && this.sounds.get(a.soundId)!.def.hero) { heard = true; break; } }
    if (heard && !this.chargeHeard) this.duckVoices(DUCK_CHARGE);
    this.chargeHeard = heard;
    for (const s of this.sounds.values()) s.kept = 0;
    for (let i = 0; i < n; i++) {
      const a = asks[i]!;
      if (a.gain < MIN_GAIN) continue;
      const s = this.sounds.get(a.soundId)!;
      if (s.kept >= s.def.cap) continue;
      s.kept++;
      let h = this.held.get(a.key);
      if (!h) {
        const howl = s.howls[(Math.random() * s.howls.length) | 0]!;
        const id = howl.play();
        // Join a sound already under way (a charge seen part-way through) at its point.
        if (a.offset > 0) howl.seek(Math.min(a.offset, Math.max(0, howl.duration() - 0.05)), id);
        howl.volume(0, id);
        howl.fade(0, a.gain, FADE_MS, id);
        h = { sound: s, howl, id, seen };
        this.held.set(a.key, h);
        this.counts.set(a.soundId, (this.counts.get(a.soundId) ?? 0) + 1);
        this.note(a.offset > 0 ? `${a.soundId}@${a.offset.toFixed(2)}` : a.soundId);
      } else {
        h.howl.volume(a.gain, h.id);
      }
      h.seen = seen;
      h.howl.rate(a.rate * this.clockRate, h.id);
      h.howl.stereo(panFor(this.listener, a.x), h.id);
    }
    this.askCount = 0;
    for (const [key, h] of this.held) {
      if (h.seen === seen) continue;
      const { howl, id } = h;
      howl.fade(howl.volume(id) as number, 0, FADE_MS, id);
      howl.once('fade', () => howl.stop(id), id);
      this.held.delete(key);
    }
  }

  /** Cut a held sound now with a short fade (`fadeMs`), e.g. a charge the instant its gun fires. */
  release(key: string, fadeMs: number): void {
    const h = this.held.get(key);
    if (!h) return;
    const { howl, id } = h;
    howl.fade(howl.volume(id) as number, 0, fadeMs, id);
    howl.once('fade', () => howl.stop(id), id);
    this.held.delete(key);
    this.note(`release ${key.split(':')[0]}`);
  }

  /** Turn down every world one-shot already ringing (older heroes' long tails too)
   *  when a hero sound starts: the newest hero always stands clear. */
  private duckVoices(k = DUCK_SHOT): void {
    for (const v of this.voices) if (v.sound.def.radius > 0) v.howl.volume(v.gain * k, v.id);
  }

  private stopVoice(v: Voice): void { v.howl.stop(v.id); this.dropVoice(v); }
  private dropVoice(v: Voice): void {
    const i = this.voices.indexOf(v);
    if (i >= 0) { this.voices[i] = this.voices[this.voices.length - 1]!; this.voices.pop(); }
  }

  activeVoices(): number { return this.voices.length + this.held.size; }

  setMuted(m: boolean): void { Howler.mute(m); }
  setVolume(v: number): void { Howler.volume(v); }

  dispose(): void {
    for (const s of this.sounds.values()) for (const h of s.howls) h.unload();
    this.sounds.clear(); this.voices.length = 0; this.held.clear();
  }
}
