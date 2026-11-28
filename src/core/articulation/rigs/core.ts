/**
 * Rigs of structure family "core" (docs/plans/structure-restyle-stage4.md §4 0a, §6).
 * Core: capital + connector.
 * This family's moving parts live only here; `rigs` and `rigOfKind` are
 * spread into the catalogue (`rigCatalogue.ts`). Kind -> family:
 * client/render/pixi/structureFamilies.ts (core never imports it).
 *
 * structure-shapes S9: none. The Capital lost its crane bay and takes cargo
 * by hover drop, like a Cargo Bay; the freight dock is the only crane building.
 */
import type { RigDef } from '../rig.js';
import type { RigKindMap } from './rigFamily.js';

/** This family's rig defs. */
export const rigs: readonly RigDef[] = [];

/** Structure kind id -> rig id, for this family's kinds. */
export const rigOfKind: RigKindMap = {};
