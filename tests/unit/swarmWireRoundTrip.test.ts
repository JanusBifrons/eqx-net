/**
 * Binary swarm wire — REAL encoder → REAL decoder round-trip (plan:
 * misty-teapot, P1: structures/scrap correctness in the deterministic suite).
 *
 * The existing split locks are strong but isolated: `BinarySwarmBroadcast.test.ts`
 * asserts the ENCODER writes the right bytes at the published offsets, and
 * `BinarySwarmDecoder.test.ts` asserts the DECODER reads HAND-WRITTEN bytes at
 * those same offsets (it deliberately avoids importing the server encoder to
 * keep zone purity). Neither runs the encoder's ACTUAL output through the
 * decoder — so an encoder/decoder DISAGREEMENT not captured by the shared
 * offset constant (a field read from the wrong record slot, a pose-flow bug)
 * would pass both.
 *
 * This is the integration lock the hostile review (2026-06-15) asked for: the
 * netgate's local-player metrics CANNOT detect a wrong scrap `componentIndex`
 * or a corrupted structures encode (those move no prediction metric, and the
 * lossless proxy never drops a late/bloated payload), so structures/scrap WIRE
 * correctness must be gated HERE, deterministically, every PR. A test crossing
 * the src/server↔src/client boundary is legal (boundary rules bind src/**, not
 * tests/).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { BinarySwarmBroadcast } from '../../src/server/net/BinarySwarmBroadcast.js';
import { SwarmEntityRegistry } from '../../src/server/net/SwarmEntityRegistry.js';
import { decodeSwarmPacket } from '../../src/client/net/BinarySwarmDecoder.js';
import { rockKey } from '../../src/core/terrain/fieldLayout.js';
import type { RenderMirror } from '../../src/core/contracts/IRenderer.js';
import {
  SAB_TOTAL_BYTES,
  slotBase,
  SLOT_X_OFF,
  SLOT_Y_OFF,
  SLOT_VX_OFF,
  SLOT_VY_OFF,
  SLOT_ANGLE_OFF,
  SLOT_ANGVEL_OFF,
} from '../../src/shared-types/sabLayout.js';
import {
  SWARM_KIND_STRUCTURE,
  SWARM_KIND_SCRAP,
  SWARM_KIND_WRECK,
  SWARM_HEADER_BYTES,
  SWARM_RECORD_BYTES,
  SWARM_WIRE_VERSION,
} from '../../src/shared-types/swarmWireFormat.js';

function makeSab(): { f32: Float32Array; u32: Uint32Array } {
  const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
  return { f32: new Float32Array(sab), u32: new Uint32Array(sab) };
}

function setSlotPose(
  f32: Float32Array,
  slot: number,
  x: number,
  y: number,
  angle: number,
): void {
  const b = slotBase(slot);
  f32[b + SLOT_X_OFF] = x;
  f32[b + SLOT_Y_OFF] = y;
  f32[b + SLOT_VX_OFF] = 0;
  f32[b + SLOT_VY_OFF] = 0;
  f32[b + SLOT_ANGLE_OFF] = angle;
  f32[b + SLOT_ANGVEL_OFF] = 0;
}

describe('binary swarm wire — encoder→decoder round-trip (structures + scrap)', () => {
  let registry: SwarmEntityRegistry;
  let encoder: BinarySwarmBroadcast;
  let f32: Float32Array;
  let u32: Uint32Array;

  beforeEach(() => {
    registry = new SwarmEntityRegistry();
    encoder = new BinarySwarmBroadcast();
    ({ f32, u32 } = makeSab());
  });

  it('a structure (kind 2), a scrap piece (kind 3) and a drone (kind 1) survive a real encode→decode', () => {
    // Structure: subtype rides the shared shipKind byte.
    const struct = registry.register('struct-0', 5, SWARM_KIND_STRUCTURE, 36, 100, 200, 0.5);
    struct.shipKind = 'turret';
    setSlotPose(f32, 5, 100, 200, 0.5);

    // Scrap: shared byte = PARENT ship-kind; trailing byte = componentIndex.
    const scrap = registry.register('scrap-0', 7, SWARM_KIND_SCRAP, 8, -50, 25, 1.25);
    scrap.shipKind = 'havok';
    scrap.componentIndex = 5;
    setSlotPose(f32, 7, -50, 25, 1.25);

    // Drone: shared byte = its own ship-kind; componentIndex meaningless.
    const drone = registry.register('drone-0', 9, 1, 14, 300, -400, -0.75);
    drone.shipKind = 'fighter';
    drone.componentIndex = 9; // must be IGNORED on decode (kind !== 3)
    setSlotPose(f32, 9, 300, -400, -0.75);

    const packet = encoder.encode(registry, f32, u32, 60); // first call ⇒ full snapshot
    expect(packet, 'encoder produced a full-snapshot packet').not.toBeNull();

    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(packet!, mirror);

    // ── structure ──────────────────────────────────────────────────────────
    const ds = mirror.swarm!.get(struct.entityId)!;
    expect(ds, 'structure decoded').toBeTruthy();
    expect(ds.kind).toBe(SWARM_KIND_STRUCTURE);
    expect(ds.shipKind).toBe('turret');
    expect(ds.x).toBeCloseTo(100, 1);
    expect(ds.y).toBeCloseTo(200, 1);
    expect(ds.componentIndex).toBeUndefined(); // not a scrap record

    // ── scrap (the hostile-review headline: componentIndex must survive) ─────
    const dc = mirror.swarm!.get(scrap.entityId)!;
    expect(dc, 'scrap decoded').toBeTruthy();
    expect(dc.kind).toBe(SWARM_KIND_SCRAP);
    expect(dc.shipKind).toBe('havok'); // parent ship-kind via the shared byte
    expect(dc.componentIndex).toBe(5); // the wire byte the netgate can't gate
    expect(dc.x).toBeCloseTo(-50, 1);
    expect(dc.y).toBeCloseTo(25, 1);

    // ── drone ────────────────────────────────────────────────────────────────
    const dd = mirror.swarm!.get(drone.entityId)!;
    expect(dd, 'drone decoded').toBeTruthy();
    expect(dd.kind).toBe(1);
    expect(dd.shipKind).toBe('fighter');
    // A non-scrap record leaves componentIndex undefined even though the byte
    // was set — the demux is on `kind`, exactly as the wire contract requires.
    expect(dd.componentIndex).toBeUndefined();
  });
});

describe('binary swarm wire — asteroid resource kind (P2c)', () => {
  it('ice and crystal-veined asteroids round-trip; plain rock stays byte 0 (absent on decode)', () => {
    const registry = new SwarmEntityRegistry();
    const encoder = new BinarySwarmBroadcast();
    const { f32, u32 } = makeSab();
    const rock = registry.register('rock-0', 3, 0, 40, 0, 0, 0);
    setSlotPose(f32, 3, 0, 0, 0);
    const ice = registry.register('ice-0', 4, 0, 40, 100, 0, 0);
    ice.asteroidResource = 'ice';
    setSlotPose(f32, 4, 100, 0, 0);
    const crystal = registry.register('crystal-0', 6, 0, 40, 200, 0, 0);
    crystal.asteroidResource = 'crystal';
    setSlotPose(f32, 6, 200, 0, 0);
    const packet = encoder.encode(registry, f32, u32, 60);
    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(packet!, mirror);
    expect(mirror.swarm!.get(rock.entityId)!.asteroidResource).toBeUndefined();
    expect(mirror.swarm!.get(ice.entityId)!.asteroidResource).toBe('ice');
    expect(mirror.swarm!.get(crystal.entityId)!.asteroidResource).toBe('crystal');
  });
});

describe('binary swarm wire — asteroid shape seed (v6, macro terrain 1a)', () => {
  it('an asteroid carries its shape seed; a reused wire id never keeps the old rock\'s seed or resource', () => {
    // A one-id registry: fresh ids come first, so reuse needs the space full.
    const registry = new SwarmEntityRegistry(1);
    const encoder = new BinarySwarmBroadcast();
    const { f32, u32 } = makeSab();
    const ice = registry.register('belt-0-7', 3, 0, 40, 0, 0, 0);
    ice.asteroidResource = 'ice';
    ice.shapeSeed = 51_234; // > 255: needs the u16
    setSlotPose(f32, 3, 0, 0, 0);
    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(encoder.encode(registry, f32, u32, 60)!, mirror);
    const first = mirror.swarm!.get(ice.entityId)!;
    expect(first.shapeSeed).toBe(51_234);
    expect(first.asteroidResource).toBe('ice');

    // The ice rock leaves; a plain rock takes the same wire id.
    const reusedId = ice.entityId;
    registry.unregister('belt-0-7');
    const plain = registry.register('belt-0-8', 3, 0, 40, 0, 0, 0);
    plain.shapeSeed = 7;
    expect(plain.entityId, 'the wire id is reused').toBe(reusedId);
    decodeSwarmPacket(encoder.encode(registry, f32, u32, 120)!, mirror);
    const second = mirror.swarm!.get(reusedId)!;
    expect(second.shapeSeed).toBe(7);
    expect(second.asteroidResource, 'plain rock: the old resource is cleared').toBeUndefined();
  });
});

describe('binary swarm wire — capital wreck pieces (kind 4, v5)', () => {
  it('a wreck piece round-trips its parent kind, piece index and u16 wreckId', () => {
    const registry = new SwarmEntityRegistry();
    const encoder = new BinarySwarmBroadcast();
    const { f32, u32 } = makeSab();
    const piece = registry.register('wreck-3-11', 12, 4, 420, 1500, -2500, 0.3);
    piece.shipKind = 'battleship';
    piece.componentIndex = 11;
    piece.wreckId = 40_001; // > 255: needs the u16
    setSlotPose(f32, 12, 1500, -2500, 0.3);
    const drone = registry.register('drone-0', 13, 1, 14, 0, 0, 0);
    drone.shipKind = 'fighter';
    setSlotPose(f32, 13, 0, 0, 0);

    const packet = encoder.encode(registry, f32, u32, 60);
    expect(packet, 'the wreck piece rides the wire').not.toBeNull();
    expect(SWARM_WIRE_VERSION).toBe(7);
    expect(SWARM_RECORD_BYTES).toBe(36);
    expect(packet!.byteLength).toBe(SWARM_HEADER_BYTES + 2 * SWARM_RECORD_BYTES);
    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(packet!, mirror);
    const w = mirror.swarm!.get(piece.entityId)!;
    expect(w, 'wreck piece decoded').toBeTruthy();
    expect(w.kind).toBe(SWARM_KIND_WRECK);
    expect(w.shipKind).toBe('battleship');
    expect(w.componentIndex).toBe(11);
    expect(w.wreckId).toBe(40_001);
    expect(w.x).toBeCloseTo(1500, 1);
    expect(w.y).toBeCloseTo(-2500, 1);
    expect(w.radius).toBeCloseTo(420, 3);
    // The record after the wreck still decodes (the stride is right).
    const d = mirror.swarm!.get(drone.entityId)!;
    expect(d.shipKind).toBe('fighter');
    expect(d.wreckId).toBeUndefined();
  });

  it('the decoder hard-fails a v4 packet (invariant #11)', () => {
    const registry = new SwarmEntityRegistry();
    const encoder = new BinarySwarmBroadcast();
    const { f32, u32 } = makeSab();
    const drone = registry.register('drone-0', 13, 1, 14, 0, 0, 0);
    drone.shipKind = 'fighter';
    setSlotPose(f32, 13, 0, 0, 0);
    const old = new Uint8Array(encoder.encode(registry, f32, u32, 60)!); // a copy
    old[0] = 4; // the previous version's header
    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(old, mirror);
    expect(mirror.swarm?.size ?? 0).toBe(0);
    // The current version decodes the same bytes.
    old[0] = SWARM_WIRE_VERSION;
    decodeSwarmPacket(old, mirror);
    expect(mirror.swarm?.size ?? 0).toBe(1);
  });
});

describe('binary swarm wire — cut-field rocks (macro terrain C2/C3)', () => {
  it('a fixed field rock stays off the wire; once awake it rides with its rock key, not a shape seed', () => {
    const registry = new SwarmEntityRegistry();
    const encoder = new BinarySwarmBroadcast();
    const { f32, u32 } = makeSab();
    const key = rockKey(-3, 5, 300);
    const rock = registry.register('field-rock', 3, 0, 900, 10, 20, 0);
    rock.fieldRock = true;
    rock.fieldKey = key;
    setSlotPose(f32, 3, 10, 20, 0.5);
    const plain = registry.register('plain-rock', 4, 0, 40, 100, 0, 0);
    setSlotPose(f32, 4, 100, 0, 0);

    const mirror: RenderMirror = { ships: new Map(), localPlayerId: null };
    decodeSwarmPacket(encoder.encode(registry, f32, u32, 60)!, mirror);
    expect(mirror.swarm!.has(rock.entityId), 'a fixed field rock is never sent').toBe(false);
    expect(mirror.swarm!.get(plain.entityId)!.fieldKey).toBeUndefined();

    rock.fieldAwake = true;
    decodeSwarmPacket(encoder.encode(registry, f32, u32, 120)!, mirror);
    const d = mirror.swarm!.get(rock.entityId)!;
    expect(d, 'the awake rock is on the wire').toBeTruthy();
    expect(d.kind).toBe(0);
    expect(d.fieldKey).toBe(key);
    expect(d.shapeSeed).toBeUndefined();
    expect(d.x).toBeCloseTo(10, 1);
    expect(mirror.swarm!.get(plain.entityId)!.fieldKey).toBeUndefined();
  });
});
