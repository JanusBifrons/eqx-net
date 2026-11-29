import { describe, it, expect } from 'vitest';
import { BUILD_CATEGORIES, buildKindText, categoryById } from './buildCategories';
import { STRUCTURE_KINDS_LIST, isBuildableStructureKind } from '@shared-types/structureKinds';

/**
 * WS-13 / R2.6 — taxonomy locks.
 *
 * The exhaustiveness test fails closed: append a 10th structure kind to the
 * catalogue without assigning it a Build category and this RED's — so a new kind
 * can never silently drop out of the Build menu.
 */
describe('buildCategories taxonomy', () => {
  it('covers every buildable structure kind exactly once (no orphan, no duplicate)', () => {
    const categorised = BUILD_CATEGORIES.flatMap((c) => c.kinds);
    const all = STRUCTURE_KINDS_LIST.map((k) => k.id).filter((id) => isBuildableStructureKind(id));
    expect(new Set(categorised)).toEqual(new Set(all));
    // length equality rules out duplicates hiding an orphan and vice-versa.
    expect(categorised.length).toBe(all.length);
  });

  it('resolves every category id', () => {
    for (const c of BUILD_CATEGORIES) {
      expect(categoryById(c.id)).toBe(c);
    }
  });

  it('leads with the Deck tab: plates, shield fences and gates, roads (every base is a deck base)', () => {
    expect(BUILD_CATEGORIES[0]!.id).toBe('deck');
    expect(categoryById('deck').kinds).toEqual(['connector', 'shield_pylon', 'shield_gate', 'shield_airlock', 'road']);
    expect(categoryById('core').kinds).not.toContain('connector');
    expect(categoryById('core').kinds).toContain('capital');
    expect(categoryById('transport').kinds).not.toContain('road');
    expect(categoryById('transport').kinds).toContain('teleporter');
  });

  it('the Connector reads as the Deck plate; other kinds keep the catalogue name', () => {
    expect(buildKindText('connector')?.name).toBe('Deck plate');
    expect(buildKindText('shield_pylon')).toBeNull();
  });
});
