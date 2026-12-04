/**
 * Sensors S12: which side a `/galaxy/snapshot` request sees for. The ONLY
 * input is the login token (`Authorization: Bearer <jwt>`, the authRouter /
 * pushRouter pattern): token → account (`validateToken`) → the account's
 * canonical playerId (`AccountPlayerRegistry`, the same id its ships and
 * buildings are owned by) → `parseOwner(id).faction`. A missing, bad or unbound
 * token is `NO_SIDE` (sees only what is KNOWN). A side named in the request is
 * never read: a client could name anyone's.
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { getAccountPlayerRegistry } from '../identity/AccountPlayerRegistry.js';
import { parseOwner } from '../../shared-types/relations.js';
import { NO_SIDE } from '../sensors/sideCounts.js';

export interface FeedSideDeps {
  validate(token: string): Promise<string | null>;
  /** The account's canonical playerId, or null (never bound). */
  playerOf(userId: string): string | null;
}

const DEFAULT_DEPS: FeedSideDeps = {
  // Loaded on first use: the account store opens the DB (a route module stays light to import).
  validate: async (token) => (await import('../auth/AuthService.js')).validateToken(token),
  playerOf: (userId) => getAccountPlayerRegistry().canonicalForUser(userId),
};

/** A JWT is a few hundred bytes; anything longer is not one. */
const MAX_TOKEN_CHARS = 4096;

/** The side behind an `Authorization` header, else `NO_SIDE`. Never throws. */
export async function feedSideOf(authHeader: string | undefined, deps: FeedSideDeps = DEFAULT_DEPS): Promise<string> {
  if (authHeader === undefined || !authHeader.startsWith('Bearer ')) return NO_SIDE;
  const token = authHeader.slice(7);
  if (token.length === 0 || token.length > MAX_TOKEN_CHARS) return NO_SIDE;
  try {
    const userId = await deps.validate(token);
    const playerId = userId === null ? null : deps.playerOf(userId);
    return playerId === null || playerId === '' ? NO_SIDE : parseOwner(playerId).faction;
  } catch {
    return NO_SIDE;
  }
}
