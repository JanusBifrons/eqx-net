/**
 * Sensors B1: the ships listed on the last sensor beat (pilot hulls and NPC
 * drones), as `SensorSubsystem.beat` lists them on the picture. The per-side
 * view (`SideStructureView.rebuild`) walks it once per side per beat to
 * decide which ships each side is sent. Guide: docs/architecture/sensors.md
 * "B1 ships per side".
 *
 * Pooled parallel arrays that grow only past their high-water mark; the
 * string slots are overwritten in place (no allocation once warm, #14).
 */
export class BeatShips {
  /** Ships listed this beat. */
  n = 0;
  /** Picture id: a drone's record id, a pilot's playerId, a hull's ship key. */
  readonly ids: string[] = [];
  /** Its side (`parseOwner(owner).faction`, or a drone's allegiance). */
  readonly sides: string[] = [];
  /** Swarm entityId for a drone; -1 for a pilot hull. */
  eids = new Int32Array(64);
  /** 1 when sensors may hide its kind (`isSensorHiddenKind`: not a capital). */
  hideable = new Uint8Array(64);

  begin(): void { this.n = 0; }

  add(id: string, side: string, entityId: number, hideable: boolean): void {
    const i = this.n++;
    if (i >= this.eids.length) {
      const e = new Int32Array(this.eids.length * 2); e.set(this.eids); this.eids = e;
      const h = new Uint8Array(this.hideable.length * 2); h.set(this.hideable); this.hideable = h;
    }
    this.ids[i] = id;
    this.sides[i] = side;
    this.eids[i] = entityId;
    this.hideable[i] = hideable ? 1 : 0;
  }
}
