/**
 * Bigger sectors Z6b (#15): every welcome carries the server's solar space
 * scale, and a stamped welcome still passes the strict `WelcomeSchema`, so
 * the client both accepts it and can flag a page at another scale.
 */
import { describe, expect, it } from 'vitest';
import { withShipScale } from './joinConstants.js';
import { WelcomeSchema } from '../../../shared-types/messages/snapshotMessages.js';
import { SOLAR_SPACE_SCALE, solarScaleMismatch } from '../../../shared-types/sectorBounds.js';
import type { WelcomeMessage } from '../../../shared-types/messages.js';

describe('welcome solar scale stamp', () => {
  it('withShipScale stamps the scale; the strict schema keeps it; same scale = no mismatch', () => {
    const w = withShipScale({ type: 'welcome' } as unknown as WelcomeMessage) as WelcomeMessage & { solarScale?: number };
    expect(w.solarScale).toBe(SOLAR_SPACE_SCALE);
    const shape = (WelcomeSchema as unknown as { shape?: Record<string, unknown> }).shape;
    expect(shape && 'solarScale' in shape).toBe(true);
    expect(solarScaleMismatch(w)).toBeNull();
    expect(solarScaleMismatch(w, SOLAR_SPACE_SCALE + 1)).not.toBeNull();
  });
});
