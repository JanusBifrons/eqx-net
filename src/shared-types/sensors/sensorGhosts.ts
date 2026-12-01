/**
 * Sensors S2: where a FADING contact was last seen (its "ghost"). Plain data
 * only (Maps of plain records), because the table that owns it rides the
 * render mirror to the worker renderer by structured clone. Guide:
 * docs/architecture/sensors.md "S2 client fog".
 *
 * A ghost is frozen ONCE, when a contact is first received as FADING
 * (`freezeSensorGhosts`, client, once per sensor beat), and released when the
 * contact is SEEN again or GONE. Records are pooled, so a beat allocates
 * nothing once the pool has grown to the high-water mark (#14).
 */

/** A contact's last-seen pose and the speed it had then. */
export interface SensorGhost {
  x: number;
  y: number;
  angle: number;
  /** Speed (u/s) when lost: the "could be here" ring grows at this rate. */
  speed: number;
}

export class SensorGhosts {
  /** Swarm entityId → ghost. */
  readonly swarm = new Map<number, SensorGhost>();
  /** Pilot hull mirror key → ghost. */
  readonly ships = new Map<string, SensorGhost>();
  private readonly pool: SensorGhost[] = [];

  /**
   * The ghost for a contact first seen FADING `ageSec` ago at its current
   * pose (x, y, angle) and velocity (vx, vy): its pose is wound back by the
   * age, so the pip sits where it was lost, not where it is now.
   */
  take(x: number, y: number, angle: number, vx: number, vy: number, ageSec: number): SensorGhost {
    const g = this.pool.pop() ?? { x: 0, y: 0, angle: 0, speed: 0 };
    const a = ageSec > 0 ? ageSec : 0;
    g.x = x - vx * a;
    g.y = y - vy * a;
    g.angle = angle;
    g.speed = Math.hypot(vx, vy);
    return g;
  }

  /** Return a released ghost to the pool. */
  release(g: SensorGhost): void {
    this.pool.push(g);
  }

  /** Forget every ghost (a new room). */
  clear(): void {
    for (const gh of this.swarm.values()) this.pool.push(gh);
    for (const gh of this.ships.values()) this.pool.push(gh);
    this.swarm.clear();
    this.ships.clear();
  }
}
