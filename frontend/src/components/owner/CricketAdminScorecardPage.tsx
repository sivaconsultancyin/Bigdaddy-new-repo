import React,{useEffect,useMemo,useState} from 'react';
import {ApiClient} from '../../api/client';
import {ArrowLeft,RefreshCw,Radio} from 'lucide-react';

type MatchInfo={fixtureKey:string;tournament:string;format:string;teamA:string;teamB:string;scoreText?:string|null;overs?:string|null;matchId?:string|null;status?:string|null};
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
  name:first(r.name,r.player,r.batsman),runs:first(r.runs,r.run),balls:first(r.balls,r.ball),fours:first(r.fours,r.boundaries),sixes:first(r.sixes),strike_rate:first(r.strike_rate,r.sr),dismissal:first(r.dismissal,r.outDesc,r.outDescription,r.wicketDesc),
 }:{
  name:first(r.name,r.player,r.bowler),overs:first(r.overs,r.over),maidens:first(r.maidens,r.maiden),runs:first(r.runs,r.run),wickets:first(r.wickets,r.wicket),economy:first(r.economy,r.econ),
 }).filter(r=>validPlayer(r.name));
}

export const CricketAdminScorecardPage:React.FC<{match:MatchInfo;onBack:()=>void;audience?:'ADMIN'|'PLAYER'}>=({match,onBack,audience='ADMIN'})=>{
 const [score,setScore]=useState<any>(null),[live,setLive]=useState<any>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[page,setPage]=useState<'live'|'scorecard'>('live');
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
  void load();const completed=String(match.status||'').toUpperCase()==='COMPLETED';
  const timer=completed?undefined:window.setInterval(()=>void load(),5000);
  return()=>{active=false;if(timer!==undefined)window.clearInterval(timer);};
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
   target:first(source.target,source.target_runs,source.tar,source.target_score,source.innings_target),
   winProbability:first(source.win_probability,source.winProbability,source.predictions?.win_probability,source.graphs?.win_probability,source.probability),
   requiredRate:first(source.required_run_rate,source.requiredRunRate,source.reqrr,source.required_rate),
   partnership:first(source.partnership,source.partnership_runs,source.pship,source.p_ship),
  };
 },[scoreRoot,liveRoot,match]);
 const scoreText=display(normalized.score);
 const scoreStatusValue=error||(!score&&!live)?'UNKNOWN':String(first(liveRoot.status,scoreRoot.status,match.status)||'UNKNOWN').toUpperCase();
 const scoreStatusLabel=scoreStatusValue==='COMPLETED'?'COMPLETED'
  :scoreStatusValue==='LIVE'?'LIVE'
  :scoreStatusValue==='INNINGS_BREAK'?'INNINGS BREAK'
  :['ABANDONED','CANCELLED','CANCELED','NO_RESULT'].includes(scoreStatusValue)?'NO PLAY'
  :scoreStatusValue==='SCHEDULED'?'UPCOMING':'STATUS UNKNOWN';
 const showRows=(arr:PlayerRow[],kind:'bat'|'bowl')=><div className="overflow-x-auto"><div className="min-w-[350px]">
  <div className="grid grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,0.7fr))] gap-1 px-2 py-2 text-[10px] text-zinc-400"><span>{kind==='bat'?'Batter':'Bowler'}</span>{(kind==='bat'?['R','B','4s','6s','SR']:['O','M','R','W','ECO']).map(k=><span key={k} className="text-center">{k}</span>)}</div>
  {arr.map((r:any,i:number)=><div key={r.id||r.name||i} className="grid grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,0.7fr))] items-center gap-1 border-t border-zinc-800 px-2 py-3 text-[12px]"><div className="min-w-0"><b className="block truncate text-[13px] font-semibold text-emerald-300">{display(r.name)}</b>{kind==='bat'&&r.dismissal&&<span className="block truncate text-[10px] text-zinc-400">{display(r.dismissal)}</span>}</div>{(kind==='bat'?['runs','balls','fours','sixes','strike_rate']:['overs','maidens','runs','wickets','economy']).map(k=><span key={k} className="text-center tabular-nums text-zinc-100">{display(r[k])}</span>)}</div>)}
 </div></div>;

 return <div className="min-h-full space-y-0 bg-zinc-950 pb-24 text-white">
  <header className="flex items-center gap-3 border-b border-zinc-800 bg-zinc-950 px-3 py-3"><button onClick={onBack} className="rounded-lg border border-zinc-800 p-2 text-zinc-300"><ArrowLeft className="h-4 w-4"/></button><div className="min-w-0 flex-1"><p className="text-[10px] font-bold text-emerald-300">{audience==='PLAYER'?'PLAYER · MATCH DETAILS':scoreStatusLabel==='COMPLETED'?'CRICKET ADMIN · COMPLETED MATCH':'CRICKET ADMIN · SCORECARD'}</p><h2 className="truncate text-sm font-bold">{match.teamA} vs {match.teamB}</h2></div><button onClick={()=>{setLoading(true);void Promise.all([ApiClient.getBlacff07MatchScore(id),ApiClient.getBlacff07MatchLiveScore(id).catch(()=>null)]).then(([s,l])=>{setScore(unwrap(s));setLive(l?unwrap(l):null);setError('');}).catch((e:any)=>setError(e?.message||'Scorecard unavailable')).finally(()=>setLoading(false));}} className="rounded-lg border border-zinc-800 p-2 text-emerald-300"><RefreshCw className="h-4 w-4"/></button></header>
  <nav className="grid grid-cols-2 gap-2 border-b border-zinc-800 bg-zinc-950 px-3 py-2">
   <button type="button" onClick={()=>setPage('live')} className={`rounded-lg px-3 py-2 text-xs font-bold ${page==='live'?'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40':'bg-zinc-900 text-zinc-400'}`}>Live Score</button>
   <button type="button" onClick={()=>setPage('scorecard')} className={`rounded-lg px-3 py-2 text-xs font-bold ${page==='scorecard'?'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40':'bg-zinc-900 text-zinc-400'}`}>Score Card</button>
  </nav>
  {page==='live'?<>
   <section className="border-b border-zinc-800 px-4 py-4">
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]"><span><span className="text-zinc-400">CRR</span> <b className="ml-1 text-zinc-100">{display(normalized.runRate,'—').replace(/^CRR:\\s*/i,'')}</b></span><span><span className="text-zinc-400">TARGET</span> <b className="ml-1 text-amber-300">{display(normalized.target)}</b></span><span><span className="text-zinc-400">REQ</span> <b className="ml-1 text-zinc-100">{display(normalized.requiredRate)}</b></span><span className="ml-auto flex items-center gap-1 text-[11px] font-semibold text-emerald-400"><Radio className="h-3 w-3"/> {scoreStatusLabel}</span></div>
    <p className="mt-3 text-xl font-black text-zinc-100">{scoreText}</p><p className="mt-1 text-[11px] text-zinc-400">{display(normalized.title,match.format)} · {display(normalized.overs,'')} Ov</p>
    {normalized.update&&<p className="mt-1 text-[11px] text-zinc-300">{display(normalized.update,'')}</p>}
   </section>
   <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 text-[13px]"><span className="text-zinc-400">P'SHIP</span><b>{display(normalized.partnership)}</b></div>
   <section className="space-y-2 px-4 py-4">
    <h3 className="text-[11px] font-black uppercase tracking-wide text-emerald-300">Win Probability</h3>
    {normalized.winProbability!=null?<div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-sm font-bold text-white">{typeof normalized.winProbability==='object'?Object.entries(normalized.winProbability).map(([team,value])=><div key={team} className="flex justify-between py-1"><span>{team}</span><span>{display(value)}</span></div>):display(normalized.winProbability)}</div>:<p className="rounded-lg bg-zinc-900 p-3 text-xs text-zinc-400">Provider has not supplied win probability for this match yet.</p>}
   </section>
  </>:<section className="px-3 py-3"><h3 className="mb-2 text-[11px] font-black uppercase tracking-wide text-emerald-300">Full Score Card</h3>
   <div className="mb-2 flex items-center justify-between text-xs"><span className="text-zinc-400">Target</span><b className="text-amber-300">{display(normalized.target)}</b></div>
   <div className="mb-2 flex items-center justify-between text-xs"><span className="text-zinc-400">Run rate</span><b>{display(normalized.runRate)}</b></div>
  </section>}
  {loading&&<p className="px-4 py-2 text-xs text-zinc-400">Scorecard loading…</p>}{error&&<p className="m-3 rounded bg-rose-500/10 p-2 text-xs text-rose-300">{error}</p>}
  {page==='scorecard'&&innings.map((inn:any,i:number)=>{const inningsBatting=playerRows(rows(inn.batting||inn.batsmen||inn.batters||inn.batting_scorecard),'bat'),inningsBowling=playerRows(rows(inn.bowling||inn.bowlers||inn.bowling_scorecard),'bowl'),isCurrent=Number(inn.innings_number??i+1)===Number(scoreRoot.current_innings??innings.length),batting=inningsBatting.length?inningsBatting:(isCurrent?normalized.bat:[]),bowling=inningsBowling.length?inningsBowling:(isCurrent?normalized.bowl:[]),extras=obj(inn.extras_detail||inn.extras),fow=rows(inn.fall_of_wickets||inn.fallOfWickets);return <section key={i} className="border-b border-zinc-800 px-3 py-3"><div className="mb-2 flex justify-between text-xs font-bold"><span>{display(inn.batting_team||inn.team,'Innings '+(i+1))}</span><span className="font-mono">{display(inn.runs??inn.total_runs)}/{display(inn.wickets)} {inn.overs!=null&&<span className="text-zinc-400">({display(inn.overs)} Ov)</span>}</span></div>{batting.length>0&&<><p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Batting</p>{showRows(batting,'bat')}</>}{extras&&Object.values(extras).some((v:any)=>v!==null&&v!==undefined)&&<p className="mt-2 px-2 text-[11px] text-zinc-300">Extras: {display(extras.total,display(inn.extras))}{['byes','leg_byes','wides','no_balls','penalty'].some(k=>extras[k]!=null)&&<span className="text-zinc-500"> (b {display(extras.byes,'0')}, lb {display(extras.leg_byes,'0')}, w {display(extras.wides,'0')}, nb {display(extras.no_balls,'0')}, p {display(extras.penalty,'0')})</span>}</p>}{bowling.length>0&&<div className="mt-3"><p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Bowling</p>{showRows(bowling,'bowl')}</div>}{fow.length>0&&<div className="mt-3"><p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Fall of wickets</p><div className="space-y-1">{fow.map((w:any,j:number)=><div key={w.wicket||j} className="flex justify-between gap-2 text-[11px] text-zinc-300"><span className="truncate">{display(w.batter)}</span><span className="shrink-0 font-mono">{display(w.score)} ({display(w.overs)} Ov)</span></div>)}</div></div>}{!batting.length&&!bowling.length&&<p className="text-[11px] text-zinc-400">Provider has not supplied player rows for this innings.</p>}</section>;})}
  {page==='scorecard'&&!innings.length&&(normalized.bat.length>0||normalized.bowl.length>0)&&<section className="bg-zinc-950">
   {normalized.bat.length>0&&<><p className="px-3 pt-3 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Batting</p>{showRows(normalized.bat,'bat')}</>}
   {normalized.bowl.length>0&&<div className="border-t border-zinc-800"><p className="px-3 pt-3 text-[10px] font-bold uppercase tracking-wide text-emerald-300">Bowling</p>{showRows(normalized.bowl,'bowl')}</div>}
  </section>}
  {page==='scorecard'&&!innings.length&&!normalized.bat.length&&!normalized.bowl.length&&<section className="px-4 py-5 text-xs text-zinc-400">{loading?'Waiting for provider scorecard…':'Provider has not supplied player scorecard fields yet. Available score details are shown above.'}</section>}
 </div>;
};
