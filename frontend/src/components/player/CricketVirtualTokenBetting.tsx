import React,{useEffect,useMemo,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Coins,Trophy} from 'lucide-react';
type Match={id:string;teamA:string;teamB:string;tournament?:string;format:string;status:string;runs:number;wickets:number;legalBalls:number;currentInnings:number;oversLimit:number;matchDate?:string;startTime?:string};
const overText=(n:number)=>String(Math.floor((n||0)/6))+'.'+String((n||0)%6);
export const CricketVirtualTokenBetting:React.FC=()=>{
 const [matches,setMatches]=useState<Match[]>([]),[selectedId,setSelectedId]=useState(''),[market,setMarket]=useState<any>(null);
 const [balance,setBalance]=useState('0.00'),[amount,setAmount]=useState(''),[selection,setSelection]=useState<'A'|'B'>('A');
 const [bets,setBets]=useState<any[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);
 const load=async()=>{try{const [m,b]=await Promise.all([ApiClient.getCricketMatches(),ApiClient.request('/cricket/virtual-tokens/me')]);setMatches(m.matches||[]);setBalance(b.balance||'0.00');}catch(e:any){setMessage(e.message||'Could not load cricket tokens');}};
 const loadSelected=async()=>{if(!selectedId)return;try{const [m,b]=await Promise.all([ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/market'),ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/bets')]);setMarket(m.market);setBets(b.bets||[]);}catch{setMarket(null);setBets([]);}};
 useEffect(()=>{void load();const t=window.setInterval(()=>void load(),7000);return()=>window.clearInterval(t);},[]);
 useEffect(()=>{void loadSelected();if(!selectedId)return;const t=window.setInterval(()=>void loadSelected(),7000);return()=>window.clearInterval(t);},[selectedId]);
 const place=async()=>{if(!selected||!market?.betting_open)return;const stake=Number(amount);if(!Number.isFinite(stake)||stake<=0||!/^\\d+(?:\\.\\d{1,2})?$/.test(amount)){setMessage('Enter a valid token amount (up to 2 decimals)');return;}setBusy(true);setMessage('');try{await ApiClient.request('/cricket/matches/'+encodeURIComponent(selected.id)+'/bets',{method:'POST',headers:{'Idempotency-Key':'CRICKET_BET_'+crypto.randomUUID()},body:JSON.stringify({selection,amount})});setAmount('');await Promise.all([load(),loadSelected()]);setMessage('Virtual token bet placed successfully');}catch(e:any){setMessage(e.message||'Bet failed');}finally{setBusy(false);}};
 return <section className="mb-4 rounded-2xl border border-sky-500/25 bg-zinc-950 p-3.5 shadow-xl">
  <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2"><div className="flex items-center gap-2"><Trophy className="h-4 w-4 text-sky-300"/><h2 className="text-sm font-black text-sky-200">Cricket · Virtual Token Picks</h2></div><div className="flex items-center gap-1 text-xs font-bold text-amber-300"><Coins className="h-4 w-4"/>{balance} Tokens</div></div>
  <p className="mb-3 text-[10px] text-zinc-500">Virtual tokens only. They have no cash value and cannot be withdrawn or exchanged for money.</p>
  <div className="space-y-2">{matches.filter(m=>['SCHEDULED','LIVE','INNINGS_BREAK'].includes(m.status)).map(m=><button key={m.id} onClick={()=>setSelectedId(selectedId===m.id?'':m.id)} className={'w-full rounded-xl border p-3 text-left '+(selectedId===m.id?'border-sky-400/60 bg-sky-500/5':'border-zinc-800 bg-zinc-900/60')}>
   <div className="flex justify-between text-[9px] text-zinc-500"><span>{m.tournament||'Cricket'} · {m.format}</span><b className={m.status==='LIVE'?'text-emerald-300':'text-amber-300'}>{m.status}</b></div>
   <div className="mt-1 text-xs font-bold text-zinc-100">{m.teamA} vs {m.teamB}</div><div className="mt-1 text-lg font-black text-amber-300">{m.runs}/{m.wickets} <span className="text-[10px] text-zinc-400">({overText(m.legalBalls)} ov)</span></div>
   <div className="text-[9px] text-zinc-500">Innings {m.currentInnings} · {m.matchDate||''} {m.startTime||''} · Tap to open match</div>
  </button>)}</div>
  {selected&&<div className="mt-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
   <div className="text-sm font-black text-zinc-100">{selected.teamA} vs {selected.teamB}</div><div className="mt-1 text-2xl font-black text-amber-300">{selected.runs}/{selected.wickets} <span className="text-xs text-zinc-400">({overText(selected.legalBalls)} overs)</span></div>
   <div className="mt-2 grid grid-cols-2 gap-2"><button onClick={()=>setSelection('A')} className={'rounded-lg border p-2 text-xs font-bold '+(selection==='A'?'border-sky-400 text-sky-200':'border-zinc-700 text-zinc-400')}>{selected.teamA} · {market?.odds_a??'—'}</button><button onClick={()=>setSelection('B')} className={'rounded-lg border p-2 text-xs font-bold '+(selection==='B'?'border-sky-400 text-sky-200':'border-zinc-700 text-zinc-400')}>{selected.teamB} · {market?.odds_b??'—'}</button></div>
   {market?.betting_open&&selected.status!=='COMPLETED'?<div className="mt-2 space-y-2"><input className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white" inputMode="decimal" placeholder="Enter virtual tokens" value={amount} onChange={e=>setAmount(e.target.value)}/><div className="text-[10px] text-zinc-400">Potential return: <b className="text-emerald-300">{(Math.max(0,Number(amount)||0)*Number(selection==='A'?market.odds_a:market.odds_b)).toFixed(2)} Tokens</b> (includes stake)</div><button disabled={busy||!amount} onClick={()=>void place()} className="w-full rounded-lg bg-sky-400 px-3 py-2 text-xs font-black text-zinc-950 disabled:opacity-50">{busy?'Placing…':'Place Virtual Token Bet'}</button></div>:<p className="mt-2 text-[10px] text-amber-300">Betting is not open for this match.</p>}
   <div className="mt-3 border-t border-zinc-800 pt-2"><b className="text-[10px] text-zinc-300">Your bets</b>{bets.length===0?<p className="mt-1 text-[10px] text-zinc-500">No bets placed.</p>:bets.map(b=><div key={b.id} className="flex justify-between py-1 text-[10px] text-zinc-400"><span>{b.selection==='A'?selected.teamA:selected.teamB} · {b.stake} × {b.odds}</span><b className="text-zinc-200">{b.status}</b></div>)}</div>
  </div>}
  {message&&<p className="mt-2 text-[10px] text-amber-200">{message}</p>}
 </section>;
};
