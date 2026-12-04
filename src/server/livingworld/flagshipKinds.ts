/**
 * Flagship fleets — which capital a power fields, its hull style and its
 * name (moved out of `FlagshipDirector`, which re-exports them). Pure.
 */
import type { ShipKindId } from '../../shared-types/shipKinds.js';
import { CAPITAL_STYLE_VARIANTS } from '../../shared-types/shipKinds/capitals/index.js';

export const HULL_NAMES = ['Resolute', 'Indomitable', 'Vanguard', 'Sovereign', 'Tempest', 'Warspite', 'Valiant', 'Dauntless', 'Implacable', 'Majestic', 'Thunderer', 'Formidable'];

/** The capital class a power fields (pure; tests): the Sol Dominion, the
 *  biggest power, a battleship; each frontier power a battlecruiser. Fixed per
 *  power so a power's flagship is recognisable; its hull style still varies
 *  per ship (`styledKind`). */
export function powerCapitalKind(factionId: string): ShipKindId {
  return factionId === 'core' ? 'battleship' : 'battlecruiser';
}

/**
 * W2b — a capital's hull style (A, B or C), seeded from the ship's own id so
 * a fleet's ships differ and the same ship keeps its style. Non-capital kinds
 * pass through. Pure (tests). A class's fitted variants (plan section 9: the
 * rail battleship) share the same even pick, so a battleship is rail-fitted
 * one time in four.
 */
export function styledKind(kind: ShipKindId, shipId: string): ShipKindId {
  const styles = CAPITAL_STYLE_VARIANTS[kind];
  if (!styles) return kind;
  let h = 2166136261;
  for (let i = 0; i < shipId.length; i++) { h ^= shipId.charCodeAt(i); h = Math.imul(h, 16777619); }
  return styles[(h >>> 0) % styles.length] as ShipKindId;
}

/** The class of a capital kind: a style or fit variant's base (`battleship-c`,
 *  `battleship-rail` → `battleship`; `heavy-cruiser-beam` → `heavy-cruiser`,
 *  `battlecruiser-lance` → `battlecruiser`). Pure (tests). */
export function classOf(kind: ShipKindId): string {
  return kind.replace(/(?:-[bc])?(?:-rail|-lance)?(?:-beam)?$/, '');
}

export const CLASS_PREFIX: Partial<Record<string, string>> = {
  battleship: 'Battleship', battlecruiser: 'Battlecruiser', 'heavy-cruiser': 'Cruiser', 'light-cruiser': 'Cruiser', destroyer: 'Destroyer',
};
