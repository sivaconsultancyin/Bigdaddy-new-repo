import React,{useEffect,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Settings2} from 'lucide-react';
export const CricketVirtualTokenAdmin:React.FC=()=>{
 const [matches,setMatches]=useState<any[]>([]),[matchId,setMatchId]=useState('');
 const [oddsA,setOddsA]=useState('2.00'),[oddsB,setOddsB]=useState('2.00');
 const [open,setOpen]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const load=async()=>{try{const m=await ApiClient.getCricketMatches();setMatches(m.matches||[]);}catch(e:any){setMessage(e.message||'Unable to load cricket betting admin');}};
 useEffect(()=>{void load();},[]);
 useEffect(()=>{if(!matchId)return;void ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market').then((r:any)=>{if(r.market){setOddsA(String(r.market.odds_a));setOddsB(String(r.market.odds_b));setOpen(Boolean(r.market.betting_open));}}).catch(()=>{});},[matchId]);
 const selected=matches.find(m=>m.id===matchId);
 const setMarket=async()=>{if(!matchId)return;setBusy(true);try{await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({oddsA:Number(oddsA),oddsB:Number(oddsB),bettingOpen:open})});setMessage('Odds and betting status saved');}catch(e:any){setMessage(e.message||'Could not save odds');}finally{setBusy(false);}};
 const settle=async(outcome:'A'|'B'|'VOID')=>{if(!selected||selected.status!=='COMPLETED'&&selected.status!=='ABANDONED'){setMessage('Complete or abandon the match before settlement');return;}if(!window.confirm('Settle all virtual token bets for this match?'))return;setBusy(true);try{const r:any=await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/settle',{method:'POST',body:JSON.stringify({outcome})});setMessage('Settlement done: '+r.settled+' bets, '+r.won+' won, '+r.lost+' lost, '+r.refunded+' refunded');}catch(e:any){setMessage(e.message||'Settlement failed');}finally{setBusy(false);}};
 const input='w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white';
 return <section className="space-y-3 rounded-xl border border-sky-500/25 bg-zinc-900/70 p-3">
  <div className="flex items-center gap-2"><Settings2 className="h-4 w-4 text-sky-300"/><b className="text-xs text-sky-200">Cricket Virtual Token Controls</b></div>
  <p className="text-[10px] text-zinc-500">Players use their existing Main Wallet. No separate Cricket wallet or token issuing.</p>
  <div className="border-t border-zinc-800 pt-3 space-y-2"><b className="text-[10px] text-zinc-300">Match odds & settlement</b><select className={input} value={matchId} onChange={e=>setMatchId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select>
  {selected&&<><div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-zinc-400">{selected.teamA} Odds<input className={input} inputMode="decimal" value={oddsA} onChange={e=>setOddsA(e.target.value)}/></label><label className="text-[10px] text-zinc-400">{selected.teamB} Odds<input className={input} inputMode="decimal" value={oddsB} onChange={e=>setOddsB(e.target.value)}/></label></div><label className="flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={open} onChange={e=>setOpen(e.target.checked)}/> Betting open</label><button disabled={busy} onClick={()=>void setMarket()} className="w-full rounded-lg border border-sky-400/40 py-2 text-xs font-bold text-sky-200 disabled:opacity-50">Save Odds / Betting Status</button>
  {selected.status==='COMPLETED'||selected.status==='ABANDONED'?<div className="grid grid-cols-3 gap-1"><button disabled={busy} onClick={()=>void settle('A')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamA} Won</button><button disabled={busy} onClick={()=>void settle('B')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamB} Won</button><button disabled={busy} onClick={()=>void settle('VOID')} className="rounded-lg bg-amber-500/15 p-2 text-[10px] font-bold text-amber-200">Void / Refund</button></div>:<p className="text-[9px] text-zinc-500">Settlement unlocks after match is marked Completed or Abandoned.</p>}</>}
  </div>{message&&<p className="text-[10px] text-amber-200">{message}</p>}
 </section>;
};
