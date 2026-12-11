import React, { useEffect, useMemo, useState } from 'react';
import { ApiClient } from '../../api/client';
import { LockKeyhole, Trophy, Plus, RefreshCw, Radio, CheckCircle2 } from 'lucide-react';

type Match = {
  id:string; tournament:string; format:'T20'|'ODI'|'TEST'; teamA:string; teamB:string;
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
  const [format,setFormat]=useState<'T20'|'ODI'|'TEST'>('T20');
  const [teamA,setTeamA]=useState('');
  const [teamB,setTeamB]=useState('');
  const [batter,setBatter]=useState('');
  const [bowler,setBowler]=useState('');
  const [runs,setRuns]=useState(0);
  const [extras,setExtras]=useState(0);
  const [extraType,setExtraType]=useState<'NONE'|'WIDE'|'NO_BALL'|'BYE'|'LEG_BYE'|'PENALTY'>('NONE');
  const [isWicket,setIsWicket]=useState(false);
  const [wicketType,setWicketType]=useState('BOWLED');

  const selected=useMemo(()=>matches.find(m=>m.id===selectedId)||null,[matches,selectedId]);
  const load=async()=>{const data=await ApiClient.getCricketMatches();setMatches(data.matches||[]);};
  useEffect(()=>{if(!authenticated)return;void load().catch(e=>setMessage(e.message));const timer=window.setInterval(()=>void load().catch(()=>{}),5000);return()=>window.clearInterval(timer);},[authenticated]);
  useEffect(()=>{if(!selectedId&&matches.length>0)setSelectedId(matches[0].id);},[matches,selectedId]);

  const login=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setMessage('');try{await ApiClient.cricketAdminLogin({username,password});setAuthenticated(true);setPassword('');setMessage('Cricket Admin login successful');}catch(err:any){setMessage(err.message||'Login failed');}finally{setBusy(false);}};
  const createMatch=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setMessage('');try{const data:any=await ApiClient.createCricketMatch({tournament,format,teamA,teamB});setSelectedId(data.match.id);setTeamA('');setTeamB('');await load();setMessage('Match created');}catch(err:any){setMessage(err.message||'Could not create match');}finally{setBusy(false);}};
  const updateStatus=async(status:string)=>{if(!selected)return;setBusy(true);try{await ApiClient.updateCricketMatchStatus(selected.id,{status});await load();setMessage(`Match status: ${status}`);}catch(err:any){setMessage(err.message);}finally{setBusy(false);}};
  const addBall=async(batterRuns:number, wicket=false)=>{if(!selected)return;if(!batter.trim()||!bowler.trim()){setMessage('Enter batter and bowler names first');return;}setBusy(true);try{await ApiClient.recordCricketDelivery(selected.id,{batter,bowler,batterRuns,extras,extraType,isWicket:wicket||isWicket,wicketType});setRuns(0);setExtras(0);setExtraType('NONE');setIsWicket(false);await load();setMessage('Ball saved and live score updated');}catch(err:any){setMessage(err.message||'Score update failed');}finally{setBusy(false);}};
  const startInnings=async()=>{if(!selected)return;setBusy(true);try{await ApiClient.updateCricketMatchStatus(selected.id,{status:'LIVE',currentInnings:Math.min(4,selected.currentInnings+1),runs:0,wickets:0,legalBalls:0,extras:0});await load();}catch(err:any){setMessage(err.message);}finally{setBusy(false);}};
  const undoLastBall=async()=>{if(!selected||!window.confirm('Undo the most recent delivery in this innings?'))return;setBusy(true);try{await ApiClient.undoLastCricketDelivery(selected.id);await load();setMessage('Last delivery removed and score recalculated');}catch(err:any){setMessage(err.message||'Could not undo delivery');}finally{setBusy(false);}};

  return <section className="rounded-2xl border border-emerald-500/30 bg-zinc-950 p-3.5 shadow-xl space-y-3">
    <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
      <div className="flex items-center gap-2"><div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"><Trophy className="h-4 w-4"/></div><div><h2 className="text-sm font-black text-emerald-200">Cricket Admin</h2><p className="text-[10px] text-zinc-500">Manual ball-by-ball live scoring</p></div></div>
      {authenticated&&<button onClick={()=>{setAuthenticated(false);setMatches([]);}} className="text-[10px] text-rose-300">Lock</button>}
    </div>
    {!authenticated?<form onSubmit={login} className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-zinc-300"><LockKeyhole className="h-4 w-4 text-amber-400"/> Re-enter Owner credentials to unlock scoring</div>
      <input className={inputClass} placeholder="Owner username" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required/>
      <input className={inputClass} type="password" placeholder="Owner password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/>
      <button className={buttonClass} disabled={busy}>{busy?'Checking...':'Cricket Admin Login'}</button>
    </form>:<>
      <form onSubmit={createMatch} className="grid grid-cols-2 gap-2">
        <input className={inputClass+' col-span-2'} placeholder="Tournament / Series" value={tournament} onChange={e=>setTournament(e.target.value)}/>
        <select className={inputClass} value={format} onChange={e=>setFormat(e.target.value as any)}><option>T20</option><option>ODI</option><option>TEST</option></select>
        <div className="flex items-center text-[10px] text-zinc-500">Create a new match</div>
        <input className={inputClass} placeholder="Team A" value={teamA} onChange={e=>setTeamA(e.target.value)} required/>
        <input className={inputClass} placeholder="Team B" value={teamB} onChange={e=>setTeamB(e.target.value)} required/>
        <button className={buttonClass+' col-span-2'} disabled={busy}><Plus className="mr-1 inline h-3 w-3"/> Create Match</button>
      </form>
      <div className="flex items-center gap-2"><select className={inputClass} value={selectedId} onChange={e=>setSelectedId(e.target.value)}><option value="">Select match</option>{matches.map(m=><option key={m.id} value={m.id}>{m.teamA} vs {m.teamB} · {m.status}</option>)}</select><button onClick={()=>void load()} className="rounded-xl border border-zinc-700 p-2 text-zinc-300"><RefreshCw className="h-4 w-4"/></button></div>
      {selected&&<>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
          <div className="flex items-center justify-between text-[10px] text-zinc-400"><span>{selected.tournament||'Cricket'} · {selected.format}</span><span className="text-emerald-300">{selected.status}</span></div>
          <div className="mt-2 text-sm font-bold text-zinc-100">{selected.teamA} vs {selected.teamB}</div>
          <div className="mt-1 text-2xl font-black text-amber-300">{selected.runs}/{selected.wickets} <span className="text-xs font-medium text-zinc-400">({overs(selected.legalBalls)} ov)</span></div>
          <div className="text-[10px] text-zinc-500">Innings {selected.currentInnings} · Extras {selected.extras}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={buttonClass} disabled={busy} onClick={()=>void updateStatus('LIVE')}><Radio className="mr-1 inline h-3 w-3"/> Start / Resume</button>
          <button className="rounded-xl border border-amber-500/40 px-3 py-2 text-xs font-bold text-amber-300" disabled={busy} onClick={()=>void updateStatus('INNINGS_BREAK')}>Innings Break</button>
          {selected.status==='INNINGS_BREAK'&&selected.currentInnings<(selected.format==='TEST'?4:2)&&<button className="rounded-xl border border-sky-500/40 px-3 py-2 text-xs font-bold text-sky-300" disabled={busy} onClick={()=>void startInnings()}>Start Next Innings</button>}
          <button className="rounded-xl border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300" disabled={busy} onClick={()=>void updateStatus('COMPLETED')}>Complete</button>
        </div>
        {selected.status==='LIVE'&&<div className="space-y-2 rounded-xl border border-emerald-500/20 bg-zinc-900/60 p-3">
          <h3 className="text-xs font-black text-emerald-200">Update next ball</h3><button className="float-right text-[10px] font-bold text-rose-300 underline" disabled={busy} onClick={()=>void undoLastBall()}>Undo last ball</button>
          <input className={inputClass} placeholder="Batter name" value={batter} onChange={e=>setBatter(e.target.value)}/>
          <input className={inputClass} placeholder="Bowler name" value={bowler} onChange={e=>setBowler(e.target.value)}/>
          <div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-zinc-400">Batter runs<select className={inputClass} value={runs} onChange={e=>setRuns(Number(e.target.value))}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label><label className="text-[10px] text-zinc-400">Extras<input className={inputClass} type="number" min="0" max="10" value={extras} onChange={e=>setExtras(Number(e.target.value))}/></label></div>
          <label className="block text-[10px] text-zinc-400">Extra type<select className={inputClass} value={extraType} onChange={e=>setExtraType(e.target.value as any)}>{['NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY'].map(v=><option key={v}>{v}</option>)}</select></label>
          <label className="flex items-center gap-2 text-xs text-zinc-300"><input type="checkbox" checked={isWicket} onChange={e=>setIsWicket(e.target.checked)}/> Wicket</label>
          {isWicket&&<select className={inputClass} value={wicketType} onChange={e=>setWicketType(e.target.value)}>{['BOWLED','CAUGHT','LBW','RUN_OUT','STUMPED','HIT_WICKET','OTHER'].map(v=><option key={v}>{v}</option>)}</select>}
          <div className="grid grid-cols-2 gap-2"><button className={buttonClass} disabled={busy} onClick={()=>void addBall(runs,false)}>Save Ball</button><button className="rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-black text-rose-300" disabled={busy||!isWicket} onClick={()=>void addBall(runs,true)}>Save Wicket Ball</button></div>
        </div>}
      </>}
    </>}
    {message&&<div className="flex items-center gap-2 rounded-lg bg-zinc-900 p-2 text-[10px] text-zinc-300"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-400"/>{message}</div>}
  </section>;
};
