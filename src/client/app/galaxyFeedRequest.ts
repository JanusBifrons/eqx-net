/**
 * Sensors S12: the `/galaxy/snapshot` request options. Logged in, the request
 * carries the login token: a sector with the `sensors` switch on shows only
 * what the player's side knows, and the server reads the side from the token
 * alone. Logged out: no options (the request is exactly as before).
 * Guide: docs/architecture/sensors.md "S12 galaxy feed by side".
 */
export function galaxyFeedInit(token: string | null): RequestInit | undefined {
  return token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;
}
