/** The `gate-test` room's base (`engineeringRooms.ts`). Its own file, pure
 *  (the base generator only), so e2e specs can import the gate poses. */
import { prebuiltPoses, type PrebuiltPose } from './prebuiltPoses.js';

/**
 * Gates E2E / showcase base (deck only s5a): a FENCED deck base laid by the
 * base generator: the Capital and ten Solars inside the shield fence (1250
 * power for the fence's 1170). Of the fence's laid gates the first opens for
 * anyone not hostile; the second opens for its owner only, and the owner is
 * `scenario`, so a visiting pilot is locked out. A ship spawned outside a
 * gate (`gateApproach`) and flown in tests both.
 */
export const GATE_TEST_PREBUILT = [
  { kind: 'capital' },
  ...Array.from({ length: 10 }, () => ({ kind: 'solar' }) as const),
  { kind: 'shield_gate', gateAccess: 'open' },
  { kind: 'shield_gate', gateAccess: 'owner' },
] as const;

/** A laid gate and the way through it: `in` is its passage axis (local +y),
 *  pointing into the base. */
export interface GateWay { x: number; y: number; rot: number; in: { x: number; y: number } }
function gateWay(poses: readonly PrebuiltPose[], access: string): GateWay {
  const g = poses.find((p) => p.kind === 'shield_gate' && p.gateAccess === access)!;
  const r = ((g.rot ?? 0) * Math.PI) / 180;
  const sx = -Math.sin(r), sy = Math.cos(r);
  const flip = sx * g.x + sy * g.y > 0 ? -1 : 1;
  return { x: g.x, y: g.y, rot: g.rot ?? 0, in: { x: sx * flip, y: sy * flip } };
}
const GATE_TEST_POSES = prebuiltPoses(GATE_TEST_PREBUILT);
export const GATE_TEST = {
  openGate: gateWay(GATE_TEST_POSES, 'open'),
  lockedGate: gateWay(GATE_TEST_POSES, 'owner'),
} as const;

/** `gap` u outside `g` on its passage axis, and the ship angle facing in
 *  (forward is (-sin a, cos a)). */
export function gateApproach(g: GateWay, gap: number): { x: number; y: number; angle: number } {
  return { x: g.x - g.in.x * gap, y: g.y - g.in.y * gap, angle: Math.atan2(-g.in.x, g.in.y) };
}
