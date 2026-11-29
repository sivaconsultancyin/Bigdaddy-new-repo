import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { attachRealtimeWebSocketServer } from './realtime-ws.service';

const ALLOWED_ORIGIN = 'https://app.example.com';

async function startHub() {
  const server = http.createServer();
  const hub = attachRealtimeWebSocketServer(
    server,
    (origin) => origin === ALLOWED_ORIGIN,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    server,
    hub,
    url: `ws://127.0.0.1:${address.port}/ws`,
    async close() {
      await new Promise<void>((resolve) => {
        hub.close();
        server.close(() => resolve());
      });
    },
  };
}

function nextMessage(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      socket.off('message', onMessage);
      reject(error);
    };
    const onMessage = (raw: WebSocket.RawData) => {
      socket.off('error', onError);
      resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
    };
    socket.once('error', onError);
    socket.once('message', onMessage);
  });
}

async function connect(url: string, origin?: string): Promise<WebSocket> {
  const socket = new WebSocket(url, origin ? { origin } : undefined);
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return socket;
}

test('real /ws connection receives redacted snapshots for all five games and supports sync/ping', async () => {
  const fixture = await startHub();
  let socket: WebSocket | undefined;
  try {
    socket = await connect(fixture.url, ALLOWED_ORIGIN);
    const initial = await nextMessage(socket);
    assert.equal(initial.type, 'sync:init');

    const snapshot = initial as any;
    for (const game of ['aviator', 'roulette', 'dice', 'dragonTiger', 'andarBahar']) {
      assert.ok(snapshot[game], `missing ${game} snapshot`);
      assert.ok(Array.isArray(snapshot[game].bets ?? snapshot[game].allBets));
    }

    const serialized = JSON.stringify(initial);
    for (const privateField of ['userId', 'idempotencyKey', 'passwordHash', 'serviceRoleKey']) {
      assert.equal(serialized.includes(`"${privateField}"`), false, `snapshot leaked ${privateField}`);
    }

    socket.send('ping');
    const pong = await nextMessage(socket);
    assert.equal(pong.type, 'pong');
    assert.equal(typeof pong.serverTime, 'number');

    socket.send('sync');
    const synced = await nextMessage(socket);
    assert.equal(synced.type, 'sync:init');
    assert.equal(typeof synced.serverTime, 'number');
  } finally {
    socket?.terminate();
    await fixture.close();
  }
});

test('real /ws handshake rejects an unapproved browser Origin', async () => {
  const fixture = await startHub();
  try {
    const socket = new WebSocket(fixture.url, { origin: 'https://attacker.example' });
    const outcome = await new Promise<'rejected' | 'opened'>((resolve) => {
      socket.once('open', () => resolve('opened'));
      socket.once('unexpected-response', () => resolve('rejected'));
      socket.once('error', () => resolve('rejected'));
    });
    assert.equal(outcome, 'rejected');
    socket.terminate();
  } finally {
    await fixture.close();
  }
});

test('real /ws handshake continues to allow native clients without an Origin header', async () => {
  const fixture = await startHub();
  let socket: WebSocket | undefined;
  try {
    socket = await connect(fixture.url);
    const initial = await nextMessage(socket);
    assert.equal(initial.type, 'sync:init');
  } finally {
    socket?.terminate();
    await fixture.close();
  }
});
