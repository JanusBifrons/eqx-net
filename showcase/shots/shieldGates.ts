import type { Shot } from '../types.js';
import { GATE_TEST, gateApproach } from '../../src/server/rooms/gateTestLayout.js';

const GATE = GATE_TEST.openGate;
const SPAWN = gateApproach(GATE, 400);

/**
 * Shield Gates (plan soft-leaping-truffle v2, phase V) — `gate-test` room: a
 * fenced deck base. Its open gate admits anyone not hostile, its locked gate
 * is owner-only and locked to a visiting pilot. The pilot spawns outside the
 * open gate, nose in (`gateApproach`), and boosts straight through it as it
 * opens.
 */
export const shieldGates: Shot = {
  id: 'shield-gates',
  section: 'mechanics',
  title: 'Shield gates',
  caption: 'Shield gates open as a friendly ship approaches and stay shut to anyone their owner has not let in.',
  features: ['M32'],
  docs: ['shield-gates'],
  reel: true,
  server: 'lean',
  target: { room: 'gate-test', params: { shipKind: 'fighter', spawnX: SPAWN.x, spawnY: SPAWN.y, initialAngle: SPAWN.angle } },
  hud: 'minimal',
  durationMs: 9_000,
  camera: [
    { atMs: 0, smoothMs: 0, shot: { kind: 'hold', x: (GATE.x + SPAWN.x) / 2, y: (GATE.y + SPAWN.y) / 2, zoom: 1.25 } },
    { atMs: 5200, smoothMs: 900, shot: { kind: 'track', target: 'local', zoom: 1.1, leadMs: 200 } },
  ],
  async run(ctx) {
    await ctx.sleep(1000);
    await ctx.hold(['w'], 2600);
    await ctx.hold(['s'], 1200);
  },
};
