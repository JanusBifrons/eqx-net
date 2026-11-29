/**
 * The fleet command subsystem's record types (`FleetCommandSubsystem.ts`,
 * which re-exports the public ones): a ship's status line, a squad, and the
 * internal per-ship / per-squad records, and the hooks and options it takes.
 * Types and role constants only.
 */
import type { FormUpWait } from '../../core/ai/formUpWait.js';
import type { StatAlloc } from '../../core/leveling/shipStats.js';
import type { ShipKind } from '../../shared-types/shipKinds/types.js';
import type {
  FleetActivity, FleetFormationShape, FleetMode, FleetOrder, FleetStance,
} from '../../shared-types/messages/fleetStatusMessages.js';
import type { FleetPaced } from './fleetMovePace.js';
import type { FleetModeData, FleetShipOrders } from './fleetShipOrders.js';

/** Mutable pose the room writes a ship's live SAB pose into. */
export interface FleetPose {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angvel: number;
}

export interface FleetCommandHooks {
  /** The ship's owning playerId, or null if unknown / gone. The authority for
   *  every command's ownership check. */
  ownerOf(shipId: string): string | null;
  /** Write the ship's live pose into `out`; false if it is gone (a group
   *  move then spreads it from the target point). */
  readPose(shipId: string, out: FleetPose): boolean;
  /** The ship `playerId` is flying right now, or null. Escort may follow it,
   *  and when it is a member of one of their squads that squad is PILOT-LED:
   *  the members form up on it. */
  pilotShipOf?(playerId: string): string | null;
  /** True for a live ship that is not a fleet hull (another pilot's flown
   *  ship, an NPC ship): Escort may follow it. Rocks, pods, structures: false. */
  isLiveShip?(shipId: string): boolean;
  /** An order was given to `shipId` (after any group-move spread: `order` is
   *  that ship's own). The room forwards it to the AI pilot brain that flies
   *  the hull (RTS Part B). Absent ⇒ ignored. */
  orderIssued?(shipId: string, order: Readonly<FleetOrder>): void;
  /** `shipId` took a new standing mode or squad role (read it back through
   *  `ordersOf`, which has resolved the post). The room forwards it to the AI
   *  pilot brain (`applyHullMode`). Absent ⇒ ignored. */
  modeSet?(shipId: string): void;
  /** `shipId` took a new stance (`set_stance` or a restore; read it back
   *  through `ordersOf`). The room forwards the attitude to the AI pilot
   *  brain (RTS Part B slice 6). Absent ⇒ ignored. */
  stanceSet?(shipId: string): void;
  /** What `shipId` is doing, from the AI pilot brain that flies it (RTS
   *  Part B slice 9: travelling, fighting, guarding, searching), for the
   *  status stream. Null / absent ⇒ 'idle'. */
  activityOf?(shipId: string): FleetActivity | null;
}

export interface FleetCommandOptions {
  /** Override the env kill switch (tests). */
  disabled?: boolean;
  /** Game clock (ms) for the leader-wait timeout; default `gameNow`. */
  now?: () => number;
}

/** What the fleet needs from the ship: its kind (sizes, #18). */
export interface FleetShipInputs {
  kind: ShipKind;
  /** The ship's upgrades, so group Move pace uses its speeds as flown. */
  statAlloc?: StatAlloc;
}

/** One ship's line in the status stream. */
export interface FleetShipStatus {
  id: string;
  mode: FleetMode;
  stance: FleetStance;
  activity: FleetActivity;
  targetId: string | null;
  order: FleetOrder | null;
  squadId: string | null;
  /** The squad's leader (AI- or pilot-flown), or null when not in a squad. */
  squadLeaderId: string | null;
}

export interface FleetSquad {
  readonly id: string;
  readonly ownerId: string;
  /** The ship the squad forms up on. Usually an AI-flown member; the ship
   *  its owner is flying when that is a member (pilot-led). */
  leaderId: string;
  readonly memberIds: string[];
  /** The squad-wide standing mode (the last one given to the whole squad),
   *  or null: the leader keeps whatever it was doing. Re-applied to a new
   *  AI leader (leader died, pilot released the controls). */
  readonly mode: FleetMode | null;
  /** A TEMPORARY squad (formations F3): made by a group Move of loose ships,
   *  gone when the Move completes or a new order replaces it; never saved,
   *  never shown on the owner's panel. False for a player-made squad. */
  readonly temporary: boolean;
  /** The formation its followers hold (formations F4: a temporary squad's
   *  is the Move's picked shape); absent = `DEFAULT_GROUP_MOVE_SHAPE`. */
  readonly shape?: FleetFormationShape;
  /** A temporary squad's travel heading (leader -> Move goal, ship angle
   *  convention): its slot frame while the leader holds (F3). */
  readonly heading?: number | undefined;
}

/** A temporary squad's leader-wait (`core/ai/formUpWait.ts`) and what it
 *  reads: the formation spacing and the hold the room was last told. */
export interface TempFormUp extends FormUpWait {
  spacing: number;
  /** The last check's worst follower gap in its own spacings (`formUpGap`). */
  gapSpacings: number;
  /** The leader was told to hold (speed 0) and not yet to go. */
  issuedHold: boolean;
}

/** Internal squad record (dense list + command scratch). */
export interface SquadState extends FleetSquad {
  /** Mutable: a pooled temporary squad record changes hands. */
  ownerId: string;
  mode: FleetMode | null;
  /** Owned copy of the squad-wide mode data (route array by reference). */
  readonly modeData: FleetModeData;
  /** Leader the members were last told to follow (null = none yet). */
  appliedLeader: string | null;
  /** Membership / attachment / squad mode changed: re-apply the roles on
   *  the next tick. */
  dirty: boolean;
  /** Index in the dense `squadList`. */
  index: number;
  /** Command classification scratch: stamp + "the command covers every
   *  AI-flown member". */
  cmdStamp: number;
  cmdWhole: boolean;
  /** A temporary squad's leader-wait; null for a player-made squad. */
  readonly formUp: TempFormUp | null;
  /** Mutable: a pooled temporary squad takes each Move's shape and heading. */
  shape?: FleetFormationShape;
  heading?: number | undefined;
}

/** A fresh player-made (standing) squad record (`formSquad`, `restoreSquads`). */
export function makeStandingSquad(
  id: string, ownerId: string, leaderId: string, memberIds: string[], index: number,
  mode: FleetMode | null = null, modeData: FleetModeData = {}, shape?: FleetFormationShape,
): SquadState {
  const sq: SquadState = {
    id, ownerId, leaderId, memberIds, mode, modeData, appliedLeader: null, dirty: true, index,
    cmdStamp: 0, cmdWhole: false, temporary: false, formUp: null,
  };
  if (shape !== undefined) sq.shape = shape;
  return sq;
}

export const ROLE_NONE = 0;
export const ROLE_LEADER = 1;
export const ROLE_MEMBER = 2;

export interface FleetEntry extends FleetPaced {
  readonly id: string;
  ownerId: string;
  /** The owner's word for this ship (data; the AI pilot brain flies it). */
  readonly orders: FleetShipOrders;
  squadId: string | null;
  /** Squad role last applied (ROLE_*). */
  role: number;
  /** Index in the dense `entries` array (kept on swap-remove). */
  index: number;
  /** Command de-dup stamp. */
  stamp: number;
  /** Gap this hull keeps to its neighbours when several ships are sent to
   *  one point (`shipTuning(kind).flockSeparation`, #18). */
  readonly spacing: number;
  /** The ship's kind id: capital vs sub-cap for a mixed group Move
   *  (`groupSlotOffset`, `isCapitalKindId`) and its escort ring. */
  readonly kindId: string;
  /** This ship's own move order (a group move gives each ship its own
   *  point round the target); reused, so a command allocates nothing. */
  readonly moveOrder: { kind: 'move'; x: number; y: number; speed: number };
}
