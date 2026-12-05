/**
 * Sensors S12: the galaxy feed request carries the login token (the server
 * reads the viewer's side from it, never from the request); logged out, the
 * request is exactly as before. Guide: docs/architecture/sensors.md "S12".
 */
import { describe, expect, it } from 'vitest';
import { galaxyFeedInit } from './galaxyFeedRequest';

describe('sensors S12: the galaxy feed request', () => {
  it('sends the token when logged in; nothing extra when logged out', () => {
    expect(galaxyFeedInit('abc')).toEqual({ headers: { Authorization: 'Bearer abc' } });
    expect(galaxyFeedInit(null)).toBeUndefined();
    expect(galaxyFeedInit('')).toBeUndefined();
  });
});
