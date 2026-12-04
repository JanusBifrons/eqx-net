/**
 * Sensors S1b: each recipient's side picture on the snapshot (`sns`). Guide:
 * docs/architecture/sensors.md "On the wire"; format:
 * `src/shared-types/sensors/sensorWire.ts` (#15).
 *
 * FULL state, once per beat: the picture changes only at the 1 Hz beat, so a
 * recipient gets its side's whole list on its first snapshot after each beat
 * and nothing in between. A late joiner has it on its first snapshot (#16);
 * one lost on the way is replaced a beat later. Deltas would need a baseline
 * in the join payload, a resync and per-client bookkeeping to save a few
 * hundred bytes a second, so the full list is the cheaper design.
 *
 * Each side's list is built once per beat (lazily, by its first recipient)
 * into a reused array and attached by reference to every recipient on that
 * side (#14: the only growth is a new side's array, or a longer list).
 *
 * Sensors S10: a known base cluster (`BaseClusters`) is not a pair: it goes
 * into the side's reused blip array `[owner, code, x, y, size, ...]`,
 * appended as the list's one trailing element when non-empty.
 */
import { parseOwner } from '../../shared-types/relations.js';
import { encodeContactCode, SENSOR_NO_CODE, type SensorWire } from '../../shared-types/sensors/sensorWire.js';
import type { SensorState } from '../../shared-types/sensors/spotting.js';
import type { ContactSink, SensorPicture } from './SensorPicture.js';
import type { BaseBlipWire } from '../../shared-types/sensors/baseCluster.js';
import type { BaseClusterRec } from './baseClusters.js';

/** Picture id → base cluster (S10); undefined = not a cluster. */
export interface BaseClusterLookup {
  blipOf(id: string): BaseClusterRec | undefined;
}

const NO_CLUSTERS: BaseClusterLookup = { blipOf: () => undefined };

/** Picture id → swarm entityId (drones, structures); undefined = a pilot hull. */
export interface SwarmEntityIdLookup {
  get(id: string): { entityId: number } | null;
}

interface SideList { beat: number; wire: SensorWire; blips: BaseBlipWire }

export class SensorWireCache implements ContactSink {
  private readonly sides = new Map<string, SideList>();
  /** Beat each recipient (by client object) was last sent. */
  private readonly sentBeat = new WeakMap<object, number>();
  private building: SensorWire | null = null;
  private buildingBlips: BaseBlipWire | null = null;

  constructor(
    private readonly picture: SensorPicture,
    private readonly swarm: SwarmEntityIdLookup,
    private readonly clusters: BaseClusterLookup = NO_CLUSTERS,
  ) {}

  /**
   * The list for `client` (playing as `playerId`) when it has not had this
   * beat's yet, else undefined (absent = no change). Calling it marks the
   * beat sent, so call it only for a snapshot that is being sent.
   */
  wireFor(client: object, playerId: string): SensorWire | undefined {
    const beat = this.picture.beat;
    if (beat === 0 || this.sentBeat.get(client) === beat) return undefined;
    this.sentBeat.set(client, beat);
    const side = parseOwner(playerId).faction;
    let list = this.sides.get(side);
    if (list === undefined) { list = { beat: -1, wire: [], blips: [] }; this.sides.set(side, list); }
    if (list.beat !== beat) {
      list.beat = beat;
      list.wire.length = 0;
      list.blips.length = 0;
      this.building = list.wire;
      this.buildingBlips = list.blips;
      this.picture.forEachContact(side, this);
      this.building = null;
      this.buildingBlips = null;
      if (list.blips.length > 0) list.wire.push(list.blips);
    }
    return list.wire;
  }

  /** ContactSink: append one contact as `[id, code]`. */
  contact(id: string, state: SensorState, ageSec: number): void {
    const w = this.building!;
    const code = encodeContactCode(state, ageSec);
    if (code === SENSOR_NO_CODE) return;
    const c = this.clusters.blipOf(id);
    if (c !== undefined) {
      const b = c.box;
      this.buildingBlips!.push(c.owner, code, Math.round(b.centreX), Math.round(b.centreY), c.size);
      return;
    }
    const rec = this.swarm.get(id);
    w.push(rec !== null ? rec.entityId : id, code);
  }
}
