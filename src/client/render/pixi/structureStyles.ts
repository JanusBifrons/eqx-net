/**
 * Structure style directions (docs/plans/structure-restyle.md §4), chosen by
 * `?restyle=`. `current` is today's art (no entry: the plan is untouched).
 *
 * Adding a style (slices 1e, 1f) is ONE entry here: write its drawer table
 * (a `StructureStyleDef`, like `STYLE_A`) and add it under its id. The URL
 * reader, the bake key, the forge and the art lab all follow from this table.
 */
import type { StructureStyleDef, StyleDrawer } from './structureStyleKit.js';
import { STYLE_A } from './structureStyleA.js';
import { STYLE_B } from './structureStyleB.js';
import { STYLE_C } from './structureStyleC.js';
import { structurePartsArtVersion } from './structurePartsArt.js';
import { CAPITAL_FORTRESS_FOOTPRINT, capitalFortressLive } from './structureStyleKit.js';

export const STRUCTURE_STYLES = {
  a: STYLE_A,
  b: STYLE_B,
  c: STYLE_C,
} as const satisfies Record<string, StructureStyleDef>;

export type StructureStyleId = 'current' | keyof typeof STRUCTURE_STYLES;

export const STRUCTURE_STYLE_IDS: readonly StructureStyleId[] = ['current', ...(Object.keys(STRUCTURE_STYLES) as Array<keyof typeof STRUCTURE_STYLES>)];

/** A `?restyle=` value as a style id; unknown or absent = `current`. */
export function parseStructureStyle(s: string | null | undefined): StructureStyleId {
  return (STRUCTURE_STYLE_IDS as readonly string[]).includes(s ?? '') ? (s as StructureStyleId) : 'current';
}

/** The style's drawer for a kind, or undefined (today's art). */
export function structureStyleDrawer(style: string | undefined, kindId: string): StyleDrawer | undefined {
  if (!style || style === 'current') return undefined;
  const def = (STRUCTURE_STYLES as Record<string, StructureStyleDef | undefined>)[style];
  return def?.kinds[kindId];
}

/** The style's drawing version for a kind (its family file's `version`,
 *  style C), or ''. Part of the bake key (`bakeKey` `:S<style>.<v>`), so a
 *  family's drawing change re-bakes only that family's cached art. */
export function structureStyleVersion(style: string | undefined, kindId: string): string {
  if (!style || style === 'current') return '';
  const def = (STRUCTURE_STYLES as Record<string, StructureStyleDef | undefined>)[style];
  // The kind's option-B parts art (structurePartsArt.ts) joins its version.
  return (def?.kindVersions?.[kindId] ?? '') + structurePartsArtVersion(kindId);
}

/** The art footprint a style draws a kind in, when it is not the catalogue
 *  box: style C's Capital once its ring fortress is live (the parts' bbox,
 *  filling the deck plate). Undefined = the catalogue footprint. */
export function styleArtFootprint(style: string | undefined, kindId: string): Readonly<{ w: number; h: number }> | undefined {
  return style === 'c' && kindId === 'capital' && capitalFortressLive() ? CAPITAL_FORTRESS_FOOTPRINT : undefined;
}
