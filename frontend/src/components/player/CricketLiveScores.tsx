import React, { useEffect, useState } from 'react';
import { useVisiblePolling } from '../../hooks/useVisiblePolling';
import { ApiClient } from '../../api/client';
import { CricketVirtualTokenBetting } from './CricketVirtualTokenBetting';

type Match = {
  id:string; tournament:string; format:string; teamA:string; teamB:string; venue?:string;
  matchDate?:string; startTime?:string; oversLimit:number; teamAPlayers?:string[]; teamBPlayers?:string[];
  teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  status:string; runs:number|null; wickets:number|null; legalBalls:number|null; currentInnings:number|null; result?:string|null;
  battingTeam?:string|null; bowlingTeam?:string|null; target?:number|null; updatedAt?:string;
};

// Match visibility remains Admin-controlled. Provider live scores are delivered by
// a separate backend-memory endpoint, not read from the database.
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
  const loadLiveScores = async () => {
    try {
      const data = await ApiClient.getCricketLiveScores();
      const byMatchId = new Map<string, any>((data.scores || []).map((score:any) => [String(score.matchId), score] as const));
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
          updatedAt: score.updatedAt || match.updatedAt,
        };
      }));
    } catch {
      // Keep the last successful live score snapshot during transient failures.
    }
  };
  useEffect(() => { void loadMatches(); void loadLiveScores(); }, []);
  useVisiblePolling(loadMatches, 10000);
  useVisiblePolling(loadLiveScores, 5000);
  return <CricketVirtualTokenBetting matches={matches}/>;
};
