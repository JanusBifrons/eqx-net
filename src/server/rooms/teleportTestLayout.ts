/** The `teleport-test` / `teleport-toll-test` rooms' base (`worldRooms.ts`).
 *  Its own file, pure (the base generator only), so e2e specs and the
 *  integration test can import the pad poses. */
import { prebuiltPoses } from './prebuiltPoses.js';

/**
 * Teleporter E2E base (deck only s5b): a powered Capital and two Teleporters
 * laid on the deck by the base generator, paired at seed. `from` is the
 * first laid pad (the one the tests select, load, toll and fire), `to` its
 * partner.
 */
export const TELEPORT_TEST_PREBUILT = [{ kind: 'capital' }, { kind: 'teleporter' }, { kind: 'teleporter' }] as const;

export const TELEPORT_TEST_POSES = prebuiltPoses(TELEPORT_TEST_PREBUILT);

/** A laid pad: centre and turn (degrees). */
export interface PadPose { x: number; y: number; rot: number }
const pads = TELEPORT_TEST_POSES.filter((p) => p.kind === 'teleporter').map((p): PadPose => ({ x: p.x, y: p.y, rot: p.rot ?? 0 }));

/** A point `(lx, ly)` in the pad's own frame (local +y is the door axis). */
export function padPoint(pad: PadPose, lx: number, ly: number): { x: number; y: number } {
  const r = (pad.rot * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return { x: pad.x + lx * c - ly * s, y: pad.y + lx * s + ly * c };
}

const from = pads[0]!;
const to = pads[1]!;

export const TELEPORT_TEST = {
  from,
  to,
  /** A rider spawned on the `from` pad floor, inside its chamber. */
  rider: padPoint(from, 0, -60),
  /** A world point on the `from` pad that selects it. */
  fromSelect: padPoint(from, 0, 250),
  /** The room's default spawn and the owner's: open floor beside the pads. */
  spawn: { x: -3500, y: 1000 },
  ownerSpawn: { x: -3000, y: 1250 },
} as const;
