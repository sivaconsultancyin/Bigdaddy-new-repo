import React,{useEffect,useState} from 'react';
import {ApiClient} from '../../api/client';
import {Settings2} from 'lucide-react';
type MarketKey='MATCH_ODDS'|'BOOKMAKER'|'TOSS'|'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS';
type Odds={backA:string;layA:string;backB:string;layB:string;open:boolean};
type Fancy={scoreLine:string;yesOdds:string;noOdds:string;open:boolean};
const blank=():Odds=>({backA:'2.00',layA:'2.02',backB:'2.00',layB:'2.02',open:false});
const fancyBlank=():Fancy=>({scoreLine:'0',yesOdds:'2.00',noOdds:'2.00',open:false});
const fancyKeys:MarketKey[]=['FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'];
const isFancyMarket=(key:MarketKey):key is 'FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS'=>fancyKeys.includes(key);
const fancyLabels:Record<string,string>={FANCY_6_OVERS:'6 Overs',FANCY_10_OVERS:'10 Overs',FANCY_15_OVERS:'15 Overs',FANCY_20_OVERS:'20 Overs'};
export const CricketVirtualTokenAdmin:React.FC<{initialMatchId?:string;onBack?:()=>void}>=({initialMatchId,onBack})=>{
 const [matches,setMatches]=useState<any[]>([]),[matchId,setMatchId]=useState(initialMatchId||'');
 const [marketType,setMarketType]=useState<MarketKey>('MATCH_ODDS');
 const [values,setValues]=useState<Record<'MATCH_ODDS'|'BOOKMAKER'|'TOSS',Odds>>({MATCH_ODDS:blank(),BOOKMAKER:blank(),TOSS:blank()});
 const [fancyInnings,setFancyInnings]=useState<1|2>(1);
 const [fancy,setFancy]=useState<Record<string,Fancy>>({FANCY_6_OVERS:fancyBlank(),FANCY_10_OVERS:fancyBlank(),FANCY_15_OVERS:fancyBlank(),FANCY_20_OVERS:fancyBlank()});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [marginPercent,setMarginPercent]=useState<Record<MarketKey,string>>({MATCH_ODDS:'2.5',BOOKMAKER:'2.5',TOSS:'2.5',FANCY_6_OVERS:'2.5',FANCY_10_OVERS:'2.5',FANCY_15_OVERS:'2.5',FANCY_20_OVERS:'2.5'});
 const load=async()=>{try{const m=await ApiClient.getCricketMatches();const rows=Array.isArray(m.matches)?m.matches:[];if(initialMatchId){let selected=rows.find((row:any)=>String(row.id)===String(initialMatchId));if(!selected){const detail:any=await ApiClient.getCricketMatch(String(initialMatchId));selected=detail?.match||null;if(selected)rows.unshift(selected);}setMatches(rows);if(selected)setMatchId(String(initialMatchId));else setMessage('Selected match feedలో లేదు; match details load కాలేదు');}else setMatches(rows);}catch(e:any){setMessage(e.message||'Unable to load cricket admin');}};
 useEffect(()=>{void load();},[initialMatchId]);
 useEffect(()=>{if(!matchId)return;void ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market').then((r:any)=>{
  const m=r.market||{};
  const pricingByMarket=Object.fromEntries((r.pricing||[]).map((p:any)=>[p.market_type,p]));
  setMarginPercent(prev=>({...prev,...Object.fromEntries(Object.entries(pricingByMarket).map(([key,p]:[string,any])=>[key,String(Number(p.margin_bps??250)/100)]))}));
  setValues({
   MATCH_ODDS:{backA:String(pricingByMarket.MATCH_ODDS?.fair_odds?.backA??m.back_odds_a??m.odds_a??'2.00'),layA:String(pricingByMarket.MATCH_ODDS?.fair_odds?.layA??m.lay_odds_a??'2.02'),backB:String(pricingByMarket.MATCH_ODDS?.fair_odds?.backB??m.back_odds_b??m.odds_b??'2.00'),layB:String(pricingByMarket.MATCH_ODDS?.fair_odds?.layB??m.lay_odds_b??'2.02'),open:Boolean(m.betting_open)},
   BOOKMAKER:{backA:String(pricingByMarket.BOOKMAKER?.fair_odds?.backA??m.bookmaker_back_odds_a??'2.00'),layA:String(pricingByMarket.BOOKMAKER?.fair_odds?.layA??m.bookmaker_lay_odds_a??'2.02'),backB:String(pricingByMarket.BOOKMAKER?.fair_odds?.backB??m.bookmaker_back_odds_b??'2.00'),layB:String(pricingByMarket.BOOKMAKER?.fair_odds?.layB??m.bookmaker_lay_odds_b??'2.02'),open:Boolean(m.bookmaker_betting_open)},
   TOSS:{backA:String(pricingByMarket.TOSS?.fair_odds?.backA??m.toss_back_odds_a??'2.00'),layA:String(pricingByMarket.TOSS?.fair_odds?.layA??m.toss_lay_odds_a??'2.02'),backB:String(pricingByMarket.TOSS?.fair_odds?.backB??m.toss_back_odds_b??'2.00'),layB:String(pricingByMarket.TOSS?.fair_odds?.layB??m.toss_lay_odds_b??'2.02'),open:Boolean(m.toss_betting_open)}
  });
  setFancyInnings(Number(m.fancy_innings)===2?2:1);
  setFancy({
   FANCY_6_OVERS:{scoreLine:String(m.fancy_6_score_line??m.fancy_6_yes_score??'0'),yesOdds:String(pricingByMarket.FANCY_6_OVERS?.fair_odds?.yes??m.fancy_6_yes_back_odds??m.fancy_6_yes_odds??'2.00'),noOdds:String(pricingByMarket.FANCY_6_OVERS?.fair_odds?.no??m.fancy_6_no_back_odds??m.fancy_6_no_odds??'2.00'),open:Boolean(m.fancy_6_betting_open)},
   FANCY_10_OVERS:{scoreLine:String(m.fancy_10_score_line??m.fancy_10_yes_score??'0'),yesOdds:String(pricingByMarket.FANCY_10_OVERS?.fair_odds?.yes??m.fancy_10_yes_back_odds??m.fancy_10_yes_odds??'2.00'),noOdds:String(pricingByMarket.FANCY_10_OVERS?.fair_odds?.no??m.fancy_10_no_back_odds??m.fancy_10_no_odds??'2.00'),open:Boolean(m.fancy_10_betting_open)},
   FANCY_15_OVERS:{scoreLine:String(m.fancy_15_score_line??m.fancy_15_yes_score??'0'),yesOdds:String(pricingByMarket.FANCY_15_OVERS?.fair_odds?.yes??m.fancy_15_yes_back_odds??m.fancy_15_yes_odds??'2.00'),noOdds:String(pricingByMarket.FANCY_15_OVERS?.fair_odds?.no??m.fancy_15_no_back_odds??m.fancy_15_no_odds??'2.00'),open:Boolean(m.fancy_15_betting_open)},
   FANCY_20_OVERS:{scoreLine:String(m.fancy_20_score_line??m.fancy_20_yes_score??'0'),yesOdds:String(pricingByMarket.FANCY_20_OVERS?.fair_odds?.yes??m.fancy_20_yes_back_odds??m.fancy_20_yes_odds??'2.00'),noOdds:String(pricingByMarket.FANCY_20_OVERS?.fair_odds?.no??m.fancy_20_no_back_odds??m.fancy_20_no_odds??'2.00'),open:Boolean(m.fancy_20_betting_open)}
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
    const f=fancy[marketType];
    const scoreLine=Number(f.scoreLine),yesOdds=Number(f.yesOdds),noOdds=Number(f.noOdds);
    if(!Number.isFinite(scoreLine)||scoreLine<0||scoreLine>100000||![yesOdds,noOdds].every(n=>Number.isFinite(n)&&n>=1.01&&n<=1000)){setMessage('Score line 0–100000; YES/NO odds 1.01–1000 మధ్య ఉండాలి');return;}
    await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({marketType,scoreLine,yesOdds,noOdds,innings:fancyInnings,bettingOpen:f.open,marginPercent:Number(marginPercent[marketType]??'2.5')})});
   }else{
    const o=values[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'],nums=[o.backA,o.layA,o.backB,o.layB].map(Number);
    if(!nums.every(n=>Number.isFinite(n)&&n>=1.01&&n<=1000)||Number(o.layA)<Number(o.backA)||Number(o.layB)<Number(o.backB)){setMessage('Odds 1.01–1000 ఉండాలి; Lay odds Back కంటే తక్కువ ఉండకూడదు');return;}
    await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/market',{method:'PATCH',body:JSON.stringify({marketType,backOddsA:nums[0],layOddsA:nums[1],backOddsB:nums[2],layOddsB:nums[3],bettingOpen:o.open,marginPercent:Number(marginPercent[marketType]??'2.5')})});
   }
   setMessage((isFancy?fancyLabels[marketType]:marketType)+' odds saved');
  }catch(e:any){setMessage(e.message||'Could not save odds');}finally{setBusy(false);}
 };
 const settle=async(outcome:'A'|'B'|'VOID')=>{
  if(!selected)return;
  if(marketType==='TOSS'&&!selected.tossWinner){setMessage('Toss result first update cheyyali');return;}
  if(!isFancy&&marketType!=='TOSS'&&selected.status!=='COMPLETED'&&selected.status!=='ABANDONED'){setMessage('Match complete ayyaka market settle cheyyali');return;}
  const expected=marketType==='TOSS'?(selected.tossWinner===selected.teamA?'A':'B'):outcome;
  if(marketType==='TOSS'&&outcome!=='VOID'&&outcome!==expected){setMessage('Toss result recorded winner tho match avvali');return;}
  if(!window.confirm((isFancy?fancyLabels[marketType]:marketType)+' open bets settle cheyyala?'))return;
  setBusy(true);try{const r:any=await ApiClient.request('/cricket/matches/'+encodeURIComponent(matchId)+'/settle',{method:'POST',body:JSON.stringify({marketType,outcome})});setMessage(marketType+': '+r.settled+' bets settled · '+r.won+' won · '+r.lost+' lost · '+r.refunded+' refunded');}catch(e:any){setMessage(e.message||'Settlement failed');}finally{setBusy(false);}
 };
 const input='w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white';
 const field=(label:string,key:keyof Odds)=><label className="text-[10px] text-zinc-400">{label}<input className={input} inputMode="decimal" value={String(values[marketType as 'MATCH_ODDS'|'BOOKMAKER'|'TOSS'][key])} onChange={e=>set(key,e.target.value)}/></label>;
 return <section className="space-y-3 rounded-xl border border-sky-500/25 bg-zinc-900/70 p-3">
  <div className="flex items-center gap-2">{onBack&&<button type="button" onClick={onBack} className="rounded-lg border border-zinc-700 px-2 py-1 text-[10px] text-zinc-200">← Matches</button>}<Settings2 className="h-4 w-4 text-sky-300"/><b className="text-xs text-sky-200">Cricket Odds & Settlement</b></div>
  <p className="text-[10px] text-zinc-400">Fair odds ఇవ్వండి. LIVE score save అయిన ప్రతిసారి Match Odds, Bookmaker ఆటోమేటిక్‌గా మారతాయి; Toss, Fancy manual. Player Main Wallet virtual tokens మాత్రమే ఉపయోగిస్తారు.</p>
  <select className={input} value={matchId} onChange={e=>setMatchId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select>{initialMatchId&&selected&&<p className="text-[10px] font-bold text-emerald-300">{selected.teamA} vs {selected.teamB} · {selected.status} — odds configure చేయండి</p>}
  {selected&&<>
   <div className="grid grid-cols-2 gap-1">{(['MATCH_ODDS','BOOKMAKER','TOSS',...fancyKeys] as MarketKey[]).map(k=><button key={k} type="button" onClick={()=>setMarketType(k)} className={'rounded-lg px-1 py-2 text-[10px] font-bold '+(marketType===k?'bg-sky-500 text-black':'bg-zinc-800 text-zinc-300')}>{fancyLabels[k]|| (k==='MATCH_ODDS'?'Match Odds':k==='BOOKMAKER'?'Bookmaker':'Toss')}</button>)}</div>
   <div className="rounded-lg border border-zinc-800 p-3"><b className="text-xs">{fancyLabels[marketType]?'Fancy · '+fancyLabels[marketType]:marketType==='MATCH_ODDS'?'Match Odds':marketType==='BOOKMAKER'?'Bookmaker 0 Commission':'To Win The Toss'}</b>
    {isFancy?<div className="mt-2 grid grid-cols-2 gap-2">
      <label className="col-span-2 text-[10px] text-zinc-400">Fancy applies to innings<select className={input} value={fancyInnings} onChange={e=>setFancyInnings(Number(e.target.value) as 1|2)}><option value={1}>1st Innings</option><option value={2}>2nd Innings</option></select></label>
      <label className="text-[10px] text-zinc-400">Score Line<input className={input} inputMode="decimal" value={fancy[marketType].scoreLine} onChange={e=>setFancyField('scoreLine',e.target.value)}/></label><label className="text-[10px] text-zinc-400">YES Odds<input className={input} inputMode="decimal" value={fancy[marketType].yesOdds} onChange={e=>setFancyField('yesOdds',e.target.value)}/></label><label className="text-[10px] text-zinc-400">NO Odds<input className={input} inputMode="decimal" value={fancy[marketType].noOdds} onChange={e=>setFancyField('noOdds',e.target.value)}/></label>
     </div>:<div className="mt-2 grid grid-cols-2 gap-2">{field(selected.teamA+' Back','backA')}{field(selected.teamA+' Lay','layA')}{field(selected.teamB+' Back','backB')}{field(selected.teamB+' Lay','layB')}</div>}
    <label className="mt-3 block text-[10px] text-zinc-400">Market margin (%) · 0–10
     <input className={input+' mt-1'} type="number" min="0" max="10" step="0.01" value={marginPercent[marketType]??'2.5'} onChange={e=>setMarginPercent(prev=>({...prev,[marketType]:e.target.value}))}/>
    </label>
    <p className="mt-1 text-[9px] text-zinc-500">Saved fair odds are retained separately. Player odds include the displayed margin; existing bets keep their locked odds.</p>
    <label className="mt-3 flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={Boolean(v.open)} onChange={e=>isFancy?setFancyField('open',e.target.checked):set('open',e.target.checked)}/> {isFancy?'Fancy betting open':marketType+' betting open'}</label>
    <button disabled={busy} onClick={()=>void save()} className="mt-3 w-full rounded-lg bg-sky-500 py-2 text-xs font-black text-black disabled:opacity-50">{busy?'Saving…':'Save '+(fancyLabels[marketType]||marketType)+' Odds'}</button>
   </div>
   {marketType==='TOSS'&&selected.tossWinner&&<p className="text-[10px] text-emerald-300">Recorded toss winner: {selected.tossWinner}</p>}
   {isFancy?<button disabled={busy} onClick={()=>void settle('A')} className="w-full rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">Settle by recorded score line</button>:<div className="grid grid-cols-3 gap-1"><button disabled={busy} onClick={()=>void settle('A')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamA+' Won'}</button><button disabled={busy} onClick={()=>void settle('B')} className="rounded-lg bg-emerald-500/15 p-2 text-[10px] font-bold text-emerald-200">{selected.teamB+' Won'}</button><button disabled={busy} onClick={()=>void settle('VOID')} className="rounded-lg bg-amber-500/15 p-2 text-[10px] font-bold text-amber-200">Void / Refund</button></div>}
   <p className="text-[9px] text-zinc-500">Fancy: selected innings score line కంటే తక్కువైతే NO, ఎక్కువైతే YES, సమానమైతే stake refund.</p>
  </>}
  {message&&<p className="text-[10px] text-amber-200">{message}</p>}
 </section>;
};
