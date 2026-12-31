import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { aviatorEngine } from '../games/aviator';
import { rouletteEngine } from '../games/roulette';
import { diceEngine } from '../games/dice';
import { dragonTigerEngine } from '../games/dragon-tiger';
import { andarBaharEngine } from '../games/andar-bahar';
import { isPublicWebSocketOriginAllowed, toPublicBets } from './public-bet.dto';
import { getCricketLiveScoreSnapshot, setCricketLiveScoreSnapshot } from '../cricket/cricket-live-score-cache';
import { getCricketFixtures } from '../sports/sports-push-cache';
import { backendWalletService } from './wallet.service';
import { temporarySupportChat, SupportChatUser, SupportChatThread } from './support-chat.service';

let activeRealtimeWss: WebSocketServer | null = null;

/** Cache the latest provider snapshot and broadcast changed score updates. */
export function broadcastCricketLiveScores(rows: Array<Record<string, any>>): number {
  const wss = activeRealtimeWss;
  const scores = rows.map(row => ({
    matchId: String(row.external_match_id),
    status: String(row.status || 'UNKNOWN').toUpperCase(),
    runs: Number.isInteger(row.runs) ? row.runs : null,
    wickets: Number.isInteger(row.wickets) ? row.wickets : null,
    overs: row.overs == null ? null : String(row.overs),
    legalBalls: Number.isInteger(row.legal_balls) ? row.legal_balls : null,
    runRate: Number.isFinite(Number(row.run_rate)) ? Number(row.run_rate) : null,
    target: Number.isInteger(row.target) ? row.target : null,
    currentInnings: Number.isInteger(row.current_innings) ? row.current_innings : null,
    inningsScores: Array.isArray(row.innings_scores) ? row.innings_scores : [],
    scoreText: String(row.score_text || 'Score not available'),
    battingTeam: row.batting_team || null,
    bowlingTeam: row.bowling_team || null,
    scorecardAvailable: row.scorecard_available === true,
    scorecardMessage: row.scorecard_message || null,
    matchFormat: row.raw_payload?.predictions?.match_format || row.format || null,
    winProbability: row.raw_payload?.predictions?.win_probability || null,
    ballByBall: Array.isArray(row.raw_payload?.predictions?.ball_by_ball) ? row.raw_payload.predictions.ball_by_ball : [],
    probabilityTimeline: Array.isArray(row.raw_payload?.predictions?.probability_timeline) ? row.raw_payload.predictions.probability_timeline : [],
    updatedAt: row.last_synced_at || row.updated_at || new Date().toISOString(),
  }));
  void setCricketLiveScoreSnapshot(scores);
  if (!wss || wss.clients.size === 0) return 0;
  const message = JSON.stringify({ type: 'cricket:live_scores', scores, serverTime: Date.now() });
  let delivered = 0;
  for (const client of wss.clients) {
    const subscribed = (client as AliveWebSocket & { subscribedGame?: string }).subscribedGame;
    if (subscribed === 'cricket' && client.readyState === WebSocket.OPEN) {
      client.send(message);
      delivered += 1;
    }
  }
  return delivered;
}

/** Broadcast transient Cricket fixture catalog updates to subscribed clients. */
export function broadcastCricketFixtures(rows: Array<Record<string, any>>): number {
  const wss = activeRealtimeWss;
  if (!wss || wss.clients.size === 0) return 0;
  const matches = rows.map((row) => ({
    id: String(row.id),
    fixtureKey: row.fixture_key,
    tournament: row.tournament,
    format: row.format,
    matchCategory: row.category || 'INTERNATIONAL',
    teamA: row.team_a,
    teamB: row.team_b,
    venue: row.venue,
    matchDate: row.match_date,
    startTime: row.start_time,
    oversLimit: row.overs_limit ?? null,
    status: String(row.status || 'SCHEDULED').toUpperCase(),
  }));
  const message = JSON.stringify({ type: 'cricket:matches', matches, serverTime: Date.now() });
  let delivered = 0;
  for (const client of wss.clients) {
    const socket = client as AliveWebSocket & { subscribedGame?: string };
    if (socket.subscribedGame === 'cricket' && socket.readyState === WebSocket.OPEN) {
      socket.send(message);
      delivered += 1;
    }
  }
  return delivered;
}

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
  subscribedMarketId?: string;
  supportUser?: SupportChatUser;
}

/** Broadcast sequenced exchange events to clients subscribed to this market. */
export function broadcastExchangeEvent(marketId: string, payload: Record<string, unknown>): number {
  const wss = activeRealtimeWss;
  if (!wss || wss.clients.size === 0 || !marketId) return 0;
  const message = JSON.stringify({ ...payload, marketId });
  let delivered = 0;
  for (const client of wss.clients) {
    const socket = client as AliveWebSocket;
    if (socket.subscribedMarketId === marketId && socket.readyState === WebSocket.OPEN) {
      socket.send(message);
      delivered += 1;
    }
  }
  return delivered;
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

  activeRealtimeWss = wss;
  type RealtimeGame = 'aviator' | 'roulette' | 'dice' | 'dragon_tiger' | 'andar_bahar';
  const buildInitSnapshot = (game: RealtimeGame) => {
    const snapshot: Record<string, unknown> = { type: 'sync:init', game, serverTime: Date.now() };

    if (game === 'aviator') snapshot.aviator = { round: aviatorEngine.getPublicRoundState(), bets: toPublicBets(aviatorEngine.getCurrentRoundBets()).slice(-50), history: aviatorEngine.getHistory().slice(0, 20) };
    if (game === 'roulette') snapshot.roulette = { round: rouletteEngine.getPublicRoundState(), allBets: toPublicBets(rouletteEngine.getCurrentRoundBets()).slice(-50), history: rouletteEngine.getHistory().slice(0, 20) };
    if (game === 'dice') snapshot.dice = { round: diceEngine.getPublicRoundState(), allBets: toPublicBets(diceEngine.getCurrentRoundBets()).slice(-50), history: diceEngine.getHistory().slice(0, 20), serverSeedHash: diceEngine.getServerSeedHash() };
    if (game === 'dragon_tiger') snapshot.dragonTiger = { round: dragonTigerEngine.getPublicRoundState(), allBets: toPublicBets(dragonTigerEngine.getCurrentRoundBets()).slice(-50), history: dragonTigerEngine.getHistory().slice(0, 20) };
    if (game === 'andar_bahar') snapshot.andarBahar = { round: andarBaharEngine.getPublicRoundState(), allBets: toPublicBets(andarBaharEngine.getCurrentRoundBets()).slice(-50), history: andarBaharEngine.getHistory().slice(0, 20) };
    return snapshot;
  };

  const sendSupport = (userId: string, payload: Record<string, unknown>) => {
    const message = JSON.stringify(payload);
    for (const client of wss.clients) {
      const socket = client as AliveWebSocket;
      if (socket.supportUser?.id === userId && socket.readyState === WebSocket.OPEN) socket.send(message);
    }
  };
  const publishSupportThread = (thread: SupportChatThread) => {
    sendSupport(thread.playerId, { type: 'support:thread', thread });
    sendSupport(thread.adminId, { type: 'support:thread', thread });
  };

  let lastAviatorTickBroadcastAt = 0;

  const broadcast = (game: RealtimeGame, payload: Record<string, unknown>) => {
    if (wss.clients.size === 0) return;
    const message = JSON.stringify(payload);
    for (const client of wss.clients) {
      const subscribed = (client as AliveWebSocket & { subscribedGame?: RealtimeGame }).subscribedGame;
      if (subscribed === game && client.readyState === WebSocket.OPEN) client.send(message);
    }
  };

  wss.on('connection', (ws: AliveWebSocket) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', async (raw) => {
      const text = String(raw || '').trim();
      if (text === 'ping' || text === '{"type":"ping"}') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', serverTime: Date.now() }));
        }
        return;
      }
      try {
        const message = JSON.parse(text);
        if (message?.type === 'support:auth' && typeof message.token === 'string' && message.token.length <= 8192) {
          const verified = await backendWalletService.verifySessionToken(message.token);
          if (!verified || ![ 'PLAYER', 'ADMIN' ].includes(verified.role)) {
            ws.close(1008, 'Support chat authentication failed');
            return;
          }
          ws.supportUser = verified;
          ws.send(JSON.stringify({ type: 'support:authenticated', role: verified.role }));
          const threads = temporarySupportChat.listFor(verified);
          ws.send(JSON.stringify({ type: 'support:snapshot', threads }));
        } else if (message?.type === 'support:send' && ws.supportUser?.role === 'PLAYER') {
          const thread = temporarySupportChat.sendFromPlayer(ws.supportUser, message.text);
          publishSupportThread(thread);
        } else if (message?.type === 'support:reply' && ws.supportUser?.role === 'ADMIN' && typeof message.threadId === 'string') {
          const thread = temporarySupportChat.replyFromAdmin(ws.supportUser, message.threadId, message.text);
          publishSupportThread(thread);
        } else if (message?.type === 'support:resolve' && ws.supportUser?.role === 'ADMIN' && typeof message.threadId === 'string') {
          temporarySupportChat.resolveFromAdmin(ws.supportUser, message.threadId);
          const payload = { type: 'support:resolved', threadId: message.threadId };
          for (const client of wss.clients) {
            const socket = client as AliveWebSocket;
            if (socket.readyState === WebSocket.OPEN && socket.supportUser &&
              (socket.supportUser.id === ws.supportUser.id || socket.supportUser.role === 'PLAYER')) {
              socket.send(JSON.stringify(payload));
            }
          }
        } else if (message?.type === 'exchange:subscribe' && typeof message.marketId === 'string' && message.marketId.length > 0 && message.marketId.length <= 200) {
          ws.subscribedMarketId = message.marketId;
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'exchange:subscribed', marketId: message.marketId, serverTime: Date.now() }));
        } else if (message?.type === 'exchange:unsubscribe') {
          ws.subscribedMarketId = undefined;
        } else if (message?.type === 'subscribe' && message.game === 'cricket') {
          (ws as AliveWebSocket & { subscribedGame?: string }).subscribedGame = 'cricket';
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'cricket:subscribed', serverTime: Date.now() }));
            const matches = getCricketFixtures().map((row) => ({
              id: String(row.id), fixtureKey: row.fixture_key, tournament: row.tournament,
              format: row.format, matchCategory: row.category || 'INTERNATIONAL',
              teamA: row.team_a, teamB: row.team_b, venue: row.venue,
              matchDate: row.match_date, startTime: row.start_time,
              oversLimit: row.overs_limit ?? null, status: String(row.status || 'SCHEDULED').toUpperCase(),
            }));
            if (matches.length) ws.send(JSON.stringify({ type: 'cricket:matches', matches, serverTime: Date.now(), snapshot: true }));
          }
          void getCricketLiveScoreSnapshot().then((scores) => {
            if (scores.length && ws.readyState === WebSocket.OPEN && (ws as AliveWebSocket & { subscribedGame?: string }).subscribedGame === 'cricket') {
              ws.send(JSON.stringify({ type: 'cricket:live_scores', scores, serverTime: Date.now(), snapshot: true }));
            }
          });
        } else if (message?.type === 'subscribe' && ['aviator', 'roulette', 'dice', 'dragon_tiger', 'andar_bahar'].includes(message.game)) {
          const game = message.game as RealtimeGame;
          (ws as AliveWebSocket & { subscribedGame?: RealtimeGame }).subscribedGame = game;
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(buildInitSnapshot(game)));
        } else if (message?.type === 'unsubscribe') {
          (ws as AliveWebSocket & { subscribedGame?: RealtimeGame }).subscribedGame = undefined;
        }
      } catch {
        // Ignore malformed client messages.
      }
    });

  });

  // Send full bet/history snapshots only when those collections change or a round completes.
  // Ordinary animation/state events carry only the compact round state.
  const isSnapshotEvent = (event: string) =>
    event.endsWith(':round_betting') || event.endsWith(':round_result') || event.endsWith(':bet_placed');

  const unsubscribers = [
    aviatorEngine.subscribe((event) => {
      const now = Date.now();
      const isRunningTick = event === 'aviator:round_state' && aviatorEngine.getPublicRoundState().status === 'RUNNING';
      // The client interpolates the multiplier locally; cap authoritative ticks at 4/sec.
      if (isRunningTick && now - lastAviatorTickBroadcastAt < 250) return;
      if (isRunningTick) lastAviatorTickBroadcastAt = now;
      const includeBets = !isRunningTick && (event !== 'aviator:round_state' || aviatorEngine.getPublicRoundState().status !== 'RUNNING');
      broadcast('aviator', {
        type: 'aviator:update',
        event,
        serverTime: now,
        round: aviatorEngine.getPublicRoundState(),
        ...(includeBets ? { bets: toPublicBets(aviatorEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(!isRunningTick && event === 'aviator:round_state' ? { history: aviatorEngine.getHistory().slice(0, 20) } : {}),
      });
    }),
    rouletteEngine.subscribe((event) => {
      const includeCollections = isSnapshotEvent(event);
      broadcast('roulette', {
        type: 'roulette:update', event, serverTime: Date.now(),
        round: rouletteEngine.getPublicRoundState(),
        ...(includeCollections ? { allBets: toPublicBets(rouletteEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(event.endsWith(':round_betting') || event.endsWith(':round_result') ? { history: rouletteEngine.getHistory().slice(0, 20) } : {}),
      });
    }),
    diceEngine.subscribe((event) => {
      const includeCollections = isSnapshotEvent(event);
      broadcast('dice', {
        type: 'dice:update', event, serverTime: Date.now(),
        round: diceEngine.getPublicRoundState(),
        ...(includeCollections ? { allBets: toPublicBets(diceEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(event.endsWith(':round_betting') || event.endsWith(':round_result') ? { history: diceEngine.getHistory().slice(0, 20) } : {}),
        ...(event.endsWith(':round_betting') ? { serverSeedHash: diceEngine.getServerSeedHash() } : {}),
      });
    }),
    dragonTigerEngine.subscribe((event) => {
      const includeCollections = isSnapshotEvent(event);
      broadcast('dragon_tiger', {
        type: 'dragon_tiger:update', event, serverTime: Date.now(),
        round: dragonTigerEngine.getPublicRoundState(),
        ...(includeCollections ? { allBets: toPublicBets(dragonTigerEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(event.endsWith(':round_betting') || event.endsWith(':round_result') ? { history: dragonTigerEngine.getHistory().slice(0, 20) } : {}),
      });
    }),
    andarBaharEngine.subscribe((event) => {
      const includeCollections = isSnapshotEvent(event);
      broadcast('andar_bahar', {
        type: 'andar_bahar:update', event, serverTime: Date.now(),
        round: andarBaharEngine.getPublicRoundState(),
        ...(includeCollections ? { allBets: toPublicBets(andarBaharEngine.getCurrentRoundBets()).slice(-50) } : {}),
        ...(event.endsWith(':round_betting') || event.endsWith(':round_result') ? { history: andarBaharEngine.getHistory().slice(0, 20) } : {}),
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
      if (activeRealtimeWss === wss) activeRealtimeWss = null;
      wss.close();
    },
  };
}
