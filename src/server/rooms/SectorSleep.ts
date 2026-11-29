/**
 * Puts an empty galaxy sector to sleep and wakes it (empty-sectors plan, S3).
 *
 * The decision is `SectorAttention`'s (S2); this module only carries it out,
 * unless `EQX_SECTOR_SLEEP=0` turns it off (default on, S8).
 *
 * Asleep = the room leaves the shared tick pump (no `update()`: no 60 Hz
 * tick, no snapshot encode, no hit-check history), its physics world stops
 * stepping (`SET_PAUSED`), and its structure grid + turret timers are
 * cancelled. The room itself stays: ships, structures and records are kept
 * as they are, so a wake is instant and nothing is rebuilt. Time still
 * passes on the game clock: on wake the room is told how much game time it
 * slept (`onWake`) and owes the missed grid pulses (S4, `pulseCatchUp.ts`).
 *
 * A room with any connected client never sleeps (a pending-join hull is not
 * yet "present" to `playerCount()`, and its activation runs in `update()`).
 * The sector snapshot is saved on the way down, because the tick-counted
 * 60 s save does not run while asleep, and again every `SLEEP_RESAVE_MS` of
 * real time while it sleeps: a save older than 24 h is thrown away on boot
 * (`SNAPSHOT_STALENESS_MS`), which would wipe a long-sleeping sector.
 *
 * Cold (cold sectors C8): a sector asleep for `SectorColdOptions.afterMs`
 * that nothing else needs is disposed outright (`sectorCold.ts` says what
 * may keep it); its things live on in the save and the directors' records,
 * and the next arrival or spawn builds it again.
 */
import type { GameTimer } from '../../core/clock/GameClock.js';
import type { WorkerCmd as WorkerCommand } from './PhysicsWorkerProxy.js';

/** Read once per process: on unless `EQX_SECTOR_SLEEP=0|false` (the kill switch). */
export function isSectorSleepEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env['EQX_SECTOR_SLEEP'];
  return v !== '0' && v !== 'false';
}

/** Real time between saves while asleep (well inside the 24 h staleness cut). */
export const SLEEP_RESAVE_MS = 6 * 60 * 60 * 1000;

export interface SectorSleepDeps {
  /** Join / leave the shared room tick pump. */
  startTicks(): void;
  stopTicks(): void;
  /** Arm the room's slow gameplay timers (structure grid, turrets). */
  armTimers(): readonly GameTimer[];
  post(cmd: WorkerCommand): void;
  /** False while anything in the room needs its tick (a connected client). */
  canSleep(): boolean;
  /** Save the sector snapshot (galaxy rooms only). */
  persist(): void;
  /** A real-time repeating timer (the asleep re-save). */
  everyRealMs(ms: number, fn: () => void): GameTimer;
  /** The room's game clock (`gameClock.now()`). */
  gameNow(): number;
  /** Woken after `sleptGameMs` of game time asleep: owe the missed work (S4). */
  onWake(sleptGameMs: number): void;
}

/** The one room method the driver calls (`SectorRoom.setSectorAsleep`). */
export interface SleepableRoom {
  /** Sleep (true) or wake (false); returns whether the room is now asleep. */
  setSectorAsleep(asleep: boolean): boolean;
}

/** Cold sectors C8: when an asleep room is disposed (see `sectorCold.ts`). */
export interface SectorColdOptions<R> {
  /** Game ms a room stays asleep before it goes cold (0 = at once). */
  afterMs: number;
  /** False while anything still needs the room (seats, hulls, convoys, deals). */
  canGoCold(sectorKey: string, room: R): boolean;
  /** Dispose the room; it leaves the room list on its own once disposed. */
  goCold(sectorKey: string, room: R): void;
}

/**
 * Applies the attention answer to every galaxy room on each control tick.
 * Re-applied every tick (not only on attention changes), so a sleep a room
 * refused (a client was still connected) is retried once it can sleep.
 */
export class SectorSleepDriver<R extends SleepableRoom = SleepableRoom> {
  /** sectorKey → asleep, as of the last apply. */
  private readonly state = new Map<string, boolean>();
  /** sectorKey → asleep, as last reported. */
  private readonly reported = new Map<string, boolean>();
  /** sectorKey → game time it was first seen asleep (cold step). */
  private readonly asleepSince = new Map<string, number>();
  /** Rooms already sent cold (still listed until their dispose lands). */
  private readonly goneCold = new WeakSet<R>();

  constructor(
    private readonly rooms: ReadonlyMap<string, R>,
    private readonly onSwitch?: (sectorKey: string, asleep: boolean, asleepCount: number) => void,
    private readonly cold?: SectorColdOptions<R>,
  ) {}

  /** `now` is game time, read only by the cold step. */
  apply(isAwake: (sectorKey: string) => boolean, now = 0): void {
    let count = 0;
    for (const [key, room] of this.rooms) {
      if (this.goneCold.has(room)) continue;
      const asleep = room.setSectorAsleep(!isAwake(key));
      if (asleep) count++;
      this.state.set(key, asleep);
      if (this.cold !== undefined) this.coldStep(key, room, asleep, now);
    }
    // Second pass so each report carries the tick's final asleep count.
    for (const [key, asleep] of this.state) {
      if (asleep === (this.reported.get(key) ?? false)) continue;
      this.reported.set(key, asleep);
      this.onSwitch?.(key, asleep, count);
    }
  }

  private coldStep(key: string, room: R, asleep: boolean, now: number): void {
    const cold = this.cold!;
    if (!asleep) { this.asleepSince.delete(key); return; }
    const since = this.asleepSince.get(key) ?? now;
    this.asleepSince.set(key, since);
    if (now - since < cold.afterMs || !cold.canGoCold(key, room)) return;
    this.goneCold.add(room);
    this.asleepSince.delete(key);
    this.state.delete(key);
    this.reported.delete(key);
    cold.goCold(key, room);
  }

  /** Whether `sectorKey` was asleep after the last apply. */
  isAsleep(sectorKey: string): boolean {
    return this.state.get(sectorKey) ?? false;
  }
}

const PAUSE: WorkerCommand = { type: 'SET_PAUSED', paused: true };
const RESUME: WorkerCommand = { type: 'SET_PAUSED', paused: false };

export class SectorSleep {
  private timers: readonly GameTimer[] = [];
  private resave: GameTimer | null = null;
  private asleep = false;
  private disposed = false;
  private sleptAtGameMs = 0;

  constructor(private readonly deps: SectorSleepDeps) {}

  /** First start: ticks + timers. */
  start(): void {
    this.deps.startTicks();
    this.timers = this.deps.armTimers();
  }

  get isAsleep(): boolean { return this.asleep; }

  /** Sleep if allowed; returns whether the room is now asleep. */
  sleep(): boolean {
    if (this.asleep || this.disposed) return this.asleep;
    if (!this.deps.canSleep()) return false;
    this.deps.persist();
    this.deps.stopTicks();
    this.cancelTimers();
    this.deps.post(PAUSE);
    this.sleptAtGameMs = this.deps.gameNow();
    this.resave = this.deps.everyRealMs(SLEEP_RESAVE_MS, () => this.deps.persist());
    this.asleep = true;
    return true;
  }

  /** Wake at once (idempotent). */
  wake(): void {
    if (!this.asleep || this.disposed) return;
    this.asleep = false;
    this.cancelResave();
    this.deps.post(RESUME);
    this.timers = this.deps.armTimers();
    this.deps.startTicks();
    this.deps.onWake(this.deps.gameNow() - this.sleptAtGameMs);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelResave();
    this.cancelTimers();
    this.deps.stopTicks();
  }

  private cancelResave(): void {
    this.resave?.cancel();
    this.resave = null;
  }

  private cancelTimers(): void {
    for (const t of this.timers) t.cancel();
    this.timers = [];
  }
}
