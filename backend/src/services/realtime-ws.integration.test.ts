import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { attachRealtimeWebSocketServer } from './realtime-ws.service';

const ALLOWED_ORIGIN = 'https://app.example.com';
const STEP_TIMEOUT_MS = 5_000;

async function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = STEP_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms: ${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function stage(label: string): void {
  console.log(`[ws-integration] ${label}`);
}

async function startHub() {
  const server = http.createServer();
  const hub = attachRealtimeWebSocketServer(
    server,
    (origin) => origin === ALLOWED_ORIGIN,
  );
  stage('starting ephemeral HTTP server');
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    }),
    'HTTP server listen',
  );
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    server,
    hub,
    url: `ws://127.0.0.1:${address.port}/ws`,
    async close() {
      stage('closing WebSocket hub and HTTP server');
      hub.close();
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        }),
        'HTTP server close callback',
      );
      stage('HTTP server close completed');
    },
  };
}

function nextMessage(socket: WebSocket, label: string): Promise<Record<string, unknown>> {
  const message = new Promise<Record<string, unknown>>((resolve, reject) => {
    const cleanup = () => {
      socket.off('message', onMessage);
      socket.off('error', onError);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onMessage = (raw: WebSocket.RawData) => {
      cleanup();
      try {
        resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    };
    socket.once('error', onError);
    socket.once('message', onMessage);
  });
  return withTimeout(message, label);
}

async function connect(url: string, origin?: string): Promise<WebSocket> {
  const socket = new WebSocket(url, origin ? { origin } : undefined);
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    }),
    'WebSocket open handshake',
  );
  return socket;
}

test('real /ws connection receives redacted snapshots for all five games and supports sync/ping', async () => {
  const fixture = await startHub();
  let socket: WebSocket | undefined;
  try {
    stage('test 1: connecting allowed-origin client');
    socket = await connect(fixture.url, ALLOWED_ORIGIN);
    stage('test 1: waiting for initial sync:init');
    const initial = await nextMessage(socket, 'initial sync:init message');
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

    stage('test 1: sending ping');
    socket.send('ping');
    const pong = await nextMessage(socket, 'ping/pong response');
    assert.equal(pong.type, 'pong');
    assert.equal(typeof pong.serverTime, 'number');

    stage('test 1: sending explicit sync');
    socket.send('sync');
    const synced = await nextMessage(socket, 'explicit sync response');
    assert.equal(synced.type, 'sync:init');
    assert.equal(typeof synced.serverTime, 'number');
    stage('test 1: assertions completed');
  } finally {
    stage('test 1: terminating client and closing fixture');
    socket?.terminate();
    await fixture.close();
  }
});

test('real /ws handshake rejects an unapproved browser Origin', async () => {
  const fixture = await startHub();
  let socket: WebSocket | undefined;
  try {
    stage('test 2: attempting disallowed-origin handshake');
    socket = new WebSocket(fixture.url, { origin: 'https://attacker.example' });
    const outcome = await withTimeout(
      new Promise<'rejected' | 'opened'>((resolve) => {
        socket!.once('open', () => resolve('opened'));
        socket!.once('unexpected-response', () => resolve('rejected'));
        socket!.once('error', () => resolve('rejected'));
      }),
      'disallowed-origin rejection',
    );
    assert.equal(outcome, 'rejected');
    stage('test 2: rejection assertion completed');
  } finally {
    socket?.terminate();
    await fixture.close();
  }
});

test('real /ws handshake continues to allow native clients without an Origin header', async () => {
  const fixture = await startHub();
  let socket: WebSocket | undefined;
  try {
    stage('test 3: connecting native client without Origin');
    socket = await connect(fixture.url);
    const initial = await nextMessage(socket, 'native client initial sync:init');
    assert.equal(initial.type, 'sync:init');
    stage('test 3: assertions completed');
  } finally {
    socket?.terminate();
    await fixture.close();
  }
});
