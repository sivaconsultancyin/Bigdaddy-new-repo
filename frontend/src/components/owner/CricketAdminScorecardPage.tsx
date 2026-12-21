import React,{useEffect,useMemo,useState} from 'react';
import {ApiClient} from '../../api/client';
import {ArrowLeft,RefreshCw,Radio} from 'lucide-react';

type MatchInfo={fixtureKey:string;tournament:string;format:string;teamA:string;teamB:string;scoreText?:string|null;overs?:string|null;matchId?:string|null};
type PlayerRow=Record<string,any>;
const obj=(v:any):any=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const unwrap=(v:any):any=>{let value=obj(v);for(let i=0;i<3&&value.data&&typeof value.data==='object';i++)value=obj(value.data);return value;};
const rows=(v:any):any[]=>Array.isArray(v)?v:[];
const first=(...values:any[])=>values.find(v=>v!==undefined&&v!==null&&v!=='');
const display=(v:any,fallback='—')=>v===undefined||v===null||v===''?fallback:typeof v==='object'?String(v.display??v.text??v.score??JSON.stringify(v)):String(v);
const validPlayer=(name:any)=>name!==undefined&&name!==null&&String(name).trim()!==''&&!/^data not found$/i.test(String(name));

function providerBatters(source:any):PlayerRow[]{
 const one={name:first(source.batterone,source.batsman,source.batsman_one),runs:first(source.batsmanonerun,source.batsmanrun,source.batsman_one_runs),balls:first(source.batsmanoneball,source.ballsfaced,source.batsman_one_balls),strike_rate:first(source.batsmanonesr,source.sr,source.batsman_one_sr),fours:first(source.batsmanonefours,source.batsmanfours),sixes:first(source.batsmanonesixes,source.batsmansixes)};
 const two={name:first(source.battertwo,source.batsmantwo),runs:first(source.batsmantworun),balls:first(source.batsmantwoball,source.batsmantwoballfaced),strike_rate:first(source.batsmantwosr),fours:first(source.batsmantwofours),sixes:first(source.batsmantwosixes)};
 return [one,two].filter(row=>validPlayer(row.name));
}
function providerBowlers(source:any):PlayerRow[]{
 const one={name:first(source.bowlerone,source.bowler),overs:first(source.bowleroneover,source.bowlerover),maidens:first(source.bowleronemaidens),runs:first(source.bowleronerun,source.bowlerruns),wickets:first(source.bowleronewickers,source.bowlerwickets),economy:first(source.bowleroneeconomy,source.bowlereconomy)};
 const two={name:first(source.bowlertwo),overs:first(source.bowlertwoover),maidens:first(source.bowlertwomaidens),runs:first(source.bowlertworun,source.bowlertworuns),wickets:first(source.bowlertwowickers,source.bowlertwowickets),economy:first(source.bowlertwoeconomy)};
 return [one,two].filter(row=>validPlayer(row.name));
}
function playerRows(arr:any[],kind:'bat'|'bowl'){
 return arr.map((r:any)=>kind==='bat'?{
  name:first(r.name,r.player,r.batsman),runs:first(r.runs,r.run),balls:first(r.balls,r.ball),fours:first(r.fours,r.boundaries),sixes:first(r.sixes),strike_rate:first(r.strike_rate,r.sr),
 }:{
  name:first(r.name,r.player,r.bowler),overs:first(r.overs,r.over),maidens:first(r.maidens,r.maiden),runs:first(r.runs,r.run),wickets:first(r.wickets,r.wicket),economy:first(r.economy,r.econ),
 }).filter(r=>validPlayer(r.name));
}

export const CricketAdminScorecardPage:React.FC<{match:MatchInfo;onBack:()=>void}>=({match,onBack})=>{
 const [score,setScore]=useState<any>(null),[live,setLive]=useState<any>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const id=match.matchId||match.fixtureKey.replace(/^blacff07-/,'');
 useEffect(()=>{
  let active=true;
  const load=async()=>{
   try{
    const [s,l]=await Promise.all([ApiClient.getBlacff07MatchScore(id),ApiClient.getBlacff07MatchLiveScore(id).catch(()=>null)]);
    if(active){setScore(unwrap(s));setLive(l?unwrap(l):null);setError('');}
   }catch(e:any){if(active)setError(e?.message||'Scorecard unavailable');}
   finally{if(active)setLoading(false);}
  };
  void load();const timer=window.setInterval(()=>void load(),5000);
  return()=>{active=false;window.clearInterval(timer);};
 },[id]);

 const root=obj(score),liveResponse=obj(live);
 // Providers may wrap live data in `data`, `livescore`, or return a score string
 // beside flat player fields. Keep the wrapper fields and merge object payloads.
 const livePayload=obj(liveResponse.livescore);
 const liveRoot={...liveResponse,...(typeof liveResponse.livescore==='object'?livePayload:{})};
 const scorePayload=obj(root.livescore);
 const scoreRoot={...root,...(typeof root.livescore==='object'?scorePayload:{})};
 const card=obj(scoreRoot.scorecard);
 const innings=rows(first(scoreRoot.innings,scoreRoot.innings_scores,card.innings,Array.isArray(scoreRoot.scorecard)?scoreRoot.scorecard:null));
 const normalized=useMemo(()=>{
  const source={...scoreRoot,...liveRoot};
  const rawBat=rows(first(scoreRoot.batting,scoreRoot.batters,scoreRoot.batsmen,liveRoot.batting,liveRoot.batters));
  const rawBowl=rows(first(scoreRoot.bowling,scoreRoot.bowlers,liveRoot.bowling,liveRoot.bowlers));
  const bat=playerRows(rawBat,'bat');
  const bowl=playerRows(rawBowl,'bowl');
  return {
   bat:bat.length?bat:providerBatters(source),
   bowl:bowl.length?bowl:providerBowlers(source),
   score:first(source.current_score,source.current,source.livescore,source.score_text,match.scoreText),
   runRate:first(source.run_rate,source.runrate,source.crr),
   update:first(source.update,source.status),
   overs:first(source.overs,source.current_overs,match.overs),
   battingTeam:first(source.batting_team,source.battingTeam),
   bowlingTeam:first(source.bowling_team,source.bowlingTeam),
   title:first(source.title,match.tournament,match.format),
   target:first(source.target,source.target_runs,source.tar),
   requiredRate:first(source.required_run_rate,source.requiredRunRate,source.reqrr,source.required_rate),
   partnership:first(source.partnership,source.partnership_runs,source.pship,source.p_ship),
  };
 },[scoreRoot,liveRoot,match]);
 const scoreText=display(normalized.score);
 const showRows=(arr:PlayerRow[],kind:'bat'|'bowl')=><div className="overflow-x-auto"><div className="min-w-[350px]">
  <div className="grid grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,0.7fr))] gap-1 px-2 py-2 text-[10px] text-zinc-500"><span>{kind==='bat'?'Batter':'Bowler'}</span>{(kind==='bat'?['R','B','4s','6s','SR']:['O','M','R','W','ECO']).map(k=><span key={k} className="text-center">{k}</span>)}</div>
  {arr.map((r:any,i:number)=><div key={r.id||r.name||i} className="grid grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,0.7fr))] items-center gap-1 border-t border-zinc-100 px-2 py-3 text-[12px]"><b className="truncate text-[13px] font-semibold text-sky-700">{display(r.name)}{i===0?' *':''}</b>{(kind==='bat'?['runs','balls','fours','sixes','strike_rate']:['overs','maidens','runs','wickets','economy']).map(k=><span key={k} className="text-center tabular-nums text-zinc-800">{display(r[k])}</span>)}</div>)}
 </div></div>;

 return <div className="min-h-full space-y-0 bg-white pb-24 text-zinc-900">
  <header className="flex items-center gap-3 border-b border-zinc-200 bg-white px-3 py-3"><button onClick={onBack} className="rounded-lg border border-zinc-200 p-2 text-zinc-700"><ArrowLeft className="h-4 w-4"/></button><div className="min-w-0 flex-1"><p className="text-[10px] font-bold text-sky-700">CRICKET ADMIN · LIVE SCORECARD</p><h2 className="truncate text-sm font-bold">{match.teamA} vs {match.teamB}</h2></div><button onClick={()=>{setLoading(true);void Promise.all([ApiClient.getBlacff07MatchScore(id),ApiClient.getBlacff07MatchLiveScore(id).catch(()=>null)]).then(([s,l])=>{setScore(unwrap(s));setLive(l?unwrap(l):null);setError('');}).catch((e:any)=>setError(e?.message||'Scorecard unavailable')).finally(()=>setLoading(false));}} className="rounded-lg border border-zinc-200 p-2 text-sky-700"><RefreshCw className="h-4 w-4"/></button></header>
  <section className="border-b border-zinc-200 px-4 py-4">
   <div className="flex flex-wrap items-center gap-x-7 gap-y-2 text-[13px]"><span><span className="text-zinc-500">CRR</span> <b className="ml-1 text-zinc-900">{display(normalized.runRate,'—').replace(/^CRR:\\s*/i,'')}</b></span><span><span className="text-zinc-500">TAR</span> <b className="ml-1 text-zinc-900">{display(normalized.target)}</b></span><span><span className="text-zinc-500">REQ</span> <b className="ml-1 text-zinc-900">{display(normalized.requiredRate)}</b></span><span className="ml-auto flex items-center gap-1 text-[11px] font-semibold text-emerald-600"><Radio className="h-3 w-3"/> LIVE</span></div>
   <p className="mt-3 text-lg font-bold text-zinc-900">{scoreText}</p>
   <p className="mt-1 text-[11px] text-zinc-500">{display(normalized.title,match.format)} · {display(normalized.overs,'')} Ov</p>
   {normalized.update&&<p className="mt-1 text-[11px] text-zinc-600">{display(normalized.update,'')}</p>}
  </section>
  {normalized.partnership&&<div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 text-[13px]"><span className="text-zinc-500">P'SHIP</span><b>{display(normalized.partnership)}</b></div>}
  {loading&&<p className="px-4 py-2 text-xs text-zinc-500">Scorecard loading…</p>}{error&&<p className="m-3 rounded bg-rose-50 p-2 text-xs text-rose-700">{error}</p>}
  {innings.map((inn:any,i:number)=>{const batting=playerRows(rows(inn.batsmen||inn.batters||inn.batting||inn.batting_scorecard),'bat'),bowling=playerRows(rows(inn.bowlers||inn.bowling||inn.bowling_scorecard),'bowl');return <section key={i} className="border-b border-zinc-200 px-3 py-3"><div className="mb-2 flex justify-between text-xs font-bold"><span>{display(inn.batting_team||inn.team,'Innings '+(i+1))}</span><span className="font-mono">{display(inn.runs??inn.total_runs)}/{display(inn.wickets)}</span></div>{batting.length>0&&showRows(batting,'bat')}{bowling.length>0&&<div className="mt-3">{showRows(bowling,'bowl')}</div>}{!batting.length&&!bowling.length&&<p className="text-[11px] text-zinc-500">Innings summary received; player rows not supplied yet.</p>}</section>;})}
  {(normalized.bat.length>0||normalized.bowl.length>0)&&<section className="bg-white">
   {normalized.bat.length>0&&showRows(normalized.bat,'bat')}
   {normalized.bowl.length>0&&<div className="border-t border-zinc-200">{showRows(normalized.bowl,'bowl')}</div>}
  </section>}
  {!innings.length&&!normalized.bat.length&&!normalized.bowl.length&&<section className="px-4 py-5 text-xs text-zinc-500">{loading?'Waiting for provider scorecard…':'Provider has not supplied player scorecard fields yet. Live score will continue refreshing every 5 seconds.'}</section>}
 </div>;
};
