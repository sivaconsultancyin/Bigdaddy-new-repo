import React,{useCallback,useEffect,useState} from 'react';
import {ApiClient} from '../../api/client';
import {RefreshCw,Trophy,X,Wallet} from 'lucide-react';
import {useVisiblePolling} from '../../hooks/useVisiblePolling';
import {BetResultNotification, useBetResultNotification} from '../../hooks/useBetResultNotification';
type Match={id:string;teamA:string;teamB:string;matchDate:string;startTime:string;durationMinutes:number;status:string;teamAScore:number;teamBScore:number;updatedAt?:string};
type Market={back_odds_a:number;lay_odds_a:number;back_odds_b:number;lay_odds_b:number;back_odds_draw:number;lay_odds_draw:number;betting_open:boolean};
const money=(v:number)=>Number(v||0).toFixed(2);
const LiveBetCard:React.FC<{match:Match}>=({match})=>{
 const [market,setMarket]=useState<Market|null>(null),[loading,setLoading]=useState(true);
 const [selection,setSelection]=useState<'A'|'B'|'DRAW'|null>(null),[side,setSide]=useState<'BACK'|'LAY'|null>(null);
 const [amount,setAmount]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[balance,setBalance]=useState<string|null>(null);
 const {betResult,notifyBetResult}=useBetResultNotification();
 const load=useCallback(async()=>{try{const r=await ApiClient.getFootballMarket(match.id);setMarket(r.market);}catch{}finally{setLoading(false);}},[match.id]);
 useEffect(()=>{void load();},[load]);
 useVisiblePolling(load,10000);
 const oddsFor=(pick:'A'|'B'|'DRAW',s:'BACK'|'LAY')=>{if(!market)return 0;const k=pick==='A'?'a':pick==='B'?'b':'draw';return Number((market as any)[s==='BACK'?`back_odds_${k}`:`lay_odds_${k}`]||0);};
 const openBet=(pick:'A'|'B'|'DRAW',s:'BACK'|'LAY')=>{setSelection(pick);setSide(s);setAmount('');setMessage('');};
 const place=async()=>{if(!selection||!side||!/^\d+(?:\.\d{1,2})?$/.test(amount)||Number(amount)<=0){setMessage('Enter a valid stake amount.');return;}
  setBusy(true);setMessage('');try{const result:any=await ApiClient.placeFootballBet(match.id,{selection,side,amount});notifyBetResult(true);setBalance(result.balance==null?null:String(result.balance));setMessage('Bet placed successfully.');setSelection(null);setSide(null);setAmount('');await load();}
  catch(e:any){notifyBetResult(false);setMessage(e.message||'Bet failed');}finally{setBusy(false);}};
 const pickLabel=selection==='A'?match.teamA:selection==='B'?match.teamB:'Draw';
 const odds=selection&&side?oddsFor(selection,side):0,stake=Number(amount||0);
 const liability=side==='LAY'?stake*(odds-1):stake,potential=side==='BACK'?stake*odds:stake;
 return <article className="rounded-xl border border-zinc-800 bg-zinc-900 p-3 space-y-3">
  <BetResultNotification result={betResult}/>
  <div className="mb-1 flex justify-between text-[9px] text-zinc-400"><span>{match.matchDate} · {match.startTime} IST</span><span className="text-rose-300 font-bold">LIVE</span></div>
  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center"><span className="text-xs font-bold">{match.teamA}</span><strong className="text-xl tabular-nums">{match.teamAScore} - {match.teamBScore}</strong><span className="text-xs font-bold">{match.teamB}</span></div>
  <div className="text-[10px] font-black text-emerald-200">MATCH WINNER · BACK / LAY</div>
  {loading?<p className="text-[10px] text-zinc-500">Loading odds…</p>:!market?<p className="text-[10px] text-zinc-500">Admin odds not set yet.</p>:!market.betting_open?<p className="text-[10px] text-amber-300">Betting is closed.</p>:<div className="space-y-2">{([['A',match.teamA],['B',match.teamB],['DRAW','Draw']] as const).map(([pick,label])=><div key={pick} className="grid grid-cols-[1fr_1fr_1fr] items-center gap-2"><span className="truncate text-[10px] font-semibold">{label}</span><button onClick={()=>openBet(pick,'BACK')} className="rounded-lg border border-sky-400/40 bg-sky-500/10 py-2 text-[10px] font-bold text-sky-200">Back {oddsFor(pick,'BACK').toFixed(2)}</button><button onClick={()=>openBet(pick,'LAY')} className="rounded-lg border border-pink-400/40 bg-pink-500/10 py-2 text-[10px] font-bold text-pink-200">Lay {oddsFor(pick,'LAY').toFixed(2)}</button></div>)}</div>}
  {balance!==null&&<p className="flex items-center gap-1 text-[10px] text-zinc-400"><Wallet className="h-3 w-3"/>Main Wallet after bet: {balance}</p>}
  {selection&&side&&<div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/70 p-3 sm:items-center"><div className="w-full max-w-[420px] rounded-2xl border border-zinc-700 bg-zinc-950 p-4 shadow-2xl space-y-3"><div className="flex items-center justify-between"><div><h3 className="text-sm font-black text-white">Place {side} Bet</h3><p className="text-[10px] text-zinc-400">{pickLabel} · Odds {odds.toFixed(2)}</p></div><button onClick={()=>{setSelection(null);setSide(null);}} className="rounded-lg border border-zinc-700 p-2"><X className="h-4 w-4"/></button></div><label className="block text-[10px] text-zinc-400">Stake amount (Main Wallet)<input className="mt-1 w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-white" type="number" min="0.01" max="100000" step="0.01" inputMode="decimal" placeholder="Enter amount" value={amount} onChange={e=>setAmount(e.target.value)}/></label><div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-900 p-3 text-[10px]"><div><span className="text-zinc-500">Liability to lock</span><p className="font-bold text-white">{money(liability)}</p></div><div><span className="text-zinc-500">Potential return</span><p className="font-bold text-emerald-300">{money(potential)}</p></div></div><p className="text-[9px] text-zinc-500">{side==='LAY'?'Lay: liability = stake × (odds − 1).':'Back: stake is locked; return = stake × odds.'} Odds are fixed at the time the bet is placed.</p>{message&&<p className="text-[10px] text-amber-300">{message}</p>}<button disabled={busy||!amount||stake<=0} onClick={()=>void place()} className="w-full rounded-xl bg-emerald-400 py-3 text-xs font-black text-zinc-950 disabled:opacity-50">{busy?'Placing…':'Confirm Bet'}</button></div></div>}
 </article>;
};
export const FootballLiveScores:React.FC=()=>{
 const [matches,setMatches]=useState<Match[]>([]),[loading,setLoading]=useState(true);
 const load=useCallback(async()=>{try{const r=await ApiClient.getFootballMatches();setMatches(r.matches||[]);}finally{setLoading(false);}},[]);
 useEffect(()=>{void load().catch(()=>setLoading(false));},[load]);
 useVisiblePolling(load,15000);
 const live=matches.filter(m=>m.status==='LIVE'),upcoming=matches.filter(m=>m.status==='UPCOMING'),completed=matches.filter(m=>m.status==='COMPLETED');
 const card=(m:Match)=><article key={m.id} className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><div className="mb-2 flex justify-between text-[9px] text-zinc-400"><span>{m.matchDate} · {m.startTime} IST</span><span>{m.status}</span></div><div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center"><span className="text-xs font-bold">{m.teamA}</span><strong className="text-xl tabular-nums">{m.teamAScore} - {m.teamBScore}</strong><span className="text-xs font-bold">{m.teamB}</span></div><p className="mt-2 text-center text-[9px] text-zinc-500">{m.durationMinutes} minute match</p></article>;
 return <div className="w-full min-w-0 space-y-3 px-3 py-3 pb-6 text-zinc-100"><div className="flex items-center justify-between"><div className="flex items-center gap-2"><Trophy className="h-5 w-5 text-emerald-300"/><h1 className="text-sm font-black text-emerald-200">Football</h1></div><button onClick={()=>void load()} className="rounded-lg border border-zinc-700 p-2"><RefreshCw className="h-4 w-4"/></button></div>{loading&&<p className="text-xs text-zinc-500">Loading matches…</p>}<section className="space-y-2"><h2 className="text-xs font-black text-rose-300">LIVE MATCHES</h2>{live.length?live.map(m=><LiveBetCard key={m.id} match={m}/>):<p className="text-xs text-zinc-500">No live matches.</p>}</section><section className="space-y-2"><h2 className="text-xs font-black text-amber-200">UPCOMING MATCHES</h2>{upcoming.length?upcoming.map(card):<p className="text-xs text-zinc-500">No upcoming matches.</p>}</section><section className="space-y-2"><h2 className="text-xs font-black text-zinc-400">RESULTS</h2>{completed.slice(0,10).map(card)}</section></div>;
};
