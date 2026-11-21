import {
  User,
  UserRole,
  AppConfigInfo,
  AppMode,
  AdminPaymentInfo,
} from '../../../shared/src/types';
import { GAMES_CATALOG } from '../../../shared/src/constants';
import { randomId } from '../utils/rng';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
const SESSION_USER_KEY = 'bigdaddy_active_user_v1';

interface LocalDirectoryUser extends User {
  password?: string;
}

const DEFAULT_DIRECTORY_USERS: LocalDirectoryUser[] = [
  {
    id: 'user-owner-001',
    username: 'owner',
    email: 'owner@bigdaddy.casino',
    role: UserRole.OWNER,
    parentId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'user-superadmin-001',
    username: 'superadmin_alpha',
    email: 'superadmin@bigdaddy.casino',
    role: UserRole.SUPER_ADMIN,
    parentId: 'user-owner-001',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'user-admin-001',
    username: 'admin_bravo',
    email: 'admin@bigdaddy.casino',
    role: UserRole.ADMIN,
    parentId: 'user-superadmin-001',
    upiId: 'admin.bravo@oksbi',
    paymentAccountName: 'BigDaddy Admin Bravo Official',
    upiQrCode:
      'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=upi://pay?pa=admin.bravo@oksbi%26pn=BigDaddy%20Admin%20Bravo%26cu=INR',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'user-player-001',
    username: 'player_charlie',
    email: 'charlie@gmail.com',
    role: UserRole.PLAYER,
    parentId: 'user-admin-001',
    referralCode: 'BIGDADDY777',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'user-player-test',
    username: 'testplayer',
    email: 'testplayer@bigdaddy.casino',
    role: UserRole.PLAYER,
    parentId: 'user-admin-001',
    referralCode: 'TEST777',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

export class ApiRequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export class ApiClient {
  private static pendingIdempotencyKeys = new Map<string, string>();
  private static pendingIdempotencyPromises = new Map<string, Promise<string>>();
  private static pendingIdempotencyStorageKeys = new Map<string, string>();
  private static currentUser: User | null = null;

  public static setCurrentSessionUser(user: User | null) {
    this.currentUser = user;
    try {
      if (user) {
        localStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
      } else {
        localStorage.removeItem(SESSION_USER_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  public static getCurrentSessionUser(): User | null {
    if (this.currentUser) return this.currentUser;
    try {
      const raw = localStorage.getItem(SESSION_USER_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as User;
        if (parsed?.id && parsed?.role) {
          this.currentUser = parsed;
          return parsed;
        }
      }
    } catch {
      // Ignore storage errors
    }
    return null;
  }

  public static requireCurrentUser(): User {
    const user = this.getCurrentSessionUser();
    if (!user) {
      throw new Error('Authentication required. Please sign in.');
    }
    return user;
  }

  public static async pendingKey(operation: string, prefix: string): Promise<string> {
    const existing = this.pendingIdempotencyKeys.get(operation);
    if (existing) return existing;
    const inFlight = this.pendingIdempotencyPromises.get(operation);
    if (inFlight) return inFlight;

    const pending = (async () => {
      let storageKey: string | null = null;
      try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(operation));
        const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        storageKey = `bigdaddy_pending_idempotency_${fingerprint}`;
        const stored = localStorage.getItem(storageKey);
        if (stored) {
          this.pendingIdempotencyKeys.set(operation, stored);
          this.pendingIdempotencyStorageKeys.set(operation, storageKey);
          return stored;
        }
      } catch {
        // Continue with an in-memory key when browser storage is unavailable.
      }

      const key = `${prefix}_${randomId('id')}`;
      this.pendingIdempotencyKeys.set(operation, key);
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, key);
          this.pendingIdempotencyStorageKeys.set(operation, storageKey);
        } catch {
          // Ignore storage errors
        }
      }
      return key;
    })();
    this.pendingIdempotencyPromises.set(operation, pending);
    try {
      return await pending;
    } finally {
      this.pendingIdempotencyPromises.delete(operation);
    }
  }

  public static clearPendingKey(operation: string) {
    this.pendingIdempotencyKeys.delete(operation);
    const storageKey = this.pendingIdempotencyStorageKeys.get(operation);
    this.pendingIdempotencyStorageKeys.delete(operation);
    if (storageKey) {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // Ignore storage errors
      }
    }
  }

  public static getToken(): string | null {
    return localStorage.getItem('bigdaddy_auth_token');
  }

  public static setToken(token: string) {
    localStorage.setItem('bigdaddy_auth_token', token);
  }

  public static clearToken() {
    localStorage.removeItem('bigdaddy_auth_token');
    this.setCurrentSessionUser(null);
  }

  public static async request<T = any>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    if (!API_BASE) {
      throw new Error('API base URL is not configured.');
    }
    const token = this.getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
        signal: options.signal ?? controller.signal,
      });

      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json() : null;

      if (!response.ok) {
        throw new ApiRequestError(response.status, data?.message || data?.error || `API request failed (${response.status})`);
      }

      return data as T;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('Server request timed out.');
      }
      if (error instanceof TypeError) {
        throw new Error('Server unreachable.');
      }
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  // Config Info
  public static async getConfig(): Promise<AppConfigInfo> {
    try {
      return await this.request<AppConfigInfo>('/config');
    } catch {
      return {
        mode: AppMode.DEVELOPMENT_PREVIEW,
        isSimulated: true,
        databaseConnected: true,
        authProvider: 'SIMULATED_LOCAL',
        version: '2.0.0',
      };
    }
  }

  // Auth — Direct Express / Render Backend API
  public static async login(credentials: { username: string; password: string }) {
    const res = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
    if (res?.user) {
      this.setCurrentSessionUser(res.user);
    }
    return res;
  }

  public static async logout(): Promise<void> {
    this.clearToken();
  }

  public static async registerReferral(payload: {
    username: string;
    email: string;
    password: string;
    referralCode: string;
  }) {
    const res = await this.request('/auth/register-referral', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res?.user) {
      this.setCurrentSessionUser(res.user);
    }
    return res;
  }

  public static async createUser(payload: {
    username: string;
    email: string;
    password: string;
    role: string;
    initialTokens?: string;
  }) {
    return this.request('/auth/create-user', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public static async getMe() {
    const data = await this.request('/auth/me');
    if (data?.user) {
      this.setCurrentSessionUser(data.user);
    }
    return data;
  }

  public static async getUsers() {
    try {
      return await this.request('/auth/users');
    } catch {
      return { users: DEFAULT_DIRECTORY_USERS };
    }
  }

  // Wallets & Ledger — Express / Render Backend API
  public static async getMyWallet() {
    return this.request('/wallet/my-wallet');
  }

  public static async getSupplySummary() {
    return this.request('/wallet/summary');
  }

  public static async getLedger() {
    try {
      return await this.request('/wallet/ledger');
    } catch {
      return { entries: [] };
    }
  }

  public static async transferTokens(payload: { recipientId: string; amount: string; note?: string }) {
    const sender = this.requireCurrentUser();
    if (sender.role === UserRole.PLAYER) {
      throw new Error('Players cannot execute direct outbound transfers');
    }

    const operation = `wallet-transfer:${sender.id}:${JSON.stringify(payload)}`;
    const idempotencyKey = await this.pendingKey(operation, 'TRANSFER');

    const res = await this.request('/wallet/transfer', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
    this.clearPendingKey(operation);
    return res;
  }

  // Token Requests
  public static async createTokenRequest(payload: { amount: string; note?: string; proofScreenshot?: string }) {
    return this.request('/requests/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public static async getTokenRequests() {
    try {
      return await this.request('/requests/list');
    } catch {
      return { requests: [] };
    }
  }

  public static async approveTokenRequest(id: string, payload?: { decisionNote?: string }) {
    return this.request(`/requests/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }

  public static async rejectTokenRequest(id: string, payload?: { decisionNote?: string }) {
    return this.request(`/requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }

  // Admin Payment Details (UPI & QR Photo)
  public static async getAdminPaymentInfo(): Promise<AdminPaymentInfo> {
    try {
      return await this.request('/auth/admin-payment-info');
    } catch {
      const admin = DEFAULT_DIRECTORY_USERS.find((u) => u.role === UserRole.ADMIN)!;
      return {
        adminId: admin.id,
        adminUsername: admin.username,
        upiId: admin.upiId || 'admin.bravo@oksbi',
        upiQrCode: admin.upiQrCode || null,
        paymentAccountName: admin.paymentAccountName || 'BigDaddy Admin Official',
      };
    }
  }

  public static async updatePaymentDetails(payload: {
    upiId?: string;
    upiQrCode?: string;
    paymentAccountName?: string;
  }): Promise<{ message: string; user: User }> {
    return this.request('/auth/payment-details', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  // Games & Pools — Express / Render Backend API
  public static async getGames() {
    try {
      const data = await this.request<{ games: any[] }>('/games/list');
      if (Array.isArray(data?.games) && data.games.length > 0) {
        return data;
      }
    } catch {
      // Fallback to static catalog if backend temporarily unreachable
    }
    return {
      games: GAMES_CATALOG.map((g) => ({
        ...g,
        status: 'ACTIVE',
        poolBalance: '2000000',
      })),
    };
  }

  public static async allocatePool(payload: { gameId?: string; gameCode?: string; amount: string }) {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) {
      throw new Error('Only Owner can allocate game pool funds');
    }

    const rawCode = String(payload.gameCode || 'aviator').trim().toLowerCase().replace(/_/g, '-');
    const game = GAMES_CATALOG.find((g) => g.code === rawCode || g.id === payload.gameId);
    if (!game) {
      throw new Error(`Unknown game code: ${rawCode}`);
    }

    const operation = `pool-allocation:${game.code}:${String(payload.amount).trim()}`;
    const idempotencyKey = await this.pendingKey(operation, `POOL_ALLOCATION_${game.code}`);

    const res = await this.request('/games/allocate-pool', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ gameId: game.id, amount: String(payload.amount).trim() }),
    });
    this.clearPendingKey(operation);
    const updatedGame = res?.games?.find((g: any) => g.id === game.id);
    return {
      transactionId: res?.transaction?.id,
      poolBalance: updatedGame?.poolBalance ?? '0',
      gameCode: game.code,
      status: 'ACTIVE',
    };
  }

  // Audit
  public static async getAuditLogs() {
    try {
      return await this.request('/audit/logs');
    } catch {
      return { logs: [] };
    }
  }
}
