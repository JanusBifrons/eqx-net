/**
 * Teleporter roles R3 — the owner of a dropped saved pair is told. Its own
 * module: the push path loads the database (node:sqlite), which must stay out
 * of teleportMessages.ts's import graph (its tests run without it).
 */
import { getTeleportBroker } from '../../teleport/TeleportBroker.js';
import { pushNotifier } from '../../push/PushNotifier.js';
import { UNPAIRED_BY_REACH_TEXT } from '../../structures/teleportReachRestore.js';

/** Tell `owner` a saved pair was dropped: the HUD notice if they are in any
 *  live room, else a push to their offline devices (the break-in pattern:
 *  online notice, offline push). */
export function notifyUnpairedByReach(owner: string): void {
  const sent = getTeleportBroker().sendToPlayer(owner, 'notice', { type: 'notice', text: UNPAIRED_BY_REACH_TEXT });
  if (!sent) pushNotifier.notifyTrade(owner, 'Teleporter unpaired', UNPAIRED_BY_REACH_TEXT, 'teleporter-unpaired');
}
