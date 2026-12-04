/**
 * Sensors B2.2: the room-state encode path of Colyseus 0.16's
 * `SchemaSerializer` (`@colyseus/core`, `getFullState` / `applyPatches`),
 * reproduced over the real `@colyseus/schema` encoder and decoders with no
 * room or socket, so tests and `perf/structure-views.ts` can count the bytes
 * each client receives and decode them as a client would.
 *
 * Kept to the serializer's logic line for line (the filtered branch encodes
 * once per distinct view; a client with no view gets the shared patch).
 * Test and perf tooling only: the room uses the real serializer.
 */
import { Decoder, Encoder, Reflection, type Schema, type StateView } from '@colyseus/schema';

export interface SimClient {
  readonly sessionId: string;
  view?: StateView;
  decoder?: Decoder;
  /** Bytes received so far (full state + patches). */
  bytes: number;
}

const ROOM_STATE = 14;
const ROOM_STATE_PATCH = 15;

export class SerializerSim {
  readonly encoder: Encoder;
  readonly hasFilters: boolean;
  private readonly handshake: Uint8Array;
  private readonly fullBuf = Buffer.allocUnsafe(Encoder.BUFFER_SIZE);

  constructor(state: Schema) {
    this.encoder = new Encoder(state);
    this.hasFilters = this.encoder.context.hasFilters;
    this.handshake = Uint8Array.from(Reflection.encode(this.encoder));
  }

  /** The handshake (reflected types) a joining client decodes. */
  handshakeBytes(): Uint8Array { return this.handshake; }

  /** Join: decode the handshake, then the full state (`getFullState`). */
  join(c: SimClient): void {
    c.decoder = Reflection.decode(Buffer.from(this.handshake));
    this.fullBuf[0] = ROOM_STATE;
    const shared = { offset: 1 };
    let full = Buffer.from(this.encoder.encodeAll(shared, this.fullBuf));
    if (this.hasFilters && c.view !== undefined) {
      full = Buffer.from(this.encoder.encodeAllView(c.view, shared.offset, { ...shared }, this.fullBuf));
    }
    this.receive(c, full);
  }

  /** One patch to every client (`applyPatches`). Returns false when nothing was sent. */
  patch(clients: readonly SimClient[]): boolean {
    const e = this.encoder;
    if (clients.length === 0) { e.discardChanges(); return false; }
    if (!e.hasChanges) {
      if (this.hasFilters) {
        for (const c of clients) {
          if (c.view === undefined || c.view.changes.size === 0) continue;
          const it = { offset: 1 };
          e.sharedBuffer[0] = ROOM_STATE_PATCH;
          this.receive(c, Buffer.from(e.encodeView(c.view, 1, it)));
        }
      }
      return false;
    }
    const it = { offset: 1 };
    e.sharedBuffer[0] = ROOM_STATE_PATCH;
    const shared = Buffer.from(e.encode(it));
    if (!this.hasFilters) {
      for (const c of clients) this.receive(c, shared);
    } else {
      const sharedOffset = it.offset;
      const byView = new Map<object, Buffer>();
      for (const c of clients) {
        const key: object = c.view ?? byView;
        let bytes = byView.get(key);
        if (bytes === undefined) {
          bytes = c.view === undefined ? shared : Buffer.from(e.encodeView(c.view, sharedOffset, it));
          byView.set(key, bytes);
        }
        this.receive(c, bytes);
      }
    }
    e.discardChanges();
    return true;
  }

  private receive(c: SimClient, bytes: Buffer): void {
    c.bytes += bytes.length;
    c.decoder?.decode(bytes, { offset: 1 });
  }
}
