/**
 * Client-side WebRTC DataChannel transport.
 *
 * Two cooperating classes:
 *
 *   1. `DataChannelSnapshotReceiver` — pure helper that decodes incoming
 *      msgpackr bytes, runs the reordering guard (hostile review #5), and
 *      forwards the resulting `SnapshotMessage` to a callback. Unit-testable
 *      without DOM-level RTCPeerConnection.
 *
 *   2. `DataChannelTransport` — owns the `RTCPeerConnection` + receive-side
 *      `RTCDataChannel`, drives signaling over `colyseus.js` `room.send`,
 *      and wires the receiver to the channel `onmessage` event when the
 *      connection state reaches 'connected' (hostile review #6 — no
 *      message handler until connected, 5 s connect deadline).
 *
 * Production wiring: ColyseusClient holds one DataChannelTransport per
 * room and registers `onSnapshot` to push decoded snapshots back into the
 * existing handleSnapshot path. The Phase 1 server-side manager already
 * routes to the WebSocket on the server when the DC isn't open, so the
 * fallback path is "do nothing" — the WS-side `room.onMessage('snapshot',
 * ...)` keeps doing its existing thing.
 *
 * Plan: swift-otter (Phase 2).
 */

import { Packr, Unpackr } from '@colyseus/msgpackr';
import type { Room } from 'colyseus.js';
import type { SnapshotMessage } from '../../shared-types/messages.js';
import { REAL_CLOCK, type Clock } from '@core/clock/Clock';

export interface DataChannelSnapshotReceiverOpts {
  onSnapshot: (snap: SnapshotMessage) => void;
  /**
   * Diag event sink. Optional — when absent the receiver silently drops
   * out-of-order / undecodable payloads.
   */
  onDiag?: (tag: string, data: Record<string, unknown>) => void;
  /** Wall-clock source for frame arrival stamps (networking time, not game
   *  time). Defaults to `REAL_CLOCK`; tests inject a `MockClock`. */
  clock?: Clock;
}

const unpackr = new Unpackr({});

/** msgpack fixstr encodings of the snapshot keys that are DELTAS
 *  (`wreckAdds`, `wreckRemoves`): header byte 0xa0 | length, then ASCII. */
function fixstrKey(key: string): Uint8Array {
  const out = new Uint8Array(key.length + 1);
  out[0] = 0xa0 | key.length;
  for (let i = 0; i < key.length; i++) out[i + 1] = key.charCodeAt(i);
  return out;
}
const WRECK_ADDS_KEY = fixstrKey('wreckAdds');
const WRECK_REMOVES_KEY = fixstrKey('wreckRemoves');
/** Sensors S1b: the per-beat side picture (absent = no change) must not vanish either. */
const SENSORS_KEY = fixstrKey('sns');

function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  const n = needle.length;
  const first = needle[0]!;
  outer: for (let i = 0, end = hay.length - n; i <= end; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < n; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** Does a raw snapshot frame carry wreck deltas? A false positive (the key
 *  bytes inside some string) only costs one decode; no false negatives,
 *  since the encoder writes plain map keys. */
export function carriesWreckDeltas(buf: Uint8Array | ArrayBuffer): boolean {
  const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  return containsBytes(view, WRECK_ADDS_KEY) || containsBytes(view, WRECK_REMOVES_KEY) || containsBytes(view, SENSORS_KEY);
}

export class DataChannelSnapshotReceiver {
  private _lastSeenServerTick = -1;
  private readonly _opts: DataChannelSnapshotReceiverOpts;
  /**
   * Phase 4 iteration 3 (2026-05-30) — raw-bytes coalescer.
   *
   * `enqueueBinary(buf)` stores the latest raw frame in `_pendingBytes`
   * (cheap pointer swap, no decode). `drain()` — called from the RAF
   * tick — decodes + dispatches that one buffer.
   *
   * Problem this solves: Pattern B network bursts deliver N snapshots
   * into the JS event loop in a single frame (post-latency-burst
   * recovery). The old `handleBinary` path decoded EVERY one
   * synchronously on receipt — N × msgpackr unpack on the main thread
   * inside `dc.onmessage`, producing 235 ms loafs in the diagnostic
   * `webrtc-pattern-b-with-scripts` run. The WS path didn't have this
   * problem because Colyseus's frame dispatch combined with our
   * `snapshotCoalescer` made the apply latest-wins; the DC path was
   * paying full decode per frame regardless. Now both transports
   * coalesce at the byte level, eliminating the redundant decodes.
   *
   * SCTP `ordered: true` (our default) guarantees no reordering, so
   * "latest enqueued = freshest" is sound. The reorder guard inside
   * `_decodeAndDispatch` is now defensive only.
   *
   * `handleBinary` is preserved as the direct-dispatch path for unit
   * tests and integration tests that pump frames synchronously.
   */
  private _pendingBytes: Uint8Array | ArrayBuffer | null = null;
  /**
   * Arrival telemetry (netcode gap smoothing S0). Scalars on this object,
   * written per packet with no allocation. `_pendingArrivalMs` is the wall
   * time the frame in `_pendingBytes` arrived; `_lastArrivalMs` is the
   * arrival time of the frame most recently dispatched, set BEFORE
   * `onSnapshot` runs so the callback can read it. `_pendingReplaced`
   * counts frames overwritten in the slot since the last drain.
   */
  private readonly _clock: Clock;
  private _pendingArrivalMs = 0;
  private _lastArrivalMs = 0;
  private _pendingReplaced = 0;
  private _lastDrainReplaced = 0;
  private _totalReplaced = 0;

  constructor(opts: DataChannelSnapshotReceiverOpts) {
    this._opts = opts;
    this._clock = opts.clock ?? REAL_CLOCK;
  }

  /** Wall time (clock ms) the most recently dispatched frame truly arrived. */
  lastArrivalMs(): number {
    return this._lastArrivalMs;
  }

  /** Frames replaced in the slot before the most recent non-empty drain. */
  lastDrainReplacedCount(): number {
    return this._lastDrainReplaced;
  }

  /** Running total of replaced frames since construction or the last reset. */
  totalReplacedCount(): number {
    return this._totalReplaced;
  }

  /**
   * Store the latest raw DC frame for deferred decode. Constant work
   * (one pointer assign), no allocations. The production `dc.onmessage`
   * listener calls this; the RAF tick calls `drain()` to actually
   * process the pending buffer.
   */
  enqueueBinary(buf: Uint8Array | ArrayBuffer): void {
    // Sub-capital break-up slice 3 (LESSONS 2026-11-12): wreck adds/removes
    // ride only a few snapshots (absent = no change), so a superseded frame
    // that carries one must not vanish undecoded. Decode + dispatch it first,
    // in order; the snapshot coalescer then carries its deltas forward. A
    // byte scan for the two keys keeps every other superseded frame free.
    const arrivalMs = this._clock.now();
    const prev = this._pendingBytes;
    if (prev !== null) {
      this._pendingReplaced++;
      this._totalReplaced++;
      if (carriesWreckDeltas(prev)) {
        this._lastArrivalMs = this._pendingArrivalMs;
        this._decodeAndDispatch(prev);
      }
    }
    this._pendingBytes = buf;
    this._pendingArrivalMs = arrivalMs;
  }

  /**
   * Drain the latest pending buffer. Called once per RAF from
   * `ColyseusClient.tickPhysics`. Decodes + reorder-guards + dispatches.
   * No-op when nothing pending.
   */
  drain(): void {
    const buf = this._pendingBytes;
    if (buf === null) return;
    this._pendingBytes = null;
    this._lastArrivalMs = this._pendingArrivalMs;
    this._lastDrainReplaced = this._pendingReplaced;
    this._pendingReplaced = 0;
    this._decodeAndDispatch(buf);
  }

  /**
   * Direct decode + dispatch (legacy synchronous path). Preserved for
   * unit/integration tests that pump frames in a fully deterministic
   * order. Production code paths go through `enqueueBinary` + `drain`.
   */
  handleBinary(buf: Uint8Array | ArrayBuffer): void {
    this._lastArrivalMs = this._clock.now();
    this._decodeAndDispatch(buf);
  }

  private _decodeAndDispatch(buf: Uint8Array | ArrayBuffer): void {
    const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
    let decoded: unknown;
    try {
      decoded = unpackr.unpack(view);
    } catch (err) {
      this._opts.onDiag?.('snap_dropped_decode', { error: (err as Error).message });
      return;
    }
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      (decoded as { type?: string }).type !== 'snapshot' ||
      typeof (decoded as { serverTick?: number }).serverTick !== 'number'
    ) {
      this._opts.onDiag?.('snap_dropped_shape', {});
      return;
    }
    const snap = decoded as SnapshotMessage;
    // Phase 4 swift-otter — strict `<` (was `<=`). The main thread can
    // broadcast 0 ticks of physics when the worker SAB tick hasn't
    // advanced since the last `update()` (root CLAUDE.md acknowledges
    // the 60 Hz / 60 Hz drift). Those duplicate-tick frames are
    // semantically equivalent (the worker hasn't moved any entity) and
    // the WS path harmlessly re-applies them as idempotent state. The
    // pre-Phase-4 `<=` guard was treating these as duplicates to drop
    // (50-150 ms of warmup `snap_dropped_old` per session under load),
    // which made the Phase 4 measurement look like the DC was dropping
    // 30 % of snapshots when really the broadcaster was sending them
    // redundantly and the receiver was over-eager. The `<` guard still
    // catches genuinely OLD snapshots (the case for `ordered: false`
    // unreliable mode); it accepts equal ticks as harmless re-applies.
    if (snap.serverTick < this._lastSeenServerTick) {
      this._opts.onDiag?.('snap_dropped_old', {
        serverTick: snap.serverTick,
        lastSeenServerTick: this._lastSeenServerTick,
      });
      return;
    }
    this._lastSeenServerTick = snap.serverTick;
    this._opts.onSnapshot(snap);
  }

  /** Used on sector handoff — server tick resets to 0 at the destination. */
  reset(): void {
    this._lastSeenServerTick = -1;
    this._pendingBytes = null;
    this._pendingArrivalMs = 0;
    this._lastArrivalMs = 0;
    this._pendingReplaced = 0;
    this._lastDrainReplaced = 0;
    this._totalReplaced = 0;
  }
}

// ── DataChannelTransport — RTC plumbing wrapped around the receiver. ────────
//
// Below this point the code depends on browser globals (RTCPeerConnection,
// performance, addEventListener). Unit tests cover the receiver above; the
// transport-level integration is covered by the Phase 3 in-process node-
// datachannel integration test and the Phase 4 Playwright E2E.

export type TransportPhase =
  | 'idle'
  | 'offer-sent'
  | 'answer-received'
  | 'dc-open'
  | 'failed'
  | 'closed';

export interface DataChannelTransportOpts {
  /** Colyseus `room.send(type, payload)` callable. */
  send: (type: string, payload: unknown) => void;
  /**
   * Forward a decoded snapshot to the existing handleSnapshot pipeline.
   * Same shape the WS `room.onMessage('snapshot', cb)` callback expects.
   */
  onSnapshot: (snap: SnapshotMessage) => void;
  /**
   * Diag event sink. Same surface as the existing client log helpers.
   */
  onDiag?: (tag: string, data: Record<string, unknown>) => void;
  /**
   * STUN / TURN URLs. Defaults to Google's free STUN. The server's
   * Phase 1 manager uses the matching default.
   */
  iceServers?: RTCIceServer[];
  /**
   * Connect deadline in ms. Default 5000 (hostile review #6). On expiry
   * the transport transitions to `failed` and emits `webrtc_fallback`
   * over the signaling channel.
   */
  connectTimeoutMs?: number;
  /** Wall-clock source for DC frame arrival stamps. Defaults to `REAL_CLOCK`. */
  clock?: Clock;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;

export class DataChannelTransport {
  private readonly _opts: DataChannelTransportOpts;
  private readonly _receiver: DataChannelSnapshotReceiver;
  private _pc: RTCPeerConnection | null = null;
  private _dc: RTCDataChannel | null = null;
  private _phase: TransportPhase = 'idle';
  private _fellBack = false;
  private _connectTimer: ReturnType<typeof setTimeout> | null = null;
  // The msgpackr packr is unused on the receive-only client path today,
  // but stays available so a future Phase 2c bidirectional channel can
  // pack outgoing acks without a second module import.
  // encodeUndefinedAsNil:false to match the server (webrtcChannel.ts) + the WS
  // path — absent optional fields must round-trip as undefined, NOT null. Unused
  // on the receive-only client path today; kept consistent so a future
  // bidirectional channel can't re-introduce the undefined→null asymmetry.
  private readonly _packr = new Packr({ encodeUndefinedAsNil: false });

  constructor(opts: DataChannelTransportOpts) {
    this._opts = opts;
    this._receiver = new DataChannelSnapshotReceiver({
      onSnapshot: opts.onSnapshot,
      onDiag: opts.onDiag,
      clock: opts.clock,
    });
  }

  get phase(): TransportPhase {
    return this._phase;
  }

  /** True once this transport fell back to the WebSocket (stays true after close). */
  get fellBack(): boolean {
    return this._fellBack;
  }

  /**
   * Start the handshake. Triggered by the welcome handler in ColyseusClient.
   * Idempotent — re-entering returns early when not idle.
   */
  async start(): Promise<void> {
    if (this._phase !== 'idle') return;
    const iceServers = this._opts.iceServers ?? DEFAULT_ICE_SERVERS;
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers });
    } catch (err) {
      this._opts.onDiag?.('webrtc_init_error', { error: (err as Error).message });
      this._phase = 'failed';
      this._fellBack = true;
      this._fallback('init-error');
      return;
    }
    this._pc = pc;

    pc.addEventListener('icecandidate', (e: RTCPeerConnectionIceEvent) => {
      if (e.candidate) {
        this._opts.send('webrtc_ice', {
          type: 'webrtc_ice',
          candidate: e.candidate.candidate,
          mid: e.candidate.sdpMid ?? '',
        });
      }
    });

    pc.addEventListener('connectionstatechange', () => {
      const state = pc.connectionState;
      this._opts.onDiag?.('webrtc_pc_state', { state });
      if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        if (this._phase !== 'dc-open' && this._phase !== 'closed') {
          this._fallback('pc-' + state);
        }
      }
    });

    pc.addEventListener('datachannel', (e: RTCDataChannelEvent) => {
      // Server-spawned channel is only attached when the bidirectional
      // model lands later; today we create the channel client-side. Kept
      // for symmetry / future bidirectional traffic.
      this._attachDataChannel(e.channel);
    });

    // Client creates the channel; server receives via `onDataChannel`.
    //
    // `ordered: true, reliable: true` (default) chosen for now. The plan's
    // Phase 0 spike notes left this as a Phase 4 re-evaluation decision.
    // Phase 4 E2E evidence on 2026-05-29:
    //   - Default ordered+reliable: ~25 % gap reduction under Pattern B
    //     (still HOL-affected; below the plan's ≥ 70 % gate).
    //   - ordered:false, maxRetransmits:0 (UDP-semantics): DC arm gap
    //     count INCREASED. The plan's `recv_gap_long` metric measures
    //     inter-arrival gaps; unreliable mode INTENTIONALLY drops late
    //     packets which makes the gap between received snapshots
    //     LARGER, so the metric fires MORE often even though snapshot
    //     freshness improves. The metric isn't appropriate for the
    //     unreliable comparison.
    // Phone smoke (Phase 5) is the user-felt verdict. Defaults stay
    // ordered+reliable until the phone evidence either confirms benefit
    // or motivates the unreliable flip with a freshness-based metric.
    const dc = pc.createDataChannel('snapshot', { ordered: true });
    this._dc = dc;
    this._attachDataChannel(dc);

    let offer: RTCSessionDescriptionInit;
    try {
      offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
    } catch (err) {
      this._opts.onDiag?.('webrtc_offer_error', { error: (err as Error).message });
      this._fallback('offer-error');
      return;
    }

    this._opts.send('webrtc_offer', {
      type: 'webrtc_offer',
      sdp: pc.localDescription?.sdp ?? offer.sdp ?? '',
    });
    this._phase = 'offer-sent';

    const timeoutMs = this._opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this._connectTimer = setTimeout(() => {
      if (this._phase !== 'dc-open' && this._phase !== 'closed') {
        this._fallback('connect-timeout');
      }
    }, timeoutMs);
  }

  async handleAnswer(sdp: string): Promise<void> {
    if (!this._pc) return;
    if (this._phase !== 'offer-sent') return;
    try {
      await this._pc.setRemoteDescription({ type: 'answer', sdp });
      this._phase = 'answer-received';
    } catch (err) {
      this._opts.onDiag?.('webrtc_answer_error', { error: (err as Error).message });
      this._fallback('answer-error');
    }
  }

  async handleIce(candidate: string, mid: string): Promise<void> {
    if (!this._pc) return;
    if (this._phase === 'closed' || this._phase === 'failed') return;
    try {
      await this._pc.addIceCandidate({ candidate, sdpMid: mid });
    } catch (err) {
      this._opts.onDiag?.('webrtc_ice_error', { error: (err as Error).message });
    }
  }

  /** Server confirmation of fallback. Closes the PC cleanly. */
  handleFallbackAck(): void {
    this.close('fallback-ack');
  }

  /** External shutdown — sector handoff, room leave, etc. */
  close(reason: string): void {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    try { this._dc?.close(); } catch { /* noop */ }
    try { this._pc?.close(); } catch { /* noop */ }
    this._dc = null;
    this._pc = null;
    this._phase = 'closed';
    this._opts.onDiag?.('webrtc_closed', { reason });
    this._receiver.reset();
  }

  /** Sector handoff: reset the reordering guard so the destination's
   *  serverTick (which restarts low) is accepted. */
  reset(): void {
    this._receiver.reset();
  }

  // ── internals ────────────────────────────────────────────────────────────

  private _attachDataChannel(dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    // Hostile #6: don't attach onmessage until connectionState is connected.
    // We register listeners now but gate the message dispatch on phase.
    dc.addEventListener('open', () => {
      if (this._connectTimer) {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
      }
      this._phase = 'dc-open';
      this._opts.onDiag?.('webrtc_connected', {});
    });
    dc.addEventListener('close', () => {
      if (this._phase === 'dc-open') {
        this._fallback('dc-close');
      }
    });
    dc.addEventListener('error', (e: Event) => {
      const err = (e as { error?: Error }).error;
      this._opts.onDiag?.('webrtc_dc_error', { error: err?.message ?? 'unknown' });
      this._fallback('dc-error');
    });
    dc.addEventListener('message', (e: MessageEvent) => {
      // Hostile #6 guard — only dispatch when the PC is connected. Anything
      // arriving in `offer-sent` or `answer-received` is a renegotiation
      // artefact; ignore.
      if (this._phase !== 'dc-open') return;
      const data = e.data;
      // Phase 4 iteration 3 (2026-05-30) — `enqueueBinary` swaps the
      // pending raw-bytes slot (cheap), `drainPending` (called per RAF
      // from ColyseusClient.tickPhysics) does the expensive decode +
      // dispatch. Eliminates the per-burst N×decode cost the diagnostic
      // attributed to 235 ms loafs inside dataChannelTransport.ts.
      if (data instanceof ArrayBuffer) this._receiver.enqueueBinary(data);
      else if (data instanceof Uint8Array) this._receiver.enqueueBinary(data);
      // The server only sends binary; ignore string frames.
    });
  }

  /**
   * Phase 4 iteration 3 follow-on — drain the pending DC raw buffer.
   * Called once per RAF from `ColyseusClient.tickPhysics`, BEFORE
   * `processPendingSnapshot()` so the decoded snap can flow into the
   * existing `snapshotCoalescer.drain` path.
   */
  drainPending(): void {
    this._receiver.drain();
  }

  /** Wall time the most recently dispatched DC frame truly arrived. */
  lastArrivalMs(): number {
    return this._receiver.lastArrivalMs();
  }

  /** DC frames replaced in the slot before the most recent drain. */
  lastDrainReplacedCount(): number {
    return this._receiver.lastDrainReplacedCount();
  }

  /** Running total of replaced DC frames; reset on close and handoff. */
  totalReplacedCount(): number {
    return this._receiver.totalReplacedCount();
  }

  private _fallback(reason: string): void {
    if (this._phase === 'failed' || this._phase === 'closed') return;
    this._phase = 'failed';
    this._fellBack = true;
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    this._opts.onDiag?.('webrtc_fallback', { reason });
    try {
      this._opts.send('webrtc_fallback', { type: 'webrtc_fallback', reason });
    } catch {
      // Signaling channel may be down too; the WS-side snapshot stream
      // is still the path of record at this point.
    }
  }
}

/** What the WebRTC signalling handlers touch on the client. */
export interface WebrtcSignallingHandlerCtx {
  /** The room's live DataChannel transport, or null when not opted in. */
  dataChannelTransport(): DataChannelTransport | null;
}

/**
 * Server → client WebRTC signalling (`webrtc_answer`, `webrtc_ice`,
 * `webrtc_fallback_ack`), registered from `handlers/index.ts`.
 * Signaling handlers are registered regardless of opt-in. The server
 * won't emit these messages to non-opted-in clients (the manager has
 * no entry for them), so the handlers are no-ops in that case.
 */
export function registerWebrtcSignallingHandlers(room: Room, ctx: WebrtcSignallingHandlerCtx): void {
  room.onMessage('webrtc_answer', (msg: { sdp?: string }) => {
    const transport = ctx.dataChannelTransport();
    if (!transport || typeof msg?.sdp !== 'string') return;
    void transport.handleAnswer(msg.sdp);
  });
  room.onMessage('webrtc_ice', (msg: { candidate?: string; mid?: string }) => {
    const transport = ctx.dataChannelTransport();
    if (!transport) return;
    if (typeof msg?.candidate !== 'string') return;
    void transport.handleIce(msg.candidate, msg.mid ?? '');
  });
  room.onMessage('webrtc_fallback_ack', () => {
    ctx.dataChannelTransport()?.handleFallbackAck();
  });
}
