import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  applyDeltaSnapshot,
  encodeDeltaSnapshot,
  LobbyRoom,
  LockstepWorld,
  PlayerInput,
  resolveTransportFallback,
  RollbackClient,
} from '../lockstepNetEngine.ts';

test('Phase B4: Transport fallback chain logs UDP/QUIC -> TCP -> WebSocket -> Local Co-op', () => {
  assert.equal(
    resolveTransportFallback({ udpQuicAvailable: true, tcpAvailable: true, websocketAvailable: true }).selected,
    'UDP_QUIC'
  );
  assert.equal(
    resolveTransportFallback({ udpQuicAvailable: false, tcpAvailable: true, websocketAvailable: true }).selected,
    'TCP'
  );
  assert.equal(
    resolveTransportFallback({ udpQuicAvailable: false, tcpAvailable: false, websocketAvailable: true }).selected,
    'WEBSOCKET'
  );
  const local = resolveTransportFallback({
    udpQuicAvailable: false,
    tcpAvailable: false,
    websocketAvailable: false,
  });
  assert.equal(local.selected, 'LOCAL_COOP');
  assert.ok(local.log.length >= 4);
});

test('Phase B4: Lobby matchmaking idempotent join + ready-check + deterministic seed handoff', () => {
  const lobby = new LobbyRoom('empire-match-1', 202604, 4);
  assert.equal(lobby.joinIdempotent(1, 'CommanderA'), true);
  assert.equal(lobby.joinIdempotent(1, 'CommanderA'), true); // idempotent duplicate
  assert.equal(lobby.players.size, 1);
  assert.equal(lobby.joinIdempotent(2, 'CommanderB'), true);
  assert.equal(lobby.canStart(), false);
  lobby.setReady(1, true);
  lobby.setReady(2, true);
  assert.equal(lobby.canStart(), true);
});

test('Phase B4: Client prediction, rollback replay, bit-packed delta snapshots, and integer desync detection', () => {
  const server = new LockstepWorld(9001);
  server.spawnIdempotent({ id: 1, xMm: 0, zMm: 0, hp: 100, flags: 0 });
  server.spawnIdempotent({ id: 2, xMm: 4000, zMm: 0, hp: 100, flags: 0 });

  const clientA = new RollbackClient(server, 32);
  const clientB = new RollbackClient(server, 32);

  const p1t1: PlayerInput = { tick: 1, playerId: 1, moveXQ: 600, moveZQ: 200, actionBits: 1 };
  const p2t1: PlayerInput = { tick: 1, playerId: 2, moveXQ: -500, moveZQ: 100, actionBits: 2 };
  const p1t2: PlayerInput = { tick: 2, playerId: 1, moveXQ: 600, moveZQ: 0, actionBits: 0 };
  const p2t2: PlayerInput = { tick: 2, playerId: 2, moveXQ: -300, moveZQ: 0, actionBits: 0 };

  // Both clients optimistically predict ticks 1 and 2 locally before remote packets arrive
  clientA.predictTick([p1t1]);
  clientA.predictTick([p1t2]);
  clientB.predictTick([p2t1]);
  clientB.predictTick([p2t2]);

  // Authoritative server steps both ticks with combined inputs
  const beforeServer = server.clone();
  server.stepTick([p1t1, p2t1]);
  server.stepTick([p1t2, p2t2]);

  // Before reconciliation, clients disagree with server checksum (desync detected!)
  assert.notEqual(clientA.world.checksumU32(), server.checksumU32());
  assert.notEqual(clientB.world.checksumU32(), server.checksumU32());

  // Reconcile late authoritative ticks via rollback & replay
  assert.equal(clientA.receiveAuthoritativeInput(1, [p1t1, p2t1]), true);
  assert.equal(clientA.receiveAuthoritativeInput(2, [p1t2, p2t2]), true);
  assert.equal(clientB.receiveAuthoritativeInput(1, [p1t1, p2t1]), true);
  assert.equal(clientB.receiveAuthoritativeInput(2, [p1t2, p2t2]), true);

  assert.equal(clientA.world.checksumU32(), server.checksumU32());
  assert.equal(clientB.world.checksumU32(), server.checksumU32());
  assert.equal(clientA.rollbackCount, 2);

  // Bit-packed delta snapshot matches server checksum & detects tampering
  const delta = encodeDeltaSnapshot(beforeServer, server);
  const peer = beforeServer.clone();
  const applied = applyDeltaSnapshot(peer, delta);
  assert.equal(applied.ok, true);
  assert.equal(applied.checksumMatched, true);
  assert.equal(peer.checksumU32(), server.checksumU32());

  // Corrupted delta byte must fail checksum verification
  const tampered = new Uint8Array(delta);
  tampered[tampered.length - 1] ^= 0xff;
  const tamperedPeer = beforeServer.clone();
  const bad = applyDeltaSnapshot(tamperedPeer, tampered);
  assert.equal(bad.checksumMatched, false);
});

test('Phase B4: Live two-client + authoritative TCP loopback server syncs delta snapshots deterministically', async () => {
  const serverWorld = new LockstepWorld(777);
  serverWorld.spawnIdempotent({ id: 1, xMm: 0, zMm: 0, hp: 100, flags: 0 });
  serverWorld.spawnIdempotent({ id: 2, xMm: 1000, zMm: 0, hp: 100, flags: 0 });

  const peer1 = serverWorld.clone();
  const peer2 = serverWorld.clone();
  const before = serverWorld.clone();
  serverWorld.stepTick([
    { tick: 1, playerId: 1, moveXQ: 400, moveZQ: 0, actionBits: 1 },
    { tick: 1, playerId: 2, moveXQ: -200, moveZQ: 300, actionBits: 2 },
  ]);
  const deltaPacket = encodeDeltaSnapshot(before, serverWorld);

  const server = net.createServer((socket) => {
    socket.end(Buffer.from(deltaPacket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;

  const fetchSnapshot = () =>
    new Promise<Uint8Array>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const sock = net.createConnection({ host: '127.0.0.1', port: address.port });
      sock.on('data', (c) => chunks.push(c));
      sock.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
      sock.on('error', reject);
    });

  try {
    const [b1, b2] = await Promise.all([fetchSnapshot(), fetchSnapshot()]);
    assert.equal(applyDeltaSnapshot(peer1, b1).checksumMatched, true);
    assert.equal(applyDeltaSnapshot(peer2, b2).checksumMatched, true);
    assert.equal(peer1.checksumU32(), serverWorld.checksumU32());
    assert.equal(peer2.checksumU32(), serverWorld.checksumU32());
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
