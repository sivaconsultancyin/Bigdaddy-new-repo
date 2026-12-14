import React,{useEffect,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Settings2} from 'lucide-react';
type MarketKey='MATCH_ODDS'|'BOOKMAKER'|'TOSS';
type Odds={backA:string;layA:string;backB:string;layB:string;open:boolean};
const blank=():Odds=>({backA:'2.00',layA:'2.02',backB:'2.00',layB:'2.02',open:false});
export const CricketVirtualTokenAdmin:React.FC=()=>{
 const [matches,setMatches]=useState<any[]>([]),[matchId,setMatchId]=useState('');
 const [marketType,setMarketType]=useState<MarketKey>('MATCH_ODDS');
 const [values,setValues]=useState<Record<MarketKey,Odds>>({MATCH_ODDS:blank(),BOOKMAKER:blank(),TOSS:blank()});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const load=async()=>{try{const m=await ApiClient.getCricketMatches();setMatches(m.matches||[]);}catch(e:any){setMessage(e.message||'Unable to load cricket admin');}};
 useEffect(()=>{void load();},[]);
 useEffect(()=>{if(!matchId)return;void ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market').then((r:any)=>{
  const m=r.market||{};setValues({
   MATCH_ODDS:{backA:String(m.back_odds_a??m.odds_a??'2.00'),layA:String(m.lay_odds_a??'2.02'),backB:String(m.back_odds_b??m.odds_b??'2.00'),layB:String(m.lay_odds_b??'2.02'),open:Boolean(m.betting_open)},
   BOOKMAKER:{backA:String(m.bookmaker_back_odds_a??'2.00'),layA:String(m.bookmaker_lay_odds_a??'2.02'),backB:String(m.bookmaker_back_odds_b??'2.00'),layB:String(m.bookmaker_lay_odds_b??'2.02'),open:Boolean(m.bookmaker_betting_open)},
   TOSS:{backA:String(m.toss_back_odds_a??'2.00'),layA:String(m.toss_lay_odds_a??'2.02'),backB:String(m.toss_back_odds_b??'2.00'),layB:String(m.toss_lay_odds_b??'2.02'),open:Boolean(m.toss_betting_open)}
  });
 }).catch((e:any)=>setMessage(e.message||'Could not load odds'));},[matchId]);
 const selected=matches.find(m=>m.id===matchId),v=values[marketType];
 const set=(key:keyof Odds,value:string|boolean)=>setValues(prev=>({...prev,[marketType]:{...prev[marketType],[key]:value}}));
 const save=async()=>{if(!matchId)return;const nums=[v.backA,v.layA,v.backB,v.layB].map(Number);
  if(!nums.every(n=>Number.isFinite(n)&&n>=1.01&&n<=1000)||Number(v.layA)<Number(v.backA)||Number(v.layB)<Number(v.backB)){setMessage('Odds 1.01–1000 ఉండాలి; Lay odds Back కంటే తక్కువ ఉండకూడదు');return;}
  setBusy(true);setMessage('');try{await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({marketType,backOddsA:nums[0],layOddsA:nums[1],backOddsB:nums[2],layOddsB:nums[3],bettingOpen:v.open})});setMessage(marketType+' odds saved');}catch(e:any){setMessage(e.message||'Could not save odds');}finally{setBusy(false);}
 };
 const settle=async(outcome:'A'|'B'|'VOID')=>{if(!selected)return;
  if(marketType==='TOSS'&&!selected.tossWinner){setMessage('Toss result first update cheyyali');return;}
  if(marketType!=='TOSS'&&selected.status!=='COMPLETED'&&selected.status!=='ABANDONED'){setMessage('Match complete ayyaka settle cheyyali');return;}
  const expected=marketType==='TOSS'?(selected.tossWinner===selected.teamA?'A':'B'):outcome;
  if(marketType==='TOSS'&&outcome!=='VOID'&&outcome!==expected){setMessage('Toss result recorded winner tho match avvali');return;}
  if(!window.confirm(marketType+' open bets settle cheyyala?'))return;
  setBusy(true);try{const r:any=await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/settle',{method:'POST',body:JSON.stringify({marketType,outcome})});setMessage(marketType+': '+r.settled+' bets settled · '+r.won+' won · '+r.lost+' lost · '+r.refunded+' refunded');}catch(e:any){setMessage(e.message||'Settlement failed');}finally{setBusy(false);}
 };
 const input='w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white';
 const field=(label:string,key:keyof Odds)=><label className="text-[10px] text-zinc-400">{label}<input className={input} inputMode="decimal" value={String(v[key])} onChange={e=>set(key,e.target.value)}/></label>;
 return <section className="space-y-3 rounded-xl border border-sky-500/25 bg-zinc-900/70 p-3">
  <div className="flex items-center gap-2"><Settings2 className="h-4 w-4 text-sky-300"/><b className="text-xs text-sky-200">Cricket Manual Odds & Settlement</b></div>
  <p className="text-[10px] text-zinc-400">Squad/player selection betting kosam avasaram ledu. Player Main Wallet matrame use avutundi. Bet place ayina time odds bet record lo lock avutayi.</p>
  <select className={input} value={matchId} onChange={e=>setMatchId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select>
  {selected&&<>
   <div className="grid grid-cols-3 gap-1">{(['MATCH_ODDS','BOOKMAKER','TOSS'] as MarketKey[]).map(k=><button key={k} type="button" onClick={()=>setMarketType(k)} className={'rounded-lg px-1 py-2 text-[10px] font-bold '+(marketType===k?'bg-sky-500 text-black':'bg-zinc-800 text-zinc-300')}>{k==='MATCH_ODDS'?'Match Odds':k==='BOOKMAKER'?'Bookmaker':'Toss'}</button>)}</div>
   <div className="rounded-lg border border-zinc-800 p-3"><b className="text-xs">{marketType==='MATCH_ODDS'?'Match Odds':marketType==='BOOKMAKER'?'Bookmaker 0 Commission':'To Win The Toss'}</b>
    <div className="mt-2 grid grid-cols-2 gap-2">{field(selected.teamA+' Back','backA')}{field(selected.teamA+' Lay','layA')}{field(selected.teamB+' Back','backB')}{field(selected.teamB+' Lay','layB')}</div>
    <label className="mt-3 flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={v.open} onChange={e=>set('open',e.target.checked)}/> {marketType} betting open</label>
    <button disabled={busy} onClick={()=>void save()} className="mt-3 w-full rounded-lg bg-sky-500 py-2 text-xs font-black text-black disabled:opacity-50">{busy?'Saving…':'Save '+marketType+' Odds'}</button>
   </div>
   {marketType==='TOSS'&&selected.tossWinner&&<p className="text-[10px] text-emerald-300">Recorded toss winner: {selected.tossWinner}</p>}
   <div className="grid grid-cols-3 gap-1"><button disabled={busy} onClick={()=>void settle('A')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamA} Won</button><button disabled={busy} onClick={()=>void settle('B')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamB} Won</button><button disabled={busy} onClick={()=>void settle('VOID')} className="rounded-lg bg-amber-500/15 p-2 text-[10px] font-bold text-amber-200">Void / Refund</button></div>
   <p className="text-[9px] text-zinc-500">Match Odds / Bookmaker: match result. Toss: recorded toss winner. Settlement is separate for each market.</p>
  </>}
  {message&&<p className="text-[10px] text-amber-200">{message}</p>}
 </section>;
};
