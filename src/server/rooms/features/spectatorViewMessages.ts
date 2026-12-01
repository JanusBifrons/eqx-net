/**
 * `view` — a spectating player's camera (centre + visible half-extent), so
 * their interest window follows what they look at (`SpectatorViews`, read by
 * the swarm broadcast's `interestPointOf` hook). Dropped silently from an
 * unknown session, from a player flying a hull (not spectating), and past one
 * per tick (a flood). Alloc-free after a player's first view (#14).
 */
import { parsedMessage, type ParsedMessageHost, type RoomFeature } from './parsedMessage.js';
import { SpectatorViewSchema } from '../../../shared-types/messages/spectatorViewMessages.js';
import type { SpectatorViews } from '../../interest/SpectatorViews.js';

/** What the handler needs from the room. */
export interface SpectatorViewMessageHost extends ParsedMessageHost {
  sessionToPlayer(): ReadonlyMap<string, string>;
  serverTick(): number;
  /** True while the player has no active hull (spectator / Command view). */
  isSpectating(playerId: string): boolean;
  spectatorViews: Pick<SpectatorViews, 'accept'>;
}

export function registerSpectatorViewMessages(h: SpectatorViewMessageHost): RoomFeature {
  parsedMessage(h, 'view', SpectatorViewSchema, (msg, client) => {
    const playerId = h.sessionToPlayer().get(client.sessionId);
    if (playerId === undefined || !h.isSpectating(playerId)) return;
    h.spectatorViews.accept(playerId, msg.x, msg.y, msg.half, h.serverTick());
  });
  return {};
}
