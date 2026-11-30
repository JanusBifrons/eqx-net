import type { RendererFeedback } from './RendererFeedback.js';

/** RTS / fleet overlays: squad overlay, map picks, selection. Part of `IRenderer`. */
export interface IFleetView {
  /**
   * RTS command view (slice 15a): squads + order markers of the local
   * player's own ships, built on the main thread from `fleet/fleetStatus.ts`
   * and pushed only when its version moves (worker `SET_FLEET_OVERLAY_MODEL`).
   * The renderer expands selections to whole squads and draws order lines
   * for the SELECTED ships from it. Plain data, structured-cloneable.
   */
  setFleetOverlayModel(model: FleetOverlayModel): void;
  /**
   * RTS slice 14b: start picking a mode's target on the map (patrol route,
   * ship to escort, retreat point; tap rule T3: a move point, sent as a move
   * order like a right-click), or cancel with null. While picking, a
   * map tap goes to the pick instead of the selection (worker
   * `SET_FLEET_PICK`). Points are dropped on every call.
   */
  setFleetPick(kind: FleetPickKindWire | null): void;
  /** RTS slice 14b: Done for a patrol pick (worker `COMMIT_FLEET_PICK`).
   *  Publishes the route via feedback when it has enough points. */
  commitFleetPick(): void;
  /** UI plan U3-3: the left strip's undo for a patrol pick, drops the last
   *  route point (worker `UNDO_FLEET_PICK_POINT`). A no-op with no points. */
  undoFleetPickPoint(): void;
  /**
   * RTS fleet warp (S8) — make these own ships THE selection (the one the
   * renderer owns; the focus is cleared). Ids not present as own ships in the
   * mirror are skipped. Used once when a commander arrives with the fleet
   * they warped: the same shipInstanceIds, re-selected in the new sector.
   */
  selectFleetShips(ids: readonly string[]): void;
  /**
   * Focus (select) this entity, exactly as a map tap on it does (the one
   * selection the renderer owns; the left strip then shows its icons). Id and
   * kind in the map pick's form (`selectedPickId/Kind`). Used by the Contacts
   * panel's row tap (worker `FOCUS_ENTITY`).
   */
  focusEntity(id: string, kind: FocusEntityKind): void;
  /**
   * Tap rule T2: the left strip's Lock (and the T key) with ships selected —
   * order the selected ships to attack the focus, through the same order path
   * as a right-click (feedback `orderSeq` + order flash). A no-op unless ships
   * are selected and the focus is attackable and not mine (worker
   * `ATTACK_FOCUS`).
   */
  attackFocus(): void;
}

/** A map pick's kind (`RendererFeedback.selectedPickKind`, never null). */
export type FocusEntityKind = NonNullable<RendererFeedback['selectedPickKind']>;

/** One own ship's squad + order, as the renderer needs it (RTS slice 15a). */
export interface FleetOverlayShip {
  id: string;
  squadId: string | null;
  orderKind: 'move' | 'attack' | 'stop' | 'salvage' | null;
  /** Move destination, game space. */
  destX?: number;
  destY?: number;
  /** Attack target (pick-id convention: playerId / shipInstanceId / `swarm-<n>`). */
  targetId?: string;
  /** Ship being escorted (same id convention). */
  escortId?: string;
  /** Patrol route waypoints, game space (a closed loop). */
  route?: [number, number][];
  /** Its fire-control locks (same id convention): Command view draws a
   *  thin own-fleet line to each, dashed while `locked` is false. */
  locks?: { targetId: string; locked: boolean }[];
  /** Some weapon group is firing at the Target (ship intent S3: solid line). */
  targetFiring?: boolean;
  /** Its Target is gone (S3): last-seen point, game space, and the mark age
   *  as sent (seconds); the overlay fades a cross there. */
  lostX?: number;
  lostY?: number;
  lostAgeSecs?: number;
}

/** RTS slice 14b: what a map pick is for (`move`: tap rule T3, one point). */
export type FleetPickKindWire = 'move' | 'patrol' | 'escort' | 'retreat';

/** RTS slice 14b: a finished map pick (game space). Plain data. */
export type FleetPickResultWire =
  | { kind: 'patrol'; route: [number, number][] }
  | { kind: 'escort'; escortId: string }
  | { kind: 'retreat'; x?: number; y?: number };

/** See `IRenderer.setFleetOverlayModel`. */
export interface FleetOverlayModel {
  ships: FleetOverlayShip[];
}
