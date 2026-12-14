import React,{useEffect,useMemo,useState} from 'react';
import {ArrowLeft,Clock,RefreshCw,ShieldCheck} from 'lucide-react';
import {ApiClient} from '../../api/client';

type Match={
 id:string;teamA:string;teamB:string;tournament?:string;format:string;
 matchCategory?:'INTERNATIONAL'|'DOMESTIC';status:string;runs:number;wickets:number;
 legalBalls:number;currentInnings:number;oversLimit:number;matchDate?:string;startTime?:string;
 venue?:string;teamAPlayers?:string[];teamBPlayers?:string[];teamASquad?:string[];teamBSquad?:string[];
 teamACaptain?:string;teamBCaptain?:string;teamAWicketkeeper?:string;teamBWicketkeeper?:string;
 tossWinner?:string|null;tossDecision?:'BAT'|'BOWL'|null;target?:number|null;battingTeam?:string|null;bowlingTeam?:string|null;
};
type Market={back_odds_a:number;lay_odds_a:number;back_odds_b:number;lay_odds_b:number;betting_open:boolean;odds_source?:string;probability_a?:number;updated_at?:string};
type Pick={selection:'A'|'B';side:'BACK'|'LAY';odds:number};
const overText=(n:number)=>String(Math.floor((n||0)/6))+'.'+String((n||0)%6);
const countdown=(date?:string,time?:string,now=Date.now())=>{
 if(!date||!time)return 'Start time TBC';
 const target=new Date(date+'T'+time.slice(0,5)+':00+05:30').getTime();
 if(!Number.isFinite(target))return 'Start time TBC';
 const left=target-now;if(left<=0)return 'Starting now';
 const d=Math.floor(left/86400000),h=Math.floor(left%86400000/3600000),m=Math.floor(left%3600000/60000),s=Math.floor(left%60000/1000);
 return d?d+'d '+h+'h '+m+'m '+s+'s':h+'h '+m+'m '+s+'s';
};
const money=(v:any)=>Number(v||0).toFixed(2);

export const CricketVirtualTokenBetting:React.FC=()=>{
 const [matches,setMatches]=useState<Match[]>([]);
 const [selectedId,setSelectedId]=useState('');
 const [market,setMarket]=useState<Market|null>(null);
 const [pick,setPick]=useState<Pick|null>(null);
 const [amount,setAmount]=useState('');
 const [bets,setBets]=useState<any[]>([]);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [now,setNow]=useState(Date.now());
 const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);

 useEffect(()=>{const t=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(t);},[]);
 const load=async()=>{
  try{const m=await ApiClient.getCricketMatches();setMatches(m.matches||[]);}
  catch(e:any){setMessage(e.message||'Could not load Cricket matches');}
 };
 const loadSelected=async()=>{
  if(!selectedId)return;
  try{
   const [m,b]=await Promise.all([
    ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/market'),
    ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/bets')
   ]);
   setMarket(m.market||null);setBets(b.bets||[]);
  }catch(e:any){setMessage(e.message||'Could not refresh match market');}
 };
 useEffect(()=>{void load();const t=window.setInterval(()=>void load(),7000);return()=>window.clearInterval(t);},[]);
 useEffect(()=>{setMarket(null);setPick(null);setAmount('');setMessage('');void loadSelected();if(!selectedId)return;const t=window.setInterval(()=>void loadSelected(),5000);return()=>window.clearInterval(t);},[selectedId]);

 const choose=(selection:'A'|'B',side:'BACK'|'LAY')=>{
  if(!market)return;
  const odds=Number(selection==='A'?(side==='BACK'?market.back_odds_a:market.lay_odds_a):(side==='BACK'?market.back_odds_b:market.lay_odds_b));
  if(!Number.isFinite(odds)||odds<1.01)return;
  setPick({selection,side,odds});setMessage('');
 };
 const stake=Number(amount)||0;
 const liability=pick?.side==='LAY'?stake*(pick.odds-1):stake;
 const potential=pick?.side==='LAY'?stake:stake*Number(pick?.odds||0);
 const place=async()=>{
  if(!selected||!market?.betting_open||!pick)return;
  if(!Number.isFinite(stake)||stake<=0||stake>100000||!/^\d+(?:\.\d{1,2})?$/.test(amount)){
   setMessage('Enter a valid amount (up to 2 decimals)');return;
  }
  if(liability>100000){setMessage('Required liability exceeds the 100,000 token limit');return;}
  setBusy(true);setMessage('');
  try{
   await ApiClient.request('/cricket/matches/'+encodeURIComponent(selected.id)+'/bets',{
    method:'POST',headers:{'Idempotency-Key':'CRICKET_BET_'+crypto.randomUUID()},
    body:JSON.stringify({selection:pick.selection,side:pick.side,amount})
   });
   setAmount('');setPick(null);await Promise.all([load(),loadSelected()]);setMessage('Bet placed successfully');
  }catch(e:any){setMessage(e.message||'Bet failed');}
  finally{setBusy(false);}
 };
 const teamCard=(team:'A'|'B',name:string)=>{
  const back=Number(team==='A'?market?.back_odds_a:market?.back_odds_b);
  const lay=Number(team==='A'?market?.lay_odds_a:market?.lay_odds_b);
  const fmt=(v:number)=>Number.isFinite(v)&&v>=1.01?v.toFixed(2):'—';
  return <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] items-stretch border-b border-zinc-200 bg-white text-black">
   <div className="flex items-center px-2 py-3 text-[clamp(14px,4vw,20px)] font-bold leading-tight">{name}</div>
   <button type="button" disabled={!market?.betting_open||!Number.isFinite(back)||back<1.01} onClick={()=>choose(team,'BACK')} className={'mx-[2px] my-1 flex min-h-[64px] flex-col items-center justify-center rounded-md bg-sky-400 px-1 py-2 text-black disabled:opacity-60 '+(pick?.selection===team&&pick.side==='BACK'?'ring-2 ring-sky-800':'')}>
    <span className="text-[clamp(17px,4.5vw,23px)] font-black leading-tight">{fmt(back)}</span><span className="mt-1 text-[clamp(10px,2.8vw,14px)] font-bold">—</span>
   </button>
   <button type="button" disabled={!market?.betting_open||!Number.isFinite(lay)||lay<1.01} onClick={()=>choose(team,'LAY')} className={'mx-[2px] my-1 flex min-h-[64px] flex-col items-center justify-center rounded-md bg-rose-300 px-1 py-2 text-black disabled:opacity-60 '+(pick?.selection===team&&pick.side==='LAY'?'ring-2 ring-rose-800':'')}>
    <span className="text-[clamp(17px,4.5vw,23px)] font-black leading-tight">{fmt(lay)}</span><span className="mt-1 text-[clamp(10px,2.8vw,14px)] font-bold">—</span>
   </button>
  </div>;
 };
 const marketHeader=(title:string)=><div className="flex items-center justify-between bg-cyan-600 px-2 py-2 text-white"><div className="flex items-center gap-2 text-[clamp(16px,4.5vw,22px)] font-black"><span className="rounded border border-white/50 px-1">▣</span>{title}</div><span className="rounded bg-zinc-300 px-3 py-1 text-sm font-bold text-zinc-700">Cashout</span></div>;
 return <div className="rounded-xl border border-zinc-700 bg-zinc-950/70 p-3">
   <div className="mb-3 text-sm font-black text-white">{name}</div>
   <div className="grid grid-cols-2 gap-2">
    <button type="button" disabled={!market?.betting_open} onClick={()=>choose(team,'BACK')} className={'rounded-lg border p-3 text-left '+(pick?.selection===team&&pick.side==='BACK'?'border-emerald-400 bg-emerald-500/10':'border-zinc-700 bg-zinc-900')}>
     <span className="block text-[10px] font-bold text-emerald-300">BACK</span><b className="mt-1 block text-xl text-white">{Number.isFinite(back)?back.toFixed(2):'—'}</b>
    </button>
    <button type="button" disabled={!market?.betting_open} onClick={()=>choose(team,'LAY')} className={'rounded-lg border p-3 text-left '+(pick?.selection===team&&pick.side==='LAY'?'border-rose-400 bg-rose-500/10':'border-zinc-700 bg-zinc-900')}>
     <span className="block text-[10px] font-bold text-rose-300">LAY</span><b className="mt-1 block text-xl text-white">{Number.isFinite(lay)?lay.toFixed(2):'—'}</b>
    </button>
   </div>
  </div>;
 };
 return <div className="mb-4 space-y-2">
  <div className="space-y-2">
   {matches.filter(m=>['SCHEDULED','LIVE','INNINGS_BREAK'].includes(m.status)||m.id===selectedId).map(m=><button type="button" key={m.id} onClick={()=>setSelectedId(m.id)} className="w-full rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 text-left">
    <div className="flex justify-between text-[9px] text-zinc-500"><span>{m.matchCategory==='DOMESTIC'?'Domestic':'International'} · {m.tournament||m.format}</span><b className={m.status==='LIVE'?'text-emerald-300':'text-amber-300'}>{m.status==='LIVE'?'● LIVE':m.status}</b></div>
    <div className="mt-1 text-sm font-bold text-zinc-100">{m.teamA} <span className="text-zinc-500">vs</span> {m.teamB}</div>
    {m.status==='SCHEDULED'?<div className="mt-1 flex items-center gap-2 text-lg font-black text-amber-300"><Clock className="h-4 w-4"/>{countdown(m.matchDate,m.startTime,now)}</div>:<div className="mt-1 text-lg font-black text-amber-300">{m.runs}/{m.wickets} <span className="text-[10px] text-zinc-400">({overText(m.legalBalls)} ov)</span></div>}
    <div className="text-[9px] text-zinc-500">{m.matchDate||''} · {m.startTime||''} IST · {m.venue||''} · Tap to open match</div>
   </button>)}
   {matches.filter(m=>['SCHEDULED','LIVE','INNINGS_BREAK'].includes(m.status)).length===0&&<p className="rounded-xl border border-zinc-800 p-4 text-center text-xs text-zinc-500">No upcoming or live Cricket matches.</p>}
  </div>
  {selected&&<div className="fixed inset-0 z-[90] overflow-y-auto bg-zinc-950 text-white">
   <div className="mx-auto min-h-full w-full max-w-3xl px-3 pb-8 pt-[max(12px,env(safe-area-inset-top))]">
    <button type="button" onClick={()=>setSelectedId('')} className="mb-3 inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-zinc-200"><ArrowLeft className="h-4 w-4"/> Back to Cricket</button>
    <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-zinc-900 to-zinc-950 p-4">
     <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400"><span>{selected.matchCategory==='DOMESTIC'?'Domestic':'International'} · {selected.tournament||selected.format} · {selected.oversLimit} overs</span><span className={selected.status==='LIVE'?'text-emerald-300':'text-amber-300'}>{selected.status==='LIVE'?'● LIVE':selected.status}</span></div>
     <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
      <div className="text-base font-black">{selected.teamA}</div><div className="text-xs font-bold text-zinc-500">VS</div><div className="text-base font-black">{selected.teamB}</div>
     </div>
     {selected.status==='SCHEDULED'?<div className="mt-4 rounded-xl bg-zinc-950 p-4 text-center"><div className="text-[10px] uppercase tracking-widest text-zinc-400">Match starts in</div><div className="mt-1 text-2xl font-black text-amber-300">{countdown(selected.matchDate,selected.startTime,now)}</div></div>:<div className="mt-4 rounded-xl bg-zinc-950 p-4 text-center"><div className="text-[10px] uppercase text-zinc-400">Live score · Innings {selected.currentInnings}</div><div className="mt-1 text-3xl font-black text-amber-300">{selected.runs}/{selected.wickets}</div><div className="text-xs text-zinc-400">{overText(selected.legalBalls)} overs {selected.target? ' · Target '+selected.target:''}</div><div className="mt-1 text-[10px] text-zinc-500">{selected.battingTeam?selected.battingTeam+' batting':''}</div></div>}
     <div className="mt-3 text-center text-[10px] text-zinc-400">{selected.matchDate||''} · {selected.startTime||''} IST · {selected.venue||'Venue TBC'}</div>
     {selected.tossWinner&&<div className="mt-2 text-center text-[10px] text-emerald-300">Toss: {selected.tossWinner} won · chose to {selected.tossDecision==='BAT'?'bat':'bowl'}</div>}
    </div>
    <div className="mt-3 overflow-hidden rounded-sm border border-zinc-300 bg-white text-black shadow">
         {marketHeader('Match Odds')}
     <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] items-center border-b border-zinc-200 bg-white px-1 py-1 text-[clamp(11px,3vw,15px)] font-bold text-zinc-600">
      <span>Min: 1.00 | Max: 100000.00</span><span className="rounded-t-md bg-sky-400 py-1 text-center text-black">Back</span><span className="rounded-t-md bg-rose-300 py-1 text-center text-black">Lay</span>
     </div>
     {teamCard('A',selected.teamA)}{teamCard('B',selected.teamB)}
     {market?.betting_open===false&&<div className="bg-zinc-200 py-2 text-center text-sm font-black text-rose-600">Suspended</div>}
     <div className="bg-white px-2 py-2 text-[10px] text-zinc-500">Odds are app-calculated estimates and update automatically. Values shown only when supplied by the match market.</div>
    </div>
    <div className="mt-3 overflow-hidden rounded-sm border border-zinc-300 bg-white text-black shadow">
         {marketHeader('Bookmaker 0 Commission')}
     <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] items-center bg-white px-1 py-1 text-[clamp(11px,3vw,15px)] font-bold text-zinc-600"><span>Min: 100.00 | Max: 100000.00</span><span className="bg-sky-400 py-1 text-center">Back</span><span className="bg-rose-300 py-1 text-center">Lay</span></div>
     {[selected.teamA,selected.teamB].map(team=><div key={team} className="grid min-h-[64px] grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] border-b border-zinc-200 bg-white"><div className="flex items-center px-2 text-[clamp(14px,4vw,20px)] font-bold">{team}</div><div className="m-[2px] rounded-md bg-zinc-200"/><div className="m-[2px] rounded-md bg-zinc-200"/></div>)}
     <div className="bg-zinc-200 py-2 text-center text-sm font-black text-rose-600">Bookmaker odds not available</div>
    </div>
    <div className="mt-3 overflow-hidden rounded-sm border border-zinc-300 bg-white text-black shadow">
         {marketHeader('To Win The Toss')}
     <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] items-center bg-white px-1 py-1 text-[clamp(11px,3vw,15px)] font-bold text-zinc-600"><span>Min: 100.00 | Max: 100000.00</span><span className="bg-sky-400 py-1 text-center">Back</span><span className="bg-rose-300 py-1 text-center">Lay</span></div>
     {[selected.teamA,selected.teamB].map(team=><div key={team} className="grid min-h-[64px] grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)_minmax(0,0.72fr)] border-b border-zinc-200 bg-white"><div className="flex items-center px-2 text-[clamp(14px,4vw,20px)] font-bold">{team}</div><div className="m-[2px] rounded-md bg-zinc-200"/><div className="m-[2px] rounded-md bg-zinc-200"/></div>)}
     <div className="bg-zinc-200 py-2 text-center text-sm font-black text-rose-600">Toss market not available</div>
    </div>
    <p className="mt-2 text-[10px] text-zinc-500">Only Match Odds are currently connected to the app market. Bookmaker and Toss sections are visual placeholders until their odds and bet-settlement APIs exist.</p>
    {pick&&<div className="mt-3 rounded-xl border border-sky-500/40 bg-sky-500/5 p-3">
     <div className="text-xs font-black">{pick.side} · {pick.selection==='A'?selected.teamA:selected.teamB} @ {pick.odds.toFixed(2)}</div>
     <label className="mt-3 block text-[10px] text-zinc-400">{pick.side==='LAY'?'Desired Lay profit (Tokens)':'Back stake (Tokens)'}</label>
     <input className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-3 text-base text-white" inputMode="decimal" placeholder="Enter amount" value={amount} onChange={e=>setAmount(e.target.value)}/>
     <div className="mt-2 space-y-1 text-[11px] text-zinc-300">
      {pick.side==='LAY'?<>
       <div className="flex justify-between"><span>Liability locked from Main Wallet</span><b className="text-rose-300">{money(liability)}</b></div>
       <div className="flex justify-between"><span>If Lay wins · profit</span><b className="text-emerald-300">{money(potential)}</b></div>
       <div className="flex justify-between"><span>Total credited if Lay wins (liability + profit)</span><b className="text-emerald-300">{money(liability+potential)}</b></div>
       <div className="flex justify-between"><span>If Lay loses · amount lost</span><b className="text-rose-300">{money(liability)}</b></div>
      </>:<>
       <div className="flex justify-between"><span>Stake deducted from Main Wallet</span><b>{money(stake)}</b></div>
       <div className="flex justify-between"><span>Total payout if Back wins (includes stake)</span><b className="text-emerald-300">{money(potential)}</b></div>
       <div className="flex justify-between"><span>Net profit if Back wins</span><b className="text-emerald-300">{money(Math.max(0,potential-stake))}</b></div>
       <div className="flex justify-between"><span>If Back loses · amount lost</span><b className="text-rose-300">{money(stake)}</b></div>
      </>}
     </div>
     <button type="button" disabled={busy||!amount||!market?.betting_open} onClick={()=>void place()} className="mt-3 w-full rounded-lg bg-emerald-400 px-3 py-3 text-sm font-black text-zinc-950 disabled:opacity-50">{busy?'Placing bet…':'Place Bet'}</button>
    </div>}
    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
     {(['A','B'] as const).map(team=><div key={team} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3"><h3 className="mb-2 text-xs font-black text-sky-200">{team==='A'?selected.teamA:selected.teamB} · Squad</h3>{(team==='A'?(selected.teamASquad||selected.teamAPlayers||[]):(selected.teamBSquad||selected.teamBPlayers||[])).map((p,i)=><div key={p+'-'+i} className="border-b border-zinc-800/70 py-1 text-[10px] text-zinc-300">{i+1}. {p}{(team==='A'?(selected.teamAPlayers||[]):(selected.teamBPlayers||[])).includes(p)?' · Playing XI':' · Reserve'}</div>)}</div>)}
    </div>
    <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3"><h3 className="mb-2 text-xs font-black">Your Bets</h3>{bets.length===0?<p className="text-[10px] text-zinc-500">No bets placed for this match.</p>:bets.map(b=><div key={b.id} className="flex flex-wrap justify-between gap-2 border-b border-zinc-800 py-2 text-[10px] text-zinc-300"><span>{b.bet_side||'BACK'} · {b.selection==='A'?selected.teamA:selected.teamB} · {money(b.stake)} @ {money(b.odds)}</span><b className={b.status==='WON'?'text-emerald-300':b.status==='LOST'?'text-rose-300':'text-amber-200'}>{b.status}</b></div>)}</div>
    {message&&<p className="mt-3 rounded-lg bg-zinc-900 p-3 text-xs text-amber-200">{message}</p>}
    <div className="mt-4 flex items-center justify-center gap-2 text-[9px] text-zinc-600"><ShieldCheck className="h-3 w-3"/> Virtual-token betting · Existing Main Wallet only</div>
   </div>
  </div>}
  {!selectedId&&message&&<p className="mt-2 text-[10px] text-amber-200">{message}</p>}
 </div>;
};
