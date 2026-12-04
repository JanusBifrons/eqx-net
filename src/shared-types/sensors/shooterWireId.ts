/**
 * Shots from the dark (docs/architecture/sensors.md): the swarm entity a
 * shooter id on the wire names. Two shapes carry an entity id:
 * `swarm-<eid>` (drones, AI capitals, and every structure's bolts and
 * missiles: the server's `SnapshotBroadcaster.wireOwnerId`) and bare
 * `<eid>` digits (a structure's beams: `wireBeamShooterId`). Pilot hulls go
 * by their playerId / shipInstanceId and return -1 here, as does any other
 * id. Allocation-free (parsed by hand).
 */
export function shooterWireEntityId(id: string): number {
  const start = id.startsWith('swarm-') ? 6 : 0;
  if (id.length <= start) return -1;
  let n = 0;
  for (let i = start; i < id.length; i++) {
    const c = id.charCodeAt(i) - 48;
    if (c < 0 || c > 9) return -1;
    n = n * 10 + c;
  }
  return n;
}
