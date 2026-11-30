/**
 * Teleporter roles R3 — the owner of a dropped saved pair is told: the HUD
 * `notice` when they are in any live room, else a push to offline devices.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendToPlayer = vi.fn((_pid: string, _type: string, _msg: unknown) => false);
vi.mock('../../teleport/TeleportBroker.js', () => ({
  getTeleportBroker: () => ({ sendToPlayer: (pid: string, type: string, msg: unknown) => sendToPlayer(pid, type, msg) }),
}));
const notifyTrade = vi.fn();
vi.mock('../../push/PushNotifier.js', () => ({ pushNotifier: { notifyTrade: (...a: unknown[]) => notifyTrade(...a) } }));

import { notifyUnpairedByReach } from './teleportReachNotice.js';
import { UNPAIRED_BY_REACH_TEXT } from '../../structures/teleportReachRestore.js';

beforeEach(() => {
  sendToPlayer.mockClear();
  notifyTrade.mockClear();
});

describe('notifyUnpairedByReach (teleporter roles R3)', () => {
  it('an online owner gets the HUD notice and no push', () => {
    sendToPlayer.mockReturnValueOnce(true);
    notifyUnpairedByReach('alice');
    expect(sendToPlayer).toHaveBeenCalledWith('alice', 'notice', { type: 'notice', text: UNPAIRED_BY_REACH_TEXT });
    expect(notifyTrade).not.toHaveBeenCalled();
  });

  it('an offline owner gets a push', () => {
    notifyUnpairedByReach('alice');
    expect(notifyTrade).toHaveBeenCalledWith('alice', 'Teleporter unpaired', UNPAIRED_BY_REACH_TEXT, 'teleporter-unpaired');
  });

  it('the wording names the rule', () => {
    expect(UNPAIRED_BY_REACH_TEXT).toBe('Your teleporter pad was unpaired: small teleporters link within a sector, large ones between sectors.');
  });
});
