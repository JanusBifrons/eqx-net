/**
 * The one list of live sector rooms (cold-sectors plan C1). Every room with a
 * sector key joins it in onCreate and leaves it in onDispose, so the list is
 * always the rooms that exist right now: a room re-created by the dev reset
 * (or, later, warmed from cold) replaces the old one in place.
 *
 * Everything that needs "the rooms" reads a live `view` of this list instead
 * of keeping its own copy: the squad/economy directors (the booted galaxy
 * sectors), the teleport broker (every room outside the sandbox seal) and
 * sector sleep (both of those plus the sandbox).
 */

/** A live, filtered, read-only window on the list. Never a copy. Iterates in
 *  list order, or in `order` when given (then only those keys). */
class SectorRoomView<R> implements ReadonlyMap<string, R> {
  constructor(
    private readonly src: ReadonlyMap<string, R>,
    private readonly keep: (key: string) => boolean,
    private readonly order: Iterable<string> | null = null,
  ) {}

  get(key: string): R | undefined {
    return this.keep(key) ? this.src.get(key) : undefined;
  }
  has(key: string): boolean {
    return this.keep(key) && this.src.has(key);
  }
  get size(): number {
    let n = 0;
    for (const _ of this.entries()) n++;
    return n;
  }
  *entries(): MapIterator<[string, R]> {
    if (this.order === null) {
      for (const e of this.src) if (this.keep(e[0])) yield e;
      return;
    }
    for (const k of this.order) {
      const v = this.src.get(k);
      if (v !== undefined) yield [k, v];
    }
  }
  *keys(): MapIterator<string> {
    for (const [k] of this.entries()) yield k;
  }
  *values(): MapIterator<R> {
    for (const [, v] of this.entries()) yield v;
  }
  [Symbol.iterator](): MapIterator<[string, R]> {
    return this.entries();
  }
  forEach(fn: (value: R, key: string, map: ReadonlyMap<string, R>) => void): void {
    for (const [k, v] of this.entries()) fn(v, k, this);
  }
  /** The keys a `viewOf` view stands for, loaded or not (`roomKeysOf`). */
  coveredKeys(): string[] | null {
    return this.order === null ? null : [...this.order];
  }
}

/** What a room map may say about the sectors it stands for. */
interface CoversKeys {
  coveredKeys?(): string[] | null;
}

/**
 * The sector keys a room map stands for, in order, whether each sector is
 * loaded right now or not (lazy sectors): a `viewOf` view's keys, or the live
 * side's keys of a `withColdRooms` map. Any other map: the keys it holds.
 * A list of sectors kept past the call reads this, never `rooms.keys()`,
 * which holds only the sectors loaded at that moment.
 */
export function roomKeysOf(rooms: ReadonlyMap<string, unknown>): string[] {
  return (rooms as CoversKeys).coveredKeys?.() ?? [...rooms.keys()];
}

export class SectorRoomList<R> {
  private readonly rooms = new Map<string, R>();
  private readonly addListeners = new Set<(key: string, room: R) => void>();
  private readonly removeListeners = new Set<(key: string, room: R) => void>();

  /** A room joins (onCreate). Replaces any earlier room with the same key. */
  add(key: string, room: R): void {
    this.rooms.set(key, room);
    for (const fn of this.addListeners) fn(key, room);
  }

  /** A room leaves (onDispose). A no-op when a newer room already holds the key. */
  remove(key: string, room: R): void {
    if (this.rooms.get(key) !== room) return;
    this.rooms.delete(key);
    for (const fn of this.removeListeners) fn(key, room);
  }

  get(key: string): R | undefined {
    return this.rooms.get(key);
  }

  /** Called whenever a room joins, including one replacing a disposed room. */
  onAdd(fn: (key: string, room: R) => void): () => void {
    this.addListeners.add(fn);
    return () => this.addListeners.delete(fn);
  }

  /** Called when a room really leaves (never for a late dispose whose key a
   *  newer room already holds). The room is still whole: readers may take a
   *  last look at it (cold sectors C7). */
  onRemove(fn: (key: string, room: R) => void): () => void {
    this.removeListeners.add(fn);
    return () => this.removeListeners.delete(fn);
  }

  /** A live read-only window holding only the keys `keep` admits. */
  view(keep: (key: string) => boolean = () => true): ReadonlyMap<string, R> {
    return new SectorRoomView(this.rooms, keep);
  }

  /** A live read-only window holding only `keys`, iterated in `keys` order
   *  (stable when a room is re-created and re-joins at the end of the list). */
  viewOf(keys: ReadonlySet<string>): ReadonlyMap<string, R> {
    return new SectorRoomView(this.rooms, (k) => keys.has(k), keys);
  }

  /** Tests only. */
  clear(): void {
    this.rooms.clear();
    this.addListeners.clear();
    this.removeListeners.clear();
  }
}
