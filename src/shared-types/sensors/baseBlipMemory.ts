/**
 * Sensors S10: the client's memory of other sides' base blips ("something
 * big is there"). Plain data only (a Map of plain records): the table that
 * owns it (`SensorContactTable.baseMemory`) rides the render mirror to the
 * worker renderer by structured clone. Guide: docs/architecture/sensors.md
 * "S10 base blips".
 *
 * Written once per received sensor list (`SensorContactTable.apply`): a SEEN
 * blip overwrites its spot and size; a blip first met already FADING (a late
 * joiner) is recorded at its age; a FADING blip already known keeps its
 * remembered spot. Kept after the blip leaves the list. Client only: empty on
 * every join, reload or room change (as S8). Pooled records (#14).
 */
import { SENSOR_FADING, SENSOR_SEEN, type SensorState } from './spotting.js';

/** One remembered base cluster. */
export interface BaseBlipMemo {
  /** Cluster centre (game space, Y up). */
  x: number;
  y: number;
  /** Size class (`baseSizeClass`). */
  size: number;
  /** Game ms the side last had it SEEN. */
  seenAt: number;
}

export class BaseBlipMemory {
  /** Cluster owner string → memo. */
  readonly blips = new Map<string, BaseBlipMemo>();
  private readonly pool: BaseBlipMemo[] = [];

  /** One blip from a received list, `state` SEEN or FADING `ageSec` old, at game ms `nowMs`. */
  note(owner: string, state: SensorState, ageSec: number, x: number, y: number, size: number, nowMs: number): void {
    let m = this.blips.get(owner);
    if (m !== undefined && state !== SENSOR_SEEN) return; // FADING: keep the remembered spot
    if (state !== SENSOR_SEEN && state !== SENSOR_FADING) return;
    if (m === undefined) {
      m = this.pool.pop() ?? { x: 0, y: 0, size: 0, seenAt: 0 };
      this.blips.set(owner, m);
    }
    m.x = x; m.y = y; m.size = size;
    m.seenAt = state === SENSOR_SEEN ? nowMs : nowMs - ageSec * 1000;
  }

  /** Forget `owner` (its record returns to the pool). */
  drop(owner: string): void {
    const m = this.blips.get(owner);
    if (m === undefined) return;
    this.blips.delete(owner);
    this.pool.push(m);
  }

  /** Forget everything (a new room). */
  clear(): void {
    for (const m of this.blips.values()) this.pool.push(m);
    this.blips.clear();
  }
}
