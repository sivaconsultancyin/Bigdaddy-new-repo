import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../../api/client';
import { Trophy, Plus, RefreshCw, Radio, CheckCircle2, CalendarDays, Coins } from 'lucide-react';
import { CricketVirtualTokenAdmin } from './CricketVirtualTokenAdmin';

type Match = {
  id:string; tournament:string; format:'T20'|'ODI'|'LEAGUE'; matchCategory:'INTERNATIONAL'|'DOMESTIC';
  teamA:string; teamB:string; venue?:string; matchDate:string; startTime:string; oversLimit:number;
  teamAPlayers:string[]; teamBPlayers:string[]; teamASquad:string[]; teamBSquad:string[];
  tossWinner?:string|null; tossDecision?:'BAT'|'BOWL'|null;
  status:string; currentInnings:number; runs:number; wickets:number; legalBalls:number; extras:number;
  result?:string|null; battingTeam?:string|null; bowlingTeam?:string|null;
  striker?:string|null; nonStriker?:string|null; currentBowler?:string|null; updatedAt:string;
};
type Tab = 'create'|'upcoming'|'live'|'market';
const inputClass = "w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-500";
const buttonClass = "rounded-xl bg-amber-500 px-3 py-2 text-xs font-black text-zinc-950 disabled:opacity-50";
function overs(balls:number) { return `${Math.floor((balls||0)/6)}.${(balls||0)%6}`; }
function playerNames(value:unknown):string[] {
  let source=value;
  if (typeof source === 'string') {
    const raw=source.trim();
    if (!raw) return [];
    try { source=JSON.parse(raw); } catch { source=raw.split(/[\n,;]+/); }
  }
  if (!Array.isArray(source)) return [];
  return source.map((entry:any) => typeof entry === 'string' ? entry.trim() : String(entry?.name || entry?.playerName || entry?.fullName || '').trim()).filter(Boolean);
}
function normalizedStatus(status:unknown) { return String(status||'').trim().toUpperCase().replace(/[\s-]+/g,'_'); }
function sameTeamName(left:unknown,right:unknown) { const a=String(left||'').trim().replace(/\s+/g,' ').toLocaleLowerCase(); const b=String(right||'').trim().replace(/\s+/g,' ').toLocaleLowerCase(); return !!a&&!!b&&a===b; }
function isMatchTimeReached(match:Match) {
  const time = String(match.startTime || '').slice(0,5);
  const start = new Date(`${match.matchDate}T${time}:00+05:30`).getTime();
  return Number.isFinite(start) && start <= Date.now();
}

export const CricketAdminPanel: React.FC = () => {
  const [authenticated] = useState(true);
  const [matches,setMatches]=useState<Match[]>([]);
  const [selectedId,setSelectedId]=useState('');
  const [activeTab,setActiveTab]=useState<Tab>('create');
  const [showMatchPage,setShowMatchPage]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [tournament,setTournament]=useState('');
  const [format,setFormat]=useState<'T20'|'ODI'|'LEAGUE'>('T20');
  const [matchCategory,setMatchCategory]=useState<'INTERNATIONAL'|'DOMESTIC'>('INTERNATIONAL');
  const [tossWinner,setTossWinner]=useState('');
  const [tossDecision,setTossDecision]=useState<'BAT'|'BOWL'>('BAT');
  const [teamA,setTeamA]=useState('');
  const [teamB,setTeamB]=useState('');
  const [venue,setVenue]=useState(''),[matchDate,setMatchDate]=useState(''),[startTime,setStartTime]=useState('');
  const [leagueOvers,setLeagueOvers]=useState(20),[teamASquadText,setTeamASquadText]=useState(''),[teamBSquadText,setTeamBSquadText]=useState('');
  const [teamAPlayingXI,setTeamAPlayingXI]=useState<string[]>([]),[teamBPlayingXI,setTeamBPlayingXI]=useState<string[]>([]);
  const [batter,setBatter]=useState(''),[nonStriker,setNonStriker]=useState(''),[bowler,setBowler]=useState('');
  const [runs,setRuns]=useState(0),[extras,setExtras]=useState(0);
  const [extraType,setExtraType]=useState<'NONE'|'WIDE'|'NO_BALL'|'BYE'|'LEG_BYE'|'PENALTY'>('NONE');
  const [isWicket,setIsWicket]=useState(false),[wicketType,setWicketType]=useState('BOWLED');
  const [newBatter,setNewBatter]=useState(''),[dismissedBatter,setDismissedBatter]=useState('');
  const initializedMatchId=useRef('');
  const initializedMatchInnings=useRef('');

  const upcomingMatches=useMemo(()=>matches.filter(m=>normalizedStatus(m.status)==='SCHEDULED'&&!isMatchTimeReached(m)),[matches]);
  const liveMatches=useMemo(()=>matches.filter(m=>normalizedStatus(m.status)==='LIVE'||normalizedStatus(m.status)==='INNINGS_BREAK'||(normalizedStatus(m.status)==='SCHEDULED'&&isMatchTimeReached(m))),[matches]);
  const visibleMatches=activeTab==='upcoming'?upcomingMatches:activeTab==='live'?liveMatches:[];
  const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);
  const selectedVisible=!!selected&&visibleMatches.some(m=>m.id===selected.id);
  // Toss determines first-innings teams; innings two always swaps them.
  const tossBattingTeam = selected?.tossWinner
    ? (selected.tossDecision === 'BAT' ? selected.tossWinner : sameTeamName(selected.tossWinner,selected.teamA) ? selected.teamB : selected.teamA)
    : '';
  // Toss is the immutable source of first-innings teams. The backend swaps
  // battingTeam/bowlingTeam when innings two starts, so those live fields must
  // not be used to reconstruct the first-innings sides after that transition.
  const firstInningsBattingTeam = tossBattingTeam || selected?.battingTeam || '';
  const firstInningsBowlingTeam = firstInningsBattingTeam
    ? (sameTeamName(firstInningsBattingTeam,selected?.teamA) ? selected?.teamB : selected?.teamA)
    : (selected?.bowlingTeam || '');
  const isSecondInnings = Number(selected?.currentInnings || 1) >= 2 || normalizedStatus(selected?.status) === 'INNINGS_BREAK';
  const battingTeamForSelection = isSecondInnings ? firstInningsBowlingTeam : firstInningsBattingTeam;
  const bowlingTeamForSelection = isSecondInnings ? firstInningsBattingTeam : firstInningsBowlingTeam;
  const selectedTeamASquad = playerNames(selected?.teamASquad?.length ? selected.teamASquad : selected?.teamAPlayers);
  const selectedTeamBSquad = playerNames(selected?.teamBSquad?.length ? selected.teamBSquad : selected?.teamBPlayers);
  const savedTeamAXI = playerNames((selected as any)?.teamAPlayers ?? (selected as any)?.teamAPlayingXI ?? (selected as any)?.playingXI?.teamA);
  const savedTeamBXI = playerNames((selected as any)?.teamBPlayers ?? (selected as any)?.teamBPlayingXI ?? (selected as any)?.playingXI?.teamB);
  const effectiveTeamAXI = teamAPlayingXI.length === 11 ? teamAPlayingXI : savedTeamAXI.length === 11 ? savedTeamAXI : selectedTeamASquad;
  const effectiveTeamBXI = teamBPlayingXI.length === 11 ? teamBPlayingXI : savedTeamBXI.length === 11 ? savedTeamBXI : selectedTeamBSquad;
  const openingBattingXI = sameTeamName(battingTeamForSelection,selected?.teamA) ? effectiveTeamAXI : effectiveTeamBXI;
  const openingBowlingXI = sameTeamName(bowlingTeamForSelection,selected?.teamA) ? effectiveTeamAXI : effectiveTeamBXI;
  const secondInningsBattingTeam = firstInningsBowlingTeam;
  const secondInningsBowlingTeam = firstInningsBattingTeam;
  // Second-innings selectors must use the persisted Playing XI (11), never the full squad.
  // If the first innings did not save both XIs, keep selectors empty and require repair.
  const secondInningsBattingXI = sameTeamName(secondInningsBattingTeam,selected?.teamA)
    ? (savedTeamAXI.length === 11 ? savedTeamAXI : [])
    : (savedTeamBXI.length === 11 ? savedTeamBXI : []);
  const secondInningsBowlingXI = sameTeamName(secondInningsBowlingTeam,selected?.teamA)
    ? (savedTeamAXI.length === 11 ? savedTeamAXI : [])
    : (savedTeamBXI.length === 11 ? savedTeamBXI : []);
  const load=async()=>{const data=await ApiClient.getCricketMatches();setMatches(data.matches||[]);};
  useEffect(()=>{if(!authenticated)return;void load().catch(e=>setMessage(e.message));const timer=window.setInterval(()=>void load().catch(()=>{}),5000);return()=>window.clearInterval(timer);},[authenticated]);
  useEffect(()=>{if(activeTab==='create')return;if(visibleMatches.length===0){setSelectedId('');return;}if(!visibleMatches.some(m=>m.id===selectedId))setSelectedId(visibleMatches[0].id);},[activeTab,visibleMatches,selectedId]);
  useEffect(()=>{if(!selected)return;const inningsKey=selected.id+':'+String(selected.currentInnings||1);if(initializedMatchInnings.current===inningsKey)return;const sameMatch=initializedMatchId.current===selected.id;initializedMatchId.current=selected.id;initializedMatchInnings.current=inningsKey;setBatter(sameMatch?'':selected.striker||'');setNonStriker(sameMatch?'':selected.nonStriker||'');setBowler(sameMatch?'':selected.currentBowler||'');setTossWinner(selected.tossWinner||'');setTossDecision(selected.tossDecision||'BAT');setTeamAPlayingXI(playerNames(selected.teamAPlayers).length===11?playerNames(selected.teamAPlayers):[]);setTeamBPlayingXI(playerNames(selected.teamBPlayers).length===11?playerNames(selected.teamBPlayers):[]);},[selected,selectedId]);
  const toggleXI=(team:'A'|'B',player:string)=>{const setter=team==='A'?setTeamAPlayingXI:setTeamBPlayingXI;const current=team==='A'?teamAPlayingXI:teamBPlayingXI;setter(current.includes(player)?current.filter(p=>p!==player):current.length<11?[...current,player]:current);};

  const createMatch=async(e:React.FormEvent)=>{e.preventDefault();setMessage('');const parse=(v:string)=>v.replaceAll(',',String.fromCharCode(10)).split(String.fromCharCode(10)).map(x=>x.trim()).filter(Boolean);const sa=parse(teamASquadText),sb=parse(teamBSquadText);const valid=(sq:string[])=>sq.length>=15&&sq.length<=25&&sq.every(x=>x.length<=80)&&new Set(sq.map(x=>x.toLowerCase())).size===sq.length;if(!teamA.trim()||!teamB.trim()||!venue.trim()||!matchDate||!startTime){setMessage('Match details and both team squads are required.');return;}const scheduledAt=new Date(matchDate+'T'+startTime+':00+05:30');if(!Number.isFinite(scheduledAt.getTime())||scheduledAt.getTime()<=Date.now()){setMessage('భవిష్యత్తులో జరగబోయే మ్యాచ్ మాత్రమే Create చేయండి (IST)');return;}if(!valid(sa)||!valid(sb)){setMessage('ప్రతి టీమ్ Squadలో 15–25 మంది unique players నమోదు చేయండి.');return;}setBusy(true);try{const data:any=await ApiClient.createCricketMatch({tournament,format,matchCategory,oversLimit:format==='T20'?20:format==='ODI'?50:leagueOvers,teamA,teamB,venue,matchDate,startTime,teamASquad:sa,teamBSquad:sb});await load();setSelectedId(data.match.id);setActiveTab('upcoming');setTeamAPlayingXI([]);setTeamBPlayingXI([]);setMessage('Upcoming match created successfully');}catch(err:any){setMessage(err.message||'Could not create match');}finally{setBusy(false);}};
  const saveToss=async()=>{if(!selected)return;if(!tossWinner){setMessage('Select toss winner');return;}setBusy(true);try{await ApiClient.updateCricketToss(selected.id,{tossWinner,tossDecision});await load();setMessage('Toss saved. Now select both Playing XIs and opening players.');}catch(err:any){setMessage(err.message||'Toss update failed');}finally{setBusy(false);}};
  const updateStatus=async(status:string)=>{if(!selected)return;if(status==='LIVE'&&(!selected.tossWinner||!selected.tossDecision)){setMessage('Update toss winner and decision before starting');return;}if(status==='LIVE'&&(teamAPlayingXI.length!==11||teamBPlayingXI.length!==11)){setMessage('Select exactly 11 players from each team squad first');return;}const currentBattingTeam=normalizedStatus(selected.status)==='INNINGS_BREAK'?(selected.bowlingTeam||bowlingTeamForSelection):(selected.battingTeam||battingTeamForSelection);const currentBowlingTeam=normalizedStatus(selected.status)==='INNINGS_BREAK'?(selected.battingTeam||battingTeamForSelection):(selected.bowlingTeam||bowlingTeamForSelection);const battingXI=sameTeamName(currentBattingTeam,selected.teamA)?teamAPlayingXI:teamBPlayingXI;const bowlingXI=sameTeamName(currentBowlingTeam,selected.teamA)?teamAPlayingXI:teamBPlayingXI;if(status==='LIVE'&&(!batter.trim()||!nonStriker.trim()||batter.trim()===nonStriker.trim()||!bowler.trim()||!battingXI.includes(batter.trim())||!battingXI.includes(nonStriker.trim())||!bowlingXI.includes(bowler.trim()))){setMessage('Select two batters and one bowler from the correct Playing XI');return;}setBusy(true);try{const result:any=await ApiClient.updateCricketMatchStatus(selected.id,{status,...(status==='LIVE'?{...(normalizedStatus(selected.status)==='INNINGS_BREAK'?{currentInnings:Math.min(2,selected.currentInnings+1)}:{}),teamAPlayers:teamAPlayingXI,teamBPlayers:teamBPlayingXI,striker:batter.trim(),nonStriker:nonStriker.trim(),bowler:bowler.trim()}: {})});if(status==='LIVE'){setBatter(result.match?.striker||batter);setNonStriker(result.match?.nonStriker||nonStriker);}await load();setMessage(status==='LIVE'?'Playing XI confirmed. Live overs and scoring are now available.':`Match status: ${status}`);}catch(err:any){setMessage(err.message||'Match update failed');}finally{setBusy(false);}};
  const addBall=async(batterRuns:number,wicket=false,type:'NONE'|'WIDE'|'NO_BALL'|'BYE'|'LEG_BYE'|'PENALTY'=extraType,extraCount=extras)=>{if(!selected)return;if(!batter.trim()||!nonStriker.trim()||!bowler.trim()){setMessage('Enter striker, non-striker and bowler names first');return;}if((wicket||isWicket)&&(!newBatter.trim()||!dismissedBatter.trim())){setMessage('Select dismissed batter and enter replacement batter');return;}setBusy(true);try{const result:any=await ApiClient.recordCricketDelivery(selected.id,{batter,bowler,batterRuns,extras:extraCount,extraType:type,isWicket:wicket||isWicket,wicketType,newBatter,dismissedBatter});setBatter(result.match?.striker||'');setNonStriker(result.match?.nonStriker||'');setRuns(0);setNewBatter('');setDismissedBatter('');setExtras(0);setExtraType('NONE');setIsWicket(false);await load();setMessage('Ball saved and live score updated');}catch(err:any){setMessage(err.message||'Score update failed');}finally{setBusy(false);}};
  const startInnings=async()=>{if(!selected)return;if(!selected.tossWinner||!selected.tossDecision){setMessage('Toss details missing. This match needs its toss corrected before the second innings can start.');return;}if(savedTeamAXI.length!==11||savedTeamBXI.length!==11){setMessage('Saved Playing XI is incomplete. Correct the first-innings XI before starting the second innings.');return;}if(!secondInningsBattingXI.includes(batter.trim())||!secondInningsBattingXI.includes(nonStriker.trim())||batter.trim()===nonStriker.trim()){setMessage('Select two different batters from the second-innings batting XI');return;}if(!secondInningsBowlingXI.includes(bowler.trim())){setMessage('Select the bowler from the opposite team Playing XI');return;}setBusy(true);try{const result:any=await ApiClient.updateCricketMatchStatus(selected.id,{status:'LIVE',currentInnings:2,runs:0,wickets:0,legalBalls:0,extras:0,teamAPlayers:savedTeamAXI,teamBPlayers:savedTeamBXI,striker:batter.trim(),nonStriker:nonStriker.trim(),bowler:bowler.trim()});setBatter(result.match?.striker||batter);setNonStriker(result.match?.nonStriker||nonStriker);await load();setMessage('Second innings started');}catch(err:any){setMessage(err.message||'Could not start innings');}finally{setBusy(false);}};
  const undoLastBall=async()=>{if(!selected||!window.confirm('Undo the most recent delivery in this innings?'))return;setBusy(true);try{const result:any=await ApiClient.undoLastCricketDelivery(selected.id);setBatter(result.match?.striker||'');setNonStriker(result.match?.nonStriker||'');await load();setMessage('Last delivery removed; score and batting positions restored');}catch(err:any){setMessage(err.message||'Could not undo delivery');}finally{setBusy(false);}};

  const renderMatchList=(items:Match[],empty:string)=> <div className="space-y-2">{items.length===0?<p className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-center text-xs text-zinc-500">{empty}</p>:items.map(m=><button type="button" key={m.id} onClick={()=>{setSelectedId(m.id);setShowMatchPage(true);}} className={`w-full rounded-xl border p-3 text-left ${selectedId===m.id?'border-amber-400 bg-amber-500/10':'border-zinc-800 bg-zinc-900'}`}><div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-zinc-100">{m.teamA} vs {m.teamB}</span><span className="text-[10px] text-amber-300">{m.status==='SCHEDULED'?'Ready for toss':m.status}</span></div><p className="mt-1 text-[10px] text-zinc-400">{m.matchDate} · {m.startTime} IST · {m.format} · {m.oversLimit} overs</p></button>)}</div>;

  return <div className="flex min-h-full flex-col gap-3 p-3">
  <section className="rounded-2xl border border-emerald-500/30 bg-zinc-950 p-3.5 shadow-xl space-y-3">
    <div className="flex items-center justify-between border-b border-zinc-800 pb-2"><div className="flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"><Trophy className="h-4 w-4"/></div><div><h2 className="text-sm font-black text-emerald-200">Cricket Admin</h2><p className="text-[10px] text-zinc-500">Match management · Manual live scoring</p></div></div><button type="button" onClick={()=>void load()} className="rounded-xl border border-zinc-700 p-2 text-zinc-300"><RefreshCw className="h-4 w-4"/></button></div>
    {activeTab==='create'&&<form onSubmit={createMatch} className="grid grid-cols-2 gap-2">
      <h3 className="col-span-2 text-xs font-black text-amber-200">Create Upcoming Match</h3>
      <input className={inputClass+' col-span-2'} placeholder="Tournament / Series" value={tournament} onChange={e=>setTournament(e.target.value)}/>
      <select className={inputClass+' col-span-2'} value={matchCategory} onChange={e=>setMatchCategory(e.target.value as any)}><option value="INTERNATIONAL">International · Country vs Country</option><option value="DOMESTIC">Domestic · Domestic Team vs Domestic Team</option></select>
      <select className={inputClass} value={format} onChange={e=>setFormat(e.target.value as any)}><option value="T20">T20</option><option value="ODI">ODI</option><option value="LEAGUE">League</option></select>
      {format==='LEAGUE'?<input className={inputClass} type="number" min="1" max="50" value={leagueOvers} onChange={e=>setLeagueOvers(Math.max(1,Math.min(50,Number(e.target.value)||1)))} placeholder="League overs (1–50)"/>:<div className="flex items-center text-[10px] text-zinc-500">{format==='T20'?20:50} overs</div>}
      <input className={inputClass} type="date" value={matchDate} onChange={e=>setMatchDate(e.target.value)} required/>
      <input className={inputClass} type="time" title="Match time in IST" value={startTime} onChange={e=>setStartTime(e.target.value)} required/>
      <input className={inputClass+' col-span-2'} placeholder="Venue / Stadium" value={venue} onChange={e=>setVenue(e.target.value)} required/>
      <input className={inputClass} placeholder={matchCategory==='INTERNATIONAL'?'Team A Country':'Team A Domestic Team'} value={teamA} onChange={e=>setTeamA(e.target.value)} required/>
      <input className={inputClass} placeholder={matchCategory==='INTERNATIONAL'?'Team B Country':'Team B Domestic Team'} value={teamB} onChange={e=>setTeamB(e.target.value)} required/>
      <textarea className={inputClass+' col-span-2'} rows={4} placeholder="Team A Squad — 15 to 25 players, one per line" value={teamASquadText} onChange={e=>setTeamASquadText(e.target.value)} required/>
      <textarea className={inputClass+' col-span-2'} rows={4} placeholder="Team B Squad — 15 to 25 players, one per line" value={teamBSquadText} onChange={e=>setTeamBSquadText(e.target.value)} required/>
      <button type="submit" className={buttonClass+' col-span-2'} disabled={busy}>{busy?'Creating...':<><Plus className="mr-1 inline h-3 w-3"/> Create Upcoming Match</>}</button>
    </form>}

    {activeTab==='upcoming'&&!showMatchPage&&<><h3 className="text-xs font-black text-amber-200">Upcoming Matches</h3>{renderMatchList(upcomingMatches,'No upcoming matches. Create a match in Match Create.')}</>}
    {activeTab==='live'&&!showMatchPage&&<><h3 className="text-xs font-black text-emerald-200">Live Matches & Toss</h3><p className="text-[10px] text-zinc-500">Scheduled matches appear here automatically when their start time arrives (IST).</p>{renderMatchList(liveMatches,'No live matches yet. A scheduled match will appear here at its start time.')}</>}

    {activeTab!=='create'&&selectedVisible&&selected&&showMatchPage&&<div className="space-y-3 border-t border-zinc-800 pt-3">
      <button type="button" onClick={()=>setShowMatchPage(false)} className="rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-zinc-300">← Back to {activeTab==='upcoming'?'Upcoming':'Live'} matches</button>
      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><div className="flex items-center justify-between text-[10px] text-zinc-400"><span>{selected.tournament||'Cricket'} · {selected.format}</span><span className="text-emerald-300">{normalizedStatus(selected.status)==='SCHEDULED'?'TOSS PENDING':selected.status}</span></div><div className="mt-2 text-sm font-bold text-zinc-100">{selected.teamA} vs {selected.teamB}</div><div className="mt-1 text-2xl font-black text-amber-300">{selected.runs}/{selected.wickets} <span className="text-xs font-medium text-zinc-400">({overs(selected.legalBalls)} ov)</span></div><div className="text-[10px] text-zinc-500">{selected.matchCategory} · Innings {selected.currentInnings} · Extras {selected.extras}</div><div className="mt-2 text-[10px] text-zinc-400">{selected.venue||'Venue TBC'} · {selected.matchDate} · {selected.startTime} IST</div></div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><h3 className="mb-2 text-xs font-black text-amber-200">{selected.teamA} · Squad ({selectedTeamASquad.length})</h3><div className="grid grid-cols-2 gap-1">{selectedTeamASquad.map((p:string,i:number)=><div key={`${p}-${i}`} className="rounded bg-zinc-950 px-2 py-1 text-[10px] text-zinc-300">{i+1}. {p}</div>)}</div></div><div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><h3 className="mb-2 text-xs font-black text-amber-200">{selected.teamB} · Squad ({selectedTeamBSquad.length})</h3><div className="grid grid-cols-2 gap-1">{selectedTeamBSquad.map((p:string,i:number)=><div key={`${p}-${i}`} className="rounded bg-zinc-950 px-2 py-1 text-[10px] text-zinc-300">{i+1}. {p}</div>)}</div></div></div>

      {normalizedStatus(selected.status)==='SCHEDULED'&&!selected.tossWinner&&<div className="space-y-2 rounded-xl border border-amber-500/30 bg-zinc-900/60 p-3"><h3 className="text-xs font-black text-amber-200">Toss Update</h3><div className="grid grid-cols-2 gap-2"><select className={inputClass} value={tossWinner} onChange={e=>setTossWinner(e.target.value)}><option value="">Toss winner</option><option value={selected.teamA}>{selected.teamA}</option><option value={selected.teamB}>{selected.teamB}</option></select><select className={inputClass} value={tossDecision} onChange={e=>setTossDecision(e.target.value as any)}><option value="BAT">Chose to Bat</option><option value="BOWL">Chose to Bowl</option></select></div><button className={buttonClass} disabled={busy||!tossWinner} onClick={()=>void saveToss()}>Save Toss</button></div>}

      {normalizedStatus(selected.status)==='SCHEDULED'&&selected.tossWinner&&<div className="space-y-3 rounded-xl border border-sky-500/20 bg-zinc-900/60 p-3"><div className="rounded-lg bg-emerald-500/10 p-2 text-[10px] text-emerald-300">Toss closed · {selected.tossWinner} won and chose to {selected.tossDecision==='BAT'?'bat':'bowl'}.</div><h3 className="text-xs font-black text-sky-200">Select Playing XI · 11 players per team</h3><div className="grid grid-cols-2 gap-3"><div><b className="text-[10px] text-zinc-300">{selected.teamA} · {teamAPlayingXI.length}/11</b><div className="mt-1 max-h-48 space-y-1 overflow-y-auto">{selectedTeamASquad.length===0?<p className="text-[10px] text-rose-300">Team A squad names were not returned by the match record. Reopen or refresh the match.</p>:selectedTeamASquad.map((p:string)=><label key={p} className="flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={teamAPlayingXI.includes(p)} disabled={!teamAPlayingXI.includes(p)&&teamAPlayingXI.length>=11} onChange={()=>toggleXI('A',p)}/>{p}</label>)}</div></div><div><b className="text-[10px] text-zinc-300">{selected.teamB} · {teamBPlayingXI.length}/11</b><div className="mt-1 max-h-48 space-y-1 overflow-y-auto">{selectedTeamBSquad.length===0?<p className="text-[10px] text-rose-300">Team B squad names were not returned by the match record. Reopen or refresh the match.</p>:selectedTeamBSquad.map((p:string)=><label key={p} className="flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={teamBPlayingXI.includes(p)} disabled={!teamBPlayingXI.includes(p)&&teamBPlayingXI.length>=11} onChange={()=>toggleXI('B',p)}/>{p}</label>)}</div></div></div><div className="grid grid-cols-1 gap-2"><label className="text-[10px] text-zinc-400">Opening striker<select className={inputClass} value={batter} onChange={e=>setBatter(e.target.value)}><option value="">Select striker</option>{openingBattingXI.map((p:string)=><option key={p} value={p}>{p}</option>)}</select></label><label className="text-[10px] text-zinc-400">Non-striker<select className={inputClass} value={nonStriker} onChange={e=>setNonStriker(e.target.value)}><option value="">Select non-striker</option>{openingBattingXI.map((p:string)=><option key={p}>{p}</option>)}</select></label><label className="text-[10px] text-zinc-400">Opening bowler<select className={inputClass} value={bowler} onChange={e=>setBowler(e.target.value)}><option value="">Select bowler</option>{openingBowlingXI.map((p:string)=><option key={p} value={p}>{p}</option>)}</select></label></div><button className={buttonClass+' w-full'} disabled={busy||teamAPlayingXI.length!==11||teamBPlayingXI.length!==11||!batter||!nonStriker||!bowler} onClick={()=>void updateStatus('LIVE')}><Radio className="mr-1 inline h-3 w-3"/> Confirm XI & Start Live</button></div>}

      {normalizedStatus(selected.status)==='INNINGS_BREAK'&&<div className="space-y-2 rounded-xl border border-sky-500/20 bg-zinc-900/60 p-3"><h3 className="text-xs font-black text-sky-200">Second Innings · Select opening players</h3><select className={inputClass} value={batter} onChange={e=>setBatter(e.target.value)}><option value="">Select striker</option>{secondInningsBattingXI.map((p:string)=><option key={p} value={p}>{p}</option>)}</select><select className={inputClass} value={nonStriker} onChange={e=>setNonStriker(e.target.value)}><option value="">Select non-striker</option>{secondInningsBattingXI.map((p:string)=><option key={p}>{p}</option>)}</select><select className={inputClass} value={bowler} onChange={e=>setBowler(e.target.value)}><option value="">Select bowler</option>{secondInningsBowlingXI.map((p:string)=><option key={p} value={p}>{p}</option>)}</select>{(savedTeamAXI.length!==11||savedTeamBXI.length!==11||!selected.tossWinner||!selected.tossDecision)&&<p className="text-[10px] text-rose-300">Toss or saved Playing XI (11 players per team) is missing. Fix the first-innings setup before continuing.</p>}<button className={buttonClass} disabled={busy||savedTeamAXI.length!==11||savedTeamBXI.length!==11||!selected.tossWinner||!selected.tossDecision||!secondInningsBattingXI.includes(batter)||!secondInningsBattingXI.includes(nonStriker)||!secondInningsBowlingXI.includes(bowler)||batter===nonStriker} onClick={()=>void startInnings()}>Start Second Innings</button></div>}

      {normalizedStatus(selected.status)==='LIVE'&&<div className="space-y-2 rounded-xl border border-emerald-500/20 bg-zinc-900/60 p-3"><h3 className="text-xs font-black text-emerald-200">Live Overs · Update next ball</h3><div className="text-2xl font-black text-amber-300">{overs(selected.legalBalls)} <span className="text-xs font-medium text-zinc-400">overs completed</span></div><div className="grid grid-cols-6 gap-1">{[0,1,2,3,4,6].map(n=><button type="button" key={n} className={buttonClass+' px-1'} disabled={busy} onClick={()=>void addBall(n,false,'NONE',0)}>{n===0?'Dot':n}</button>)}</div><div className="grid grid-cols-3 gap-2"><button type="button" className="rounded-xl border border-amber-500/40 px-2 py-2 text-xs font-black text-amber-300" disabled={busy} onClick={()=>void addBall(0,false,'WIDE',1)}>WIDE (+1)</button><button type="button" className="rounded-xl border border-sky-500/40 px-2 py-2 text-xs font-black text-sky-300" disabled={busy} onClick={()=>void addBall(0,false,'NO_BALL',1)}>NO BALL (+1)</button><button type="button" className="rounded-xl border border-rose-500/40 px-2 py-2 text-xs font-black text-rose-300" disabled={busy} onClick={()=>{setIsWicket(true);setDismissedBatter(batter);setNewBatter('');}}>OUT</button></div><button className="float-right text-[10px] font-bold text-rose-300 underline" disabled={busy} onClick={()=>void undoLastBall()}>Undo last ball</button><select className={inputClass} value={batter} onChange={e=>setBatter(e.target.value)}><option value="">Select striker</option>{openingBattingXI.map((p:string)=><option key={p}>{p}</option>)}</select><select className={inputClass} value={nonStriker} onChange={e=>setNonStriker(e.target.value)}><option value="">Select non-striker</option>{openingBattingXI.map((p:string)=><option key={p}>{p}</option>)}</select><select className={inputClass} value={bowler} onChange={e=>setBowler(e.target.value)}><option value="">Select bowler</option>{openingBowlingXI.map((p:string)=><option key={p}>{p}</option>)}</select><div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-zinc-400">Batter runs<select className={inputClass} value={runs} onChange={e=>setRuns(Number(e.target.value))}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label><label className="text-[10px] text-zinc-400">Extras<input className={inputClass} type="number" min="0" max="10" value={extras} onChange={e=>setExtras(Number(e.target.value))}/></label></div><label className="block text-[10px] text-zinc-400">Extra type<select className={inputClass} value={extraType} onChange={e=>setExtraType(e.target.value as any)}>{['NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY'].map(v=><option key={v}>{v}</option>)}</select></label><label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={isWicket} onChange={e=>setIsWicket(e.target.checked)}/> Wicket</label>{isWicket&&<><select className={inputClass} value={wicketType} onChange={e=>setWicketType(e.target.value)}>{['BOWLED','CAUGHT','LBW','RUN_OUT','STUMPED','HIT_WICKET','OTHER'].map(v=><option key={v}>{v}</option>)}</select><select className={inputClass} value={dismissedBatter} onChange={e=>setDismissedBatter(e.target.value)}><option value="">Select dismissed batter</option>{[batter,nonStriker].filter(Boolean).map(v=><option key={v} value={v}>{v}</option>)}</select><input className={inputClass} placeholder="Next batter name (required for wicket)" value={newBatter} onChange={e=>setNewBatter(e.target.value)}/></>}<div className="grid grid-cols-2 gap-2"><button className={buttonClass} disabled={busy} onClick={()=>void addBall(runs,false)}>Save Ball</button><button className="rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-black text-rose-300" disabled={busy||!isWicket||!newBatter.trim()||!dismissedBatter.trim()} onClick={()=>void addBall(runs,true)}>Save Wicket Ball</button></div><button className="rounded-xl border border-amber-500/40 px-3 py-2 text-xs font-bold text-amber-300" disabled={busy} onClick={()=>void updateStatus('INNINGS_BREAK')}>Innings Break</button><button className="rounded-xl border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300" disabled={busy} onClick={()=>void updateStatus('COMPLETED')}>Complete Match</button></div>}
      {normalizedStatus(selected.status)==='COMPLETED'&&<p className="rounded-xl border border-emerald-500/20 bg-zinc-900 p-3 text-xs text-emerald-300">Match completed.</p>}
    </div>}
    {activeTab==='market'&&authenticated&&<CricketVirtualTokenAdmin/>}
    {message&&<div className="flex items-center gap-2 rounded-lg bg-zinc-900 p-2 text-[10px] text-zinc-300"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-400"/>{message}</div>}
  </section>
    <nav className="fixed bottom-0 left-1/2 z-40 w-full max-w-[430px] -translate-x-1/2 border-t border-amber-500/20 bg-zinc-950/95 px-2 pb-[env(safe-area-inset-bottom)] pt-1 shadow-[0_-8px_20px_rgba(0,0,0,0.6)] backdrop-blur-xl" aria-label="Cricket Admin bottom navigation">
      <div className="flex h-13 items-center justify-around">
        {([
          ['create','Match Create',Plus],
          ['upcoming','Upcoming',CalendarDays],
          ['live','Live',Radio],
          ['market','Odds / Settle',Coins],
        ] as [Tab,string,React.ComponentType<{className?:string}>][]).map(([tab,label,Icon])=>{
          const active=activeTab===tab;
          return <button key={tab} type="button" aria-current={active?'page':undefined} onClick={()=>{setActiveTab(tab);setShowMatchPage(false);setMessage('');}} className={`relative flex flex-1 flex-col items-center justify-center py-1 transition active:scale-90 ${active?'font-bold text-amber-400':'font-medium text-zinc-500'}`}>
            {active&&<span className="absolute -top-1 h-1 w-8 rounded-full bg-gradient-to-r from-amber-400 to-yellow-500"/>}
            <span className="relative"><Icon className={`h-5 w-5 ${active?'text-amber-400':'text-zinc-400'}`}/>{tab==='upcoming'&&upcomingMatches.length>0&&<span className="absolute -right-2 -top-1 rounded-full border border-zinc-950 bg-rose-500 px-1 font-mono text-[9px] font-bold text-white">{upcomingMatches.length}</span>}{tab==='live'&&liveMatches.length>0&&<span className="absolute -right-2 -top-1 rounded-full border border-zinc-950 bg-rose-500 px-1 font-mono text-[9px] font-bold text-white">{liveMatches.length}</span>}</span>
            <span className="mt-0.5 text-[10px] leading-none tracking-tight">{label}</span>
          </button>;
        })}
      </div>
    </nav>
  </div>;
};
