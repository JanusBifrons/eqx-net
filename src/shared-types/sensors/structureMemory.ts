/**
 * Sensors S8: a side's memory of other sides' structures. Plain data only
 * (a Map of plain records), because the table that owns it
 * (`SensorContactTable.memory`) rides the render mirror to the worker
 * renderer by structured clone. Guide: docs/architecture/sensors.md
 * "S8 structure memory".
 *
 * ONE rule for both ends (#15): the client (S8, `rememberStructures`) and
 * the server's per-side memory (B2.1, `SideStructureMemory`) both drive it
 * through `beginBeat` / `noteStanding` / `noteGone` / `writeMemo`; parity:
 * `tests/unit/structureMemoryParity.test.ts`.
 *
 * A record is written once per received sensor list (1 Hz) for each enemy
 * structure the side SEES, and is what the client draws while the
 * structure is unseen: its kind, pose and last-seen state, frozen. The
 * client's starts empty on every join and reload; the server's on every
 * room start (not persisted).
 * Records are pooled, so a beat allocates nothing once the pool has grown to
 * the high-water mark (#14).
 */

/** One remembered structure, as it was on the last beat the side saw it. */
export interface StructureMemo {
  /** Structure-kind id (the swarm entry's `shipKind`). */
  kind: string;
  /** Pose (game space, Y up). */
  x: number;
  y: number;
  angle: number;
  radius: number;
  /** Built (else a blueprint under construction). */
  built: boolean;
  /** Construction fraction 0..1 (1 when built). */
  buildPct: number;
  /** Hull fraction 0..1 (1 when the row had none: undamaged). */
  hpPct: number;
  /** `StructureMemory.stamp` of the last list it was SEEN on. */
  seenStamp: number;
  /** Sensors B2.6: the owner string as the structure row carries it
   *  (`parseOwner` decides its side); '' = unknown. */
  owner: string;
  /** B2.6: the owner's display name as the row carries it
   *  (`structureOwnerNames`); '' = none. */
  ownerName: string;
}

export class StructureMemory {
  /** Swarm entityId → memo. */
  readonly structures = new Map<number, StructureMemo>();
  /** Received lists processed (`rememberStructures`); 0 before the first. */
  stamp = 0;
  private readonly pool: StructureMemo[] = [];

  /** The memo for `id`, reused when present, else from the pool. */
  take(id: number): StructureMemo {
    let m = this.structures.get(id);
    if (m === undefined) {
      m = this.pool.pop() ?? { kind: '', x: 0, y: 0, angle: 0, radius: 0, built: false, buildPct: 0, hpPct: 1, seenStamp: 0, owner: '', ownerName: '' };
      this.structures.set(id, m);
    }
    return m;
  }

  /** Forget `id` (its record returns to the pool). */
  drop(id: number): void {
    const m = this.structures.get(id);
    if (m === undefined) return;
    this.structures.delete(id);
    this.pool.push(m);
  }

  /** Start one beat (a received list on the client, a sensor beat on the server). */
  beginBeat(): void {
    this.stamp++;
  }

  /**
   * One structure that stands this beat. `mine`: on the memory's side now
   * (captured, or allied): forgotten, it is live state. `seen`: SEEN now:
   * remember it (overwrite). `fading`: not seen but still in the picture
   * (FADING): remembered as it is now only when there is no memo yet (a late
   * joiner who missed the SEEN beat). Returns the memo to fill (`writeMemo`),
   * else null (an unseen structure keeps its last-seen image).
   */
  noteStanding(id: number, mine: boolean, seen: boolean, fading: boolean): StructureMemo | null {
    if (mine) { this.drop(id); return null; }
    if (seen) { const m = this.take(id); m.seenStamp = this.stamp; return m; }
    if (fading && !this.structures.has(id)) { const m = this.take(id); m.seenStamp = 0; return m; }
    return null;
  }

  /**
   * A remembered structure that no longer stands (destroyed, removed). It is
   * forgotten when it died while seen (SEEN on the previous beat) or when the
   * side sees the spot (`spotSeen`: an own eye covers the remembered hull);
   * until then its stale image stays, so a death out of sight is not
   * revealed. Safe inside `structures.forEach`.
   */
  noteGone(id: number, memo: StructureMemo, spotSeen: (memo: StructureMemo) => boolean): void {
    if (memo.seenStamp === this.stamp - 1 || spotSeen(memo)) this.drop(id);
  }

  /** Forget everything (a new room). */
  clear(): void {
    for (const m of this.structures.values()) this.pool.push(m);
    this.structures.clear();
    this.stamp = 0;
  }
}

/** Fill `memo` with a structure as it is now (`noteStanding`'s memo). A
 *  built structure's build fraction is 1; `hpPct` 1 = undamaged. `owner` and
 *  `ownerName` as the structure row carries them (B2.6). */
export function writeMemo(
  memo: StructureMemo, kind: string, x: number, y: number, angle: number, radius: number,
  built: boolean, buildPct: number, hpPct: number, owner: string, ownerName: string,
): void {
  memo.owner = owner; memo.ownerName = ownerName;
  memo.kind = kind; memo.x = x; memo.y = y; memo.angle = angle; memo.radius = radius;
  memo.built = built; memo.buildPct = built ? 1 : buildPct; memo.hpPct = hpPct;
}
