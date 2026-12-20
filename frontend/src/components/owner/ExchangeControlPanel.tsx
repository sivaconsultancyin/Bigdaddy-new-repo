import React, { useEffect, useMemo, useState } from 'react';
import { ApiClient } from '../../api/client';
import { UserRole } from '../../../../shared/src/types';
import type { User } from '../../../../shared/src/types';

type ExchangeMarket = {
  id:string;sport:string;event_id:string;market_type:string;selection_a:string;selection_b:string;
  status:string;enabled:boolean;event_status:string;fair_odds_a?:string|null;fair_odds_b?:string|null;last_score_at?:string|null;
};
type Provider = {
  user_id:string;display_name:string;status:string;max_order_stake:string;max_market_liability:string;
};

export const ExchangeControlPanel:React.FC<{users:User[]}> = ({users}) => {
  const [markets,setMarkets]=useState<ExchangeMarket[]>([]);
  const [providers,setProviders]=useState<Provider[]>([]);
  const [providerUserId,setProviderUserId]=useState('');
  const [displayName,setDisplayName]=useState('');
  const [providerStatus,setProviderStatus]=useState('APPROVED');
  const [maxOrderStake,setMaxOrderStake]=useState('100000');
  const [maxMarketLiability,setMaxMarketLiability]=useState('500000');
  const [limitProvider,setLimitProvider]=useState('');
  const [limitMarket,setLimitMarket]=useState('');
  const [limitOrder,setLimitOrder]=useState('100000');
  const [limitLiability,setLimitLiability]=useState('500000');
  const [loading,setLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState('');

  const playerUsers=useMemo(()=>users.filter(user=>user.role===UserRole.PLAYER),[users]);
  const selectedUser=playerUsers.find(user=>user.id===providerUserId);

  const refresh=async()=>{
    setLoading(true);
    try{
      const [marketData,providerData]=await Promise.all([
        ApiClient.request('/exchange/markets'),
        ApiClient.request('/exchange/providers'),
      ]);
      setMarkets(marketData.markets||[]);
      setProviders(providerData.providers||[]);
      if(!providerUserId&&playerUsers[0])setProviderUserId(playerUsers[0].id);
      if(!limitProvider&&(providerData.providers||[])[0])setLimitProvider(providerData.providers[0].user_id);
      if(!limitMarket&&(marketData.markets||[])[0])setLimitMarket(marketData.markets[0].id);
    }catch(error:any){
      setMessage(error.message||'Exchange control data unavailable');
    }finally{setLoading(false);}
  };

  useEffect(()=>{void refresh();},[]);

  useEffect(()=>{
    if(selectedUser&&!displayName)setDisplayName(selectedUser.username||selectedUser.email||'');
  },[selectedUser,displayName]);

  const saveProvider=async()=>{
    if(!providerUserId||!displayName.trim())return;
    setSaving(true);setMessage('');
    try{
      await ApiClient.request('/exchange/providers',{method:'POST',body:JSON.stringify({
        userId:providerUserId,displayName:displayName.trim(),status:providerStatus,
        maxOrderStake,maxMarketLiability,
      })});
      setMessage('Liquidity provider saved');
      await refresh();
    }catch(error:any){setMessage(error.message||'Provider update failed');}
    finally{setSaving(false);}
  };

  const saveLimit=async()=>{
    if(!limitProvider||!limitMarket)return;
    setSaving(true);setMessage('');
    try{
      await ApiClient.request('/exchange/providers/'+encodeURIComponent(limitProvider)+'/markets/'+encodeURIComponent(limitMarket),{
        method:'PUT',body:JSON.stringify({enabled:true,maxOrderStake:limitOrder,maxMarketLiability:limitLiability}),
      });
      setMessage('Provider market limits saved');
      await refresh();
    }catch(error:any){setMessage(error.message||'Provider limit update failed');}
    finally{setSaving(false);}
  };

  const changeMarketStatus=async(market:ExchangeMarket)=>{
    const nextStatus=market.status==='OPEN'||market.status==='IN_PLAY'?'SUSPENDED':['LIVE','INNINGS_BREAK'].includes(String(market.event_status).toUpperCase())?'IN_PLAY':'OPEN';
    setSaving(true);setMessage('');
    try{
      await ApiClient.request('/exchange/markets/'+encodeURIComponent(market.id)+'/status',{
        method:'PATCH',body:JSON.stringify({status:nextStatus}),
      });
      setMessage('Market status updated: '+nextStatus);
      await refresh();
    }catch(error:any){setMessage(error.message||'Market status update failed');}
    finally{setSaving(false);}
  };

  return <section className="rounded-2xl border border-cyan-500/30 bg-zinc-950 p-3.5 shadow-xl space-y-3">
    <div className="flex items-center justify-between gap-2">
      <div><h2 className="text-xs font-black uppercase tracking-wide text-cyan-200">Hybrid Exchange Control</h2>
        <p className="mt-0.5 text-[10px] text-zinc-400">Player liquidity + Owner-approved provider liquidity</p></div>
      <button type="button" onClick={()=>void refresh()} disabled={loading} className="rounded-lg border border-zinc-700 p-2 text-zinc-300"><span className="text-xs">{loading?'Loading':'Refresh'}</span></button>
    </div>

    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5">
      <h3 className="text-[11px] font-bold uppercase text-zinc-200">Liquidity Providers</h3>
      <select value={providerUserId} onChange={e=>{setProviderUserId(e.target.value);const user=playerUsers.find(x=>x.id===e.target.value);setDisplayName(user?.username||user?.email||'');}} className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white">
        <option value="">Select player account</option>
        {playerUsers.map(user=><option key={user.id} value={user.id}>{user.username||user.id}</option>)}
      </select>
      <input value={displayName} onChange={e=>setDisplayName(e.target.value)} placeholder="Provider display name" className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white"/>
      <div className="grid grid-cols-2 gap-2">
        <select value={providerStatus} onChange={e=>setProviderStatus(e.target.value)} className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white">
          <option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="SUSPENDED">Suspended</option><option value="REJECTED">Rejected</option>
        </select>
        <input value={maxOrderStake} onChange={e=>setMaxOrderStake(e.target.value)} inputMode="decimal" placeholder="Max order ₹" className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white"/>
      </div>
      <input value={maxMarketLiability} onChange={e=>setMaxMarketLiability(e.target.value)} inputMode="decimal" placeholder="Max market liability ₹" className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white"/>
      <button type="button" onClick={()=>void saveProvider()} disabled={saving||!providerUserId||!displayName.trim()} className="w-full rounded-lg bg-cyan-700 px-3 py-2 text-xs font-black text-white disabled:opacity-50">Save / Approve Provider</button>
      <div className="space-y-1">
        {providers.length===0?<p className="text-[10px] text-zinc-500">No liquidity providers configured.</p>:providers.map(provider=><div key={provider.user_id} className="flex items-center justify-between rounded-md bg-zinc-950 px-2 py-1.5 text-[10px]"><span className="truncate text-zinc-200">{provider.display_name}</span><span className={provider.status==='APPROVED'?'font-bold text-emerald-400':'font-bold text-amber-300'}>{provider.status}</span></div>)}
      </div>
    </div>

    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5">
      <h3 className="text-[11px] font-bold uppercase text-zinc-200">Provider Market Limits</h3>
      <select value={limitProvider} onChange={e=>setLimitProvider(e.target.value)} className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white">
        <option value="">Select provider</option>{providers.map(p=><option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}
      </select>
      <select value={limitMarket} onChange={e=>setLimitMarket(e.target.value)} className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white">
        <option value="">Select market</option>{markets.map(m=><option key={m.id} value={m.id}>{m.sport} · {m.event_id} · {m.market_type}</option>)}
      </select>
      <div className="grid grid-cols-2 gap-2">
        <input value={limitOrder} onChange={e=>setLimitOrder(e.target.value)} inputMode="decimal" placeholder="Max order ₹" className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white"/>
        <input value={limitLiability} onChange={e=>setLimitLiability(e.target.value)} inputMode="decimal" placeholder="Max liability ₹" className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-2 text-xs text-white"/>
      </div>
      <button type="button" onClick={()=>void saveLimit()} disabled={saving||!limitProvider||!limitMarket} className="w-full rounded-lg border border-cyan-500/40 px-3 py-2 text-xs font-bold text-cyan-200 disabled:opacity-50">Save Market Limit</button>
    </div>

    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2.5">
      <h3 className="text-[11px] font-bold uppercase text-zinc-200">Market Monitor</h3>
      {markets.length===0?<p className="text-[10px] text-zinc-500">Match Odds markets will appear when Cricket Admin opens Match Odds.</p>:markets.map(market=><div key={market.id} className="rounded-lg border border-zinc-800 bg-zinc-950 p-2">
        <div className="flex items-center justify-between gap-2"><b className="truncate text-[10px] text-zinc-100">{market.sport} · {market.event_id}</b><span className="text-[9px] font-bold text-cyan-300">{market.status}{market.enabled?' · ENABLED':''}</span></div>
        <div className="mt-1 flex items-center justify-between text-[10px] text-zinc-400"><span>Fair odds</span><span className="font-mono text-amber-300">{market.fair_odds_a||'—'} / {market.fair_odds_b||'—'}</span></div>
        <button type="button" disabled={saving||market.status==='SETTLED'} onClick={()=>void changeMarketStatus(market)} className="mt-2 w-full rounded-md border border-zinc-700 px-2 py-1.5 text-[10px] font-bold text-zinc-200 disabled:opacity-40">{market.status==='OPEN'||market.status==='IN_PLAY'?'Suspend market':'Enable market'}</button>
      </div>)}
    </div>
    {message&&<p className="rounded-lg bg-zinc-900 px-2 py-2 text-[10px] text-amber-200">{message}</p>}
  </section>;
};
