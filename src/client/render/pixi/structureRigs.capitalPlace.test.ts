/**
 * A placed Capital appears like every other building (owner, sunday base
 * loop): the normal build fade, no crate panels, no unfold clip. Since
 * structure-shapes S9 it has no crane bay (hover drop), so no rig at all: the
 * body sprite's build fade is the whole of it.
 */
import { describe, it, expect } from 'vitest';
import { Container } from 'pixi.js';
import { StructureRigs } from './structureRigs.js';
import { rigForStructureKind } from '../../../core/articulation/rigCatalogue.js';

describe('a placed Capital', () => {
  it('has no rig (no crane bay since S9, so no unfold panels or clip either)', () => {
    expect(rigForStructureKind('capital')).toBeNull();
  });

  it('adds no rig view, whatever clip the row carries', () => {
    const rigs = new StructureRigs(new Container());
    const sprite = new Container();
    sprite.alpha = 0.45;
    for (let tick = 0; tick <= 300; tick += 60) {
      rigs.begin();
      expect(rigs.update('swarm-1', 'capital', sprite, 0, 0, 0, { clipId: 'unfold', startTick: 0 }, tick)).toBeNull();
      expect(sprite.children.length).toBe(0);
      rigs.sweep();
    }
  });
});
