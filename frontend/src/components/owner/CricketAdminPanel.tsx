import React,{useEffect,useMemo,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Trophy,RefreshCw,Radio,CalendarDays,Coins,CheckCircle2} from 'lucide-react';
import {CricketVirtualTokenAdmin} from './CricketVirtualTokenAdmin';
import {splitCricketAdminFeed} from './cricket-admin-feed';

type Tab='upcoming'|'live'|'completed'|'market';
type FeedMatch={fixtureKey:string;tournament:string;format:string;matchCategory:'INTERNATIONAL'|'DOMESTIC';teamA:string;teamB:string;venue?:string;matchDate:string;startTime?:string|null;status:string;scoreText?:string|null;overs?:string|null;battingTeam?:string|null;updatedAt?:string|null;created:boolean;matchId?:string|null;oversLimit:number|null};
const dateLabel=(value:string)=>{const d=new Date(`${value}T00:00:00`);return Number.isNaN(d.getTime())?value:d.toLocaleDateString('en-IN',{weekday:'short',day:'2-digit',month:'short',year:'numeric'});};

export const CricketAdminPanel:React.FC=()=>{
 const [feed,setFeed]=useState<FeedMatch[]>([]);
 const [selectedOddsMatchId,setSelectedOddsMatchId]=useState('');
 const [openingFixtureKey,setOpeningFixtureKey]=useState('');
 const [feedUpdatedAt,setFeedUpdatedAt]=useState<Date|null>(null);
 const [tab,setTab]=useState<Tab>('upcoming');
 const [message,setMessage]=useState('');
 const {upcoming:upcomingFeed,live:liveFeed,completed:completedFeed}=useMemo(()=>splitCricketAdminFeed(feed),[feed]);
 const refresh=async()=>{const data:any=await ApiClient.getCricketAdminFeed();setFeed(data.matches||[]);setFeedUpdatedAt(new Date());};
 useEffect(()=>{void refresh().catch((e:any)=>setMessage(e.message||'Matches load కాలేదు'));const timer=window.setInterval(()=>{void refresh().catch(()=>{});},15000);return()=>window.clearInterval(timer);},[]);
 useEffect(()=>{let socket:WebSocket|null=null;let retry:number|undefined;let disposed=false;let delay=1000;const connect=()=>{if(disposed)return;socket=new WebSocket(ApiClient.getWebSocketUrl());socket.onopen=()=>{delay=1000;socket?.send(JSON.stringify({type:'subscribe',game:'cricket'}));};socket.onmessage=(event)=>{let payload:any;try{payload=JSON.parse(String(event.data));}catch{return;}if(payload?.type!=='cricket:live_scores'||!Array.isArray(payload.scores))return;setFeed(current=>current.map(item=>{const score=payload.scores.find((s:any)=>String(s.matchId)===String(item.matchId||item.fixtureKey.slice('blacff07-'.length)));if(!score)return item;return {...item,status:score.status==='LIVE'?'LIVE':score.status==='COMPLETED'?'COMPLETED':item.status,scoreText:score.scoreText,overs:score.overs,battingTeam:score.battingTeam,updatedAt:score.updatedAt};}));};socket.onclose=()=>{if(disposed)return;retry=window.setTimeout(connect,delay);delay=Math.min(delay*2,15000);};socket.onerror=()=>socket?.close();};connect();return()=>{disposed=true;if(retry!==undefined)window.clearTimeout(retry);socket?.close();};},[]);
 const openMatchOdds=async(m:FeedMatch)=>{setOpeningFixtureKey(m.fixtureKey);setMessage('Match prepare అవుతోంది…');try{let id=m.matchId?String(m.matchId):'';if(!id){const created:any=await ApiClient.request('/cricket/matches/from-feed',{method:'POST',body:JSON.stringify({fixtureKey:m.fixtureKey})});id=String(created?.match?.id||'');if(!id)throw new Error('Canonical match ID రాలేదు');setFeed(current=>current.map(item=>item.fixtureKey===m.fixtureKey?{...item,created:true,matchId:id}:item));}setSelectedOddsMatchId(id);setMessage('');}catch(error:any){setMessage(error?.message||'Match open కాలేదు');}finally{setOpeningFixtureKey('');}};
 if(selectedOddsMatchId)return <CricketVirtualTokenAdmin key={selectedOddsMatchId} initialMatchId={selectedOddsMatchId} onBack={()=>setSelectedOddsMatchId('')}/>;
 const renderFeedMatch=(m:FeedMatch,isLive:boolean,isCompleted=false)=><button type="button" key={m.fixtureKey} onClick={()=>void openMatchOdds(m)} disabled={openingFixtureKey===m.fixtureKey} className={`w-full rounded-xl border p-3 text-left ${(isLive||isCompleted)?'cursor-pointer border-emerald-500/30 bg-zinc-900':'border-zinc-800 bg-zinc-900'}`}>
  <div className="flex items-center justify-between gap-2"><span className="min-w-0 truncate text-[10px] text-zinc-400">{m.tournament||m.format}</span><span className={`shrink-0 text-[10px] font-bold ${isLive?'text-emerald-400':'text-amber-300'}`}>{isLive?'● LIVE':isCompleted?'COMPLETED':m.status}</span></div>
  <div className="mt-1 text-xs font-bold text-white">{m.teamA} <span className="px-1 text-zinc-500">vs</span> {m.teamB}</div>
  <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] text-zinc-300"><span>{m.matchDate?dateLabel(m.matchDate):'Date TBC'}</span><span>{m.startTime?String(m.startTime).slice(0,5)+' IST':'Start time TBC'}</span><span>{m.format}{m.oversLimit?` · ${m.oversLimit} overs`:' · Multi-day / overs TBC'}</span><span>{m.matchCategory==='INTERNATIONAL'?'International':'Domestic / League'}</span></div>
  {m.venue&&<p className="mt-1 truncate text-[10px] text-zinc-500">Venue: {m.venue}</p>}
  {m.scoreText&&<div className="mt-2 rounded-lg bg-zinc-950 px-2 py-1.5 font-mono text-xs font-black text-amber-300">{m.scoreText}{m.overs?` · ${m.overs} Ov`:''}</div>}
  {m.battingTeam&&<p className="mt-1 text-[10px] text-zinc-400">Batting: {m.battingTeam}</p>}
  <p className="mt-1 text-[9px] text-zinc-500">{m.updatedAt?`Score updated ${new Date(m.updatedAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})} IST`:'Waiting for provider score'}</p>
  <p className="mt-2 text-[10px] font-black text-emerald-300">{openingFixtureKey===m.fixtureKey?'Opening odds…':'OPEN MATCH · SET ODDS'}</p>
 </button>;
 return <div className="flex min-h-full flex-col gap-3 p-3 pb-20">
  <section className="space-y-2 rounded-xl border border-emerald-500/25 bg-zinc-950 px-3 py-2.5">
   <div className="flex items-center justify-between"><div className="flex items-center gap-2"><Trophy className="h-4 w-4 text-emerald-300"/><div><h2 className="text-sm font-black text-emerald-200">Cricket Admin</h2><p className="text-[10px] text-zinc-500">Provider API matches only · Automatic live scores</p></div></div><button className="text-zinc-400" onClick={()=>void refresh().catch((e:any)=>setMessage(e.message||'Refresh failed'))}><RefreshCw className="h-4 w-4"/></button></div>
   <p className="text-[9px] text-zinc-500">Last updated: {feedUpdatedAt?feedUpdatedAt.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'Loading…'} IST</p>
  </section>
  <section className="min-w-0 flex-1 space-y-3">
   {tab==='upcoming'&&<div className="space-y-2"><div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2"><div><b className="text-xs text-amber-200">Provider Upcoming Matches</b><p className="text-[10px] text-zinc-500">API నుంచి ఆటోమేటిక్‌గా వచ్చే మ్యాచ్‌లు మాత్రమే.</p></div><span className="text-[10px] font-bold text-zinc-400">{upcomingFeed.length} matches</span></div>{upcomingFeed.length===0?<p className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-center text-xs text-zinc-500">Upcoming API matches లేవు. Refresh చేయండి.</p>:<div className="max-h-[65vh] space-y-2 overflow-y-auto">{Array.from(new Set(upcomingFeed.map(m=>m.matchDate||'Date TBC'))).sort((a,b)=>a.localeCompare(b)).map(date=><section key={date} className="space-y-1.5"><div className="sticky top-0 z-10 rounded-lg border border-amber-500/20 bg-zinc-950/95 px-3 py-2 text-[11px] font-black text-amber-200">{date==='Date TBC'?'Date to be confirmed':dateLabel(date)}</div>{upcomingFeed.filter(m=>(m.matchDate||'Date TBC')===date).map(m=>renderFeedMatch(m,false))}</section>)}</div>}</div>}
   {tab==='live'&&<div className="space-y-2">{liveFeed.length===0?<p className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-center text-xs text-zinc-500">Live provider matches లేవు</p>:<><h3 className="text-[11px] font-black uppercase tracking-wide text-emerald-300">Provider Live Matches</h3>{liveFeed.map(m=>renderFeedMatch(m,true))}</>}</div>}
   {tab==='completed'&&<div className="space-y-2">{completedFeed.length===0?<p className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-center text-xs text-zinc-500">Completed matches లేవు</p>:<><h3 className="text-[11px] font-black uppercase tracking-wide text-emerald-300">Completed Matches</h3>{completedFeed.map(m=>renderFeedMatch(m,false,true))}</>}</div>}
   {tab==='market'&&<CricketVirtualTokenAdmin/>}
   {message&&<p className="rounded-lg bg-zinc-900 p-2 text-[10px] text-amber-200">{message}</p>}
  </section>
  <nav className="fixed bottom-0 left-1/2 z-40 w-full max-w-[430px] -translate-x-1/2 border-t border-amber-500/20 bg-zinc-950/95 px-2 pb-[env(safe-area-inset-bottom)] pt-1 shadow-[0_-8px_20px_rgba(0,0,0,0.6)] backdrop-blur-xl" aria-label="Cricket Admin bottom navigation">
   <div className="flex h-13 items-center justify-around">{([
    ['upcoming','Upcoming',CalendarDays],['live','Live',Radio],['completed','Completed',CheckCircle2],['market','Odds / Settle',Coins],
   ] as [Tab,string,React.ComponentType<{className?:string}>][]).map(([key,label,Icon])=>{const active=tab===key;return <button key={key} type="button" aria-current={active?'page':undefined} onClick={()=>{setTab(key);setMessage('');}} className={`relative flex flex-1 flex-col items-center justify-center py-1 transition active:scale-90 ${active?'font-bold text-amber-400':'font-medium text-zinc-500'}`}>{active&&<span className="absolute -top-1 h-1 w-8 rounded-full bg-gradient-to-r from-amber-400 to-yellow-500"/>}<Icon className={`h-5 w-5 ${active?'text-amber-400':'text-zinc-400'}`}/><span className="mt-0.5 text-[10px] leading-none tracking-tight">{label}</span></button>;})}</div>
  </nav>
 </div>;
};
