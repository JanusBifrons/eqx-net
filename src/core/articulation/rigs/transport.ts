/**
 * Rigs of structure family "transport" (docs/plans/structure-restyle-stage4.md §4 0a, §6).
 * Transport + docks: teleporter, pocket pad, freight dock, large teleporter, alien gate.
 * This family's moving parts live only here; `rigs` and `rigOfKind` are
 * spread into the catalogue (`rigCatalogue.ts`). Kind -> family:
 * client/render/pixi/structureFamilies.ts (core never imports it).
 */
import type { PartDef, RigDef } from '../rig.js';
import { FREIGHT_DOCK_BAY, FREIGHT_TERMINAL_BAYS, craneKindRigDef, craneRigDef } from '../craneRig.js';
import type { RigKindMap } from './rigFamily.js';
import { doorClip, leaf, slideLeaf } from './fences.js';
import {
  PAD_SPECS, isPolyPadKind, padDoorSectionCentre, padDoorSectionLen, padDoorwayHalf, padHalfExtent, type TeleporterKind,
} from '../../../shared-types/teleport.js';
import { HEX_DOOR_SECTIONS, HEX_DOOR_SECTION_THICKNESS } from '../../../shared-types/teleportPadFloor.js';
import { ASTROLABE_FX_PARTS, ASTROLABE_RINGS } from '../../galaxy/alienGateAstrolabe.js';

/** The freight dock's crane (bay geometry and arm: `craneRig.ts`). */
export const DOCK_CRANE_DEF: RigDef = craneRigDef(FREIGHT_DOCK_BAY);
/** Freight dock D6: the Freight Terminal's six arms, one per bay. */
export const TERMINAL_CRANE_DEF: RigDef = craneKindRigDef(FREIGHT_TERMINAL_BAYS);

// ── tp-doors (teleporter chamber blast doors) ────────────────────────────────
//
// Teleporter redesign T1. A chamber pad (`isPadChamberKind`) has a doorway at
// each local ±y end (`padChamber.ts`), each shut by a pair of the gatehouse's
// physical slide leaves (`leaf`, `doorClip`, DOOR_LEAF_THICKNESS from
// `fences.ts`). Each leaf is half the doorway (`padDoorwayHalf`) and runs on
// the wall band's centre line; open, it has slid its whole length into the
// wall stub beside the doorway, so the doorway is fully clear. (The
// gatehouse's `doorOpenTravel` is not used: the transport family's house
// outline is a hexagon that does not bound the square chamber; the stubs do.)
//
// BOTH doorways ride ONE clip `door` (one door-motion segment per structure:
// the jump shuts and reopens both ends together). Clip time 0 = shut, the
// clip end = open, as every door rig. The doors REST OPEN: `idleClip` holds
// the clip's end pose when no clip record exists (never driven, or cleared),
// so an idle pad stands open and only the jump cycle shuts it.

// Structure shapes D1: on the polygon chambers (`isPolyPadKind`: the one-hex
// chamber and, S7b, the Large Teleporter's plate chamber) the stub beside
// each doorway is too short for a whole leaf, so each leaf is the board's
// TELESCOPING leaf: three nested sections (`padDoorSectionCentre`), parts
// `leaf-<a|b>-<left|right>-<0..2>` (0 innermost), each sliding in a straight
// line from its shut place to the open stack in the stub (on the plate
// chamber the stack runs on into the flat-side corner, where the door wall
// meets the next wall). The same one clip; each section has its own travel.
// The square chamber's one-piece leaves remain for a square-floor pad.

/** The chamber door rig for a pad kind's size. */
function tpDoorsDef(id: string, kind: TeleporterKind): RigDef {
  if (isPolyPadKind(kind)) return polyDoorsDef(id, kind);
  const len = padDoorwayHalf(kind);
  const y = padHalfExtent(kind) - PAD_SPECS[kind].post / 2;
  const parts = [
    leaf('leaf-a-left', -1, y, len, len),
    leaf('leaf-a-right', 1, y, len, len),
    leaf('leaf-b-left', -1, -y, len, len),
    leaf('leaf-b-right', 1, -y, len, len),
  ];
  return { id, parts, clips: [doorClip('door', parts.map((p) => p.id), len)], idleClip: 'door' };
}

/** A polygon chamber's telescoping doors: 4 leaves × HEX_DOOR_SECTIONS sections. */
function polyDoorsDef(id: string, kind: TeleporterKind): RigDef {
  const parts: PartDef[] = [], len = padDoorSectionLen(kind);
  for (const [end, sy] of [['a', 1], ['b', -1]] as const) {
    for (const [name, sx] of [['left', -1], ['right', 1]] as const) {
      for (let i = 0; i < HEX_DOOR_SECTIONS; i++) {
        const shut = padDoorSectionCentre(kind, i, false), open = padDoorSectionCentre(kind, i, true);
        parts.push(slideLeaf(
          `leaf-${end}-${name}-${i}`, sx * shut.x, sy * shut.y, len, HEX_DOOR_SECTION_THICKNESS,
          sx * (open.x - shut.x), sy * (open.y - shut.y),
        ));
      }
    }
  }
  const travel = parts.map((p) => (p.joint.type === 'slide' ? p.joint.max : 0));
  return { id, parts, clips: [doorClip('door', parts.map((p) => p.id), travel)], idleClip: 'door' };
}

/** Chamber doors on the one-hex chamber (teleporter, transit pad): telescoping. */
export const TP_DOORS_DEF: RigDef = tpDoorsDef('tp-doors', 'teleporter');
/** Chamber doors on the Large Teleporter's plate chamber: telescoping. */
export const TP_DOORS_LARGE_DEF: RigDef = tpDoorsDef('tp-doors-large', 'teleporter_large');

// Ancients' gate "Astrolabe" (teleporter redesign A1): three nested rings
// round the crystal, each a SPINNING cosmetic hinge (`PartDef.spin`) OVER
// the ships (owner 2026-11-26: stone arches they fly under, never stone they
// fly over). Looks only: no outline, so no collider, hit box or nav change.
// The client sets the spin clock from `astrolabePoseAt`
// (galaxy/alienGateAstrolabe.ts) so the lanes line up at every jump; the
// server passes no clock, so for it the rings sit at rest.
export const ALIEN_GATE_ASTROLABE_DEF: RigDef = {
  id: 'alien-astrolabe',
  parts: [
    ...ASTROLABE_RINGS.map((r) => ({
      id: r.part, parent: null, anchorX: 0, anchorY: 0,
      joint: { type: 'hinge' as const, min: -Math.PI, max: Math.PI },
      rest: 0, layer: 'over' as const, kind: 'cosmetic' as const, spin: r.spin,
    })),
    // Light only (lane beams, pool waves, crystal glow, jump flash): still
    // parts, faded and scaled per frame by the client's partShow.
    ...ASTROLABE_FX_PARTS.map((f) => ({
      id: f.part, parent: null, anchorX: 0, anchorY: 0,
      joint: { type: 'hinge' as const, min: 0, max: 0 },
      rest: 0, layer: f.layer, kind: 'cosmetic' as const, light: true,
    })),
  ],
  clips: [],
};

/** This family's rig defs. */
export const rigs: readonly RigDef[] = [DOCK_CRANE_DEF, TERMINAL_CRANE_DEF, TP_DOORS_DEF, TP_DOORS_LARGE_DEF, ALIEN_GATE_ASTROLABE_DEF];

/** Structure kind id -> rig id, for this family's kinds. The Ancients' gate
 *  has no doors (it keeps its posts and iris); its rig is the Astrolabe rings. */
export const rigOfKind: RigKindMap = {
  freight_dock: 'dock-crane', freight_terminal: 'terminal-crane', teleporter: 'tp-doors', pocket_pad: 'tp-doors', teleporter_large: 'tp-doors-large',
  alien_gate: 'alien-astrolabe',
};
