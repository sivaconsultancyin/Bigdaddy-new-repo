import React, { useEffect, useState } from 'react';
import { ApiClient } from '../../api/client';
import { CricketVirtualTokenBetting } from './CricketVirtualTokenBetting';
import { useVisiblePolling } from '../../hooks/useVisiblePolling';

type InningsScore = { innings_number:number; batting_team:string; bowling_team?:string|null; runs:number; wickets:number; overs?:string|number|null; legal_balls?:number|null; target?:number|null; completed?:boolean };
type Match = {
  id:string; tournament:string; format:string; teamA:string; teamB:string; venue?:string;
  matchDate?:string; startTime?:string; oversLimit:number; teamAPlayers?:string[]; teamBPlayers?:string[];
  teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  status:string; runs:number|null; wickets:number|null; legalBalls:number|null; currentInnings:number|null; result?:string|null;
  battingTeam?:string|null; bowlingTeam?:string|null; target?:number|null; inningsScores?:InningsScore[]; updatedAt?:string;
};

// Only Admin-selected matches are player-visible. Match status and innings history
// are read from Supabase; WebSocket messages are transient score updates only.
export const CricketLiveScores:React.FC = () => {
  const [matches,setMatches] = useState<Match[]>([]);
  const loadMatches = async () => {
    try {
      const data = await ApiClient.getCricketMatches();
      setMatches(data.matches || []);
    } catch {
      // Preserve the last successful Admin-created match snapshot.
    }
  };
  useEffect(() => { void loadMatches(); }, []);
  // Refresh the DB-backed match list so newly selected/live matches appear without relogin.
  useVisiblePolling(loadMatches, 5000, true);
  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let disposed = false;
    let retryDelay = 1000;
    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(ApiClient.getWebSocketUrl());
      socket.onopen = () => {
        retryDelay = 1000;
        socket?.send(JSON.stringify({ type: 'subscribe', game: 'cricket' }));
      };
      socket.onmessage = (event) => {
        let message: any;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message?.type !== 'cricket:live_scores' || !Array.isArray(message.scores)) return;
        const byMatchId = new Map<string, any>(message.scores.map((score: any) => [String(score.matchId), score]));
        setMatches(current => current.map(match => {
          const score = byMatchId.get(match.id);
          if (!score || !match.id.startsWith('feed-blacff07-')) return match;
          return {
            ...match,
            status: score.status === 'LIVE' ? 'LIVE' : score.status === 'COMPLETED' ? 'COMPLETED' : score.status === 'CANCELLED' ? 'ABANDONED' : match.status,
            runs: Number.isInteger(score.runs) ? score.runs : match.runs,
            wickets: Number.isInteger(score.wickets) ? score.wickets : match.wickets,
            legalBalls: Number.isInteger(score.legalBalls) ? score.legalBalls : match.legalBalls,
            currentInnings: Number.isInteger(score.currentInnings) ? score.currentInnings : match.currentInnings,
            battingTeam: score.battingTeam || match.battingTeam,
            bowlingTeam: score.bowlingTeam || match.bowlingTeam,
            target: score.target ?? match.target,
            inningsScores: Array.isArray(score.inningsScores) ? score.inningsScores : match.inningsScores,
            updatedAt: score.updatedAt || new Date().toISOString(),
          };
        }));
      };
      socket.onclose = () => {
        if (disposed) return;
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 15000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      disposed = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);
  return <CricketVirtualTokenBetting matches={matches}/>;
};
