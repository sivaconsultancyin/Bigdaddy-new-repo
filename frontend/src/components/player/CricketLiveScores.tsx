import React, { useEffect, useState } from 'react';
import { useVisiblePolling } from '../../hooks/useVisiblePolling';
import { ApiClient } from '../../api/client';
import { CricketVirtualTokenBetting } from './CricketVirtualTokenBetting';

type Match = {
  id:string; tournament:string; format:string; teamA:string; teamB:string; venue?:string; matchDate?:string; startTime?:string; oversLimit:number; teamAPlayers?:string[]; teamBPlayers?:string[]; teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  status:string; runs:number; wickets:number; legalBalls:number;
  currentInnings:number; result?:string|null;
};

export const CricketLiveScores:React.FC = () => {
  const [matches,setMatches] = useState<Match[]>([]);

  const load = async () => {
    try {
      const data = await ApiClient.getCricketMatches();
      setMatches(data.matches||[]);
    } catch {
      // Keep the last successful snapshot visible during a temporary network failure.
    }
  };

  useEffect(() => { void load(); }, []);
  useVisiblePolling(load, 15000);

  return <CricketVirtualTokenBetting matches={matches}/>;
};
