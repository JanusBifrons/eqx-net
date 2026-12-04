/**
 * NPC turret targets: the AI-flown ships a pilot owns (parked hulls, id =
 * shipInstanceId), from the SAME list the AI pilots hunt (`SectorRoom`
 * `_visitLingeringTargets`, Living World P1a-2), so an NPC capital's turrets
 * engage a fleet as its pilot brain does (trailer B6 beat 4: "enemy capital
 * turrets ignore your fleet ships"). A hull is hostile when the NPC is hostile
 * to it or to its OWNER (`hostileTo` holds pilot ids), as the brain's own
 * pick (`TargetPick`). A Spectate-parked hull is skipped here: it is already
 * listed under its pilot's id (`visitParkedPilotHulls`).
 *
 * Liveness (#17): the AI's lingering set (alive LINGERING hulls). Per tick,
 * allocation-free once warm (#14): one reused view list and owner map.
 */
import type { AiPlayerView } from '../../core/contracts/IAiBehaviour.js';
import { DEFAULT_SHIP_KIND } from '../../shared-types/shipKinds.js';

export type AddMountTarget = (
  id: string, x: number, y: number, vx: number, vy: number, kindId: string, angle: number, shieldUp: boolean,
) => void;

export interface FleetHullTargetDeps {
  /** The AI pilots' lingering-hull list (id = shipInstanceId, `ownerId` = its pilot). */
  visitLingeringTargets?: (out: AiPlayerView[]) => void;
  /** Pilot `pid`'s Spectate-parked hull key, if any (`PilotSwap.parkedHullOf`). */
  parkedHullOf?: (pid: string) => string | undefined;
}

export class FleetHullMountTargets {
  private readonly views: AiPlayerView[] = [];
  private readonly owners = new Map<string, string>();

  constructor(private readonly deps: () => FleetHullTargetDeps) {}

  /** Append every fleet hull to this tick's candidates (once per tick). */
  append(add: AddMountTarget): void {
    this.owners.clear();
    this.views.length = 0;
    const deps = this.deps();
    const visit = deps.visitLingeringTargets;
    if (visit === undefined) return;
    visit(this.views);
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i]!;
      const owner = v.ownerId;
      if (owner !== undefined && deps.parkedHullOf?.(owner) === v.id) continue;
      if (owner !== undefined) this.owners.set(v.id, owner);
      add(v.id, v.x, v.y, v.vx, v.vy, v.kindId ?? DEFAULT_SHIP_KIND, v.angle ?? 0, v.shieldUp === true);
    }
  }

  /** Is candidate `id` hostile to an NPC whose ledger is `hostileTo`? */
  hostile(hostileTo: ReadonlySet<string>, id: string): boolean {
    if (hostileTo.has(id)) return true;
    const owner = this.owners.size > 0 ? this.owners.get(id) : undefined;
    return owner !== undefined && hostileTo.has(owner);
  }
}
