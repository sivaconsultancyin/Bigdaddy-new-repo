import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { aviatorEngine } from '../games/aviator';
import { rouletteEngine } from '../games/roulette';
import { diceEngine } from '../games/dice';
import { dragonTigerEngine } from '../games/dragon-tiger';
import { andarBaharEngine } from '../games/andar-bahar';
import { isPublicWebSocketOriginAllowed, toPublicBets } from './public-bet.dto';

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

export function attachRealtimeWebSocketServer(
  server: http.Server,
  isOriginAllowed: (origin: string, hostHeader?: string) => boolean
) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    // Compress larger snapshots and event payloads before sending them over Render.
    perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 3 } },
    verifyClient: (info, done) => {
      const allowed = isPublicWebSocketOriginAllowed(
        info.origin,
        info.req.headers.host,
        isOriginAllowed,
      );
      if (!allowed) {
        return done(false, 403, 'Origin not allowed');
      }
      return done(true);
    },
  });

  const buildInitSnapshot = () => ({
    type: 'sync:init',
    serverTime: Date.now(),
    aviator: {
      round: aviatorEngine.getPublicRoundState(),
      bets: toPublicBets(aviatorEngine.getCurrentRoundBets()).slice(-50),
      history: aviatorEngine.getHistory().slice(0, 20),
    },
    roulette: {
      round: rouletteEngine.getPublicRoundState(),
      allBets: toPublicBets(rouletteEngine.getCurrentRoundBets()).slice(-50),
      history: rouletteEngine.getHistory().slice(0, 20),
    },
    dice: {
      round: diceEngine.getPublicRoundState(),
      allBets: toPublicBets(diceEngine.getCurrentRoundBets()).slice(-50),
      history: diceEngine.getHistory().slice(0, 20),
      serverSeedHash: diceEngine.getServerSeedHash(),
    },
    dragonTiger: {
      round: dragonTigerEngine.getPublicRoundState(),
      allBets: toPublicBets(dragonTigerEngine.getCurrentRoundBets()).slice(-50),
      history: dragonTigerEngine.getHistory().slice(0, 20),
    },
    andarBahar: {
      round: andarBaharEngine.getPublicRoundState(),
      allBets: toPublicBets(andarBaharEngine.getCurrentRoundBets()).slice(-50),
      history: andarBaharEngine.getHistory().slice(0, 20),
    },
  });

  let lastAviatorTickBroadcastAt = 0;

  const broadcast = (payload: Record<string, unknown>) => {
    if (wss.clients.size === 0) return;
    const message = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  };

  wss.on('connection', (ws: AliveWebSocket) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (raw) => {
      const text = String(raw || '').trim();
      if (text === 'ping' || text === '{"type":"ping"}') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', serverTime: Date.now() }));
        }
        return;
      }
      if (text === 'sync' || text === '{"type":"sync"}') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(buildInitSnapshot()));
        }
      }
    });

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(buildInitSnapshot()));
    }
  });

  // Subscribe to all 5 continuous multiplayer engines so every connected player receives identical round transitions simultaneously
  const unsubscribers = [
    aviatorEngine.subscribe((event) => {
      const now = Date.now();
      const isRunningTick = event === 'aviator:round_state' && aviatorEngine.getPublicRoundState().status === 'RUNNING';
      // 4 updates/second are sufficient; the client interpolates the multiplier locally.
      if (isRunningTick && now - lastAviatorTickBroadcastAt < 250) return;
      if (isRunningTick) lastAviatorTickBroadcastAt = now;
      const includeHistory = !isRunningTick;
      broadcast({
        type: 'aviator:update',
        event,
        serverTime: now,
        round: aviatorEngine.getPublicRoundState(),
        ...(!isRunningTick ? { bets: toPublicBets(aviatorEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(includeHistory ? { history: aviatorEngine.getHistory().slice(0, 20) } : {}),
      });
    }),
    rouletteEngine.subscribe((event) => {
      broadcast({
        type: 'roulette:update',
        event,
        serverTime: Date.now(),
        round: rouletteEngine.getPublicRoundState(),
        allBets: toPublicBets(rouletteEngine.getCurrentRoundBets()).slice(-50),
        history: rouletteEngine.getHistory().slice(0, 20),
      });
    }),
    diceEngine.subscribe((event) => {
      broadcast({
        type: 'dice:update',
        event,
        serverTime: Date.now(),
        round: diceEngine.getPublicRoundState(),
        allBets: toPublicBets(diceEngine.getCurrentRoundBets()).slice(-50),
        history: diceEngine.getHistory().slice(0, 20),
        serverSeedHash: diceEngine.getServerSeedHash(),
      });
    }),
    dragonTigerEngine.subscribe((event) => {
      broadcast({
        type: 'dragon_tiger:update',
        event,
        serverTime: Date.now(),
        round: dragonTigerEngine.getPublicRoundState(),
        allBets: toPublicBets(dragonTigerEngine.getCurrentRoundBets()).slice(-50),
        history: dragonTigerEngine.getHistory().slice(0, 20),
      });
    }),
    andarBaharEngine.subscribe((event) => {
      broadcast({
        type: 'andar_bahar:update',
        event,
        serverTime: Date.now(),
        round: andarBaharEngine.getPublicRoundState(),
        allBets: toPublicBets(andarBaharEngine.getCurrentRoundBets()).slice(-50),
        history: andarBaharEngine.getHistory().slice(0, 20),
      });
    }),
  ];

  // Keep connections alive across Render / Kubernetes Ingress proxies
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const aliveClient = client as AliveWebSocket;
      if (aliveClient.isAlive === false) {
        aliveClient.terminate();
        continue;
      }
      aliveClient.isAlive = false;
      aliveClient.ping();
    }
  }, 25_000);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  return {
    getConnectedCount: () => wss.clients.size,
    close: () => {
      clearInterval(heartbeat);
      for (const unsub of unsubscribers) unsub();
      wss.close();
    },
  };
}
