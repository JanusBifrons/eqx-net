/**
 * Factions F4 M6 — the push move: a region power sends its capital fleet into
 * a neutral sector next to the one the fleet guards, to take it
 * (`livingworld/fleetPush.ts`). Only while the power's own sectors are quiet
 * (none contested): the fleet is its only one, and while it is away its home
 * is guarded by its garrisons alone. At most one push per 30 game minutes.
 */
import { powersOnly, type FactionMove } from './factionTurn.js';

/** After a push, the power waits this long before another (game ms). */
export const PUSH_MOVE_COOLDOWN_MS = 30 * 60_000;

export interface PushMoveDeps {
  /** The neutral sectors the power's fleet could push into now (none: no fleet free). */
  targets(faction: string): readonly string[];
  /** Order the push; false when the fleet can't go after all. */
  order(faction: string, target: string): boolean;
  /** No sector the power holds is contested. */
  quiet(faction: string): boolean;
}

export function pushMove(d: PushMoveDeps): FactionMove {
  return powersOnly({
    id: 'push',
    cooldownMs: PUSH_MOVE_COOLDOWN_MS,
    canDo: (l) => d.quiet(l.faction) && d.targets(l.faction).length > 0,
    act: (l) => {
      const target = d.targets(l.faction)[0];
      return target !== undefined && d.order(l.faction, target);
    },
  });
}
