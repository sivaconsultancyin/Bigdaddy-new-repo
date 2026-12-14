import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';

export const footballRouter = Router();

function credentials() {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('FOOTBALL_DATABASE_NOT_CONFIGURED');
  return config.credentials;
}
async function supabase<T>(method: 'GET'|'POST'|'PATCH', path: string, body?: unknown, prefer?: string): Promise<T> {
  const c = credentials();
  const response = await fetch(`${c.url}/rest/v1/${path}`, {
    method, headers: { apikey:c.apiKey, Authorization:`Bearer ${c.apiKey}`, Accept:'application/json',
      ...(body!==undefined?{'Content-Type':'application/json'}:{}), ...(prefer?{Prefer:prefer}:{}) },
    body: body===undefined?undefined:JSON.stringify(body), signal:AbortSignal.timeout(12000),
  });
  const raw=await response.text(); let data:any=null; try{data=raw?JSON.parse(raw):null;}catch{}
  if(!response.ok) throw new Error(data?.message||data?.error||`FOOTBALL_STORAGE_HTTP_${response.status}`);
  return data as T;
}
function publicMatch(row:any) {
  return {id:row.id,teamA:row.team_a,teamB:row.team_b,matchDate:row.match_date,startTime:row.start_time,
    durationMinutes:row.duration_minutes,status:row.status,teamAScore:row.team_a_score,teamBScore:row.team_b_score,
    result:row.result,updatedAt:row.updated_at};
}
footballRouter.get('/matches', async (_req,res)=>{
  try { const rows=await supabase<any[]>('GET','football_matches?select=*&order=match_date.asc,start_time.asc&limit=200');
    return res.json({matches:(rows||[]).map(publicMatch)}); }
  catch(error:any){return res.status(503).json({error:error.message||'FOOTBALL_MATCHES_UNAVAILABLE'});}
});
footballRouter.get('/matches/:matchId', async(req,res)=>{
  try { const rows=await supabase<any[]>('GET',`football_matches?select=*&id=eq.${encodeURIComponent(String(req.params.matchId))}&limit=1`);
    if(!rows?.[0])return res.status(404).json({error:'FOOTBALL_MATCH_NOT_FOUND'});
    return res.json({match:publicMatch(rows[0])}); }
  catch(error:any){return res.status(503).json({error:error.message||'FOOTBALL_MATCH_UNAVAILABLE'});}
});
footballRouter.post('/matches',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const teamA=String(req.body?.teamA||'').trim(),teamB=String(req.body?.teamB||'').trim();
  const matchDate=String(req.body?.matchDate||''),startTime=String(req.body?.startTime||'');
  const duration=Number(req.body?.durationMinutes);
  const scheduled=new Date(`${matchDate}T${startTime}:00+05:30`);
  if(!teamA||!teamB||teamA.length>80||teamB.length>80||teamA.toLowerCase()===teamB.toLowerCase()||
    !/^\d{4}-\d{2}-\d{2}$/.test(matchDate)||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)||
    !Number.isFinite(scheduled.getTime())||scheduled.getTime()<=Date.now()||![45,60,90,120].includes(duration))
    return res.status(400).json({error:'INVALID_FOOTBALL_MATCH'});
  try {
    const id=randomUUID();
    const rows=await supabase<any[]>('POST','football_matches?select=*',{id,team_a:teamA,team_b:teamB,match_date:matchDate,
      start_time:startTime,duration_minutes:duration,status:'UPCOMING',team_a_score:0,team_b_score:0,created_by:req.user!.id,updated_by:req.user!.id},'return=representation');
    return res.status(201).json({match:publicMatch(rows[0])});
  } catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_MATCH_CREATE_FAILED'});}
});
footballRouter.patch('/matches/:matchId/goal',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const side=String(req.body?.team||'').toUpperCase();
  if(!['A','B'].includes(side))return res.status(400).json({error:'INVALID_GOAL_TEAM'});
  try {
    const id=encodeURIComponent(String(req.params.matchId));
    const rows=await supabase<any[]>('GET',`football_matches?select=*&id=eq.${id}&limit=1`);
    const match=rows?.[0]; if(!match)return res.status(404).json({error:'FOOTBALL_MATCH_NOT_FOUND'});
    if(!['LIVE','UPCOMING'].includes(match.status))return res.status(409).json({error:'FOOTBALL_MATCH_NOT_ACTIVE'});
    const patch=side==='A'?{team_a_score:Number(match.team_a_score||0)+1}:{team_b_score:Number(match.team_b_score||0)+1};
    const updated=await supabase<any[]>('PATCH',`football_matches?id=eq.${id}&select=*`,{...patch,status:'LIVE',updated_by:req.user!.id,updated_at:new Date().toISOString()},'return=representation');
    return res.json({match:publicMatch(updated[0])});
  } catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_GOAL_UPDATE_FAILED'});}
});
footballRouter.patch('/matches/:matchId/status',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const status=String(req.body?.status||'').toUpperCase();
  if(!['LIVE','COMPLETED','UPCOMING'].includes(status))return res.status(400).json({error:'INVALID_FOOTBALL_STATUS'});
  try {const id=encodeURIComponent(String(req.params.matchId));
    const rows=await supabase<any[]>('PATCH',`football_matches?id=eq.${id}&select=*`,{status,updated_by:req.user!.id,updated_at:new Date().toISOString()},'return=representation');
    if(!rows?.[0])return res.status(404).json({error:'FOOTBALL_MATCH_NOT_FOUND'});
    return res.json({match:publicMatch(rows[0])});}
  catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_STATUS_UPDATE_FAILED'});}
});
