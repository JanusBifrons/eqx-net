/**
 * The group Move's formation pick (formations F4): Wedge, Line abreast,
 * Column or Keep shape, chosen from the Formation hex (`fleetStripItems.tsx`)
 * and sent with the next Move of two or more ships (`sendMoveOrder`). The set
 * and its default are the SHARED ones the server's slot generator reads
 * (`FLEET_FORMATION_SHAPES`, #15). A discrete UI choice: no spatial field (#2).
 */
import {
  DEFAULT_FLEET_FORMATION_SHAPE, type FleetFormationShape,
} from '../../shared-types/messages/fleetStatusMessages.js';

export interface FormationUi {
  /** The shape the next group Move flies in. */
  formationShape: FleetFormationShape;
  setFormationShape: (shape: FleetFormationShape) => void;
}

/** The slice's initial state and setter, spread into the store. */
export function formationSlice(set: (partial: Partial<FormationUi>) => void): FormationUi {
  return {
    formationShape: DEFAULT_FLEET_FORMATION_SHAPE,
    setFormationShape: (shape) => set({ formationShape: shape }),
  };
}
