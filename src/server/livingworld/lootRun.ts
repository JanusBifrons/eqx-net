/**
 * The one hunt-scoop-home step for AI ships that live off loot: the robot
 * harvesters (`RobotTerritory`) and the raider bands' parties (F6 R5,
 * `RaidParties`). A ship near full goes home to bank; otherwise it scoops the
 * nearest loot pod; otherwise it chases its prey (a hauler: killing it spills
 * a pod to scoop); otherwise the caller's own fallbacks run (a harvester
 * raids storage or mines; a party waits or goes home laden).
 *
 * `pod` and `prey` are looked up lazily, in that order, so a ship that has a
 * pod to scoop never searches for prey. Pure; control cadence.
 */

export interface LootPoint { x: number; y: number }
export interface LootPrey extends LootPoint { id: string }

export type LootRunGo =
  | { go: 'home' }
  | { go: 'pod'; at: LootPoint }
  | { go: 'prey'; at: LootPrey }
  | { go: 'none' };

const HOME: LootRunGo = { go: 'home' };
const NONE: LootRunGo = { go: 'none' };

export function lootRunPick(
  carried: number,
  capacity: number,
  returnFrac: number,
  pod: () => LootPoint | null,
  prey: () => LootPrey | null,
): LootRunGo {
  if (carried >= capacity * returnFrac) return HOME;
  const p = pod();
  if (p !== null) return { go: 'pod', at: p };
  const h = prey();
  if (h !== null) return { go: 'prey', at: h };
  return NONE;
}
