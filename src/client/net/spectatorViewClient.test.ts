import { describe, it, expect } from 'vitest';
import { SpectatorViewThrottle, VIEW_SEND_MIN_GAP_MS, VIEW_HEARTBEAT_MS } from './spectatorViewClient.js';
import { SpectatorViewSchema } from '../../shared-types/messages/spectatorViewMessages.js';

describe('SpectatorViewThrottle', () => {
  it('sends nothing while piloting, and at once on entering spectator', () => {
    const t = new SpectatorViewThrottle();
    expect(t.shouldSend(false, 0, 0, 1000, 0)).toBe(false);
    expect(t.shouldSend(true, 0, 0, 1000, 1)).toBe(true);
  });

  it('holds a still camera until the heartbeat, at most 5 Hz while moving', () => {
    const t = new SpectatorViewThrottle();
    t.shouldSend(true, 0, 0, 1000, 0);
    expect(t.shouldSend(true, 0, 0, 1000, 500), 'still camera').toBe(false);
    expect(t.shouldSend(true, 5000, 0, 1000, 100), 'moved but under the min gap').toBe(false);
    expect(t.shouldSend(true, 5000, 0, 1000, VIEW_SEND_MIN_GAP_MS), 'moved past the gap').toBe(true);
    expect(t.shouldSend(true, 5010, 0, 1000, VIEW_SEND_MIN_GAP_MS * 2), 'tiny move').toBe(false);
    expect(t.shouldSend(true, 5010, 0, 1000, VIEW_SEND_MIN_GAP_MS + VIEW_HEARTBEAT_MS), 'heartbeat').toBe(true);
  });

  it('sends on a noticeable zoom; re-entering spectator sends at once', () => {
    const t = new SpectatorViewThrottle();
    t.shouldSend(true, 0, 0, 1000, 0);
    expect(t.shouldSend(true, 0, 0, 1050, 300), '5 % zoom').toBe(false);
    expect(t.shouldSend(true, 0, 0, 1500, 300), '50 % zoom').toBe(true);
    t.shouldSend(false, 0, 0, 1500, 350);
    expect(t.shouldSend(true, 0, 0, 1500, 360), 're-entry').toBe(true);
  });

  it('the wire message passes the server schema', () => {
    expect(SpectatorViewSchema.safeParse({ type: 'view', x: -1200.5, y: 300, half: 2400 }).success).toBe(true);
  });
});
