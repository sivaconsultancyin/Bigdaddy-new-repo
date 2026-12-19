import React, { useEffect, useState } from 'react';
import { useVisiblePolling } from '../../hooks/useVisiblePolling';
import { ApiClient } from '../../api/client';
import { CricketVirtualTokenBetting } from './CricketVirtualTokenBetting';

type Match = {
  id:string; tournament:string; format:string; teamA:string; teamB:string; venue?:string; matchDate?:string; startTime?:string; oversLimit:number; teamAPlayers?:string[]; teamBPlayers?:string[]; teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  status:string; runs:number; wickets:number; legalBalls:number;
  currentInnings:number; result?:string|null;
};
type ProviderLiveScore = {
  id:string; tournament?:string; format?:string; teamA:string; teamB:string; status:string;
  scoreText?:string; overs?:string|null; runRate?:number|null; target?:number|null;
  battingTeam?:string|null; scorecardAvailable:boolean; scorecardMessage?:string|null; updatedAt:string;
};

const ProviderLiveScoreCards:React.FC=()=>{
  const [scores,setScores]=useState<ProviderLiveScore[]>([]);
  const load=async()=>{
    try{const result=await ApiClient.getCricketProviderLiveScores();setScores(result.matches||[]);}
    catch{/* Keep last known provider score during temporary API failure. */}
  };
  useEffect(()=>{void load();},[]);
  useVisiblePolling(load,15000);
  if(!scores.length)return null;
  return <section className="space-y-2 px-3 pt-2" aria-label="External cricket live scores">
    <div className="flex items-center justify-between">
      <h2 className="text-xs font-black uppercase tracking-wide text-zinc-300">Live Scores</h2>
      <span className="text-[10px] text-zinc-500">External score feed · read only</span>
    </div>
    <div className="space-y-2">
      {scores.map(match=><article key={match.id} className="rounded-lg border border-emerald-500/25 bg-zinc-900 px-3 py-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[10px] text-zinc-400">{match.tournament||match.format||'Cricket'}</span>
          <span className={"inline-flex shrink-0 items-center gap-1 text-[10px] font-bold "+(match.status==='LIVE'?'text-emerald-400':'text-zinc-400')}><i className={"h-1.5 w-1.5 rounded-full "+(match.status==='LIVE'?'bg-emerald-400':'bg-zinc-500')}/>{match.status}</span>
        </div>
        <div className="grid grid-cols-[1fr_auto] items-center gap-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-bold text-white">{match.teamA}</p>
            <p className="truncate text-xs font-bold text-white">{match.teamB}</p>
          </div>
          <div className="text-right">
            {match.scoreText?<p className="font-mono text-sm font-black tabular-nums text-amber-300">{match.scoreText}</p>
              :<p className="text-xs font-semibold text-zinc-400">Score not available</p>}
            {match.overs&&<p className="text-[10px] text-zinc-400">Overs {match.overs}{match.runRate!==null&&match.runRate!==undefined?' · RR '+Number(match.runRate).toFixed(2):''}</p>}
            {match.target&&<p className="text-[10px] text-zinc-400">Target {match.target}</p>}
          </div>
        </div>
        {match.battingTeam&&<p className="mt-1 text-[10px] text-zinc-400">Batting: {match.battingTeam}</p>}
        {!match.scorecardAvailable&&match.scorecardMessage&&<p className="mt-1 text-[10px] text-zinc-500">{match.scorecardMessage}</p>}
        <p className="mt-1 text-right text-[9px] text-zinc-600">Source match ID: {match.id} · read-only feed</p>
      </article>)}
    </div>
  </section>;
};

type Fixture = {
  id:string; tournament:string; format:string; teamA:string; teamB:string;
  matchDate:string; startTime?:string|null; venue?:string|null; status:string;
};

const monthKey = (date:Date) => date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0');
const nextMonthKey = (offset:number) => {
  const date=new Date(); date.setDate(1); date.setMonth(date.getMonth()+offset); return monthKey(date);
};
const localDateKey = () => {
  const now=new Date();
  return now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
};

const UpcomingFixtureCards:React.FC=()=>{
  const [fixtures,setFixtures]=useState<Fixture[]>([]);
  const load=async()=>{
    try{
      const months=[nextMonthKey(0),nextMonthKey(1),nextMonthKey(2)];
      const results=await Promise.all(months.map(month=>ApiClient.getCricketFixtures(month)));
      const unique=new Map<string,Fixture>();
      for(const result of results) for(const fixture of result.fixtures||[]){
        if(!fixture?.id||!fixture.teamA||!fixture.teamB||!fixture.matchDate)continue;
        if(String(fixture.format||'').toUpperCase()==='TEST')continue;
        if(fixture.matchDate<localDateKey())continue;
        if(!['SCHEDULED','UPCOMING','LIVE'].includes(String(fixture.status||'').toUpperCase()))continue;
        unique.set(fixture.id,fixture);
      }
      setFixtures([...unique.values()].sort((a,b)=>(a.matchDate+(a.startTime||'')).localeCompare(b.matchDate+(b.startTime||''))));
    }catch{/* Keep the last successful fixture list visible during temporary API failures. */}
  };
  useEffect(()=>{void load();},[]);
  useVisiblePolling(load,60000);
  if(!fixtures.length)return null;
  return <section className="space-y-2 px-3 pt-3" aria-label="Upcoming cricket fixtures">
    <div className="flex items-center justify-between">
      <h2 className="text-xs font-black uppercase tracking-wide text-zinc-300">Upcoming Matches</h2>
      <span className="text-[10px] text-zinc-500">{fixtures.length} scheduled</span>
    </div>
    <div className="space-y-1.5">
      {fixtures.map(fixture=><article key={fixture.id} className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[10px] text-zinc-400">{fixture.tournament||fixture.format}</span>
          <span className="shrink-0 text-[10px] font-bold text-amber-300">UPCOMING</span>
        </div>
        <div className="text-xs font-bold text-white">{fixture.teamA} <span className="px-1 text-zinc-500">vs</span> {fixture.teamB}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10px] text-zinc-400">
          <span>{fixture.matchDate}</span><span>{fixture.startTime?fixture.startTime.slice(0,5)+' IST':'Time TBC'}</span>
          <span>{fixture.format}</span>
        </div>
        {fixture.venue&&<p className="mt-0.5 truncate text-[10px] text-zinc-500">{fixture.venue}</p>}
      </article>)}
    </div>
  </section>;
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
  return <><ProviderLiveScoreCards/><UpcomingFixtureCards/><CricketVirtualTokenBetting matches={matches}/></>;
};
