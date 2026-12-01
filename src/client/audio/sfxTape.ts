/**
 * Sound spike: a tape of every call into `SfxEngine` (listener, play, hold,
 * release, endFrame) with its time, so the sound lab can replay a real battle
 * through any build of the engine (old mix vs new). On with `?sfxrec=1`.
 * Fixed-size: records stop when full, nothing allocates per call (keys and
 * sound ids are interned once).
 */
export const TAPE_OPS = 250_000;
/** Doubles per op: code, t, sound, key, x, y, scale, rate, offset-or-fade. */
export const TAPE_STRIDE = 9;
export const enum TapeOp { Listener = 0, Play = 1, Hold = 2, Release = 3, EndFrame = 4 }

export interface TapeJson { names: string[]; ops: number[] }

export class SfxTape {
  readonly buf = new Float64Array(TAPE_OPS * TAPE_STRIDE);
  n = 0;
  private readonly names: string[] = [];
  private readonly index = new Map<string, number>();

  private id(s: string): number {
    let i = this.index.get(s);
    if (i === undefined) { i = this.names.length; this.names.push(s); this.index.set(s, i); }
    return i;
  }

  private put(op: TapeOp, t: number, sound: number, key: number, x: number, y: number, a: number, b: number, c: number): void {
    if (this.n >= TAPE_OPS) return;
    const o = this.n++ * TAPE_STRIDE; const f = this.buf;
    f[o] = op; f[o + 1] = t; f[o + 2] = sound; f[o + 3] = key; f[o + 4] = x; f[o + 5] = y; f[o + 6] = a; f[o + 7] = b; f[o + 8] = c;
  }

  listener(t: number, x: number, y: number, half: number): void { this.put(TapeOp.Listener, t, -1, -1, x, y, half, 0, 0); }
  play(t: number, sound: string, x: number, y: number, scale: number): void { this.put(TapeOp.Play, t, this.id(sound), -1, x, y, scale, 0, 0); }
  hold(t: number, key: string, sound: string, x: number, y: number, scale: number, rate: number, offset: number): void {
    this.put(TapeOp.Hold, t, this.id(sound), this.id(key), x, y, scale, rate, offset);
  }
  release(t: number, key: string, fadeMs: number): void { this.put(TapeOp.Release, t, -1, this.id(key), 0, 0, 0, 0, fadeMs); }
  endFrame(t: number): void { this.put(TapeOp.EndFrame, t, -1, -1, 0, 0, 0, 0, 0); }

  /** The ops from `fromMs` to `toMs` (tape time), times rebased to 0, numbers rounded. */
  toJson(fromMs = -Infinity, toMs = Infinity): TapeJson {
    const ops: number[] = [];
    let t0 = NaN;
    for (let i = 0; i < this.n; i++) {
      const o = i * TAPE_STRIDE; const t = this.buf[o + 1]!;
      if (t < fromMs || t > toMs) continue;
      if (Number.isNaN(t0)) t0 = t;
      ops.push(this.buf[o]!, Math.round(t - t0));
      for (let k = 2; k < TAPE_STRIDE; k++) ops.push(Math.round(this.buf[o + k]! * 100) / 100);
    }
    return { names: this.names.slice(), ops };
  }
}

/** Re-issue a tape into an engine-shaped target in real time; returns a stop function. */
export interface TapeTarget {
  setListener(x: number, y: number, half: number): void;
  play(id: string, x: number, y: number, scale: number): void;
  hold(key: string, id: string, x: number, y: number, scale: number, rate: number, offset: number): void;
  release(key: string, fadeMs: number): void;
  endFrame(): void;
}

export function replayTape(tape: TapeJson, target: TapeTarget, onTime?: (ms: number) => void, startMs = 0): () => void {
  const { names, ops } = tape;
  const S = TAPE_STRIDE;
  let i = 0;
  while (i < ops.length && ops[i + 1]! < startMs) i += S;
  const begin = performance.now() - startMs;
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    const now = performance.now() - begin;
    while (i < ops.length && ops[i + 1]! <= now) {
      const op = ops[i]!; const sound = names[ops[i + 2]!] ?? ''; const key = names[ops[i + 3]!] ?? '';
      const x = ops[i + 4]!, y = ops[i + 5]!, a = ops[i + 6]!, b = ops[i + 7]!, c = ops[i + 8]!;
      if (op === TapeOp.Listener) target.setListener(x, y, a);
      else if (op === TapeOp.Play) target.play(sound, x, y, a);
      else if (op === TapeOp.Hold) target.hold(key, sound, x, y, a, b, c);
      else if (op === TapeOp.Release) target.release(key, c);
      else target.endFrame();
      i += S;
    }
    onTime?.(now);
    if (i < ops.length) requestAnimationFrame(tick); else stopped = true;
  };
  requestAnimationFrame(tick);
  return () => { stopped = true; };
}
