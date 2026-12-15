import React,{useEffect,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Settings2} from 'lucide-react';
type MarketKey='MATCH_ODDS'|'BOOKMAKER'|'TOSS'|'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS';
type Odds={backA:string;layA:string;backB:string;layB:string;open:boolean};
type Fancy={yesScore:string;noScore:string;yesBack:string;yesLay:string;noBack:string;noLay:string;open:boolean};
const blank=():Odds=>({backA:'2.00',layA:'2.02',backB:'2.00',layB:'2.02',open:false});
const fancyBlank=():Fancy=>({yesScore:'0',noScore:'0',yesBack:'2.00',yesLay:'2.02',noBack:'2.00',noLay:'2.02',open:false});
const fancyKeys:MarketKey[]=['FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'];
const isFancyMarket=(key:MarketKey):key is 'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS'=>fancyKeys.includes(key);
const fancyLabels:Record<string,string>={FANCY_6_OVERS:'6 Overs',FANCY_10_OVERS:'10 Overs',FANCY_15_OVERS:'15 Overs',FANCY_20_OVERS:'20 Overs'};
export const CricketVirtualTokenAdmin:React.FC=()=>{
 const [matches,setMatches]=useState<any[]>([]),[matchId,setMatchId]=useState('');
 const [marketType,setMarketType]=useState<MarketKey>('MATCH_ODDS');
 const [values,setValues]=useState<Record<'MATCH_ODDS'|'BOOKMAKER'|'TOSS',Odds>>({MATCH_ODDS:blank(),BOOKMAKER:blank(),TOSS:blank()});
 const [fancy,setFancy]=useState<Record<string,Fancy>>({FANCY_6_OVERS:fancyBlank(),FANCY_10_OVERS:fancyBlank(),FANCY_15_OVERS:fancyBlank(),FANCY_20_OVERS:fancyBlank()});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const load=async()=>{try{const m=await ApiClient.getCricketMatches();setMatches(m.matches||[]);}catch(e:any){setMessage(e.message||'Unable to load cricket admin');}};
 useEffect(()=>{void load();},[]);
 useEffect(()=>{if(!matchId)return;void ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market').then((r:any)=>{
  const m=r.market||{};
  setValues({
   MATCH_ODDS:{backA:String(m.back_odds_a??m.odds_a??'2.00'),layA:String(m.lay_odds_a??'2.02'),backB:String(m.back_odds_b??m.odds_b??'2.00'),layB:String(m.lay_odds_b??'2.02'),open:Boolean(m.betting_open)},
   BOOKMAKER:{backA:String(m.bookmaker_back_odds_a??'2.00'),layA:String(m.bookmaker_lay_odds_a??'2.02'),backB:String(m.bookmaker_back_odds_b??'2.00'),layB:String(m.bookmaker_lay_odds_b??'2.02'),open:Boolean(m.bookmaker_betting_open)},
   TOSS:{backA:String(m.toss_back_odds_a??'2.00'),layA:String(m.toss_lay_odds_a??'2.02'),backB:String(m.toss_back_odds_b??'2.00'),layB:String(m.toss_lay_odds_b??'2.02'),open:Boolean(m.toss_betting_open)}
  });
  setFancy({
   FANCY_6_OVERS:{yesScore:String(m.fancy_6_yes_score??'0'),noScore:String(m.fancy_6_no_score??'0'),yesBack:String(m.fancy_6_yes_back_odds??m.fancy_6_yes_odds??'2.00'),yesLay:String(m.fancy_6_yes_lay_odds??m.fancy_6_yes_odds??'2.02'),noBack:String(m.fancy_6_no_back_odds??m.fancy_6_no_odds??'2.00'),noLay:String(m.fancy_6_no_lay_odds??m.fancy_6_no_odds??'2.02'),open:Boolean(m.fancy_6_betting_open)},
   FANCY_10_OVERS:{yesScore:String(m.fancy_10_yes_score??'0'),noScore:String(m.fancy_10_no_score??'0'),yesBack:String(m.fancy_10_yes_back_odds??m.fancy_10_yes_odds??'2.00'),yesLay:String(m.fancy_10_yes_lay_odds??m.fancy_10_yes_odds??'2.02'),noBack:String(m.fancy_10_no_back_odds??m.fancy_10_no_odds??'2.00'),noLay:String(m.fancy_10_no_lay_odds??m.fancy_10_no_odds??'2.02'),open:Boolean(m.fancy_10_betting_open)},
   FANCY_15_OVERS:{yesScore:String(m.fancy_15_yes_score??'0'),noScore:String(m.fancy_15_no_score??'0'),yesBack:String(m.fancy_15_yes_back_odds??m.fancy_15_yes_odds??'2.00'),yesLay:String(m.fancy_15_yes_lay_odds??m.fancy_15_yes_odds??'2.02'),noBack:String(m.fancy_15_no_back_odds??m.fancy_15_no_odds??'2.00'),noLay:String(m.fancy_15_no_lay_odds??m.fancy_15_no_odds??'2.02'),open:Boolean(m.fancy_15_betting_open)},
   FANCY_20_OVERS:{yesScore:String(m.fancy_20_yes_score??'0'),noScore:String(m.fancy_20_no_score??'0'),yesBack:String(m.fancy_20_yes_back_odds??m.fancy_20_yes_odds??'2.00'),yesLay:String(m.fancy_20_yes_lay_odds??m.fancy_20_yes_odds??'2.02'),noBack:String(m.fancy_20_no_back_odds??m.fancy_20_no_odds??'2.00'),noLay:String(m.fancy_20_no_lay_odds??m.fancy_20_no_odds??'2.02'),open:Boolean(m.fancy_20_betting_open)}
  });
 }).catch((e:any)=>setMessage(e.message||'Could not load odds'));},[matchId]);
 const selected=matches.find(m=>m.id===matchId),isFancy=isFancyMarket(marketType);
 const v=isFancy?fancy[marketType]:values[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'];
 const set=(key:keyof Odds,value:string|boolean)=>setValues(prev=>({...prev,[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS']:{...prev[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'],[key]:value}}));
 const setFancyField=(key:keyof Fancy,value:string|boolean)=>setFancy(prev=>({...prev,[marketType as 'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS']:{...prev[marketType as 'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS'],[key]:value}}));
 const save=async()=>{
  if(!matchId)return;
  setBusy(true);setMessage('');
  try{
   if(isFancy){
    const f=fancy[marketType],yes=Number(f.yes),no=Number(f.no);
    if(!scores.every(n=>Number.isFinite(n)&&n>=0&&n<=100000)||!prices.every(n=>Number.isFinite(n)&&n>=1.01&&n<=1000)){setMessage('Score 0–100000; Back/Lay odds 1.01–1000 మధ్య ఉండాలి');return;}
    await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({marketType,yesScore:scores[0],noScore:scores[1],yesBackOdds:prices[0],yesLayOdds:prices[1],noBackOdds:prices[2],noLayOdds:prices[3],bettingOpen:f.open})});
   }else{
    const o=values[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'],nums=[o.backA,o.layA,o.backB,o.layB].map(Number);
    if(!nums.every(n=>Number.isFinite(n)&&n>=1.01&&n<=1000)||Number(o.layA)<Number(o.backA)||Number(o.layB)<Number(o.backB)){setMessage('Odds 1.01–1000 ఉండాలి; Lay odds Back కంటే తక్కువ ఉండకూడదు');return;}
    await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({marketType,backOddsA:nums[0],layOddsA:nums[1],backOddsB:nums[2],layOddsB:nums[3],bettingOpen:o.open})});
   }
   setMessage((isFancy?fancyLabels[marketType]:marketType)+' odds saved');
  }catch(e:any){setMessage(e.message||'Could not save odds');}finally{setBusy(false);}
 };
 const settle=async(outcome:'A'|'B'|'VOID')=>{
  if(!selected)return;
  if(marketType==='TOSS'&&!selected.tossWinner){setMessage('Toss result first update cheyyali');return;}
  if(marketType!=='TOSS'&&selected.status!=='COMPLETED'&&selected.status!=='ABANDONED'){setMessage('Match complete ayyaka market settle cheyyali');return;}
  const expected=marketType==='TOSS'?(selected.tossWinner===selected.teamA?'A':'B'):outcome;
  if(marketType==='TOSS'&&outcome!=='VOID'&&outcome!==expected){setMessage('Toss result recorded winner tho match avvali');return;}
  if(!window.confirm((isFancy?fancyLabels[marketType]:marketType)+' open bets settle cheyyala?'))return;
  setBusy(true);try{const r:any=await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/settle',{method:'POST',body:JSON.stringify({marketType,outcome})});setMessage(marketType+': '+r.settled+' bets settled · '+r.won+' won · '+r.lost+' lost · '+r.refunded+' refunded');}catch(e:any){setMessage(e.message||'Settlement failed');}finally{setBusy(false);}
 };
 const input='w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white';
 const field=(label:string,key:keyof Odds)=><label className="text-[10px] text-zinc-400">{label}<input className={input} inputMode="decimal" value={String(values[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'][key])} onChange={e=>set(key,e.target.value)}/></label>;
 return <section className="space-y-3 rounded-xl border border-sky-500/25 bg-zinc-900/70 p-3">
  <div className="flex items-center gap-2"><Settings2 className="h-4 w-4 text-sky-300"/><b className="text-xs text-sky-200">Cricket Manual Odds & Settlement</b></div>
  <p className="text-[10px] text-zinc-400">Fancy YES / NO odds కూడా ఇక్కడే set చేయండి. Player Main Wallet virtual tokens మాత్రమే ఉపయోగిస్తారు.</p>
  <select className={input} value={matchId} onChange={e=>setMatchId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select>
  {selected&&<>
   <div className="grid grid-cols-2 gap-1">{(['MATCH_ODDS','BOOKMAKER','TOSS',...fancyKeys] as MarketKey[]).map(k=><button key={k} type="button" onClick={()=>setMarketType(k)} className={'rounded-lg px-1 py-2 text-[10px] font-bold '+(marketType===k?'bg-sky-500 text-black':'bg-zinc-800 text-zinc-300')}>{fancyLabels[k]|| (k==='MATCH_ODDS'?'Match Odds':k==='BOOKMAKER'?'Bookmaker':'Toss')}</button>)}</div>
   <div className="rounded-lg border border-zinc-800 p-3"><b className="text-xs">{fancyLabels[marketType]?'Fancy · '+fancyLabels[marketType]:marketType==='MATCH_ODDS'?'Match Odds':marketType==='BOOKMAKER'?'Bookmaker 0 Commission':'To Win The Toss'}</b>
    {isFancy?<div className="mt-2 grid grid-cols-2 gap-2">
      <label className="text-[10px] text-zinc-400">YES Score Line<input className={input} inputMode="decimal" value={fancy[marketType].yesScore} onChange={e=>setFancyField('yesScore',e.target.value)}/></label><label className="text-[10px] text-zinc-400">NO Score Line<input className={input} inputMode="decimal" value={fancy[marketType].noScore} onChange={e=>setFancyField('noScore',e.target.value)}/></label><label className="text-[10px] text-zinc-400">YES Back Odds<input className={input} inputMode="decimal" value={fancy[marketType].yesBack} onChange={e=>setFancyField('yesBack',e.target.value)}/></label><label className="text-[10px] text-zinc-400">YES Lay Odds<input className={input} inputMode="decimal" value={fancy[marketType].yesLay} onChange={e=>setFancyField('yesLay',e.target.value)}/></label><label className="text-[10px] text-zinc-400">NO Back Odds<input className={input} inputMode="decimal" value={fancy[marketType].noBack} onChange={e=>setFancyField('noBack',e.target.value)}/></label><label className="text-[10px] text-zinc-400">NO Lay Odds<input className={input} inputMode="decimal" value={fancy[marketType].noLay} onChange={e=>setFancyField('noLay',e.target.value)}/></label>
      <label className="text-[10px] text-zinc-400">NO Odds<input className={input} inputMode="decimal" value={fancy[marketType].no} onChange={e=>setFancyField('no',e.target.value)}/></label>
     </div>:<div className="mt-2 grid grid-cols-2 gap-2">{field(selected.teamA+' Back','backA')}{field(selected.teamA+' Lay','layA')}{field(selected.teamB+' Back','backB')}{field(selected.teamB+' Lay','layB')}</div>}
    <label className="mt-3 flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={Boolean(v.open)} onChange={e=>isFancy?setFancyField('open',e.target.checked):set('open',e.target.checked)}/> {isFancy?'Fancy betting open':marketType+' betting open'}</label>
    <button disabled={busy} onClick={()=>void save()} className="mt-3 w-full rounded-lg bg-sky-500 py-2 text-xs font-black text-black disabled:opacity-50">{busy?'Saving…':'Save '+(fancyLabels[marketType]||marketType)+' Odds'}</button>
   </div>
   {marketType==='TOSS'&&selected.tossWinner&&<p className="text-[10px] text-emerald-300">Recorded toss winner: {selected.tossWinner}</p>}
   <div className="grid grid-cols-3 gap-1"><button disabled={busy} onClick={()=>void settle('A')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{isFancy?'YES':selected.teamA+' Won'}</button><button disabled={busy} onClick={()=>void settle('B')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{isFancy?'NO':selected.teamB+' Won'}</button><button disabled={busy} onClick={()=>void settle('VOID')} className="rounded-lg bg-amber-500/15 p-2 text-[10px] font-bold text-amber-200">Void / Refund</button></div>
   <p className="text-[9px] text-zinc-500">Fancy settlement: YES / NO / Void. Match result settlement is separate for each market.</p>
  </>}
  {message&&<p className="text-[10px] text-amber-200">{message}</p>}
 </section>;
};
