/**
 * Sound spike: the sound pack + the voice manager behind `HowlerAudioService`.
 *
 * - A PACK is a folder `public/sfx/<pack>/` with `manifest.json` mapping sound
 *   ids to files (each encoded twice: Opus `.ogg` and AAC `.m4a`, Howler picks
 *   what the browser plays), a file trim, pitch jitter, audible radius (view
 *   halves, 0 = UI sound, not placed in the world), per-sound voice cap, and
 *   `loop` / `held` (kept alive frame by frame by `hold`). Swap packs with `?sfx=<pack>`.
 * - HDR MIX (the Battlefield method, DICE GDC 2009): every world sound has a
 *   real loudness `db`. A WINDOW rides the loudest sound now sounding; each
 *   voice plays at (its loudness - the window top), so the loudest is at full
 *   and the rest sit under it. Anything more than `HDR_RANGE` dB under the top
 *   is not started, and a ringing one fades out. The top follows each sound's
 *   modelled envelope (`sustain`, then `decay` dB/s: how long it owns the mix,
 *   not the file's own tail) and falls back at most `HDR_RELEASE` dB/s.
 * - One-shots (`play`) are queued and decided together in `endFrame`, loudest
 *   first, so a quiet sound queued before a loud one in the same frame is
 *   judged against it. Voice limits: per sound (`cap`), per type (`group`),
 *   and `MAX_VOICES` in all; a louder newcomer takes the quietest voice's place.
 * - HELD sounds (`hold`, engines and the railgun charge): the caller re-asks
 *   each frame for everything that should be sounding; `endFrame` keeps the
 *   loudest of each, moves them with their source, and fades out the rest.
 */
import { Howl, Howler } from 'howler';
import { distanceGain, panFor, type Listener } from './spatial.js';
import { SfxTape } from './sfxTape.js';

export type SfxGroup = 'heavy' | 'medium' | 'light' | 'engine' | 'charge';

export interface SfxDef {
  files: string[];
  /** File trim (0..1): the voice's volume when it is the loudest sound playing. */
  trim?: number;
  /** Loudness at the source, dB (railgun shot 140 ... engine 85). World sounds only. */
  db?: number;
  /** A held ramp (the charge): its loudness climbs from `rampFrom` to `db` over `rampS` s of the sound. */
  rampFrom?: number;
  rampS?: number;
  /** Owns the mix at full `db` for this long (s), then falls `decay` dB/s (window only). */
  sustain?: number;
  decay?: number;
  group?: SfxGroup;
  jitter: number;
  radius: number;
  cap: number;
  loop?: boolean;
  held?: boolean;
  ui?: boolean;
  /** Old mix only (kept so the lab can replay it): the pre-HDR gain. */
  gain?: number;
}
interface Manifest { name: string; sounds: Record<string, SfxDef> }

/** Most one-shots sounding at once (a phone mixer stays cheap well past this). */
export const MAX_VOICES = 24;
/** The window: a sound this far (dB) under the loudest is not played. */
export const HDR_RANGE = 30;
/** The window top falls back at most this fast (dB/s). */
export const HDR_RELEASE = 20;
/** The window top never sits below this: a quiet scene stays quiet. */
export const HDR_FLOOR = 100;
/** Voices per type at once. */
export const GROUP_CAP: Record<SfxGroup, number> = { heavy: 2, medium: 4, light: 6, engine: 3, charge: 2 };
/** Same sound, same frame, this close (view halves): one louder voice instead. */
const MERGE_HALVES = 0.25;
const MERGE_DB = 1.5;
const FADE_MS = 120;
/** A culled or replaced voice fades out this fast (no click). */
const CULL_FADE_MS = 60;
/** Ringing voices' volume is re-set only when it moves this much (ratio). */
const GAIN_EPS = 0.06;
const MAX_PENDING = 96;

interface Sound { def: SfxDef; howls: Howl[]; kept: number }
interface Voice { sound: Sound; soundId: string; howl: Howl; id: number; l0: number; born: number; gain: number; x: number; y: number; frame: number }
interface Held { sound: Sound; howl: Howl; id: number; seen: number; born: number }
interface Ask { key: string; soundId: string; x: number; y: number; scale: number; rate: number; l0: number; lwin: number; offset: number }
interface Pending { soundId: string; x: number; y: number; scale: number; l0: number }

const dbOf = (g: number): number => (g > 0 ? 20 * Math.log10(g) : -Infinity);
const gainOf = (db: number): number => Math.pow(10, db / 20);

export class SfxEngine {
  private readonly sounds = new Map<string, Sound>();
  private readonly voices: Voice[] = [];
  private readonly held = new Map<string, Held>();
  private readonly asks: Ask[] = [];
  private askCount = 0;
  private readonly pending: Pending[] = [];
  private pendingCount = 0;
  private readonly groupUse: Record<SfxGroup, number> = { heavy: 0, medium: 0, light: 0, engine: 0, charge: 0 };
  private frame = 0;
  private clockRate = 1;
  /** The window top (dB) and when it was last settled. */
  top = HDR_FLOOR;
  private lastFrameAt = -1;
  readonly listener: Listener = { x: 0, y: 0, half: 900 };
  /** Plays per sound id since load (diagnostics + the film's cue list). */
  readonly counts = new Map<string, number>();
  /** Starts and releases with their time (ms, `performance.now`), for the film's timing review. Capped. */
  readonly log: Array<[number, string]> = [];
  /** Every call into the engine, for the lab's replay (`?sfxrec=1`). */
  tape: SfxTape | null = null;
  private note(what: string): void { if (this.log.length < 4000) this.log.push([performance.now(), what]); }

  constructor(private readonly now: () => number = () => performance.now()) {}

  async load(pack: string, base = '/sfx'): Promise<void> {
    const res = await fetch(`${base}/${pack}/manifest.json`);
    if (!res.ok) throw new Error(`sfx pack ${pack}: ${res.status}`);
    const m = (await res.json()) as Manifest;
    for (const [sid, def] of Object.entries(m.sounds)) {
      const howls = def.files.map((f) => new Howl({
        src: [`${base}/${pack}/${f}.ogg`, `${base}/${pack}/${f}.m4a`],
        loop: !!def.loop, preload: true,
      }));
      this.addSound(sid, def, howls);
    }
  }

  /** Register a sound (tests pass fake howls). */
  addSound(sid: string, def: SfxDef, howls: Howl[]): void { this.sounds.set(sid, { def, howls, kept: 0 }); }

  setListener(x: number, y: number, half: number): void {
    this.tape?.listener(this.now(), x, y, half);
    this.listener.x = x; this.listener.y = y; this.listener.half = half;
  }

  setClockRate(rate: number): void { this.clockRate = Math.max(0.5, rate); }

  /** Loudness (dB) of a world sound at (x, y) as heard at the camera; -Infinity when out of range. */
  private dbAt(def: SfxDef, x: number, y: number, scale: number): number {
    return (def.db ?? 90) + dbOf(scale * distanceGain(this.listener, x, y, def.radius));
  }

  /** A voice's volume under the window now. */
  private gainFor(def: SfxDef, l0: number): number {
    return (def.trim ?? 1) * Math.min(1, gainOf(l0 - this.top));
  }

  /** Window-only loudness of a one-shot `age` s after it started. */
  private static envelope(def: SfxDef, l0: number, age: number): number {
    const over = age - (def.sustain ?? 0.3);
    return over > 0 ? l0 - over * (def.decay ?? 20) : l0;
  }

  private rateFor(def: SfxDef, base = 1): number {
    return base * this.clockRate * (1 + (Math.random() * 2 - 1) * def.jitter);
  }

  /** A one-shot at world (x, y); UI sounds play now and ignore the window. */
  play(soundId: string, x = 0, y = 0, scale = 1): void {
    const s = this.sounds.get(soundId);
    if (!s) return;
    this.tape?.play(this.now(), soundId, x, y, scale);
    if (s.def.radius <= 0) { this.start(s, soundId, 0, 0, Infinity, (s.def.trim ?? 1) * scale); return; }
    const l0 = this.dbAt(s.def, x, y, scale);
    if (l0 === -Infinity || this.pendingCount >= MAX_PENDING) return;
    let p = this.pending[this.pendingCount];
    if (!p) { p = { soundId: '', x: 0, y: 0, scale: 1, l0: 0 }; this.pending.push(p); }
    p.soundId = soundId; p.x = x; p.y = y; p.scale = scale; p.l0 = l0;
    this.pendingCount++;
  }

  /** Keep a held sound (keyed by its source) alive this frame. */
  hold(key: string, soundId: string, x: number, y: number, scale = 1, rate = 1, offsetSec = 0): void {
    const s = this.sounds.get(soundId);
    if (!s) return;
    this.tape?.hold(this.now(), key, soundId, x, y, scale, rate, offsetSec);
    let a = this.asks[this.askCount];
    if (!a) { a = { key: '', soundId: '', x: 0, y: 0, scale: 1, rate: 1, l0: 0, lwin: 0, offset: 0 }; this.asks.push(a); }
    a.key = key; a.soundId = soundId; a.x = x; a.y = y; a.scale = scale; a.rate = rate; a.offset = offsetSec;
    a.l0 = s.def.radius <= 0 ? Infinity : this.dbAt(s.def, x, y, scale);
    this.askCount++;
  }

  /** Settle the frame: the window, held sounds, queued one-shots, ringing voices. Call once per frame. */
  endFrame(): void {
    const t = this.now();
    this.tape?.endFrame(t);
    const dt = this.lastFrameAt < 0 ? 0 : Math.max(0, (t - this.lastFrameAt) / 1000);
    this.lastFrameAt = t;
    this.frame++;
    const n = this.askCount;
    const asks = this.asks;

    // 1. The window top: the loudest thing sounding or about to.
    let want = HDR_FLOOR;
    for (const v of this.voices) {
      if (v.l0 === Infinity) continue;
      const l = SfxEngine.envelope(v.sound.def, v.l0, (t - v.born) / 1000);
      if (l > want) want = l;
    }
    for (let i = 0; i < n; i++) {
      const a = asks[i]!;
      if (a.l0 === Infinity || a.l0 === -Infinity) { a.lwin = -Infinity; continue; }
      const def = this.sounds.get(a.soundId)!.def;
      const h = this.held.get(a.key);
      if (def.rampS) {
        const k = Math.min(1, Math.max(0, a.offset / def.rampS));
        a.lwin = a.l0 - (1 - k) * ((def.db ?? 90) - (def.rampFrom ?? def.db ?? 90));
      } else a.lwin = SfxEngine.envelope(def, a.l0, h ? (t - h.born) / 1000 : 0);
      if (a.lwin > want) want = a.lwin;
    }
    for (let i = 0; i < this.pendingCount; i++) if (this.pending[i]!.l0 > want) want = this.pending[i]!.l0;
    const fell = this.top - HDR_RELEASE * dt;
    this.top = want > fell ? want : fell;
    const cut = this.top - HDR_RANGE;

    // 2. Held sounds: loudest first, each sound and type keeps its first `cap`.
    for (let i = 1; i < n; i++) { // insertion sort: n is small, no allocation
      const a = asks[i]!; let j = i - 1;
      while (j >= 0 && asks[j]!.l0 < a.l0) { asks[j + 1] = asks[j]!; j--; }
      asks[j + 1] = a;
    }
    const seen = this.frame;
    for (const s of this.sounds.values()) s.kept = 0;
    this.clearGroupUse();
    for (let i = 0; i < n; i++) {
      const a = asks[i]!;
      if (a.l0 < cut) continue;
      const s = this.sounds.get(a.soundId)!;
      if (s.kept >= s.def.cap) continue;
      const g = s.def.group;
      if (g && this.groupUse[g] >= GROUP_CAP[g]) continue;
      s.kept++;
      if (g) this.groupUse[g]++;
      const gain = a.l0 === Infinity ? (s.def.trim ?? 1) * a.scale : this.gainFor(s.def, a.l0);
      let h = this.held.get(a.key);
      if (!h) {
        const howl = s.howls[(Math.random() * s.howls.length) | 0]!;
        const id = howl.play();
        // Join a sound already under way (a charge seen part-way through) at its point.
        if (a.offset > 0) howl.seek(Math.min(a.offset, Math.max(0, howl.duration() - 0.05)), id);
        howl.volume(0, id);
        howl.fade(0, gain, FADE_MS, id);
        h = { sound: s, howl, id, seen, born: t };
        this.held.set(a.key, h);
        this.counts.set(a.soundId, (this.counts.get(a.soundId) ?? 0) + 1);
        this.note(a.offset > 0 ? `${a.soundId}@${a.offset.toFixed(2)}` : a.soundId);
      } else {
        h.howl.volume(gain, h.id);
      }
      h.seen = seen;
      h.howl.rate(a.rate * this.clockRate, h.id);
      h.howl.stereo(panFor(this.listener, a.x), h.id);
    }
    this.askCount = 0;
    for (const [key, h] of this.held) {
      if (h.seen === seen) continue;
      this.fadeOut(h.howl, h.id, FADE_MS);
      this.held.delete(key);
    }

    // 3. Ringing one-shots: re-place under the window; fade out what fell out of it.
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i]!;
      if (v.l0 === Infinity) continue;
      if (v.l0 < cut) { this.fadeOut(v.howl, v.id, CULL_FADE_MS); this.dropAt(i); continue; }
      const g = this.gainFor(v.sound.def, v.l0);
      if (Math.abs(g - v.gain) > v.gain * GAIN_EPS) { v.gain = g; v.howl.volume(g, v.id); }
    }

    // 4. Queued one-shots, loudest first.
    const pend = this.pending; const pn = this.pendingCount;
    for (let i = 1; i < pn; i++) {
      const p = pend[i]!; let j = i - 1;
      while (j >= 0 && pend[j]!.l0 < p.l0) { pend[j + 1] = pend[j]!; j--; }
      pend[j + 1] = p;
    }
    for (let i = 0; i < pn; i++) this.startPending(pend[i]!, cut, t);
    this.pendingCount = 0;
  }

  private startPending(p: Pending, cut: number, t: number): void {
    if (p.l0 < cut) return;
    const s = this.sounds.get(p.soundId)!;
    // Same-frame merge: one louder voice.
    const mergeD = MERGE_HALVES * this.listener.half;
    let same = 0; let quietSame = -1; let groupN = 0; let quietGroup = -1; let quietAll = -1;
    const g = s.def.group;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i]!;
      if (quietAll < 0 || v.l0 < this.voices[quietAll]!.l0) quietAll = i;
      if (g && v.sound.def.group === g) { groupN++; if (quietGroup < 0 || v.l0 < this.voices[quietGroup]!.l0) quietGroup = i; }
      if (v.soundId !== p.soundId) continue;
      if (v.frame === this.frame && Math.abs(v.x - p.x) < mergeD && Math.abs(v.y - p.y) < mergeD) {
        v.l0 = Math.min(Math.max(v.l0, p.l0) + MERGE_DB, (s.def.db ?? 90) + 6);
        v.gain = this.gainFor(s.def, v.l0); v.howl.volume(v.gain, v.id);
        return;
      }
      same++;
      if (quietSame < 0 || v.l0 < this.voices[quietSame]!.l0) quietSame = i;
    }
    // Limits: per sound, then per type, then in all; a louder newcomer replaces the quietest.
    const victim = same >= s.def.cap ? quietSame
      : g && groupN >= GROUP_CAP[g] ? quietGroup
        : this.voices.length >= MAX_VOICES ? quietAll : -2;
    if (victim !== -2) {
      if (victim < 0 || this.voices[victim]!.l0 >= p.l0) return;
      const v = this.voices[victim]!;
      this.fadeOut(v.howl, v.id, CULL_FADE_MS); this.dropAt(victim);
    }
    this.start(s, p.soundId, p.x, p.y, p.l0, this.gainFor(s.def, p.l0), t);
  }

  private start(s: Sound, soundId: string, x: number, y: number, l0: number, gain: number, t = this.now()): void {
    const howl = s.howls[(Math.random() * s.howls.length) | 0]!;
    const id = howl.play();
    howl.volume(gain, id);
    howl.rate(this.rateFor(s.def), id);
    if (s.def.radius > 0) howl.stereo(panFor(this.listener, x), id);
    const voice: Voice = { sound: s, soundId, howl, id, l0, born: t, gain, x, y, frame: this.frame };
    this.voices.push(voice);
    howl.once('end', () => this.dropVoice(voice), id); // TODO: alloc-debt (spike): closure per voice
    this.counts.set(soundId, (this.counts.get(soundId) ?? 0) + 1);
    this.note(soundId);
  }

  /** Cut a held sound now with a short fade (`fadeMs`), e.g. a charge the instant its gun fires. */
  release(key: string, fadeMs: number): void {
    this.tape?.release(this.now(), key, fadeMs);
    const h = this.held.get(key);
    if (!h) return;
    this.fadeOut(h.howl, h.id, fadeMs);
    this.held.delete(key);
    this.note(`release ${key.split(':')[0]}`);
  }

  private fadeOut(howl: Howl, id: number, ms: number): void {
    howl.fade(howl.volume(id) as number, 0, ms, id);
    howl.once('fade', () => howl.stop(id), id); // TODO: alloc-debt (spike): closure per fade
  }

  private clearGroupUse(): void {
    const u = this.groupUse; u.heavy = 0; u.medium = 0; u.light = 0; u.engine = 0; u.charge = 0;
  }

  private dropAt(i: number): void { this.voices[i] = this.voices[this.voices.length - 1]!; this.voices.pop(); }
  private dropVoice(v: Voice): void { const i = this.voices.indexOf(v); if (i >= 0) this.dropAt(i); }

  activeVoices(): number { return this.voices.length + this.held.size; }

  /** What is sounding now, loudest first: for `?sfxdebug=1` and the lab (not per frame). */
  debugLines(): string[] {
    const rows: Array<[number, string]> = [];
    for (const v of this.voices) rows.push([v.l0, `${v.soundId.padEnd(16)} ${v.l0 === Infinity ? ' ui' : v.l0.toFixed(0).padStart(3)} dB  ${dbOf(v.gain).toFixed(0).padStart(4)}`]);
    for (const [key, h] of this.held) {
      const g = h.howl.volume(h.id) as number;
      rows.push([dbOf(g) + this.top, `${(key.split(':')[0] + ' ' + (h.sound.def.files[0] ?? '')).padEnd(16)} held  ${dbOf(g).toFixed(0).padStart(4)}`]);
    }
    rows.sort((a, b) => b[0] - a[0]);
    return [`window top ${this.top.toFixed(0)} dB, cut below ${(this.top - HDR_RANGE).toFixed(0)}`, ...rows.map((r) => r[1])];
  }

  setMuted(m: boolean): void { Howler.mute(m); }
  setVolume(v: number): void { Howler.volume(v); }

  dispose(): void {
    for (const s of this.sounds.values()) for (const h of s.howls) h.unload();
    this.sounds.clear(); this.voices.length = 0; this.held.clear();
  }
}
