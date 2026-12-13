import React, { useEffect, useMemo, useState } from 'react';
import { ApiClient } from '../../api/client';
import { LockKeyhole, Trophy, Plus, RefreshCw, Radio, CheckCircle2, ExternalLink } from 'lucide-react';
import { CricketVirtualTokenAdmin } from './CricketVirtualTokenAdmin';

type Match = {
  id:string; tournament:string; format:'T20'|'ODI'|'LEAGUE'; matchCategory:'INTERNATIONAL'|'DOMESTIC'; teamA:string; teamB:string;
  teamAPlayers:string[]; teamBPlayers:string[]; teamASquad:string[]; teamBSquad:string[]; teamACaptain?:string; teamBCaptain?:string; teamAWicketkeeper?:string; teamBWicketkeeper?:string;
  tossWinner?:string|null; tossDecision?:'BAT'|'BOWL'|null;
  status:string; currentInnings:number; runs:number; wickets:number; legalBalls:number;
  extras:number; result?:string|null; battingTeam?:string|null; bowlingTeam?:string|null;
  striker?:string|null; nonStriker?:string|null; currentBowler?:string|null; updatedAt:string;
};
const inputClass = "w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-amber-500";
const buttonClass = "rounded-xl bg-amber-500 px-3 py-2 text-xs font-black text-zinc-950 disabled:opacity-50";

function overs(balls:number) { return `${Math.floor((balls||0)/6)}.${(balls||0)%6}`; }

export const CricketAdminPanel: React.FC = () => {
  const [authenticated,setAuthenticated]=useState(false);
  const [username,setUsername]=useState('');
  const [password,setPassword]=useState('');
  const [matches,setMatches]=useState<Match[]>([]);
  const [selectedId,setSelectedId]=useState('');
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
  const [batter,setBatter]=useState('');
  const [nonStriker,setNonStriker]=useState('');
  const [bowler,setBowler]=useState('');
  const [runs,setRuns]=useState(0);
  const [extras,setExtras]=useState(0);
  const [extraType,setExtraType]=useState<'NONE'|'WIDE'|'NO_BALL'|'BYE'|'LEG_BYE'|'PENALTY'>('NONE');
  const [isWicket,setIsWicket]=useState(false);
  const [wicketType,setWicketType]=useState('BOWLED');
  const [newBatter,setNewBatter]=useState('');
  const [dismissedBatter,setDismissedBatter]=useState('');

  const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);
  const load=async()=>{const data=await ApiClient.getCricketMatches();setMatches(data.matches||[]);};
  useEffect(()=>{if(!authenticated)return;void load().catch(e=>setMessage(e.message));const timer=window.setInterval(()=>void load().catch(()=>{}),5000);return()=>window.clearInterval(timer);},[authenticated]);
  useEffect(()=>{if(!selectedId&&matches.length>0)setSelectedId(matches[0].id);},[matches,selectedId]);
  useEffect(()=>{if(selectedId){const match=matches.find(m=>m.id===selectedId);if(match){setBatter(match.striker||'');setNonStriker(match.nonStriker||'');setBowler(match.currentBowler||'');setTossWinner(match.tossWinner||'');setTossDecision(match.tossDecision||'BAT');setTeamAPlayingXI(match.teamAPlayers||[]);setTeamBPlayingXI(match.teamBPlayers||[]);}}},[selectedId]);
  const toggleXI=(team:'A'|'B',player:string)=>{const setter=team==='A'?setTeamAPlayingXI:setTeamBPlayingXI;const current=team==='A'?teamAPlayingXI:teamBPlayingXI;setter(current.includes(player)?current.filter(p=>p!==player):current.length<11?[...current,player]:current);};

  const login=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setMessage('');try{await ApiClient.cricketAdminLogin({username,password});setAuthenticated(true);setPassword('');setMessage('Cricket Admin login successful');}catch(err:any){setMessage(err.message||'Login failed');}finally{setBusy(false);}};
  const createMatch=async(e:React.FormEvent)=>{e.preventDefault();setMessage('');const parse=(v:string)=>v.replaceAll(',',String.fromCharCode(10)).split(String.fromCharCode(10)).map(x=>x.trim()).filter(Boolean);const sa=parse(teamASquadText),sb=parse(teamBSquadText);const valid=(sq:string[])=>sq.length>=15&&sq.length<=25&&sq.every(x=>x.length<=80)&&new Set(sq.map(x=>x.toLowerCase())).size===sq.length;if(!teamA.trim()||!teamB.trim()||!venue.trim()||!matchDate||!startTime){setMessage('Match details and both team squads are required.');return;}const scheduledAt=new Date(matchDate+'T'+startTime+':00+05:30');if(!Number.isFinite(scheduledAt.getTime())||scheduledAt.getTime()<=Date.now()){setMessage('భవిష్యత్తులో జరగబోయే మ్యాచ్ మాత్రమే Create చేయండి (IST)');return;}if(!valid(sa)||!valid(sb)){setMessage('ప్రతి టీమ్ Squadలో 15–25 మంది unique players నమోదు చేయండి.');return;}setBusy(true);try{const data:any=await ApiClient.createCricketMatch({tournament,format,matchCategory,oversLimit:format==='T20'?20:format==='ODI'?50:leagueOvers,teamA,teamB,venue,matchDate,startTime,teamASquad:sa,teamBSquad:sb});setSelectedId(data.match.id);setTeamAPlayingXI([]);setTeamBPlayingXI([]);await load();setMessage('Match created with squads only');}catch(err:any){setMessage(err.message||'Could not create match');}finally{setBusy(false);}};
  const saveToss=async()=>{if(!selected)return;if(!tossWinner){setMessage('Select toss winner');return;}setBusy(true);try{await ApiClient.updateCricketToss(selected.id,{tossWinner,tossDecision});await load();setMessage('Toss updated');}catch(err:any){setMessage(err.message||'Toss update failed');}finally{setBusy(false);}};
  const updateStatus=async(status:string)=>{if(!selected)return;if(status==='LIVE'&&(!selected.tossWinner||!selected.tossDecision)){setMessage('Update toss winner and decision before starting');return;}if(status==='LIVE'&&(teamAPlayingXI.length!==11||teamBPlayingXI.length!==11)){setMessage('Select exactly 11 players from each team squad first');return;}const battingXI=(selected.status==='INNINGS_BREAK'?selected.bowlingTeam:selected.battingTeam)===selected.teamA?teamAPlayingXI:teamBPlayingXI;const bowlingXI=(selected.status==='INNINGS_BREAK'?selected.battingTeam:selected.bowlingTeam)===selected.teamA?teamAPlayingXI:teamBPlayingXI;if(status==='LIVE'&&(!batter.trim()||!nonStriker.trim()||batter.trim()===nonStriker.trim()||!bowler.trim()||!battingXI.includes(batter.trim())||!battingXI.includes(nonStriker.trim())||!bowlingXI.includes(bowler.trim()))){setMessage('Select two batters and one bowler from the correct Playing XI');return;}setBusy(true);try{const result:any=await ApiClient.updateCricketMatchStatus(selected.id,{status,...(status==='LIVE'?{...(selected.status==='INNINGS_BREAK'?{currentInnings:Math.min(2,selected.currentInnings+1)}:{}),teamAPlayers:teamAPlayingXI,teamBPlayers:teamBPlayingXI,striker:batter.trim(),nonStriker:nonStriker.trim(),bowler:bowler.trim()}: {})});if(status==='LIVE'){setBatter(result.match?.striker||batter);setNonStriker(result.match?.nonStriker||nonStriker);}await load();setMessage(`Match status: ${status}`);}catch(err:any){setMessage(err.message);}finally{setBusy(false);}};
  const addBall=async(batterRuns:number, wicket=false, type:'NONE'|'WIDE'|'NO_BALL'|'BYE'|'LEG_BYE'|'PENALTY'=extraType, extraCount=extras)=>{if(!selected)return;if(!batter.trim()||!nonStriker.trim()||!bowler.trim()){setMessage('Enter striker, non-striker and bowler names first');return;}if((wicket||isWicket)&&(!newBatter.trim()||!dismissedBatter.trim())){setMessage('Select dismissed batter and enter replacement batter');return;}setBusy(true);try{const result:any=await ApiClient.recordCricketDelivery(selected.id,{batter,bowler,batterRuns,extras:extraCount,extraType:type,isWicket:wicket||isWicket,wicketType,newBatter,dismissedBatter});setBatter(result.match?.striker||'');setNonStriker(result.match?.nonStriker||'');setRuns(0);setNewBatter('');setDismissedBatter('');setExtras(0);setExtraType('NONE');setIsWicket(false);await load();setMessage('Ball saved and live score updated');}catch(err:any){setMessage(err.message||'Score update failed');}finally{setBusy(false);}};
  const startInnings=async()=>{if(!selected)return;if(!batter.trim()||!nonStriker.trim()||batter.trim()===nonStriker.trim()){setMessage('Enter two different opening batters for the next innings');return;}setBusy(true);try{if(!bowler.trim()){setMessage('Select opening bowler');return;}const result:any=await ApiClient.updateCricketMatchStatus(selected.id,{status:'LIVE',currentInnings:Math.min(2,selected.currentInnings+1),runs:0,wickets:0,legalBalls:0,extras:0,striker:batter.trim(),nonStriker:nonStriker.trim(),bowler:bowler.trim()});setBatter(result.match?.striker||batter);setNonStriker(result.match?.nonStriker||nonStriker);await load();}catch(err:any){setMessage(err.message);}finally{setBusy(false);}};
  const undoLastBall=async()=>{if(!selected||!window.confirm('Undo the most recent delivery in this innings?'))return;setBusy(true);try{const result:any=await ApiClient.undoLastCricketDelivery(selected.id);setBatter(result.match?.striker||'');setNonStriker(result.match?.nonStriker||'');await load();setMessage('Last delivery removed; score and batting positions restored');}catch(err:any){setMessage(err.message||'Could not undo delivery');}finally{setBusy(false);}};

  return <section className="rounded-2xl border border-emerald-500/30 bg-zinc-950 p-3.5 shadow-xl space-y-3">
    <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
      <div className="flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"><Trophy className="h-4 w-4"/></div><div><h2 className="text-sm font-black text-emerald-200">Cricket Admin</h2><p className="text-[10px] text-zinc-500">Manual ball-by-ball live scoring</p></div></div>
      {authenticated&&<button onClick={()=>{setAuthenticated(false);setMatches([]);}} className="text-[10px] text-rose-300">Lock</button>}
    </div>
    {authenticated&&<a href="https://cricketguru.com/" target="_blank" rel="noopener noreferrer" className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-3 text-xs font-black text-sky-200 hover:bg-sky-500/20"><ExternalLink className="h-4 w-4"/> Open Cricket Guru Website</a>}
    {!authenticated?<form onSubmit={login} className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-zinc-300"><LockKeyhole className="h-4 w-4 text-amber-400"/> Re-enter Owner credentials to unlock scoring</div>
      <input className={inputClass} placeholder="Owner username" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required/>
      <input className={inputClass} type="password" placeholder="Owner password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/>
      <button className={buttonClass} disabled={busy}>{busy?'Checking...':'Cricket Admin Login'}</button>
    </form>:<>
      <form onSubmit={createMatch} className="grid grid-cols-2 gap-2">
        <input className={inputClass+' col-span-2'} placeholder="Tournament / Series" value={tournament} onChange={e=>setTournament(e.target.value)}/>
        <select className={inputClass+' col-span-2'} value={matchCategory} onChange={e=>setMatchCategory(e.target.value as any)}><option value="INTERNATIONAL">International · Country vs Country</option><option value="DOMESTIC">Domestic · Domestic Team vs Domestic Team</option></select>
        <select className={inputClass} value={format} onChange={e=>setFormat(e.target.value as any)}><option value="T20">T20</option><option value="ODI">ODI</option><option value="LEAGUE">League</option></select>
        {format==='LEAGUE'?<input className={inputClass} type="number" min="1" max="50" value={leagueOvers} onChange={e=>setLeagueOvers(Math.max(1,Math.min(50,Number(e.target.value)||1)))} placeholder="League overs (1–50)"/>:<div className="flex items-center text-[10px] text-zinc-500">{format==='T20'?20:50} overs</div>}
        <input className={inputClass} type="date" value={matchDate} onChange={e=>setMatchDate(e.target.value)}/>
        <input className={inputClass} type="time" title="Match time in IST" value={startTime} onChange={e=>setStartTime(e.target.value)}/>
        <input className={inputClass+' col-span-2'} placeholder="Venue / Stadium" value={venue} onChange={e=>setVenue(e.target.value)}/>
        <input className={inputClass} placeholder={matchCategory==='INTERNATIONAL'?'Team A Country':'Team A Domestic Team'} value={teamA} onChange={e=>setTeamA(e.target.value)}/>
        <input className={inputClass} placeholder={matchCategory==='INTERNATIONAL'?'Team B Country':'Team B Domestic Team'} value={teamB} onChange={e=>setTeamB(e.target.value)}/>
        <textarea className={inputClass+' col-span-2'} rows={4} placeholder="Team A Squad — 15 to 25 players, one per line" value={teamASquadText} onChange={e=>setTeamASquadText(e.target.value)}/>
        <textarea className={inputClass+' col-span-2'} rows={4} placeholder="Team B Squad — 15 to 25 players, one per line" value={teamBSquadText} onChange={e=>setTeamBSquadText(e.target.value)}/>
        <button type="submit" className={buttonClass+' col-span-2'} disabled={busy}>{busy?'Creating...':<><Plus className="mr-1 inline h-3 w-3"/> Create Match</>}</button>
      </form>
      <div className="flex items-center gap-2"><select className={inputClass} value={selectedId} onChange={e=>setSelectedId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select><button onClick={()=>void load()} className="rounded-xl border border-zinc-700 p-2 text-zinc-300"><RefreshCw className="h-4 w-4"/></button></div>
      {selected&&<>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
          <div className="flex items-center justify-between text-[10px] text-zinc-400"><span>{selected.tournament||'Cricket'} · {selected.format}</span><span className="text-emerald-300">{selected.status}</span></div>
          <div className="mt-2 text-sm font-bold text-zinc-100">{selected.teamA} vs {selected.teamB}</div>
          <div className="mt-1 text-2xl font-black text-amber-300">{selected.runs}/{selected.wickets} <span className="text-xs font-medium text-zinc-400">({overs(selected.legalBalls)} ov)</span></div>
          <div className="text-[10px] text-zinc-500">{selected.matchCategory} · Innings {selected.currentInnings} · Extras {selected.extras}</div>
        </div>
        {selected.status==='SCHEDULED'&&<div className="space-y-2 rounded-xl border border-amber-500/30 bg-zinc-900/60 p-3"><h3 className="text-xs font-black text-amber-200">Toss Update</h3><div className="grid grid-cols-2 gap-2"><select className={inputClass} value={tossWinner} onChange={e=>setTossWinner(e.target.value)}><option value="">Toss winner</option><option value={selected.teamA}>{selected.teamA}</option><option value={selected.teamB}>{selected.teamB}</option></select><select className={inputClass} value={tossDecision} onChange={e=>setTossDecision(e.target.value as any)}><option value="BAT">Chose to Bat</option><option value="BOWL">Chose to Bowl</option></select></div><button className={buttonClass} disabled={busy||!tossWinner} onClick={()=>void saveToss()}>Save Toss</button>{selected.tossWinner&&<p className="text-[10px] text-emerald-300">{selected.tossWinner} won toss · chose to {selected.tossDecision==='BAT'?'bat':'bowl'}</p>}</div>}
        {selected.status!=='LIVE'&&selected.status!=='COMPLETED'&&<div className="space-y-3 rounded-xl border border-sky-500/20 bg-zinc-900/60 p-3">
          <h3 className="text-xs font-black text-sky-200">Batting &amp; Bowling · Select 11 players from each Squad</h3>
          <div className="grid grid-cols-2 gap-3">
            <div><b className="text-[10px] text-zinc-300">{(selected.status==='INNINGS_BREAK'?selected.bowlingTeam:selected.battingTeam)===selected.teamA?'Batting':'Bowling'} · {selected.teamA} · {teamAPlayingXI.length}/11</b><div className="mt-1 max-h-48 space-y-1 overflow-y-auto">{(selected.teamASquad||[]).map((p:string)=><label key={p} className="flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={teamAPlayingXI.includes(p)} disabled={!teamAPlayingXI.includes(p)&&teamAPlayingXI.length>=11} onChange={()=>toggleXI('A',p)}/>{p}</label>)}</div></div>
            <div><b className="text-[10px] text-zinc-300">{(selected.status==='INNINGS_BREAK'?selected.bowlingTeam:selected.battingTeam)===selected.teamB?'Batting':'Bowling'} · {selected.teamB} · {teamBPlayingXI.length}/11</b><div className="mt-1 max-h-48 space-y-1 overflow-y-auto">{(selected.teamBSquad||[]).map((p:string)=><label key={p} className="flex items-center gap-2 text-[10px] text-zinc-300"><input type="checkbox" checked={teamBPlayingXI.includes(p)} disabled={!teamBPlayingXI.includes(p)&&teamBPlayingXI.length>=11} onChange={()=>toggleXI('B',p)}/>{p}</label>)}</div></div>
          </div>
          {selected.tossWinner&&<div className="grid grid-cols-3 gap-2"><label className="text-[10px] text-zinc-400">Opening striker<select className={inputClass} value={batter} onChange={e=>setBatter(e.target.value)}><option value="">Select batter</option>{((selected.status==='INNINGS_BREAK'?selected.bowlingTeam:selected.battingTeam)===selected.teamA?teamAPlayingXI:teamBPlayingXI).map((p:string)=><option key={p}>{p}</option>)}</select></label><label className="text-[10px] text-zinc-400">Non-striker<select className={inputClass} value={nonStriker} onChange={e=>setNonStriker(e.target.value)}><option value="">Select batter</option>{((selected.status==='INNINGS_BREAK'?selected.bowlingTeam:selected.battingTeam)===selected.teamA?teamAPlayingXI:teamBPlayingXI).map((p:string)=><option key={p}>{p}</option>)}</select></label><label className="text-[10px] text-zinc-400">Opening bowler<select className={inputClass} value={bowler} onChange={e=>setBowler(e.target.value)}><option value="">Select bowler</option>{((selected.status==='INNINGS_BREAK'?selected.battingTeam:selected.bowlingTeam)===selected.teamA?teamAPlayingXI:teamBPlayingXI).map((p:string)=><option key={p}>{p}</option>)}</select></label></div>}
        </div>}
        <div className="flex flex-wrap gap-2">
          <button className={buttonClass} disabled={busy} onClick={()=>void updateStatus('LIVE')}><Radio className="mr-1 inline h-3 w-3"/> Start / Resume</button>
          <button className="rounded-xl border border-amber-500/40 px-3 py-2 text-xs font-bold text-amber-300" disabled={busy} onClick={()=>void updateStatus('INNINGS_BREAK')}>Innings Break</button>
          {selected.status==='INNINGS_BREAK'&&selected.currentInnings<2&&<button className="rounded-xl border border-sky-500/40 px-3 py-2 text-xs font-bold text-sky-300" disabled={busy} onClick={()=>void startInnings()}>Start Next Innings</button>}
          <button className="rounded-xl border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300" disabled={busy} onClick={()=>void updateStatus('COMPLETED')}>Complete</button>
        </div>
        {selected.status==='LIVE'&&<div className="space-y-2 rounded-xl border border-emerald-500/20 bg-zinc-900/60 p-3">
          <h3 className="text-xs font-black text-emerald-200">Update next ball · tap runs</h3>
          <div className="grid grid-cols-6 gap-1">{[0,1,2,3,4,6].map(n=><button type="button" key={n} className={buttonClass+' px-1'} disabled={busy} onClick={()=>void addBall(n,false,'NONE',0)}>{n===0?'Dot':n}</button>)}</div><button className="float-right text-[10px] font-bold text-rose-300 underline" disabled={busy} onClick={()=>void undoLastBall()}>Undo last ball</button>
          <select className={inputClass} value={batter} onChange={e=>setBatter(e.target.value)}><option value="">Select striker</option>{(selected.battingTeam===selected.teamA?selected.teamAPlayers:selected.teamBPlayers||[]).map((p:string)=><option key={p}>{p}</option>)}</select>
          <select className={inputClass} value={nonStriker} onChange={e=>setNonStriker(e.target.value)}><option value="">Select non-striker</option>{(selected.battingTeam===selected.teamA?selected.teamAPlayers:selected.teamBPlayers||[]).map((p:string)=><option key={p}>{p}</option>)}</select>
          <select className={inputClass} value={bowler} onChange={e=>setBowler(e.target.value)}><option value="">Select bowler</option>{(selected.bowlingTeam===selected.teamA?selected.teamAPlayers:selected.teamBPlayers||[]).map((p:string)=><option key={p}>{p}</option>)}</select>
          <div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-zinc-400">Batter runs<select className={inputClass} value={runs} onChange={e=>setRuns(Number(e.target.value))}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label><label className="text-[10px] text-zinc-400">Extras<input className={inputClass} type="number" min="0" max="10" value={extras} onChange={e=>setExtras(Number(e.target.value))}/></label></div>
          <label className="block text-[10px] text-zinc-400">Extra type<select className={inputClass} value={extraType} onChange={e=>setExtraType(e.target.value as any)}>{['NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY'].map(v=><option key={v}>{v}</option>)}</select></label>
          <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={isWicket} onChange={e=>setIsWicket(e.target.checked)}/> Wicket</label>
          {isWicket&&<><select className={inputClass} value={wicketType} onChange={e=>setWicketType(e.target.value)}>{['BOWLED','CAUGHT','LBW','RUN_OUT','STUMPED','HIT_WICKET','OTHER'].map(v=><option key={v}>{v}</option>)}</select><select className={inputClass} value={dismissedBatter} onChange={e=>setDismissedBatter(e.target.value)}><option value="">Select dismissed batter</option>{[batter,nonStriker].filter(Boolean).map(v=><option key={v} value={v}>{v}</option>)}</select><input className={inputClass} placeholder="Next batter name (required for wicket)" value={newBatter} onChange={e=>setNewBatter(e.target.value)}/></>}
          <div className="grid grid-cols-2 gap-2"><button className={buttonClass} disabled={busy} onClick={()=>void addBall(runs,false)}>Save Ball</button><button className="rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-black text-rose-300" disabled={busy||!isWicket||!newBatter.trim()||!dismissedBatter.trim()} onClick={()=>void addBall(runs,true)}>Save Wicket Ball</button></div>
        </div>}
      </>}
    </>}
    {authenticated&&<CricketVirtualTokenAdmin/>}
    {message&&<div className="flex items-center gap-2 rounded-lg bg-zinc-900 p-2 text-[10px] text-zinc-300"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-400"/>{message}</div>}
  </section>;
};
