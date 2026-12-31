import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageCircle, Send, X, CheckCircle2, Circle, Headset } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiClient } from '../../api/client';
import { UserRole } from '../../../../shared/src/types';

type SupportMessage = {
  id: string;
  senderId: string;
  senderUsername: string;
  senderRole: UserRole;
  text: string;
  createdAt: number;
};
type SupportThread = {
  id: string;
  playerId: string;
  playerUsername: string;
  adminId: string;
  messages: SupportMessage[];
  createdAt: number;
  updatedAt: number;
};

export const SupportChat: React.FC = () => {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [connected, setConnected] = useState(false);
  const [threads, setThreads] = useState<SupportThread[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const socketRef = useRef<WebSocket | null>(null);
  const draftRef = useRef<HTMLInputElement | null>(null);
  const isAllowed = user?.role === UserRole.PLAYER || user?.role === UserRole.ADMIN;

  useEffect(() => {
    if (!isAllowed) return;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | null = null;
    const connect = () => {
      if (disposed) return;
      const token = ApiClient.getToken();
      if (!token) return;
      socket = new WebSocket(ApiClient.getWebSocketUrl());
      socketRef.current = socket;
      socket.onopen = () => {
        setConnected(false);
        socket?.send(JSON.stringify({ type: 'support:auth', token }));
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'support:authenticated') {
            setConnected(true);
          } else if (message.type === 'support:snapshot' && Array.isArray(message.threads)) {
            setThreads(message.threads);
            if (user?.role === UserRole.PLAYER && message.threads[0]) setSelectedThreadId(message.threads[0].id);
          } else if (message.type === 'support:thread' && message.thread?.id) {
            const incoming = message.thread as SupportThread;
            setThreads((current) => [incoming, ...current.filter((thread) => thread.id !== incoming.id)]
              .sort((a, b) => b.updatedAt - a.updatedAt));
            if (user?.role === UserRole.PLAYER || selectedThreadId === incoming.id) setSelectedThreadId(incoming.id);
          } else if (message.type === 'support:resolved') {
            setThreads((current) => current.filter((thread) => thread.id !== message.threadId));
            setSelectedThreadId((current) => current === message.threadId ? null : current);
          }
        } catch {
          // Ignore malformed realtime payloads without logging message content.
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (!disposed) retryTimer = setTimeout(connect, 2500);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      socket?.close();
      socketRef.current = null;
    };
  }, [isAllowed, user?.id, user?.role]);

  const selectedThread = useMemo(
    () => threads.find((thread) => thread.id === selectedThreadId) ?? threads[0] ?? null,
    [threads, selectedThreadId]
  );

  const send = useCallback(() => {
    const text = draft.trim();
    const socket = socketRef.current;
    if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;
    if (user?.role === UserRole.PLAYER) socket.send(JSON.stringify({ type: 'support:send', text }));
    else if (user?.role === UserRole.ADMIN && selectedThread) {
      socket.send(JSON.stringify({ type: 'support:reply', threadId: selectedThread.id, text }));
    }
    setDraft('');
    draftRef.current?.focus();
  }, [draft, selectedThread, user?.role]);

  const resolve = () => {
    if (!selectedThread || socketRef.current?.readyState !== WebSocket.OPEN) return;
    socketRef.current.send(JSON.stringify({ type: 'support:resolve', threadId: selectedThread.id }));
  };

  if (!isAllowed) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={user?.role === UserRole.ADMIN ? 'Open player support inbox' : 'Contact support'}
        className="fixed bottom-[76px] right-3 z-40 flex h-12 items-center gap-2 rounded-full border border-amber-400/50 bg-zinc-950 px-4 text-xs font-bold text-amber-300 shadow-xl"
      >
        <Headset className="h-4 w-4" />
        {user?.role === UserRole.ADMIN ? 'Support Inbox' : 'Support'}
        {user?.role === UserRole.ADMIN && threads.length > 0 && (
          <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[9px] text-white">{threads.length}</span>
        )}
      </button>
      {open && (
        <section className="fixed bottom-[132px] right-3 z-50 flex h-[min(70vh,560px)] w-[min(94vw,390px)] flex-col overflow-hidden rounded-2xl border border-amber-500/40 bg-zinc-950 text-zinc-100 shadow-2xl">
          <header className="flex items-center justify-between border-b border-zinc-800 px-3 py-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-black text-amber-300">
                <MessageCircle className="h-4 w-4" />
                {user?.role === UserRole.ADMIN ? 'Player Support Inbox' : 'Contact Admin'}
              </div>
              <div className="mt-1 text-[10px] text-zinc-500">{connected ? 'Connected' : 'Connecting…'} · Temporary chat</div>
            </div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close support chat" className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800"><X className="h-4 w-4" /></button>
          </header>

          {user?.role === UserRole.ADMIN && (
            <div className="max-h-28 space-y-1 overflow-y-auto border-b border-zinc-800 p-2">
              {threads.length === 0 ? <p className="px-2 py-3 text-center text-xs text-zinc-500">No open player conversations.</p> : threads.map((thread) => (
                <button key={thread.id} type="button" onClick={() => setSelectedThreadId(thread.id)} className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${selectedThread?.id === thread.id ? 'bg-amber-500/15 text-amber-200' : 'bg-zinc-900 text-zinc-300'}`}>
                  <span className="truncate font-semibold">{thread.playerUsername}</span>
                  <span className="ml-2 shrink-0 text-[9px] text-zinc-500">{thread.messages.length} msgs</span>
                </button>
              ))}
            </div>
          )}

          {selectedThread ? (
            <>
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {selectedThread.messages.map((message) => (
                  <div key={message.id} className={`max-w-[88%] rounded-xl px-3 py-2 text-xs ${message.senderId === user?.id ? 'ml-auto bg-amber-500/15 text-amber-100' : 'bg-zinc-900 text-zinc-200'}`}>
                    <div className="mb-1 text-[9px] font-bold text-zinc-500">{message.senderUsername}</div>
                    <p className="whitespace-pre-wrap break-words">{message.text}</p>
                    <div className="mt-1 text-right text-[8px] text-zinc-500">{new Date(message.createdAt).toLocaleString()}</div>
                  </div>
                ))}
              </div>
              <div className="border-t border-zinc-800 p-2.5">
                <form onSubmit={(event) => { event.preventDefault(); send(); }} className="flex gap-2">
                  <input ref={draftRef} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={500} placeholder="Type your message…" className="min-w-0 flex-1 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs outline-none focus:border-amber-500" />
                  <button type="submit" disabled={!connected || !draft.trim()} aria-label="Send message" className="rounded-xl bg-amber-500 px-3 text-zinc-950 disabled:opacity-40"><Send className="h-4 w-4" /></button>
                </form>
                {user?.role === UserRole.ADMIN && (
                  <button type="button" onClick={resolve} className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 py-2 text-[11px] font-bold text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Mark Resolved & Delete Chat
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
              <Circle className="h-7 w-7 text-zinc-600" />
              <p className="text-xs text-zinc-400">{user?.role === UserRole.ADMIN ? 'Select a player conversation.' : 'Send a message to contact your assigned Admin.'}</p>
              {user?.role === UserRole.PLAYER && <form onSubmit={(event) => { event.preventDefault(); send(); }} className="mt-2 flex w-full gap-2">
                <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={500} placeholder="Type your message…" className="min-w-0 flex-1 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs outline-none focus:border-amber-500" />
                <button type="submit" disabled={!connected || !draft.trim()} className="rounded-xl bg-amber-500 px-3 text-zinc-950 disabled:opacity-40"><Send className="h-4 w-4" /></button>
              </form>}
            </div>
          )}
        </section>
      )}
    </>
  );
};
