import { Howler } from 'howler';
import type { IAudio } from '@core/contracts/IAudio';
import { SfxEngine } from './SfxEngine.js';
import { SfxTape } from './sfxTape.js';
import { sfxFlag } from './soundHub.js';

/**
 * Howler concretion for `IAudio`. Sound spike: the pack + voice manager live
 * in `SfxEngine`; this class is the contract face. TiDi pitch-shift goes
 * through `setClockRate` (every voice's rate).
 *
 * Plan: crispy-kazoo, Commit 4 — pause boundary.
 * `suspendAll` / `resumeAll` toggle the underlying Web Audio context so
 * incoming SFX queue up rather than play during the loading curtain.
 *
 * `Howler.ctx` is GLOBAL and `close()` is IRREVERSIBLE — dispose only
 * unloads per-Howl buffers (no ctx mutation). Next service instance
 * reuses the same context, audio still works.
 */
export class HowlerAudioService implements IAudio {
  readonly sfx = new SfxEngine();

  constructor(pack: string | null = 'sonniss') {
    // Spike: the showcase shot reads `counts` (how often each sound started).
    (globalThis as { __eqxSfx?: SfxEngine }).__eqxSfx = this.sfx;
    // Spike: `?sfxrec=1` tapes every call for the sound lab's replay.
    if (sfxFlag('sfxrec')) this.sfx.tape = new SfxTape();
    if (pack) void this.sfx.load(pack).catch(() => { /* no pack: silent */ });
  }

  playLaserFire(x: number, y: number): void { this.sfx.play('laser', x, y); }

  playExplosion(x: number, y: number): void { this.sfx.play('explosion', x, y); }

  setClockRate(rate: number): void { this.sfx.setClockRate(rate); }

  setListener(x: number, y: number, half: number): void { this.sfx.setListener(x, y, half); }

  play(soundId: string, x = 0, y = 0, scale = 1): void { this.sfx.play(soundId, x, y, scale); }

  hold(key: string, soundId: string, x: number, y: number, scale = 1, rate = 1, offsetSec = 0): void {
    this.sfx.hold(key, soundId, x, y, scale, rate, offsetSec);
  }

  release(key: string, fadeMs: number): void {
    this.sfx.release(key, fadeMs);
  }

  endFrame(): void { this.sfx.endFrame(); }

  /** Suspend the global Web Audio context. Swallows the iOS Safari path
   *  where the context exists but has no `suspend()` method. */
  async suspendAll(): Promise<void> {
    const ctx = Howler.ctx;
    if (!ctx) return;
    if (typeof ctx.suspend !== 'function') return;
    try {
      await ctx.suspend();
    } catch {
      // Safari may reject; non-fatal.
    }
  }

  async resumeAll(): Promise<void> {
    const ctx = Howler.ctx;
    if (!ctx) return;
    if (typeof ctx.resume !== 'function') return;
    try {
      await ctx.resume();
    } catch {
      // Safari may reject; non-fatal.
    }
  }

  dispose(): void {
    this.sfx.dispose();
    // DELIBERATELY DO NOT call Howler.ctx.close() — global state, irreversible.
  }
}
