import {
  User,
  UserRole,
  AppConfigInfo,
  AppMode,
  AdminPaymentInfo,
  WithdrawalRequest,
  GlobalLeaderboardResponse,
} from '../../../shared/src/types';
import { GAMES_CATALOG } from '../../../shared/src/constants';
import { randomId } from '../utils/rng';

function resolveApiBase(): string {
  const raw = String(import.meta.env.VITE_API_BASE_URL || '').trim();
  if (!raw) return '/api';
  let normalized = raw.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(normalized) && !normalized.startsWith('/')) {
    normalized = `https://${normalized}`;
  }
  if (!normalized.endsWith('/api')) {
    normalized = `${normalized}/api`;
  }
  return normalized;
}

const API_BASE = resolveApiBase();
const SESSION_USER_KEY = 'bigdaddy_active_user_v1';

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

  public static getWebSocketUrl(): string {
    if (API_BASE.startsWith('http://') || API_BASE.startsWith('https://')) {
      const url = new URL(API_BASE);
      const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const basePath = url.pathname.replace(/\/api\/?$/, '');
      return `${wsProtocol}//${url.host}${basePath}/ws`;
    }
    if (typeof window !== 'undefined') {
      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProtocol}//${window.location.host}/ws`;
    }
    return 'ws://localhost:3000/ws';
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

      const rawText = await response.text();
      let data: any = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = null;
        }
      }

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
    } catch (error) {
      if (import.meta.env.PROD) {
        const reason = error instanceof Error ? error.message : 'Backend configuration endpoint unavailable';
        throw new Error(`PRODUCTION_CONFIGURATION_ERROR: ${reason}`);
      }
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

  public static async getReferralStats(): Promise<{ referralCode: string | null; totalReferrals: number; referrerBonus?: { totalCredited: number; creditedCount: number; history: Array<{ referredPlayerUserId: string; amount: string; creditedAt: string }> }; welcomeBonus?: { eligible: boolean; credited: boolean; pending?: boolean; disqualified?: boolean; firstApprovedDepositAmount?: number | null; amount: number; registrationBonus?: number; firstDepositBonus?: number; creditedAt?: string | null } }> {
    return this.request('/auth/referral-stats');
  }

  public static async getUsers() {
    try {
      return await this.request('/auth/users');
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
        throw err;
      }
      return { users: [] };
    }
  }

  public static async getAdminProfitLoss() {
    return this.request('/auth/admin/profit-loss');
  }

  public static async getAdminTop10Leaderboards() {
    return this.request('/auth/admin/top10-leaderboards');
  }

  public static async getClientGameActivity(clientId: string) {
    return this.request(`/auth/users/${encodeURIComponent(clientId)}/game-activity`);
  }

  public static async setPlayerActiveStatus(playerId: string, isActive: boolean) {
    return this.request(`/auth/users/${encodeURIComponent(playerId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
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

  public static async getPlayerTokenRequests() {
    return this.request('/requests/list');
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

  // Player Withdrawals -> Admin Approval -> Super Admin Wallet
  public static async createWithdrawalRequest(payload: {
    amount: string;
    upiNumber?: string;
    upiId?: string;
    qrCodeImage?: string;
    note?: string;
  }): Promise<{ message: string; request: WithdrawalRequest; wallet?: any }> {
    const user = this.requireCurrentUser();
    const operation = `withdrawal-create:${user.id}:${JSON.stringify(payload)}`;
    const idempotencyKey = await this.pendingKey(operation, 'WITHDRAWAL_CREATE');
    const result = await this.request('/withdrawals/create', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
    this.clearPendingKey(operation);
    return result;
  }

  public static async getPlayerWithdrawalRequests(): Promise<{ requests: WithdrawalRequest[] }> {
    return this.request('/withdrawals/list');
  }

  public static async getWithdrawalRequests(): Promise<{ requests: WithdrawalRequest[] }> {
    try {
      return await this.request('/withdrawals/list');
    } catch {
      return { requests: [] };
    }
  }

  public static async approveWithdrawalRequest(id: string, payload?: { decisionNote?: string }) {
    return this.request(`/withdrawals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }

  public static async rejectWithdrawalRequest(id: string, payload?: { decisionNote?: string }) {
    return this.request(`/withdrawals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }

  // Admin Payment Details (UPI & QR Photo)
  public static async getAdminPaymentInfo(): Promise<AdminPaymentInfo> {
    return this.request<AdminPaymentInfo>('/auth/admin-payment-info');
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
    } catch (error) {
      if (import.meta.env.PROD) {
        const reason = error instanceof Error ? error.message : 'Backend game catalog unavailable';
        throw new Error(`PRODUCTION_CONFIGURATION_ERROR: ${reason}`);
      }
      // Development-only fallback to the clearly simulated static catalog.
    }
    if (import.meta.env.PROD) {
      throw new Error('PRODUCTION_CONFIGURATION_ERROR: Backend returned no live game catalog.');
    }
    return {
      games: GAMES_CATALOG.map((g) => ({
        ...g,
        status: 'ACTIVE',
        poolBalance: '2000000',
      })),
    };
  }

  public static async getAviatorEngineConfig(): Promise<{
    config: { activeEngine: 'HMAC_V1' | 'RANGE_70_20_10_V1' | 'NONE'; updatedBy: string | null; updatedByUsername: string | null; updatedAt: string };
    currentRoundAlgorithm: 'HMAC_V1' | 'RANGE_70_20_10_V1';
  }> {
    return this.request('/games/aviator/engine-config');
  }

  public static async setAviatorEngine(activeEngine: 'HMAC_V1' | 'RANGE_70_20_10_V1' | 'NONE') {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can switch Aviator engines');
    return this.request('/games/aviator/engine-config', {
      method: 'POST',
      body: JSON.stringify({ activeEngine }),
    });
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

  public static async getReferralPoolSummary() {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can view the Referral Pool');
    return this.request('/wallet/referral-pool');
  }

  public static async allocateReferralPool(amount: string) {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can fund the Referral Pool');
    const cleanAmount = String(amount || '').trim();
    if (!/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,2})?$/.test(cleanAmount) || Number(cleanAmount)<=0) {
      throw new Error('Enter a valid amount with up to 2 decimal places');
    }
    const operation = `referral-pool-allocation:${cleanAmount}`;
    const idempotencyKey = await this.pendingKey(operation,'REFERRAL_POOL_ALLOCATION');
    const result = await this.request('/wallet/referral-pool',{
      method:'POST',
      headers:{'Idempotency-Key':idempotencyKey},
      body:JSON.stringify({amount:cleanAmount}),
    });
    this.clearPendingKey(operation);
    return result;
  }

  public static async confirmReferralPayout() {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can confirm referral payouts');
    return this.request('/wallet/referral-pool/confirm-payout',{method:'POST',body:JSON.stringify({confirm:true})});
  }

  public static async getTierBonusPoolSummary() {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can view the Tier Bonus Pool');
    return this.request('/wallet/tier-bonus-pool');
  }

  public static async allocateTierBonusPool(amount: string) {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can fund the Tier Bonus Pool');
    const cleanAmount = String(amount || '').trim();
    if (!/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,2})?$/.test(cleanAmount) || Number(cleanAmount)<=0) {
      throw new Error('Enter a valid amount with up to 2 decimal places');
    }
    const operation = `tier-bonus-pool-allocation:${owner.id}:${cleanAmount}`;
    const idempotencyKey = await this.pendingKey(operation,'TIER_BONUS_POOL_ALLOCATION');
    const result = await this.request('/wallet/tier-bonus-pool',{
      method:'POST',
      headers:{'Idempotency-Key':idempotencyKey},
      body:JSON.stringify({amount:cleanAmount}),
    });
    this.clearPendingKey(operation);
    return result;
  }

  public static async confirmTierBonusDistribution() {
    const owner = this.requireCurrentUser();
    if (owner.role !== UserRole.OWNER) throw new Error('Only Owner can confirm Tier bonus distribution');
    return this.request('/wallet/tier-bonus-pool/confirm-distribute',{method:'POST',body:JSON.stringify({confirm:true})});
  }

  public static async getMyTierStatus() {
    const player = this.requireCurrentUser();
    if (player.role !== UserRole.PLAYER) throw new Error('Only Players can view Tier status');
    return this.request('/wallet/my-tier');
  }

  public static async getReferralCommissionStats() {
    const player = this.requireCurrentUser();
    if (player.role !== UserRole.PLAYER) throw new Error('Only Players can view referral commission stats');
    return this.request('/auth/referral-commission-stats');
  }

  public static async getPlayerGameHistory(gameCode: 'aviator' | 'roulette' | 'dice' | 'dragon-tiger' | 'andar-bahar') {
    return this.request<{ gameCode: string; entries: any[] }>(
      `/games/${encodeURIComponent(gameCode)}/history?limit=100`
    );
  }

  public static async getLeaderboard(limit = 10): Promise<GlobalLeaderboardResponse> {
    return this.request<GlobalLeaderboardResponse>(`/games/leaderboard?limit=${encodeURIComponent(String(limit))}`);
  }

  // Audit
  public static async getAuditLogs() {
    try {
      return await this.request('/audit/logs');
    } catch {
      return { logs: [] };
    }
  }
  // Owner-managed Cricket Admin identities
  public static async getCricketAdmins() {
    return this.request<{ admins: User[] }>('/auth/owner/cricket-admins');
  }

  public static async createCricketAdmin(payload: { username: string; password: string }) {
    return this.request('/auth/owner/cricket-admins', { method: 'POST', body: JSON.stringify(payload) });
  }

  public static async updateCricketAdminPassword(userId: string, password: string) {
    return this.request('/auth/owner/cricket-admins/' + encodeURIComponent(userId) + '/password', {
      method: 'PATCH', body: JSON.stringify({ password }),
    });
  }

  // Owner-managed Football Admin identities
  public static async getFootballAdmins() { return this.request<{admins:User[]}>('/auth/owner/football-admins'); }
  public static async createFootballAdmin(payload:{username:string;password:string}) {
    return this.request('/auth/owner/football-admins',{method:'POST',body:JSON.stringify(payload)});
  }
  public static async updateFootballAdminPassword(userId:string,password:string) {
    return this.request('/auth/owner/football-admins/'+encodeURIComponent(userId)+'/password',{method:'PATCH',body:JSON.stringify({password})});
  }
  public static async getFootballMatches() { return this.request<{matches:any[]}>('/football/matches'); }
  public static async createFootballMatch(payload:{teamA:string;teamB:string;matchDate:string;startTime:string;durationMinutes:number}) {
    return this.request('/football/matches',{method:'POST',body:JSON.stringify(payload)});
  }
  public static async recordFootballGoal(matchId:string,team:'A'|'B') {
    return this.request('/football/matches/'+encodeURIComponent(matchId)+'/goal',{method:'PATCH',body:JSON.stringify({team})});
  }
  public static async updateFootballMatchStatus(matchId:string,status:'LIVE'|'COMPLETED'|'UPCOMING') {
    return this.request('/football/matches/'+encodeURIComponent(matchId)+'/status',{method:'PATCH',body:JSON.stringify({status})});
  }
  public static async getFootballMarket(matchId:string) {
    return this.request<{match:any;market:any|null}>(`/football/matches/${encodeURIComponent(matchId)}/market`);
  }
  public static async setFootballMarket(matchId:string,payload:{backOddsA:number;layOddsA:number;backOddsB:number;layOddsB:number;backOddsDraw:number;layOddsDraw:number;bettingOpen:boolean}) {
    return this.request(`/football/matches/${encodeURIComponent(matchId)}/market`,{method:'PATCH',body:JSON.stringify(payload)});
  }
  public static async placeFootballBet(matchId:string,payload:{selection:'A'|'B'|'DRAW';side:'BACK'|'LAY';amount:string}) {
    const user=this.requireCurrentUser();
    const operation=`football-bet:${user.id}:${matchId}:${JSON.stringify(payload)}`;
    const idempotencyKey=await this.pendingKey(operation,'FOOTBALL_BET');
    const result=await this.request(`/football/matches/${encodeURIComponent(matchId)}/bets`,{
      method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:JSON.stringify(payload)});
    this.clearPendingKey(operation);
    return result;
  }
  public static async settleFootballBets(matchId:string,outcome:'A'|'B'|'DRAW'|'VOID') {
    return this.request(`/football/matches/${encodeURIComponent(matchId)}/settle`,{method:'POST',body:JSON.stringify({outcome})});
  }

  // Cricket — owner-only manual scoring tools
  public static async cricketAdminLogin(credentials: { username: string; password: string }) {
    return this.request('/cricket/admin/login', { method:'POST', body:JSON.stringify(credentials) });
  }

  public static async getBlacff07MatchScore(matchId:string) {
    return this.request('/cricket/providers/blacff07/matches/' + encodeURIComponent(matchId) + '/score', { cache:'no-store' });
  }
  public static async getBlacff07MatchLiveScore(matchId:string) {
    return this.request('/cricket/providers/blacff07/matches/' + encodeURIComponent(matchId) + '/score/live', { cache:'no-store' });
  }

  public static async getCricketProviderLiveScores() {
    return this.request<{ matches: any[] }>('/cricket/provider-live-scores');
  }

  public static async getCricketAdminFeed() {
    return this.request<{ matches: any[] }>('/cricket/admin-feed');
  }

  public static async createCricketMatchFromFeed(fixtureKey:string) {
    return this.request('/cricket/matches/from-feed', { method:'POST', body:JSON.stringify({fixtureKey}) });
  }

  public static async getCricketMatches() {
    return this.request<{ matches: any[] }>('/cricket/matches', { cache: 'no-store' });
  }

  public static async getCricketFixtures(month=new Date().toISOString().slice(0,7)) {
    return this.request<{ fixtures:any[] }>(`/cricket/fixtures?month=${encodeURIComponent(month)}`);
  }

  public static async getUpcomingCricketFixtures(fromDate=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})) {
    return this.request<{ fixtures:any[]; fromDate:string }>(`/cricket/fixtures?from_date=${encodeURIComponent(fromDate)}`);
  }

  public static async createCricketMatch(payload: { tournament:string; format:'T20'|'ODI'|'LEAGUE'; matchCategory:'INTERNATIONAL'|'DOMESTIC'; oversLimit:number; teamA:string; teamB:string; venue:string; matchDate:string; startTime:string }) {
    return this.request('/cricket/matches', { method:'POST', body:JSON.stringify(payload) });
  }

  public static async updateCricketToss(matchId:string,payload:{tossWinner:string;tossDecision:'BAT'|'BOWL'}) {
    return this.request('/cricket/matches/'+encodeURIComponent(matchId)+'/toss',{method:'PATCH',body:JSON.stringify(payload)});
  }

  public static async recordCricketDelivery(matchId:string, payload: { batterRuns:number; isWicket:boolean }) {
    return this.request(`/cricket/matches/${encodeURIComponent(matchId)}/deliveries`, {
      method:'POST', body:JSON.stringify(payload),
    });
  }

  public static async updateCricketMatchStatus(matchId:string, payload:Record<string,unknown>) {
    return this.request(`/cricket/matches/${encodeURIComponent(matchId)}/status`, {
      method:'PATCH', body:JSON.stringify(payload),
    });
  }

  public static async getCricketMatch(matchId:string) {
    return this.request(`/cricket/matches/${encodeURIComponent(matchId)}`, { cache: 'no-store' });
  }

  public static async undoLastCricketDelivery(matchId:string) {
    return this.request(`/cricket/matches/${encodeURIComponent(matchId)}/undo-last-delivery`, {method:'POST',body:JSON.stringify({})});
  }

}
