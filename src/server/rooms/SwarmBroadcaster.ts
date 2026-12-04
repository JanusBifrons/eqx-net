/**
 * Per-client binary swarm packet encode + send.
 *
 * Runs every server tick (60 Hz) — the encoder returns null when no
 * pose has changed past the quantisation epsilon (or when not at the
 * every-60th-tick full-snapshot), so the wire cost is dominated by the
 * full-snapshot keyframe + rare-but-real motion deltas.
 *
 * Per-client encoding (Phase 5d): the spatial grid's 9-cell interest
 * window scopes the entity set the encoder serialises. Out-of-interest
 * entities still ship at decimated cadence inside the encoder. The
 * 9-cell scratch Set populated here is REUSED by SnapshotBroadcaster's
 * per-client drone slice — same interest, no second `query9` call.
 *
 * Extracted from SectorRoom (commit 22 partial).
 */

import type { Client, ClientArray } from 'colyseus';
import type { Logger } from 'pino';
import {
  SLOT_X_OFF,
  SLOT_Y_OFF,
  slotBase,
} from '../../shared-types/sabLayout.js';
import { checkBackpressure } from '../net/Backpressure.js';
import { SpatialGrid } from '../interest/SpatialGrid.js';
import type { SwarmEntityRegistry } from '../net/SwarmEntityRegistry.js';
import { sabPoseTick, type BinarySwarmBroadcast } from '../net/BinarySwarmBroadcast.js';
import type { SnapshotBroadcaster } from './SnapshotBroadcaster.js';
import type { SwarmStructureFilter } from '../sensors/sideStructureView.js';
import type { SceneWorkCounters } from './scene/SceneWorkCounters.js';

export interface SwarmBroadcasterDeps {
  serverTick: () => number;
  sabF32: Float32Array;
  sabU32: Uint32Array;
  clients: ClientArray<Client>;
  sessionToPlayer: Map<string, string>;
  playerToSlot: Map<string, number>;
  interestGrid: SpatialGrid;
  swarmRegistry: SwarmEntityRegistry;
  swarmEncoder: BinarySwarmBroadcast;
  /** Snapshot broadcaster owns the interestScratch map. The 9-cell sets
   *  populated here are reused by its per-client drone slice. */
  snapshotBroadcaster: SnapshotBroadcaster;
  logger: Logger;
  /** Hull radius of the ship this player flies: a capital pilot's interest
   *  window grows with their hull (round 3 C). Omitted ⇒ the 3×3 window. */
  viewerRadius?: (playerId: string) => number;
  /** Phase 4 warp travel — while a pilot is on a warp run, their interest
   *  window sits on the landing point (nothing along the route is sent; the
   *  destination streams in early). A SPECTATOR (`spectating`: no slot) gets
   *  their camera view (`SpectatorViews`), whose `half` widens the window
   *  (clamped to `MAX_VIEW_REACH`). Null ⇒ the ship's own pose. */
  interestPointOf?: (playerId: string, spectating: boolean) => { x: number; y: number; half?: number } | null;
  /** Perf scenes (WS3): swarm records + bytes encoded, counted while a scene runs. */
  work?: SceneWorkCounters;
  /** Sensors B2.4: the recipient side's structure filter (sensors rooms
   *  only; undefined ⇒ every structure, as before). */
  structureFilterFor?: (playerId: string | undefined) => SwarmStructureFilter | undefined;
}

export class SwarmBroadcaster {
  constructor(private readonly deps: SwarmBroadcasterDeps) {}

  broadcast(): void {
    const d = this.deps;
    const serverTick = d.serverTick();
    if (serverTick <= 0 || d.clients.length === 0) return;
    for (const client of d.clients) {
      const bp = checkBackpressure(client, d.logger);
      if (bp === 'close') { client.leave(4002); continue; }
      if (bp === 'drop') continue;

      const playerId = d.sessionToPlayer.get(client.sessionId);
      const slot = playerId !== undefined ? d.playerToSlot.get(playerId) : undefined;
      let inInterest: Set<number> | undefined;
      // A spectator has no slot: their window sits on the camera view they
      // sent (`half` set), else they are sent the whole swarm as before.
      const ip = playerId !== undefined ? d.interestPointOf?.(playerId, slot === undefined) ?? null : null;
      if (slot !== undefined || ip !== null) {
        const sx = ip !== null ? ip.x : d.sabF32[slotBase(slot!) + SLOT_X_OFF]!;
        const sy = ip !== null ? ip.y : d.sabF32[slotBase(slot!) + SLOT_Y_OFF]!;
        const view = ip !== null && ip.half !== undefined;
        const { cx, cy } = d.interestGrid.cellOf(sx, sy);
        let scratch = d.snapshotBroadcaster.interestScratch.get(client.sessionId);
        if (!scratch) {
          scratch = new Set<number>();
          d.snapshotBroadcaster.interestScratch.set(client.sessionId, scratch);
        }
        const reach = view ? SpatialGrid.viewerReachFor(ip.half!)
          : d.viewerRadius !== undefined && playerId !== undefined
            ? SpatialGrid.viewerReachFor(d.viewerRadius(playerId)) : 1;
        d.interestGrid.query9(cx, cy, scratch, reach);
        d.snapshotBroadcaster.interestWindows.note(client.sessionId, cx, cy, reach, view ? sx : NaN, view ? sy : NaN);
        inInterest = scratch;
      }
      // The packet names the tick its poses stand for, read right before the
      // encode: the worker may have stepped since the room read `serverTick`.
      const swarmPacket = d.swarmEncoder.encode(d.swarmRegistry, d.sabF32, d.sabU32, serverTick, inInterest, sabPoseTick(d.sabU32, serverTick), d.structureFilterFor?.(playerId));
      if (swarmPacket) {
        const w = d.work;
        if (w !== undefined && w.active) {
          // Header bytes 2..3 = record count (u16 LE); see BinarySwarmBroadcast.
          w.swarmRecords += swarmPacket[2]! | (swarmPacket[3]! << 8);
          w.swarmBytes += swarmPacket.byteLength;
        }
        client.send('swarm', swarmPacket);
      }
    }
  }
}
