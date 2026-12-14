import React, { useEffect, useState } from 'react';
import { ApiClient } from '../../api/client';
import { Radio, RefreshCw } from 'lucide-react';
import { CricketVirtualTokenBetting } from './CricketVirtualTokenBetting';

type Match = {
  id:string; tournament:string; format:string; teamA:string; teamB:string; venue?:string; matchDate?:string; startTime?:string; oversLimit:number; teamAPlayers?:string[]; teamBPlayers?:string[]; teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  status:string; runs:number; wickets:number; legalBalls:number;
  currentInnings:number; result?:string|null;
};
const overs = (balls:number) => `${Math.floor((balls||0)/6)}.${(balls||0)%6}`;

export const CricketLiveScores:React.FC = () => {
  const [matches,setMatches] = useState<Match[]>([]);
  const [loading,setLoading] = useState(true);
  const [selectedId,setSelectedId] = useState('');
  const [deliveries,setDeliveries] = useState<any[]>([]);
  const [fixtures,setFixtures] = useState<any[]>([]);
  const [fixtureCategory,setFixtureCategory] = useState('ALL');

  const load = async () => {
    try {
      const [data, schedule] = await Promise.all([ApiClient.getCricketMatches(), ApiClient.getCricketFixtures('2027-01')]);
      setMatches(data.matches||[]);
      setFixtures(schedule.fixtures||[]);
    } catch {
      // Keep the last successful snapshot visible during a temporary network failure.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(),7000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedId) { setDeliveries([]); return; }
    let active = true;
    const loadDetails = async () => {
      try {
        const data:any = await ApiClient.getCricketMatch(selectedId);
        if (active) setDeliveries(data.deliveries||[]);
      } catch {
        if (active) setDeliveries([]);
      }
    };
    void loadDetails();
    const timer = window.setInterval(() => void loadDetails(),7000);
    return () => { active=false; window.clearInterval(timer); };
  },[selectedId]);

  const batting = deliveries.reduce((acc:any,d:any) => {
    const key=d.batter||'Unknown';
    const row=acc[key]||(acc[key]={name:key,runs:0,balls:0,fours:0,sixes:0});
    row.runs+=Number(d.batter_runs||0);
    if(d.extra_type!=='WIDE') row.balls+=1;
    if(Number(d.batter_runs)===4) row.fours+=1;
    if(Number(d.batter_runs)===6) row.sixes+=1;
    return acc;
  },{});

  const bowling = deliveries.reduce((acc:any,d:any) => {
    const key=d.bowler||'Unknown';
    const row=acc[key]||(acc[key]={name:key,runs:0,balls:0,wickets:0});
    if(!['BYE','LEG_BYE','PENALTY'].includes(d.extra_type)) row.runs+=Number(d.total_runs||0);
    if(d.legal_ball) row.balls+=1;
    if(d.is_wicket&&!['RUN_OUT','RETIRED_HURT','OBSTRUCTING_THE_FIELD'].includes(d.wicket_type)) row.wickets+=1;
    return acc;
  },{});

  const overGroups = deliveries.reduce((groups:any[],d:any)=>{const key=`${d.innings||1}:${d.over_number}`;let group=groups.find(g=>g.key===key);if(!group){group={key,innings:d.innings||1,over:Number(d.over_number||0),balls:[]};groups.push(group);}group.balls.push(d);return groups;},[] as any[]);
  const visible=matches.filter(m=>['LIVE','INNINGS_BREAK','SCHEDULED','COMPLETED'].includes(m.status));
  const filteredFixtures=fixtures.filter(f=>fixtureCategory==='ALL'||f.category===fixtureCategory);
  const dateLabel=(value:string)=>value?new Date(value+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short'}):'';
  const timeLabel=(f:any)=>f.startTime?String(f.startTime).slice(0,5)+' '+(f.timeZone==='Asia/Kolkata'?'IST':f.timeZone==='Africa/Johannesburg'?'SAST':f.timeZone):'Time TBC';

  return <><CricketVirtualTokenBetting/><section className="rounded-2xl border border-emerald-500/25 bg-zinc-950 p-3.5 shadow-xl">
    <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
      <div className="flex items-center gap-2">
        <Radio className="h-4 w-4 text-emerald-400"/>
        <h2 className="text-sm font-black text-emerald-200">Cricket Live Scores</h2>
      </div>
      <button onClick={()=>void load()} className="rounded-lg border border-zinc-800 p-1.5 text-zinc-400">
        <RefreshCw className={`h-3.5 w-3.5 ${loading?'animate-spin':''}`}/>
      </button>
    </div>

    {visible.length===0 ? <p className="py-4 text-center text-xs text-zinc-500">No cricket matches available right now.</p> :
      <div className="space-y-2">
        {visible.map(m=><button type="button" key={m.id} onClick={()=>setSelectedId(selectedId===m.id?'':m.id)}
          className={`block w-full rounded-xl border bg-zinc-900/70 p-3 text-left ${selectedId===m.id?'border-amber-500/50':'border-zinc-800'}`}>
          <div className="flex items-center justify-between gap-2 text-[9px] text-zinc-500">
            <span>{m.tournament||'Cricket'} · {m.format} · {m.oversLimit} ov</span>
            <span className={m.status==='LIVE'?'text-emerald-300':'text-amber-300'}>{m.status==='LIVE'?'● LIVE':m.status}</span>
          </div>
          <div className="mt-2 text-xs font-bold text-zinc-100">{m.teamA} <span className="text-zinc-500">vs</span> {m.teamB}</div>
          <div className="mt-1 text-xl font-black text-amber-300">{m.runs}/{m.wickets} <span className="text-[10px] font-semibold text-zinc-400">({overs(m.legalBalls)} ov)</span></div>
          <div className="text-[9px] text-zinc-500">{m.matchDate} · {m.startTime} · {m.venue} · Innings {m.currentInnings}{m.result? ` · ${m.result}`:''} · Tap for scorecard</div>
        </button>)}
      </div>
    }

    <div className="mt-4 border-t border-zinc-800 pt-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-black text-amber-200">January 2027 · Global Fixtures</h3>
        <span className="text-[10px] text-zinc-500">{fixtures.length} matches</span>
      </div>
      <div className="mb-3 flex flex-wrap gap-1">
        {[
          ['ALL','All'],['INTERNATIONAL','International'],['WOMENS','Women'],['DOMESTIC','Domestic'],['LEAGUE','Leagues']
        ].map(([value,label])=><button key={value} type="button" onClick={()=>setFixtureCategory(value)}
          className={`rounded-lg border px-2 py-1 text-[10px] ${fixtureCategory===value?'border-amber-400 bg-amber-400/10 text-amber-200':'border-zinc-700 text-zinc-400'}`}>{label}</button>)}
      </div>
      <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
        {filteredFixtures.map((f:any)=><div key={f.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5">
          <div className="flex items-center justify-between gap-2 text-[9px] text-zinc-500">
            <span>{dateLabel(f.matchDate)}{f.endDate&&f.endDate!==f.matchDate?' – '+dateLabel(f.endDate):''} · {f.format}</span>
            <span>{timeLabel(f)}</span>
          </div>
          <div className="mt-1 text-xs font-bold text-zinc-100">{f.teamA} <span className="text-zinc-500">vs</span> {f.teamB}</div>
          <div className="mt-1 text-[9px] text-zinc-400">{f.tournament} · {f.venue}</div>
          <div className="mt-1 text-[9px] text-zinc-600">Source: {f.sourceName}</div>
        </div>)}
        {filteredFixtures.length===0&&<p className="py-3 text-center text-xs text-zinc-500">No fixtures in this category.</p>}
      </div>
    </div>

    {selectedId&&<div className="mt-3 space-y-3 border-t border-zinc-800 pt-3">
      <div>
        <h3 className="mb-2 text-xs font-black text-amber-200">Batting Scorecard</h3>
        {Object.values(batting).length===0?<p className="text-[10px] text-zinc-500">No ball data recorded yet.</p>:
          Object.values(batting).map((v:any)=><div key={v.name} className="flex justify-between border-b border-zinc-800/70 py-1 text-[10px] text-zinc-300">
            <span>{v.name} · {v.balls} balls · {v.fours}×4 · {v.sixes}×6</span><b className="text-amber-300">{v.runs}</b>
          </div>)}
      </div>
      <div>
        <h3 className="mb-2 text-xs font-black text-amber-200">Bowling Figures</h3>
        {Object.values(bowling).length===0?<p className="text-[10px] text-zinc-500">No bowling data recorded yet.</p>:
          Object.values(bowling).map((v:any)=><div key={v.name} className="flex justify-between border-b border-zinc-800/70 py-1 text-[10px] text-zinc-300">
            <span>{v.name} · {overs(v.balls)} ov · {v.runs} runs</span><b className="text-emerald-300">{v.wickets} wkts</b>
          </div>)}
      </div>
      <div>
        <h3 className="mb-2 text-xs font-black text-amber-200">Ball-by-Ball Commentary</h3>
        {overGroups.slice(-5).reverse().map((group:any)=><div key={group.key} className="mb-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-2"><div className="mb-2 text-[10px] font-black text-amber-200">Innings {group.innings} · Over {group.over+1}</div><div className="flex flex-wrap gap-1">{group.balls.map((d:any,index:number)=><span key={d.id} className={`min-w-7 rounded-md px-2 py-1 text-center text-[10px] font-black ${d.is_wicket?'bg-rose-500/20 text-rose-300':'bg-zinc-800 text-zinc-200'}`}>{d.is_wicket?'W':d.extra_type==='WIDE'?'Wd':d.extra_type==='NO_BALL'?'Nb':d.total_runs}</span>)}</div>{group.balls.map((d:any,index:number)=><div key={`detail-${d.id}`} className="flex justify-between border-b border-zinc-800/70 py-1 text-[10px] text-zinc-400"><span>{group.over+1}.{index+1} · {d.bowler} to {d.batter}{d.is_wicket?' · OUT':d.extra_type!=='NONE'?` · ${d.extra_type}`:''}</span><b className="text-zinc-200">{d.total_runs} run(s)</b></div>)}</div>)}
      </div>
    </div>}
  </section></>;
};
