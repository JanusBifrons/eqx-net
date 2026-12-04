/**
 * Sensors S12: `/galaxy/snapshot` when a sector has the `sensors` switch on.
 * The body depends on the viewer's login, so it is never put in a shared
 * cache (`private`, `Vary: Authorization`), and the side comes from the
 * `Authorization` header only: a side named in the query is ignored.
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../livingworld/galaxyFeed.js', () => ({
  getGalaxyFeed: () => ({ isUniform: () => false, json: (side: string) => JSON.stringify({ sectors: [], side }) }),
}));
vi.mock('../livingworld/galaxyFeedSide.js', () => ({
  feedSideOf: async (h: string | undefined) => (h === 'Bearer good' ? 'alice' : ''),
}));

const { galaxyRouter } = await import('./galaxyRouter.js');

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use('/galaxy', galaxyRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('sensors S12: the snapshot route by side', () => {
  it('private, varies by login, side from the token only', async () => {
    const a = await fetch(`${baseUrl}/galaxy/snapshot?side=bob&playerId=bob`, { headers: { Authorization: 'Bearer good' } });
    expect(a.headers.get('cache-control')).toBe('private, max-age=10');
    expect(a.headers.get('vary')).toMatch(/Authorization/);
    expect((await a.json()).side).toBe('alice');
    const b = await fetch(`${baseUrl}/galaxy/snapshot?side=alice`);
    expect((await b.json()).side).toBe('');
  });
});
