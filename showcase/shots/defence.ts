import type { Shot } from '../types.js';
import { AS_PILOT, SURVIVE } from './_helpers.js';
import { DEFENCE_POSES, laidPose } from '../../src/server/rooms/showcaseDefenceLayouts.js';

/** The bastion guns (deck only s6: outside the fence) the pack runs at. */
const GUN = laidPose(DEFENCE_POSES, 'missile_turret');

/** M29, M31, M32 — shield-pylon wall, bolt + missile turrets, battery-backed power. */
export const defence: Shot = {
  id: 'defence',
  section: 'mechanics',
  title: 'Defences',
  caption: 'Pylons raise a shield wall that soaks fire from grid power and batteries while turrets return it.',
  features: ['M29', 'M31', 'M32'],
  docs: ['shield-fence', 'structures-and-power-grid'],
  reel: true,
  server: 'lean',
  ...AS_PILOT,
  target: { room: 'showcase-defence', params: { shipKind: 'heavy', ...SURVIVE } },
  hud: 'minimal',
  durationMs: 14_000,
  camera: [
    { atMs: 0, smoothMs: 0, shot: { kind: 'hold', x: GUN.x, y: GUN.y, zoom: 0.72 } },
    { atMs: 6000, smoothMs: 1200, shot: { kind: 'hold', x: GUN.x, y: GUN.y, zoom: 1.45 } },
  ],
};
