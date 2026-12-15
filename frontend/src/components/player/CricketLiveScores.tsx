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
  const [loading,setLoading] = useState(true);
  const [fixtures,setFixtures] = useState<any[]>([]);
  const [fixtureCategory,setFixtureCategory] = useState('ALL');

  const load = async () => {
    try {
      const data = await ApiClient.getCricketMatches();
      setMatches(data.matches||[]);
    } catch {
      // Keep the last successful snapshot visible during a temporary network failure.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void ApiClient.getCricketFixtures('2027-01')
      .then((schedule) => setFixtures(schedule.fixtures||[]))
      .catch(() => undefined);
  }, []);

  useEffect(() => { void load(); }, []);
  useVisiblePolling(load, 15000);

  const filteredFixtures=fixtures.filter(f=>fixtureCategory==='ALL'||f.category===fixtureCategory);
  const dateLabel=(value:string)=>value?new Date(value+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short'}):'';
  const timeLabel=(f:any)=>f.startTime?String(f.startTime).slice(0,5)+' '+(f.timeZone==='Asia/Kolkata'?'IST':f.timeZone==='Africa/Johannesburg'?'SAST':f.timeZone):'Time TBC';

  return <>
    <CricketVirtualTokenBetting matches={matches}/>
    <section className="border-y border-zinc-300 bg-white py-3 text-zinc-950">
      <div className="mb-2 flex items-center justify-between px-2">
        <h3 className="text-sm font-black text-amber-700">January 2027 · Global Fixtures</h3>
        <span className="text-[10px] text-zinc-500">{fixtures.length} matches</span>
      </div>
      <div className="mb-3 flex flex-wrap gap-1 px-2">
        {[
          ['ALL','All'],['INTERNATIONAL','International'],['WOMENS','Women'],['DOMESTIC','Domestic'],['LEAGUE','Leagues']
        ].map(([value,label])=><button key={value} type="button" onClick={()=>setFixtureCategory(value)}
          className={`rounded-lg border px-2 py-1 text-[10px] ${fixtureCategory===value?'border-amber-500 bg-amber-50 text-amber-800':'border-zinc-300 text-zinc-600'}`}>{label}</button>)}
      </div>
      <div className="max-h-[420px] space-y-2 overflow-y-auto px-2">
        {filteredFixtures.map((f:any)=><div key={f.id} className="border-b border-zinc-200 bg-white px-2 py-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
            <span>{dateLabel(f.matchDate)}{f.endDate&&f.endDate!==f.matchDate?' – '+dateLabel(f.endDate):''} · {f.format}</span>
            <span>{timeLabel(f)}</span>
          </div>
          <div className="mt-1 text-sm font-bold text-zinc-950">{f.teamA} <span className="text-zinc-500">vs</span> {f.teamB}</div>
          <div className="mt-1 text-[11px] text-zinc-600">{f.tournament} · {f.venue}</div>
          <div className="mt-1 text-[10px] text-zinc-500">Source: {f.sourceName}</div>
        </div>)}
        {filteredFixtures.length===0&&<p className="py-3 text-center text-xs text-zinc-500">No fixtures in this category.</p>}
      </div>
    </section>
  </>;
};
