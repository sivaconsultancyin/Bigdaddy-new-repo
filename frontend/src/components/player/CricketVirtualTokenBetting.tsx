import React,{useEffect,useMemo,useState} from 'react';
import {ArrowLeft,Clock,ShieldCheck,RefreshCw} from 'lucide-react';
import {ApiClient} from '../../api/client';
import {useVisiblePolling} from '../../hooks/useVisiblePolling';
import {useAuth} from '../../context/AuthContext';

const BettingWalletBar:React.FC=()=>{
 const {wallet,refreshWallet}=useAuth();
 const [refreshing,setRefreshing]=useState(false);
 const balance=useMemo(()=>{if(!wallet)return '0.00';const value=Number(wallet.balance);return Number.isFinite(value)?value.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}):String(wallet.balance);},[wallet?.balance]);
 const refresh=async()=>{setRefreshing(true);try{await refreshWallet();}finally{setRefreshing(false);}};
 return <div className="sticky top-0 z-[95] flex items-center justify-between border-b border-amber-500/20 bg-zinc-950/95 px-3 py-2 backdrop-blur-md"><span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Main Wallet Balance</span><div className="flex items-center gap-2"><b className="font-mono text-sm font-black tabular-nums text-amber-300">{balance} Tokens</b><button type="button" onClick={()=>void refresh()} aria-label="Refresh wallet balance" className="rounded p-1 text-zinc-400"><RefreshCw className={"h-3.5 w-3.5 "+(refreshing?'animate-spin text-amber-300':'')}/></button></div></div>;
};

import {BetResultNotification, useBetResultNotification} from '../../hooks/useBetResultNotification';
type StandardMarketKey='MATCH_ODDS'|'BOOKMAKER'|'TOSS';
type FancyMarketKey='FANCY_6_OVERS'|'FANCY_10_OVERS'|'FANCY_15_OVERS'|'FANCY_20_OVERS';
type MarketKey=StandardMarketKey|FancyMarketKey;
type InningsScore={innings_number:number;batting_team:string;bowling_team?:string|null;runs:number;wickets:number;overs?:string|number|null;legal_balls?:number|null;target?:number|null;completed?:boolean};
type Match={id:string;teamA:string;teamB:string;tournament?:string;format:string;matchCategory?:string;status:string;runs:number|null;wickets:number|null;legalBalls:number|null;currentInnings:number|null;oversLimit:number;matchDate?:string;startTime?:string;venue?:string;tossWinner?:string|null;tossDecision?:string|null;target?:number|null;battingTeam?:string|null;bowlingTeam?:string|null;inningsScores?:InningsScore[]};
type Odds={backA:number;layA:number;backB:number;layB:number;open:boolean};
type Pick={marketType:MarketKey;selection:'A'|'B';side:'BACK'|'LAY';odds:number};
const money=(n:number)=>Number(n||0).toFixed(2);
const roundMoney=(n:number)=>Math.round((Number(n)||0)*100)/100;
const betDateTime=(value:unknown)=>{
 const date=value?new Date(String(value)):null;
 if(!date||!Number.isFinite(date.getTime()))return 'Time unavailable';
 return date.toLocaleString('en-IN',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
};
const countdown=(date?:string,time?:string)=>{if(!date||!time)return 'Start time TBC';const target=new Date(date+'T'+time.slice(0,5)+':00+05:30').getTime();const d=target-Date.now();if(!Number.isFinite(d))return 'Start time TBC';if(d<=0)return 'Starting now';const h=Math.floor(d/3600000),m=Math.floor(d%3600000/60000),s=Math.floor(d%60000/1000);return h+'h '+m+'m '+s+'s';};
export const CricketVirtualTokenBetting:React.FC<{matches:Match[]}>=({matches})=>{
 const [selectedId,setSelectedId]=useState('');
 const [market,setMarket]=useState<any>(null),[pick,setPick]=useState<Pick|null>(null),[amount,setAmount]=useState('');
 const [bets,setBets]=useState<any[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [activeMatchTab,setActiveMatchTab]=useState<'MARKET'|'OPEN_BETS'>('MARKET');
 const {betResult,notifyBetResult}=useBetResultNotification();
 const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);
 const refresh=async()=>{if(!selectedId)return;try{const [m,b]=await Promise.all([ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/market'),ApiClient.request('/cricket/matches/'+encodeURIComponent(selectedId)+'/bets')]);setMarket(m.market||null);setBets(b.bets||[]);}catch(e:any){setMessage(e.message||'Market unavailable');}};
 useEffect(()=>{setMarket(null);setPick(null);setAmount('');void refresh();},[selectedId]);
 useVisiblePolling(refresh,5000,Boolean(selectedId));
 const odds=(type:StandardMarketKey):Odds|null=>{if(!market)return null;const prefix=type==='MATCH_ODDS'?'':type==='BOOKMAKER'?'bookmaker_':'toss_';const open=type==='MATCH_ODDS'?market.betting_open:type==='BOOKMAKER'?market.bookmaker_betting_open:market.toss_betting_open;const get=(side:string,team:string)=>Number(type==='MATCH_ODDS'?market[side+'_odds_'+team]:market[prefix+side+'_odds_'+team]);return{backA:get('back','a'),layA:get('lay','a'),backB:get('back','b'),layB:get('lay','b'),open:Boolean(open)};};
 const choose=(type:StandardMarketKey,selection:'A'|'B',side:'BACK'|'LAY')=>{const m=odds(type);if(!m?.open)return;const value=selection==='A'?(side==='BACK'?m.backA:m.layA):(side==='BACK'?m.backB:m.layB);if(!Number.isFinite(value)||value<1.01)return;setPick({marketType:type,selection,side,odds:value});setAmount('');setMessage('');};
 const fancyConfig:Record<FancyMarketKey,{label:string;scoreLine:string;yesOdds:string;noOdds:string;open:string}>={
  FANCY_6_OVERS:{label:'6 Overs',scoreLine:'fancy_6_score_line',yesOdds:'fancy_6_yes_back_odds',noOdds:'fancy_6_no_back_odds',open:'fancy_6_betting_open'},
  FANCY_10_OVERS:{label:'10 Overs',scoreLine:'fancy_10_score_line',yesOdds:'fancy_10_yes_back_odds',noOdds:'fancy_10_no_back_odds',open:'fancy_10_betting_open'},
  FANCY_15_OVERS:{label:'15 Overs',scoreLine:'fancy_15_score_line',yesOdds:'fancy_15_yes_back_odds',noOdds:'fancy_15_no_back_odds',open:'fancy_15_betting_open'},
  FANCY_20_OVERS:{label:'20 Overs',scoreLine:'fancy_20_score_line',yesOdds:'fancy_20_yes_back_odds',noOdds:'fancy_20_no_back_odds',open:'fancy_20_betting_open'}
 };
 const fancyOpen=(type:FancyMarketKey)=>Boolean(market?.[fancyConfig[type].open]);
 const chooseFancy=(type:FancyMarketKey,selection:'A'|'B')=>{if(!fancyOpen(type))return;const c=fancyConfig[type],value=Number(market?.[selection==='A'?c.yesOdds:c.noOdds]);if(!Number.isFinite(value)||value<1.01)return;setPick({marketType:type,selection,side:'BACK',odds:value});setAmount('');setMessage('');};
 const fancyCard=()=> <div className="mt-2 overflow-hidden rounded-lg border border-zinc-800 bg-[#08090b]">
  <div className="bg-[#123b35] px-2 py-1.5 text-xs font-black text-white">Fancy · {Number(market?.fancy_innings)===2?'2nd Innings':'1st Innings'}</div>
  <div className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] bg-[#141416] px-1 py-1 text-center text-[clamp(11px,3vw,15px)] font-bold text-zinc-300"><span>Overs</span><span>NO</span><span>YES</span></div>
  {(['FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'] as FancyMarketKey[]).map(type=>{const c=fancyConfig[type],open=fancyOpen(type),line=market?.[c.scoreLine];const draftStake=pick?.marketType===type&&stake>0?stake:0;const noNet=roundMoney(netForSelection(type,'B')+(draftStake?(pick?.selection==='B'?roundMoney(draftStake*(pick.odds-1)):-draftStake):0));const yesNet=roundMoney(netForSelection(type,'A')+(draftStake?(pick?.selection==='A'?roundMoney(draftStake*(pick.odds-1)):-draftStake):0));return <div key={type} className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] items-center border-t border-zinc-800 px-1 py-1 text-white"><div><b className="text-xs">{c.label}</b><div className="text-[9px] text-zinc-400">Line {line??'—'}</div>{hasMarketPreview(type)&&<div className="mt-0.5 grid grid-cols-2 gap-1 text-[9px] font-extrabold leading-3"><span className={noNet>0?'text-emerald-400':noNet<0?'text-rose-400':'text-zinc-500'}>NO {noNet>0?'+':noNet<0?'-':''}{money(Math.abs(noNet))}</span><span className={yesNet>0?'text-emerald-400':yesNet<0?'text-rose-400':'text-zinc-500'}>YES {yesNet>0?'+':yesNet<0?'-':''}{money(Math.abs(yesNet))}</span></div>}</div><button type="button" disabled={!open||!Number.isFinite(Number(market?.[c.noOdds]))} onClick={()=>chooseFancy(type,'B')} className="my-0.5 w-full rounded-md bg-rose-300 px-0 py-2 text-sm font-black text-zinc-950 disabled:opacity-40">{Number(market?.[c.noOdds])>=1.01?Number(market?.[c.noOdds]).toFixed(2):'—'}<span className="block text-[10px]">NO</span></button><button type="button" disabled={!open||!Number.isFinite(Number(market?.[c.yesOdds]))} onClick={()=>chooseFancy(type,'A')} className="my-0.5 w-full rounded-md bg-emerald-300 px-0 py-2 text-sm font-black text-zinc-950 disabled:opacity-40">{Number(market?.[c.yesOdds])>=1.01?Number(market?.[c.yesOdds]).toFixed(2):'—'}<span className="block text-[10px]">YES</span></button></div>;})}
 </div>;
 const stake=Number(amount)||0,liability=pick?.side==='LAY'?stake*(pick.odds-1):stake,payout=pick?.side==='LAY'?stake:stake*(pick?.odds||0);
 const netForTeam=(type:StandardMarketKey,team:'A'|'B')=>{
  let net=0;
  for(const bet of bets){
   if(!isPreviewBet(bet))continue;
   if(String(bet.market_type||'MATCH_ODDS').toUpperCase()!==type)continue;
   const selection=String(bet.selection||'').toUpperCase(),side=String(bet.bet_side||bet.side||'BACK').toUpperCase();
   const s=Number(bet.stake??bet.amount),o=Number(bet.odds);
   if((selection!=='A'&&selection!=='B')||!Number.isFinite(s)||s<=0||!Number.isFinite(o)||o<1)continue;
   const selectedOutcome=selection===team;
   net+=side==='LAY'?(selectedOutcome?-roundMoney(s*(o-1)):s):(selectedOutcome?roundMoney(s*(o-1)):-s);
  }
  if(pick?.marketType===type&&/^\d+(?:\.\d{1,2})?$/.test(amount)&&stake>0){
   const selectedOutcome=pick.selection===team;
   net+=pick.side==='LAY'?(selectedOutcome?-roundMoney(stake*(pick.odds-1)):stake):(selectedOutcome?roundMoney(stake*(pick.odds-1)):-stake);
  }
  return net;
 };
 const netForSelection=(marketType:string,selection:'A'|'B')=>{
  let net=0;
  for(const bet of bets){
   if(!['PENDING','OPEN','ACCEPTED'].includes(String(bet.status||'').toUpperCase()))continue;
   if(String(bet.market_type||'MATCH_ODDS').toUpperCase()!==marketType)continue;
   const betSelection=String(bet.selection||'').toUpperCase(),side=String(bet.bet_side||bet.side||'BACK').toUpperCase();
   const s=Number(bet.stake??bet.amount),o=Number(bet.odds);
   if((betSelection!=='A'&&betSelection!=='B')||!Number.isFinite(s)||s<=0||!Number.isFinite(o)||o<1)continue;
   const selectedOutcome=betSelection===selection;
   net+=side==='LAY'?(selectedOutcome?-roundMoney(s*(o-1)):s):(selectedOutcome?roundMoney(s*(o-1)):-s);
  }
  return net;
 };
 const isPreviewBet=(bet:any)=>!['CANCELLED','REJECTED','REFUNDED','VOID','SETTLED','WON','LOST','CLOSED'].includes(String(bet.status||'').toUpperCase());
 const hasMarketPreview=(type:MarketKey)=>{
  const hasOpenBet=bets.some(b=>isPreviewBet(b)&&String(b.market_type||'MATCH_ODDS').toUpperCase()===type);
  const hasDraft=pick?.marketType===type&&/^\d+(?:\.\d{1,2})?$/.test(amount)&&stake>0;
  return hasOpenBet||hasDraft;
 };
 const previewNetForSelection=(selection:'A'|'B')=>{
  if(!pick)return 0;
  let net=netForSelection(pick.marketType,selection);
  if(stake>0){
   const selectedOutcome=pick.selection===selection;
   net+=pick.side==='LAY'?(selectedOutcome?-stake*(pick.odds-1):stake):(selectedOutcome?stake*(pick.odds-1):-stake);
  }
  return net;
 };
 const previewNetA=roundMoney(previewNetForSelection('A'));
 const previewNetB=roundMoney(previewNetForSelection('B'));
 const currentNetA=pick?roundMoney(netForSelection(pick.marketType,'A')):0;
 const currentNetB=pick?roundMoney(netForSelection(pick.marketType,'B')):0;
 const currentReserve=roundMoney(Math.max(0,-Math.min(currentNetA,currentNetB)));
 const previewReserve=roundMoney(Math.max(0,-Math.min(previewNetA,previewNetB)));
 const reserveDelta=roundMoney(previewReserve-currentReserve);
 const openBets=bets.filter(isPreviewBet);
 const allBetsSelectedOutcomePL=openBets.reduce((total,bet)=>{
  const side=String(bet.bet_side||bet.side||'BACK').toUpperCase();
  const stake=Number(bet.stake??bet.amount),odds=Number(bet.odds);
  if(!Number.isFinite(stake)||stake<=0||!Number.isFinite(odds)||odds<1)return total;
  return total+(side==='LAY'?-stake*(odds-1):stake*(odds-1));
 },0);
 const place=async()=>{if(!selected||!pick)return;const pickOpen=pick.marketType.startsWith('FANCY_')?fancyOpen(pick.marketType as FancyMarketKey):Boolean(odds(pick.marketType as StandardMarketKey)?.open);if(!pickOpen)return;if(!/^\d+(?:\.\d{1,2})?$/.test(amount)||stake<=0||stake>100000){setMessage('Valid stake enter cheyyandi');return;}if(liability>100000){setMessage('Liability limit exceeded');return;}setBusy(true);setMessage('');try{await ApiClient.request('/cricket/matches/'+encodeURIComponent(selected.id)+'/bets',{method:'POST',headers:{'Idempotency-Key':'CRICKET_BET_'+crypto.randomUUID()},body:JSON.stringify({selection:pick.selection,side:pick.side,amount,marketType:pick.marketType})});notifyBetResult(true);setPick(null);setAmount('');await refresh();setMessage('Bet placed · odds locked at '+pick.odds.toFixed(2));}catch(e:any){notifyBetResult(false);setMessage(e.message||'Bet failed');}finally{setBusy(false);}};
 const marketCard=(type:StandardMarketKey,title:string)=>{const m=odds(type);const card=(team:'A'|'B',name:string)=>{const net=netForTeam(type,team);return <div className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] border-b border-zinc-800 bg-[#141416] text-white"><div className="flex min-w-0 items-center justify-between gap-1 px-1.5 py-2 text-[clamp(13px,3.6vw,17px)] font-bold"><span className="min-w-0 truncate">{name}</span>{hasMarketPreview(type)&&<span className={'shrink-0 whitespace-nowrap text-[10px] font-extrabold '+(net>0?'text-emerald-400':net<0?'text-rose-400':'text-zinc-500')}>{net>0?'+':net<0?'-':''}{money(Math.abs(net))}</span>}</div>{(['BACK','LAY'] as const).map(side=>{const value=team==='A'?(side==='BACK'?m?.backA:m?.layA):(side==='BACK'?m?.backB:m?.layB);return <button key={side} type="button" disabled={!m?.open||!Number.isFinite(value)||Number(value)<1.01} onClick={()=>choose(type,team,side)} className={'mx-0 my-0.5 flex min-h-[30px] w-full justify-self-center flex-row items-center justify-center rounded-md px-0 py-0 text-white disabled:opacity-50 '+(side==='BACK'?'bg-sky-400':'bg-rose-300')}><b className="text-[clamp(12px,3vw,14px)] font-black">{Number.isFinite(value)&&Number(value)>=1.01?Number(value).toFixed(2):'—'}</b></button>;})}</div>;};
 return <div className="mt-2 overflow-hidden border-y border-zinc-800 bg-[#08090b]"><div className="flex items-center justify-between bg-[#123b35] px-2 py-1.5 text-white"><b className="text-[clamp(14px,4vw,18px)] font-black">{title}</b></div><div className="grid grid-cols-[minmax(0,1fr)_minmax(64px,.42fr)_minmax(64px,.42fr)] bg-[#141416] px-1 py-1 text-center text-[clamp(11px,3vw,15px)] font-bold text-zinc-400"><span className="text-left">Min 1 · Max 100000</span><span className="bg-sky-400 py-0.5 text-white">Back</span><span className="bg-rose-300 py-0.5 text-white">Lay</span></div>{selected&&<>{card('A',selected.teamA)}{card('B',selected.teamB)}</>}{!m?.open&&<div className="bg-[#252629] py-2 text-center text-sm font-black text-rose-600">Suspended</div>}</div>;};
 return <div className="space-y-2">
  <BetResultNotification result={betResult}/>
  {!selected&&matches.filter(m=>['SCHEDULED','LIVE','INNINGS_BREAK'].includes(m.status)).map(m=><button key={m.id} onClick={()=>setSelectedId(m.id)} className="block w-full border-b border-zinc-800 bg-[#141416] px-2 py-1.5 text-left text-zinc-100 active:bg-[#202124]"><div className="flex items-center justify-between gap-2"><b className="text-[13px] font-extrabold">{m.teamA} v {m.teamB}</b>{m.status==='LIVE'||m.status==='INNINGS_BREAK'?<span className="shrink-0 text-sm font-bold text-cyan-600"><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-green-500"/>Live Now</span>:<span className="text-[11px] font-bold text-zinc-500">UPCOMING</span>}</div><div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400"><Clock className="h-4 w-4 shrink-0"/><span>{m.matchDate||''} {m.startTime||''} IST | {m.tournament||m.format}</span></div>{m.status!=='SCHEDULED'&&m.runs!=null&&m.wickets!=null&&m.legalBalls!=null&&<div className="mt-0.5 text-[11px] font-bold text-zinc-300">{m.runs}/{m.wickets} ({Math.floor(m.legalBalls/6)}.{m.legalBalls%6} ov)</div>}</button>)}
  {selected&&<div className="fixed inset-0 z-[90] overflow-y-auto bg-[#08090b] text-zinc-100"><div className="mx-auto min-h-full max-w-3xl bg-[#141416] px-0 pb-8 pt-[max(8px,env(safe-area-inset-top))]"><BettingWalletBar/>
   <button onClick={()=>{setSelectedId('');setPick(null);}} className="mb-1 ml-2 inline-flex items-center gap-2 rounded-md border border-zinc-700 px-2.5 py-1.5 text-[11px] font-bold text-zinc-200"><ArrowLeft className="h-4 w-4"/> Back</button>
   <div className="border-y border-zinc-800 bg-[#08090b]"><div className="grid grid-cols-[1fr_auto_1fr] items-center bg-[#1b1c1f] text-center text-white"><b className="truncate px-1.5 py-2 text-xs">{selected.teamA}</b><div className="px-2 py-2"><b className="block text-lg">{selected.runs!=null&&selected.wickets!=null?selected.runs+"-"+selected.wickets:"—"}</b><span className="text-xs text-zinc-300">{selected.legalBalls!=null?"("+Math.floor(selected.legalBalls/6)+"."+(selected.legalBalls%6)+")":"Score loading"}</span></div><b className="truncate px-1.5 py-2 text-xs">{selected.teamB}</b></div><div className="py-1.5 text-center text-xs font-extrabold text-amber-300">{selected.status==='SCHEDULED'?'Match starts in '+countdown(selected.matchDate,selected.startTime):(selected.battingTeam?'Batting: '+selected.battingTeam:'Live Match')+(selected.bowlingTeam?' · Bowling: '+selected.bowlingTeam:'')+' · '+(Number.isInteger(selected.runs)&&Number.isInteger(selected.wickets)?selected.runs+'/'+selected.wickets:'Score loading')}</div>{Array.isArray(selected.inningsScores)&&selected.inningsScores.length>0&&<div className="space-y-1 border-t border-zinc-800 bg-[#101113] px-2 py-2">{selected.inningsScores.slice().sort((a,b)=>a.innings_number-b.innings_number).map(innings=><div key={innings.innings_number} className="flex items-center justify-between gap-2 text-[11px]"><div className="min-w-0"><b className="text-zinc-100">{innings.innings_number===1?'1st':innings.innings_number===2?'2nd':innings.innings_number+'th'} Innings · {innings.batting_team}</b><div className="text-[10px] text-zinc-400">{innings.bowling_team?'vs '+innings.bowling_team:''}{innings.target?' · Target '+innings.target:''}</div></div><div className="shrink-0 text-right"><b className="font-mono text-sm text-amber-300">{innings.runs}/{innings.wickets}</b><div className="text-[9px] text-zinc-400">{innings.overs!==null&&innings.overs!==undefined?innings.overs+' Ov':''}{innings.completed?' · Completed': ' · Live'}</div></div></div>)}</div>}{selected.tossWinner&&<p className="pb-1 text-center text-[10px] text-zinc-400">Toss: {selected.tossWinner} won</p>}</div>
   <div className="mt-2 grid grid-cols-2 text-center text-xs font-bold"><button type="button" onClick={()=>setActiveMatchTab('MARKET')} className={(activeMatchTab==='MARKET'?'bg-[#123b35] text-white':'bg-[#1b1c1f] text-zinc-300')+' py-2'}>Market</button><button type="button" onClick={()=>setActiveMatchTab('OPEN_BETS')} className={(activeMatchTab==='OPEN_BETS'?'bg-[#123b35] text-white':'bg-[#1b1c1f] text-zinc-300')+' py-2'}>Open Bets ({bets.filter(b=>['PENDING','OPEN','ACCEPTED'].includes(String(b.status).toUpperCase())).length})</button></div>
   {activeMatchTab==='MARKET'&&<>{marketCard('MATCH_ODDS','Match Odds')}{marketCard('BOOKMAKER','Bookmaker 0 Commission')}{marketCard('TOSS','To Win The Toss')}{fancyCard()}</>}
   {pick&&<div className="fixed inset-x-2 bottom-2 z-[100] mx-auto max-w-2xl rounded-lg border border-sky-400/50 bg-zinc-900 p-3 text-white shadow-2xl"><div className="flex items-center justify-between"><b className="text-xs">{pick.marketType.startsWith('FANCY_')?(pick.selection==='A'?'YES':'NO'):(pick.selection==='A'?selected.teamA:selected.teamB)}{!pick.marketType.startsWith('FANCY_')?' · '+(pick.side==='BACK'?'Back':'Lay'):''}</b><button onClick={()=>setPick(null)} className="text-xs text-zinc-400">Close ✕</button></div><div className="mt-1 text-xs text-sky-200">{pick.marketType.startsWith('FANCY_')?(pick.selection==='A'?'YES':'NO'):(pick.selection==='A'?selected.teamA:selected.teamB)} @ {pick.odds.toFixed(2)}</div><label className="mt-2 block text-[10px] text-zinc-400">{pick.marketType.startsWith('FANCY_')?'Stake':'Stake'} (Tokens)<input autoFocus className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-sm text-white" inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="Enter amount"/></label>
   {!pick.marketType.startsWith('FANCY_')&&<div className="mt-1.5 grid grid-cols-3 gap-1.5">{[1000,5000,10000,25000,50000,100000].map(value=><button key={value} type="button" onClick={()=>setAmount(String(value))} className={"rounded-lg border px-2 py-2 text-xs font-extrabold "+(amount===String(value)?"border-emerald-400 bg-emerald-400/20 text-emerald-300":"border-zinc-700 bg-zinc-800 text-zinc-200")}>{value.toLocaleString("en-IN")}</button>)}</div>}<div className="mt-1.5 space-y-0.5 text-[10px] text-zinc-300"><div className="flex justify-between"><span>Market reserve after bet</span><b>{money(previewReserve)}</b></div><div className="flex justify-between"><span>{reserveDelta>0?'Additional reserve':reserveDelta<0?'Reserve released to wallet':'Reserve change'}</span><b className={reserveDelta>0?'text-amber-300':reserveDelta<0?'text-emerald-300':'text-zinc-300'}>{money(Math.abs(reserveDelta))}</b></div><div className="flex justify-between"><span>{pick.side==='LAY'?'Profit if Lay wins':'Total payout if Back wins'}</span><b className="text-emerald-300">{money(payout)}</b></div><div className="flex justify-between"><span>Net win amount (this bet)</span><b className="text-emerald-300">{money(pick.side==='LAY'?stake:payout-stake)}</b></div><div className="mt-1 border-t border-zinc-700 pt-1"><p className="mb-1 text-[10px] font-bold text-amber-200">Combined Net P/L · this market only</p><div className="grid grid-cols-2 gap-2"><div className="flex justify-between gap-1"><span className="text-[10px] text-zinc-300">{pick.marketType.startsWith('FANCY_')?'NO':selected.teamA}</span><b className={'text-[10px] '+(previewNetA>0?'text-emerald-300':previewNetA<0?'text-rose-300':'text-zinc-200')}>{previewNetA>0?'+':previewNetA<0?'-':''}{money(Math.abs(previewNetA))}</b></div><div className="flex justify-between gap-1"><span className="text-[10px] text-zinc-300">{pick.marketType.startsWith('FANCY_')?'YES':selected.teamB}</span><b className={'text-[10px] '+(previewNetB>0?'text-emerald-300':previewNetB<0?'text-rose-300':'text-zinc-200')}>{previewNetB>0?'+':previewNetB<0?'-':''}{money(Math.abs(previewNetB))}</b></div></div></div></div><button disabled={busy||!amount} onClick={()=>void place()} className="mt-2 w-full rounded-md bg-emerald-400 py-2.5 text-xs font-black text-zinc-950 disabled:opacity-50">{busy?'Placing…':'Place Bet'}</button></div>}
   {activeMatchTab==='OPEN_BETS'&&<div className="mt-2 rounded-lg border border-zinc-800 bg-[#141416] p-2 text-zinc-100"><div className="flex items-center justify-between"><b className="text-xs">Open Bets</b><span className="text-[10px] text-zinc-400">Net P/L by outcome</span></div><div className="mt-2 grid grid-cols-2 gap-2 rounded-md bg-zinc-900 px-2.5 py-2"><div><span className="block text-[10px] text-zinc-400">Total Bets</span><b className="text-sm font-black tabular-nums text-white">{openBets.length}</b></div><div><span className="block text-[10px] text-zinc-400">Total P/L</span><b className={'text-sm font-black tabular-nums '+(allBetsSelectedOutcomePL>0?'text-emerald-400':allBetsSelectedOutcomePL<0?'text-rose-400':'text-zinc-300')}>{allBetsSelectedOutcomePL>0?'+':allBetsSelectedOutcomePL<0?'-':''}{money(Math.abs(allBetsSelectedOutcomePL))}</b><span className="block text-[9px] text-zinc-500">If each bet's selected outcome wins</span></div></div>{openBets.length===0?<p className="mt-2 text-[10px] text-zinc-500">No open bets</p>:openBets.map(b=>{const marketType=String(b.market_type||'MATCH_ODDS').toUpperCase(),selection=String(b.selection||'A').toUpperCase()==='B'?'B':'A',fancy=marketType.startsWith('FANCY_'),selectionName=fancy?(selection==='A'?'YES':'NO'):(selection==='A'?selected.teamA:selected.teamB),side=String(b.bet_side||b.side||'BACK').toUpperCase(),betStake=Number(b.stake??b.amount)||0,betOdds=Number(b.odds)||0,investment=side==='LAY'?betStake*(betOdds-1):betStake,betWinAmount=side==='LAY'?betStake:betStake*betOdds,betLossAmount=investment,netIfSelectionWins=side==='LAY'?-investment:betStake*(betOdds-1);return <div key={b.id} className="border-b border-zinc-800 py-2.5 last:border-b-0"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="text-[11px] font-bold text-zinc-100">{marketType} · {selectionName}</p><p className="mt-0.5 text-[10px] text-zinc-400">{side} · {money(betStake)} @ {money(betOdds)}</p><p className="mt-1 text-[10px] text-zinc-300">Investment: <b className="font-bold text-amber-300">{money(investment)}</b></p><div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[10px]"><span className="text-emerald-400">If bet wins: <b>{money(betWinAmount)}</b></span><span className="text-rose-400">If bet loses: <b>{money(betLossAmount)}</b></span></div><p className="mt-1 text-[10px] text-zinc-500">Bet Time: {betDateTime(b.created_at||b.createdAt)}</p></div><div className="shrink-0 text-right"><b className={'block text-xs font-black '+(netIfSelectionWins>0?'text-emerald-400':netIfSelectionWins<0?'text-rose-400':'text-zinc-300')}>{netIfSelectionWins>0?'+':netIfSelectionWins<0?'-':''}{money(Math.abs(netIfSelectionWins))}</b><span className="text-[9px] text-zinc-500">P/L if {selectionName} wins</span><span className="mt-1 block text-[9px] font-bold text-zinc-400">{b.status}</span></div></div></div>;})}</div>}
   {message&&<p className="mt-3 rounded-lg bg-zinc-900 p-3 text-xs text-amber-200">{message}</p>}<div className="mt-3 flex justify-center gap-2 text-[9px] text-zinc-400"><ShieldCheck className="h-3 w-3"/> Existing Main Wallet · Virtual tokens</div>
  </div></div>}
 </div>;
};
