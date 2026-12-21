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
  };
 },[scoreRoot,liveRoot,match]);
 const scoreText=display(normalized.score);
 const showRows=(arr:PlayerRow[],kind:'bat'|'bowl')=><div className="overflow-x-auto"><div className="min-w-[320px]">
  <div className="grid grid-cols-6 gap-1 px-2 py-1 text-[9px] font-bold uppercase text-zinc-500"><span className="col-span-2">Player</span>{(kind==='bat'?['R','B','4s','6s','SR']:['O','M','R','W','Econ']).map(k=><span key={k}>{k}</span>)}</div>
  {arr.map((r:any,i:number)=><div key={r.id||r.name||i} className="grid grid-cols-6 gap-1 border-t border-zinc-800 px-2 py-2 text-[10px]"><b className="col-span-2 truncate">{display(r.name)}</b>{(kind==='bat'?['runs','balls','fours','sixes','strike_rate']:['overs','maidens','runs','wickets','economy']).map(k=><span key={k}>{display(r[k])}</span>)}</div>)}
 </div></div>;

 return <div className="min-h-full space-y-3 bg-zinc-950 p-3 pb-24 text-white">
  <header className="flex items-center gap-3 border-b border-zinc-800 pb-3"><button onClick={onBack} className="rounded-lg border border-zinc-700 p-2"><ArrowLeft className="h-4 w-4"/></button><div className="min-w-0 flex-1"><p className="text-[10px] font-bold text-emerald-300">CRICKET ADMIN · LIVE SCORECARD</p><h2 className="truncate text-sm font-black">{match.teamA} vs {match.teamB}</h2></div><button onClick={()=>{setLoading(true);void Promise.all([ApiClient.getBlacff07MatchScore(id),ApiClient.getBlacff07MatchLiveScore(id).catch(()=>null)]).then(([s,l])=>{setScore(unwrap(s));setLive(l?unwrap(l):null);setError('');}).catch((e:any)=>setError(e?.message||'Scorecard unavailable')).finally(()=>setLoading(false));}} className="rounded-lg border border-zinc-700 p-2"><RefreshCw className="h-4 w-4"/></button></header>
  <section className="rounded-xl border border-emerald-500/30 bg-zinc-900 p-3"><div className="flex justify-between text-[10px]"><span>{display(normalized.title,match.format)}</span><span className="flex items-center gap-1 text-emerald-300"><Radio className="h-3 w-3"/> LIVE</span></div><p className="mt-3 text-center font-mono text-2xl font-black text-amber-300">{scoreText}</p><p className="mt-1 text-center text-[10px] text-zinc-400">{display(normalized.overs,'')} Ov · {display(normalized.runRate,'RR unavailable')}</p><p className="mt-1 text-center text-[10px] text-emerald-200">{display(normalized.update,'')}</p><div className="mt-3 grid grid-cols-2 gap-2 text-[10px]"><div className="rounded bg-zinc-950 p-2">Batting: <b>{display(normalized.battingTeam)}</b></div><div className="rounded bg-zinc-950 p-2">Bowling: <b>{display(normalized.bowlingTeam)}</b></div></div></section>
  {loading&&<p className="text-center text-xs text-zinc-400">Scorecard loading…</p>}{error&&<p className="rounded bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>}
  {innings.map((inn:any,i:number)=>{const batting=playerRows(rows(inn.batsmen||inn.batters||inn.batting||inn.batting_scorecard),'bat'),bowling=playerRows(rows(inn.bowlers||inn.bowling||inn.bowling_scorecard),'bowl');return <section key={i} className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900 p-3"><div className="flex justify-between text-xs font-bold"><span>{display(inn.batting_team||inn.team,'Innings '+(i+1))}</span><span className="font-mono">{display(inn.runs??inn.total_runs)}/{display(inn.wickets)}</span></div>{batting.length>0&&<><p className="text-[10px] font-bold text-zinc-400">BATTING · R B 4s 6s SR</p>{showRows(batting,'bat')}</>}{bowling.length>0&&<><p className="text-[10px] font-bold text-zinc-400">BOWLING · O M R W Econ</p>{showRows(bowling,'bowl')}</>}{!batting.length&&!bowling.length&&<p className="text-[10px] text-zinc-500">Innings summary received; player rows not supplied yet.</p>}</section>;})}
  {(normalized.bat.length>0||normalized.bowl.length>0)&&<section className="space-y-3 rounded-xl border border-emerald-500/25 bg-zinc-900 p-3"><div className="text-xs font-black text-emerald-200">CURRENT INNINGS · PLAYER SCORECARD</div>{normalized.bat.length>0&&<div><p className="mb-1 text-[10px] font-bold text-zinc-400">BATTING · R B 4s 6s SR</p>{showRows(normalized.bat,'bat')}</div>}{normalized.bowl.length>0&&<div><p className="mb-1 text-[10px] font-bold text-zinc-400">BOWLING · O M R W Econ</p>{showRows(normalized.bowl,'bowl')}</div>}</section>}
  {!innings.length&&!normalized.bat.length&&!normalized.bowl.length&&<section className="rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-xs text-zinc-400">{loading?'Waiting for provider scorecard…':'Provider has not supplied player scorecard fields yet. Live score will continue refreshing every 5 seconds.'}</section>}
 </div>;
};
