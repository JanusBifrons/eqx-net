/**
 * Sensors S8: the client's memory of other sides' structures. Plain data only
 * (a Map of plain records), because the table that owns it
 * (`SensorContactTable.memory`) rides the render mirror to the worker
 * renderer by structured clone. Guide: docs/architecture/sensors.md
 * "S8 structure memory".
 *
 * A record is written once per received sensor list (1 Hz) for each enemy
 * structure the side SEES (`rememberStructures`, client), and is what the
 * client draws while the structure is unseen: its kind, pose and last-seen
 * state, frozen. Client-only: it starts empty on every join and reload.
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
      m = this.pool.pop() ?? { kind: '', x: 0, y: 0, angle: 0, radius: 0, built: false, buildPct: 0, hpPct: 1, seenStamp: 0 };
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

  /** Forget everything (a new room). */
  clear(): void {
    for (const m of this.structures.values()) this.pool.push(m);
    this.structures.clear();
    this.stamp = 0;
  }
}
