import { randomUUID } from 'node:crypto';
import { UserRole } from '../../../shared/src/types';

export interface SupportChatUser {
  id: string;
  username: string;
  role: UserRole;
  parentId: string | null;
}

export interface SupportChatMessage {
  id: string;
  senderId: string;
  senderUsername: string;
  senderRole: UserRole;
  text: string;
  createdAt: number;
}

export interface SupportChatThread {
  id: string;
  playerId: string;
  playerUsername: string;
  adminId: string;
  messages: SupportChatMessage[];
  createdAt: number;
  updatedAt: number;
}

const MAX_THREADS = 100;
const MAX_MESSAGES_PER_THREAD = 100;
const MAX_MESSAGE_LENGTH = 1000;
const THREAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Process-local support inbox. It deliberately has no database, Redis,
 * filesystem, or logging integration. A backend restart clears all threads.
 */
export class TemporarySupportChat {
  private readonly threads = new Map<string, SupportChatThread>();

  private prune(now = Date.now()) {
    for (const [id, thread] of this.threads) {
      if (now - thread.updatedAt > THREAD_TTL_MS) this.threads.delete(id);
    }
    if (this.threads.size <= MAX_THREADS) return;
    const oldest = [...this.threads.values()].sort((a, b) => a.updatedAt - b.updatedAt);
    for (const thread of oldest.slice(0, this.threads.size - MAX_THREADS)) {
      this.threads.delete(thread.id);
    }
  }

  listFor(user: SupportChatUser): SupportChatThread[] {
    this.prune();
    const rows = [...this.threads.values()].filter((thread) =>
      user.role === UserRole.PLAYER
        ? thread.playerId === user.id
        : user.role === UserRole.ADMIN && thread.adminId === user.id
    );
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).map((thread) => ({
      ...thread,
      messages: [...thread.messages],
    }));
  }

  sendFromPlayer(user: SupportChatUser, text: string): SupportChatThread {
    if (user.role !== UserRole.PLAYER || !user.parentId) throw new Error('SUPPORT_CHAT_NOT_ALLOWED');
    const cleanText = String(text || '').trim();
    if (!cleanText || cleanText.length > MAX_MESSAGE_LENGTH) throw new Error('SUPPORT_CHAT_INVALID_MESSAGE');
    this.prune();
    let thread = [...this.threads.values()].find((item) => item.playerId === user.id);
    if (!thread) {
      thread = {
        id: randomUUID(),
        playerId: user.id,
        playerUsername: user.username,
        adminId: user.parentId,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.threads.set(thread.id, thread);
    }
    this.appendMessage(thread, user, cleanText);
    this.prune();
    return { ...thread, messages: [...thread.messages] };
  }

  replyFromAdmin(user: SupportChatUser, threadId: string, text: string): SupportChatThread {
    if (user.role !== UserRole.ADMIN) throw new Error('SUPPORT_CHAT_NOT_ALLOWED');
    const thread = this.threads.get(threadId);
    if (!thread || thread.adminId !== user.id) throw new Error('SUPPORT_CHAT_THREAD_NOT_FOUND');
    const cleanText = String(text || '').trim();
    if (!cleanText || cleanText.length > MAX_MESSAGE_LENGTH) throw new Error('SUPPORT_CHAT_INVALID_MESSAGE');
    this.appendMessage(thread, user, cleanText);
    return { ...thread, messages: [...thread.messages] };
  }

  resolveFromAdmin(user: SupportChatUser, threadId: string): boolean {
    if (user.role !== UserRole.ADMIN) throw new Error('SUPPORT_CHAT_NOT_ALLOWED');
    const thread = this.threads.get(threadId);
    if (!thread || thread.adminId !== user.id) throw new Error('SUPPORT_CHAT_THREAD_NOT_FOUND');
    this.threads.delete(threadId);
    return true;
  }

  private appendMessage(thread: SupportChatThread, user: SupportChatUser, text: string) {
    thread.messages.push({
      id: randomUUID(),
      senderId: user.id,
      senderUsername: user.username,
      senderRole: user.role,
      text,
      createdAt: Date.now(),
    });
    if (thread.messages.length > MAX_MESSAGES_PER_THREAD) {
      thread.messages.splice(0, thread.messages.length - MAX_MESSAGES_PER_THREAD);
    }
    thread.updatedAt = Date.now();
  }
}

export const temporarySupportChat = new TemporarySupportChat();
