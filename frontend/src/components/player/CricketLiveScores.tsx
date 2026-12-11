import React, { useEffect, useState } from 'react';
import { ApiClient } from '../api/client';
import { Radio, RefreshCw } from 'lucide-react';

type Match={id:string;tournament:string;format:string;teamA:string;teamB:string;status:string;runs:number;wickets:number;legalBalls:number;currentInnings:number;result?:string|null;updatedAt:string};
const overs=(balls:number)=>`${Math.floor((balls||0)/6)}.${(balls||0)%6}`;
export const CricketLiveScores:React.FC=()=>{
  const [matches,setMatches]=useState<Match[]>([]);
  const [loading,setLoading]=useState(true);
  const load=async()=>{try{const data=await ApiClient.getCricketMatches();setMatches(data.matches||[]);}catch{}finally{setLoading(false);}};
  useEffect(()=>{void load();const timer=window.setInterval(()=>void load(),7000);return()=>window.clearInterval(timer);},[]);
  const visible=matches.filter(m=>['LIVE','INNINGS_BREAK','SCHEDULED'].includes(m.status));
  return <section className="rounded-2xl border border-emerald-500/25 bg-zinc-950 p-3.5 shadow-xl">
    <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
      <div className="flex items-center gap-2"><Radio className="h-4 w-4 text-emerald-400"/><h2 className="text-sm font-black text-emerald-200">Cricket Live Scores</h2></div>
      <button onClick={()=>void load()} className="rounded-lg border border-zinc-800 p-1.5 text-zinc-400"><RefreshCw className={`h-3.5 w-3.5 ${loading?'animate-spin':''}`}/></button>
    </div>
    {visible.length===0?<p className="py-4 text-center text-xs text-zinc-500">No cricket matches available right now.</p>:<div className="space-y-2">
      {visible.map(m=><div key={m.id} className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
        <div className="flex items-center justify-between gap-2 text-[9px] text-zinc-500"><span>{m.tournament||'Cricket'} · {m.format}</span><span className={m.status==='LIVE'?'text-emerald-300':'text-amber-300'}>{m.status==='LIVE'?'● LIVE':m.status}</span></div>
        <div className="mt-2 text-xs font-bold text-zinc-100">{m.teamA} <span className="text-zinc-500">vs</span> {m.teamB}</div>
        <div className="mt-1 text-xl font-black text-amber-300">{m.runs}/{m.wickets} <span className="text-[10px] font-semibold text-zinc-400">({overs(m.legalBalls)} ov)</span></div>
        <div className="text-[9px] text-zinc-500">Innings {m.currentInnings}{m.result? ` · ${m.result}`:''}</div>
      </div>)}
    </div>}
  </section>;
};
