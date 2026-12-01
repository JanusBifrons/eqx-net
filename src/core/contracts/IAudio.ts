export interface IAudio {
  playLaserFire(x: number, y: number): void;
  playExplosion(x: number, y: number): void;
  setClockRate(rate: number): void;
  /** Sound spike: the listener is the camera centre; `half` = world units from centre to the side edge. */
  setListener(x: number, y: number, half: number): void;
  /** A one-shot sound from the pack at world (x, y) (UI sounds ignore the position). */
  play(soundId: string, x?: number, y?: number, scale?: number): void;
  /** Keep a held/looping sound for source `key` alive this frame; settled by `endFrame`. */
  hold(key: string, soundId: string, x: number, y: number, scale?: number, rate?: number): void;
  endFrame(): void;
  /** Sound spike: the listener is the camera centre;  = world units from centre to the side edge. */
  setListener(x: number, y: number, half: number): void;
  /** A one-shot sound from the pack at world (x, y) (UI sounds ignore the position). */
  play(soundId: string, x?: number, y?: number, scale?: number): void;
  /** Keep a held/looping sound for source  alive this frame; settled by . */
  hold(key: string, soundId: string, x: number, y: number, scale?: number, rate?: number): void;
  endFrame(): void;
  /**
   * Plan: crispy-kazoo, Commit 4 — pause boundary.
   * Suspend the underlying audio context (no playback until resumed).
   * The implementation returns a promise so callers can await the
   * suspended state; in practice the resolution is fire-and-forget.
   */
  suspendAll(): Promise<void>;
  resumeAll(): Promise<void>;
  dispose(): void;
}
