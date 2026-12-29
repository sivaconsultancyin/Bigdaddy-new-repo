import React,{useCallback,useEffect,useMemo,useState} from 'react';
import {ApiClient} from '../../api/client';
import {ArrowLeft,Clock,RefreshCw,Trophy,X} from 'lucide-react';
import {useVisiblePolling} from '../../hooks/useVisiblePolling';
import {useAuth} from '../../context/AuthContext';

const BettingWalletBar:React.FC=()=>{
 const {wallet,refreshWallet}=useAuth();
 const [refreshing,setRefreshing]=useState(false);
 const balance=useMemo(()=>{if(!wallet)return '0.00';const value=Number(wallet.balance);return Number.isFinite(value)?value.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}):String(wallet.balance);},[wallet?.balance]);
 const refresh=async()=>{setRefreshing(true);try{await refreshWallet();}finally{setRefreshing(false);}};
 return <div className="sticky top-0 z-[95] flex items-center justify-between border-b border-amber-500/20 bg-zinc-950/95 px-3 py-2 backdrop-blur-md"><span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Main Wallet Balance</span><div className="flex items-center gap-2"><b className="font-mono text-sm font-black tabular-nums text-amber-300">{balance} Tokens</b><button type="button" onClick={()=>void refresh()} aria-label="Refresh wallet balance" className="rounded p-1 text-zinc-400"><RefreshCw className={"h-3.5 w-3.5 "+(refreshing?'animate-spin text-amber-300':'')}/></button></div></div>;
};

import {BetResultNotification,useBetResultNotification} from '../../hooks/useBetResultNotification';

type Match={id:string;teamA:string;teamB:string;matchDate:string;startTime:string;durationMinutes:number;status:string;teamAScore:number;teamBScore:number;updatedAt?:string};
type Market={back_odds_a:number;lay_odds_a:number;back_odds_b:number;lay_odds_b:number;back_odds_draw:number;lay_odds_draw:number;betting_open:boolean};
type Selection='A'|'B'|'DRAW';
type Side='BACK'|'LAY';
const money=(v:number)=>Number(v||0).toFixed(2);
const presets=[1000,5000,10000,25000,50000,100000];

const FootballMatchDetail:React.FC<{match:Match;onBack:()=>void}>=({match,onBack})=>{
 const [market,setMarket]=useState<Market|null>(null),[loading,setLoading]=useState(true);
 const [selection,setSelection]=useState<Selection|null>(null),[side,setSide]=useState<Side|null>(null);
 const [amount,setAmount]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const {betResult,notifyBetResult}=useBetResultNotification();
 const load=useCallback(async()=>{try{const r=await ApiClient.getFootballMarket(match.id);setMarket(r.market||null);}catch{setMarket(null);}finally{setLoading(false);}},[match.id]);
 useEffect(()=>{void load();},[load]);
 useVisiblePolling(load,10000);
 const oddsFor=(pick:Selection,s:Side)=>{if(!market)return 0;const k=pick==='A'?'a':pick==='B'?'b':'draw';return Number((market as any)[s==='BACK'?`back_odds_${k}`:`lay_odds_${k}`]||0);};
 const openBet=(pick:Selection,s:Side)=>{const value=oddsFor(pick,s);if(!market?.betting_open||!Number.isFinite(value)||value<1.01)return;setSelection(pick);setSide(s);setAmount('');setMessage('');};
 const stake=Number(amount)||0,odds=selection&&side?oddsFor(selection,side):0;
 const liability=side==='LAY'?stake*Math.max(0,odds-1):stake;
 const potential=side==='BACK'?stake*odds:stake;
 const chosenName=selection==='A'?match.teamA:selection==='B'?match.teamB:'Draw';
 const preview=selection&&side&&/^\d+(?:\.\d{1,2})?$/.test(amount)&&stake>0;
 const previewFor=(pick:Selection)=>{if(!preview||!selection||!side)return null;const chosen=pick===selection;const positive=side==='BACK'?chosen:!chosen;const value=chosen?(side==='BACK'?stake*(odds-1):liability):stake;return <span className={'ml-1 shrink-0 whitespace-nowrap text-[10px] font-black tabular-nums '+(positive?'text-emerald-400':'text-rose-400')}>{positive?'+':'−'}{money(value)}</span>;};
 const place=async()=>{if(!selection||!side)return;if(!/^\d+(?:\.\d{1,2})?$/.test(amount)||stake<=0||stake>100000){setMessage('Valid stake amount enter cheyyandi');return;}if(liability>100000){setMessage('Liability limit exceeded');return;}setBusy(true);setMessage('');try{await ApiClient.placeFootballBet(match.id,{selection,side,amount});notifyBetResult(true);setSelection(null);setSide(null);setAmount('');setMessage('Bet placed successfully');await load();}catch(e:any){notifyBetResult(false);setMessage(e.message||'Bet failed');}finally{setBusy(false);}};
 const marketRow=(pick:Selection,label:string)=><div key={pick} className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] border-b border-zinc-800 bg-[#141416] text-white"><div className="flex min-w-0 items-center justify-between gap-1 px-1.5 py-2 text-[clamp(13px,3.6vw,17px)] font-bold"><span className="min-w-0 truncate">{label}</span>{previewFor(pick)}</div>{(['BACK','LAY'] as Side[]).map(s=>{const value=oddsFor(pick,s);return <button key={s} type="button" disabled={!market?.betting_open||!Number.isFinite(value)||value<1.01} onClick={()=>openBet(pick,s)} className={'mx-0 my-0.5 flex min-h-[30px] w-full justify-self-center items-center justify-center rounded-md px-0 py-0 text-white disabled:opacity-40 '+(s==='BACK'?'bg-sky-400':'bg-rose-300')}><b className="text-[clamp(12px,3vw,14px)] font-black">{value>=1.01?value.toFixed(2):'—'}</b></button>;})}</div>;
 return <div className="fixed inset-0 z-[90] overflow-y-auto bg-[#08090b] text-zinc-100"><div className="mx-auto min-h-full max-w-3xl bg-[#141416] px-0 pb-32 pt-[max(8px,env(safe-area-inset-top))]"><BettingWalletBar/>
  <button onClick={onBack} className="mb-1 ml-2 inline-flex items-center gap-2 rounded-md border border-zinc-700 px-2.5 py-1.5 text-[11px] font-bold text-zinc-200"><ArrowLeft className="h-4 w-4"/> Back</button>
  <div className="border-y border-zinc-800 bg-[#08090b]"><div className="grid grid-cols-[1fr_auto_1fr] items-center bg-[#1b1c1f] text-center text-white"><b className="truncate px-1.5 py-2 text-xs">{match.teamA}</b><div className="px-2 py-2"><b className="block text-lg tabular-nums">{match.teamAScore} - {match.teamBScore}</b><span className="text-xs text-zinc-300">Football</span></div><b className="truncate px-1.5 py-2 text-xs">{match.teamB}</b></div><div className="py-1.5 text-center text-xs font-extrabold text-amber-300">{match.status==='LIVE'?'LIVE MATCH':match.status==='UPCOMING'?'UPCOMING MATCH':match.status}</div><p className="pb-1 text-center text-[10px] text-zinc-400">{match.matchDate} · {match.startTime} IST</p></div>
  <div className="mt-2 grid grid-cols-2 text-center text-xs font-bold"><div className="bg-[#123b35] py-2 text-white">Market</div><div className="bg-[#1b1c1f] py-2 text-zinc-300">Match Winner</div></div>
  <div className="mt-2 overflow-hidden border-y border-zinc-800 bg-[#08090b]"><div className="bg-[#123b35] px-2 py-1.5 text-white"><b className="text-[clamp(14px,4vw,18px)] font-black">Match Odds</b></div><div className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] bg-[#141416] px-1 py-1 text-center text-[clamp(11px,3vw,15px)] font-bold text-zinc-300"><span className="text-left">Min 1 · Max 100000</span><span className="bg-sky-400 py-0.5 text-white">Back</span><span className="bg-rose-300 py-0.5 text-white">Lay</span></div>
  {loading?<p className="p-4 text-xs text-zinc-500">Loading odds…</p>:!market?<p className="p-4 text-xs text-zinc-500">Admin odds not set yet.</p>:<>{marketRow('A',match.teamA)}{marketRow('B',match.teamB)}{marketRow('DRAW','Draw')}{!market.betting_open&&<div className="bg-[#252629] py-2 text-center text-sm font-black text-rose-500">Suspended</div>}</>}</div>
  <BetResultNotification result={betResult}/>
  {message&&!selection&&<p className="mt-3 rounded-lg bg-zinc-900 p-3 text-xs text-amber-200">{message}</p>}
  {selection&&side&&<div className="fixed inset-x-2 bottom-2 z-[100] mx-auto max-w-2xl rounded-lg border border-sky-400/50 bg-zinc-900 p-3 text-white shadow-2xl"><div className="flex items-center justify-between"><b className="text-sm">{chosenName} · {side}</b><button onClick={()=>{setSelection(null);setSide(null);}} className="text-xs text-zinc-400">Close ✕</button></div><div className="mt-1 text-xs text-sky-200">{chosenName} @ {odds.toFixed(2)}</div><label className="mt-2 block text-[10px] text-zinc-400">Stake (Main Wallet)<input autoFocus className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-sm text-white" inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="Enter amount"/></label><div className="mt-1.5 grid grid-cols-3 gap-1.5">{presets.map(value=><button key={value} type="button" onClick={()=>setAmount(String(value))} className={'rounded-lg border px-2 py-2 text-xs font-extrabold '+(amount===String(value)?'border-emerald-400 bg-emerald-400/20 text-emerald-300':'border-zinc-700 bg-zinc-800 text-zinc-200')}>{value.toLocaleString('en-IN')}</button>)}</div><div className="mt-1.5 space-y-0.5 text-[10px] text-zinc-300"><div className="flex justify-between"><span>{side==='LAY'?'Liability locked':'Stake deducted'}</span><b>{money(liability)}</b></div><div className="flex justify-between"><span>{side==='LAY'?'Profit if Lay wins':'Total payout if Back wins'}</span><b className="text-emerald-300">{money(potential)}</b></div><div className="flex justify-between"><span>Net win amount</span><b className="text-emerald-300">{money(side==='LAY'?stake:potential-stake)}</b></div></div>{message&&<p className="mt-2 text-[10px] text-amber-300">{message}</p>}<button disabled={busy||!amount||stake<=0} onClick={()=>void place()} className="mt-2 w-full rounded-md bg-emerald-400 py-2.5 text-xs font-black text-zinc-950 disabled:opacity-50">{busy?'Placing…':'Place Bet'}</button></div>}
 </div></div>;
};

export const FootballLiveScores:React.FC=()=>{
 const [matches,setMatches]=useState<Match[]>([]),[loading,setLoading]=useState(true),[selected,setSelected]=useState<Match|null>(null);
 const load=useCallback(async()=>{try{const r=await ApiClient.getFootballMatches();setMatches(r.matches||[]);}finally{setLoading(false);}},[]);
 useEffect(()=>{void load().catch(()=>setLoading(false));},[load]);
 useEffect(()=>{
  let socket:WebSocket|null=null, retryTimer:number|undefined, disposed=false, retryDelay=1000;
  const connect=()=>{
   if(disposed)return;
   socket=new WebSocket(ApiClient.getWebSocketUrl());
   socket.onopen=()=>{retryDelay=1000;socket?.send(JSON.stringify({type:'subscribe',game:'football'}));};
   socket.onmessage=(event)=>{
    let message:any;try{message=JSON.parse(String(event.data));}catch{return;}
    const rows=message?.type==='football:matches'?message.matches
      :message?.type==='sync:init'&&message.game==='football'?message.matches:null;
    if(Array.isArray(rows))setMatches(rows as Match[]);
   };
   socket.onclose=()=>{if(disposed)return;retryTimer=window.setTimeout(connect,retryDelay);retryDelay=Math.min(retryDelay*2,15000);};
   socket.onerror=()=>socket?.close();
  };
  connect();
  return()=>{disposed=true;if(retryTimer!==undefined)window.clearTimeout(retryTimer);socket?.close();};
 },[]);
 const visible=useMemo(()=>matches.filter(m=>['LIVE','UPCOMING','COMPLETED'].includes(m.status)),[matches]);
 const live=visible.filter(m=>m.status==='LIVE'),upcoming=visible.filter(m=>m.status==='UPCOMING'),completed=visible.filter(m=>m.status==='COMPLETED');
 const matchButton=(m:Match)=><button key={m.id} onClick={()=>setSelected(m)} className="block w-full border-b border-zinc-800 bg-[#141416] px-2 py-1.5 text-left text-zinc-100 active:bg-[#202124]"><div className="flex items-center justify-between gap-2"><b className="text-[13px] font-extrabold">{m.teamA} v {m.teamB}</b>{m.status==='LIVE'?<span className="shrink-0 text-sm font-bold text-cyan-500"><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-green-500"/>Live Now</span>:<span className="text-[11px] font-bold text-zinc-500">{m.status==='UPCOMING'?'UPCOMING':'COMPLETED'}</span>}</div><div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400"><Clock className="h-4 w-4 shrink-0"/><span>{m.matchDate} {m.startTime} IST</span></div><div className="mt-0.5 text-[11px] font-bold text-zinc-300">{m.teamAScore} - {m.teamBScore}</div></button>;
 return <div className="w-full min-w-0 space-y-2 px-2 py-2 pb-4 text-zinc-100"><div className="flex items-center justify-between"><div className="flex items-center gap-2"><Trophy className="h-5 w-5 text-emerald-300"/><h1 className="text-sm font-black text-emerald-200">Football</h1></div><button onClick={()=>void load()} className="rounded-lg border border-zinc-700 p-2"><RefreshCw className="h-4 w-4"/></button></div>{loading&&<p className="text-xs text-zinc-500">Loading matches…</p>}<section className="space-y-0.5"><h2 className="px-1 text-[11px] font-black text-rose-300">LIVE MATCHES</h2>{live.length?live.map(matchButton):<p className="px-1 py-2 text-xs text-zinc-500">No live matches.</p>}</section><section className="space-y-0.5"><h2 className="px-1 text-[11px] font-black text-amber-200">UPCOMING MATCHES</h2>{upcoming.length?upcoming.map(matchButton):<p className="px-1 py-2 text-xs text-zinc-500">No upcoming matches.</p>}</section><section className="space-y-0.5"><h2 className="px-1 text-[11px] font-black text-zinc-400">RESULTS</h2>{completed.slice(0,10).map(matchButton)}</section>{selected&&<FootballMatchDetail match={selected} onBack={()=>setSelected(null)}/>}</div>;
};
