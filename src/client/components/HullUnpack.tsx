/**
 * Economy v2 W5a — the packed HULLS stored in one of the pilot's own storage
 * structures, one shared `HullTile` per kind (portrait, name, ×n count) in
 * the Build tab's tile grid. Tapping a tile unpacks one (F3 S2): the crate
 * goes to a Shipyard on this base's network, which readies it and flies it
 * out of its bay. With no built Shipyard of yours here the tile is greyed out
 * and says so (the server checks the network itself); the server checks
 * everything and answers with `blueprint_result` (a toast). Names only,
 * never ids.
 */
import { memo } from 'react';
import { Box, Tooltip } from '@mui/material';
import { parseProduct } from '../../shared-types/blueprints';
import { getShipKind, isPlayableShipKindId } from '../../shared-types/shipKinds';
import { sendUnpackHull } from '../net/tradeClient';
import { getGameClient } from '../net/clientSingleton';
import { isHullYardKind } from '../../shared-types/recipes';
import { HullTile } from './HullTile';
import { HUD } from '../hud/tokens';

/** Same grid as the Build tab's hull tiles. */
const GRID_SX = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))', gap: '6px', pointerEvents: 'auto' as const, mt: 0.5,
};

/** The distinct hull kinds in a comma-joined packed-product list, with counts. */
export function packedHullsOf(packed: string): Array<{ kind: string; n: number }> {
  const counts = new Map<string, number>();
  for (const p of packed.split(',')) {
    const { ns, id } = parseProduct(p);
    if (ns === 'hull' && isPlayableShipKindId(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].map(([kind, n]) => ({ kind, n }));
}

/** True only when the mirror shows I own no built Shipyard in this sector
 *  (read once per render, never per frame). */
export function ownsNoShipyard(): boolean {
  const m = getGameClient()?.mirror;
  if (m?.structures === undefined || m.swarm === undefined) return false;
  for (const [eid, st] of m.structures) {
    const kind = m.swarm.get(eid)?.shipKind;
    if (st.built && st.owner === m.localPlayerId && kind !== undefined && isHullYardKind(kind)) return false;
  }
  return true;
}

export const HullUnpack = memo(function HullUnpack(
  { entityId, packed }: { entityId: number; packed: string },
): JSX.Element | null {
  const hulls = packedHullsOf(packed);
  if (hulls.length === 0) return null;
  const noYard = ownsNoShipyard();
  return (
    <Box sx={GRID_SX} data-testid="hull-unpack">
      {hulls.map(({ kind, n }) => {
        const name = getShipKind(kind).displayName;
        return (
          <Tooltip key={kind} title={noYard ? `Build a Shipyard on this base to unpack the ${name}.` : `Unpack a ${name}: a Shipyard here readies it and flies it out.`}>
            <Box>
              <HullTile
                kind={kind} name={name} testId="hull-unpack-chip" data={{ kind }}
                badge={`×${n}`} caption={{ text: noYard ? 'Needs a Shipyard' : 'Unpack', color: noYard ? HUD.color.inkDim : HUD.color.auto }}
                dim={noYard} onClick={() => { if (!noYard) sendUnpackHull(entityId, kind); }}
              />
            </Box>
          </Tooltip>
        );
      })}
    </Box>
  );
});
