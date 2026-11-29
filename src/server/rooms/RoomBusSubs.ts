/**
 * A director's bus subscriptions, one per sector key (cold-sectors plan C1b).
 * Directors read the rooms through a live view of the sector room list, so a
 * room re-created under the same key (the dev reset, later a cold sector
 * warming) is the one they see; `add` moves the subscription onto its bus.
 * The boot calls `add` from `getSectorRooms().onAdd`.
 */
import type { Bus } from '../../core/events/Bus.js';

interface HasBus {
  eventBus(): Bus;
}

export class RoomBusSubs {
  private readonly subs = new Map<string, { bus: Bus; off: () => void }>();
  private live = false;

  /** `attach` subscribes to one room's bus and returns the unsubscribe. */
  constructor(private readonly attach: (bus: Bus) => () => void) {}

  /** Subscribe every room in `rooms`; from now on `add` subscribes too. */
  start(rooms: ReadonlyMap<string, HasBus>): void {
    this.live = true;
    for (const [key, room] of rooms) this.add(key, room);
  }

  /** Subscribe `room` under `key`, dropping an older room's bus. A no-op
   *  before `start`, after `stop`, or when this bus is already subscribed. */
  add(key: string, room: HasBus): void {
    if (!this.live) return;
    const bus = room.eventBus();
    const cur = this.subs.get(key);
    if (cur?.bus === bus) return;
    cur?.off();
    this.subs.set(key, { bus, off: this.attach(bus) });
  }

  /** Drop `key`'s subscription (only if it is on `room`'s bus, when given). */
  remove(key: string, room?: HasBus): void {
    const cur = this.subs.get(key);
    if (!cur || (room !== undefined && room.eventBus() !== cur.bus)) return;
    cur.off();
    this.subs.delete(key);
  }

  stop(): void {
    this.live = false;
    for (const s of this.subs.values()) s.off();
    this.subs.clear();
  }

  /** Tests and diagnostics. */
  get size(): number {
    return this.subs.size;
  }
}
