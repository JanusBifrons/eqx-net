/**
 * Fracture memo (railgun re-cuts): a chain grown with `wreckChainExtend`
 * fractures only its newest step, reusing its parent's pieces. It must give
 * exactly what the full walk from the root gives (#15: the client rebuilds
 * the same chain from descriptors, with no memo link).
 */
import { describe, expect, it } from 'vitest';
import { wreckChainExtend, wreckChainFracture, wreckChildGeometry, type WreckChildChain, type WreckChildStep } from './wreckChildren.js';
import { projectToOutline, type FracturePiece } from './fractureHull.js';
import { shipHullOutline } from '../geometry/shipHullOutline.js';
import { getShipKind } from '../../shared-types/shipKinds.js';
import type { WreckFractureInputs } from './wreckPieces.js';

function root(): WreckFractureInputs {
  const k = projectToOutline(shipHullOutline(getShipKind('battleship')), { x: 1e5, y: 3e4 });
  return { kindId: 'battleship', seed: 1234, killX: k.x, killY: k.y, killBlowDamage: 0.6, recentDamageRate: 0.4, snapChance: 0 };
}

/** A slug-style step through the biggest piece's centroid. */
function stepOn(pieces: FracturePiece[], ang: number): WreckChildStep {
  let bi = 0;
  for (let i = 1; i < pieces.length; i++) if (pieces[i]!.area > pieces[bi]!.area) bi = i;
  const c = pieces[bi]!.centroid;
  return { pieceIndex: bi, killX: c.x, killY: c.y, cutKind: 'channel', cutAng: ang, cutW: 0.5 };
}

describe('wreck fracture memo', () => {
  it('an extended chain equals the same chain walked from the root, at every depth', () => {
    let chain: WreckChildChain = { root: root(), steps: [] };
    for (let d = 0; d < 4; d++) {
      const pieces = wreckChainFracture(chain);
      if (pieces.length === 0) break;
      chain = wreckChainExtend(chain, stepOn(pieces, 0.3 + d));
      const fresh: WreckChildChain = { root: chain.root, steps: chain.steps.slice() };
      expect(JSON.stringify(wreckChildGeometry(chain))).toBe(JSON.stringify(wreckChildGeometry(fresh)));
    }
    expect(chain.steps.length).toBeGreaterThanOrEqual(2);
  });

  it('a second read of one chain returns the memoised pieces', () => {
    const c: WreckChildChain = { root: root(), steps: [] };
    expect(wreckChainFracture(c)).toBe(wreckChainFracture(c));
  });
});
