/** The `radar-sandbox` room's base (`scenarioRooms.ts`). Its own file, pure
 *  (the base generator only), so the radar e2e spec can import where the
 *  structures land. */
import { prebuiltPoses } from './prebuiltPoses.js';

/** Deck only s5c: a Capital and a Solar laid on the deck by the base
 *  generator (the Capital on the origin plate), two structure contacts for
 *  the radar at known points off the spawn. */
export const RADAR_SANDBOX_PREBUILT = [{ kind: 'capital' }, { kind: 'solar' }] as const;

const poses = prebuiltPoses(RADAR_SANDBOX_PREBUILT);

/** The laid Capital and Solar centres (the radar's structure contacts). */
export const RADAR_SANDBOX_STRUCTURES = {
  capital: poses.find((p) => p.kind === 'capital')!,
  solar: poses.find((p) => p.kind === 'solar')!,
} as const;
