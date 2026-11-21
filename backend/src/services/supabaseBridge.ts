import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  GameInfo,
  GameStatus,
  TransactionType,
  User,
  UserRole,
  Wallet,
  WalletTransaction,
  WalletType,
} from '../../../shared/src/types';
import { GAMES_CATALOG, SYSTEM_WALLETS } from '../../../shared/src/constants';
import { config } from '../config';
import { db } from '../db/storage';
import { AuthService } from './auth.service';

function mapSupabaseWallet(row: any): Wallet {
  return {
    id: String(row.id),
    userId: row.user_id ?? null,
    walletType: row.wallet_type as WalletType,
    gameId: row.game_id ?? null,
    balance: String(row.balance ?? '0'),
    reservedBalance: String(row.reserved_balance ?? '0'),
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

class SupabaseBackendBridge {
  private supabase: SupabaseClient | null = null;

  constructor() {
    if (config.supabaseConfigured) {
      this.supabase = createClient(config.supabaseUrl, config.supabaseKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });
    }
  }

  public get isSupabaseConnected(): boolean {
    return this.supabase !== null;
  }

  public async verifySessionToken(token: string): Promise<{
    id: string;
    username: string;
    role: UserRole;
    parentId: string | null;
  } | null> {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) return null;

    // 1. Verify via Supabase HTTPS session RPC when Supabase is configured
    if (this.supabase) {
      try {
        const { data, error } = await this.supabase.rpc('auth_verify_session', {
          p_token: cleanToken,
        });
        if (!error && data?.user?.id) {
          return {
            id: String(data.user.id),
            username: String(data.user.username || 'Player'),
            role: data.user.role as UserRole,
            parentId: data.user.parentId ?? null,
          };
        }
      } catch {
        // Fall through to JWT / Supabase Auth check
      }

      // 2. If token is a Supabase Auth JWT, verify via Supabase HTTPS auth.getUser
      if (cleanToken.split('.').length === 3) {
        try {
          const { data, error } = await this.supabase.auth.getUser(cleanToken);
          if (!error && data?.user?.id) {
            const meta = data.user.user_metadata || {};
            const role = (meta.role as UserRole) || UserRole.PLAYER;
            return {
              id: data.user.id,
              username: String(meta.username || data.user.email?.split('@')[0] || 'player'),
              role,
              parentId: meta.parentId ?? null,
            };
          }
        } catch {
          // Fall through to local JWT verification
        }
      }
    }

    // 3. Local JWT verification (dev/preview or backend-issued tokens)
    const payload = AuthService.verifyToken(cleanToken);
    if (payload && typeof payload.id === 'string') {
      const localUser = db.getUserById(payload.id);
      if (localUser) {
        return {
          id: localUser.id,
          username: localUser.username,
          role: localUser.role,
          parentId: localUser.parentId,
        };
      }
    }

    return null;
  }

  public async getWallet(walletId: string): Promise<Wallet | null> {
    if (this.supabase) {
      const { data, error } = await this.supabase
        .from('wallets')
        .select('*')
        .eq('id', walletId)
        .maybeSingle();
      if (error) {
        throw new Error(`Supabase wallet read failed: ${error.message}`);
      }
      return data ? mapSupabaseWallet(data) : null;
    }

    return db.getWallet(walletId) ?? null;
  }

  public async getWalletByUserId(userId: string, role?: UserRole): Promise<Wallet | null> {
    if (role === UserRole.OWNER) {
      return this.getWallet(SYSTEM_WALLETS.TREASURY);
    }

    if (this.supabase) {
      const { data, error } = await this.supabase
        .from('wallets')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) {
        throw new Error(`Supabase user wallet fetch failed: ${error.message}`);
      }
      if (data) return mapSupabaseWallet(data);

      const walletType =
        role === UserRole.SUPER_ADMIN
          ? WalletType.SUPER_ADMIN
          : role === UserRole.ADMIN
          ? WalletType.ADMIN
          : WalletType.PLAYER;
      const { data: ensured, error: ensureErr } = await this.supabase.rpc('wallet_ensure_user', {
        p_user_id: userId,
        p_wallet_type: walletType,
      });
      if (ensureErr) {
        throw new Error(`Supabase wallet init failed: ${ensureErr.message}`);
      }
      return ensured ? mapSupabaseWallet(ensured) : null;
    }

    return db.getWalletByUserId(userId) ?? null;
  }

  public async executeTransfer(params: {
    sourceWalletId: string;
    targetWalletId: string;
    amount: string;
    type: TransactionType;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, any>;
  }): Promise<WalletTransaction> {
    if (this.supabase) {
      const { data, error } = await this.supabase.rpc('wallet_execute_transfer', {
        p_source_wallet_id: params.sourceWalletId,
        p_target_wallet_id: params.targetWalletId,
        p_amount: Number(params.amount),
        p_type: params.type,
        p_idempotency_key: params.idempotencyKey,
        p_description: params.description,
        p_metadata: params.metadata || {},
      });
      if (error) {
        throw new Error(error.message || 'Supabase wallet transfer failed');
      }

      return {
        id: String(data?.id || `tx-${Date.now()}`),
        idempotencyKey: params.idempotencyKey,
        type: params.type,
        amount: String(data?.amount || params.amount),
        sourceWalletId: params.sourceWalletId,
        targetWalletId: params.targetWalletId,
        status: 'COMPLETED',
        metadata: params.metadata,
        createdAt: new Date().toISOString(),
      };
    }

    return db.executeTransfer(params);
  }

  public async getGamesWithPoolBalances(): Promise<GameInfo[]> {
    if (!this.supabase) {
      return db.getGames();
    }

    const { data, error } = await this.supabase
      .from('wallets')
      .select('*')
      .eq('wallet_type', WalletType.GAME_POOL);

    const walletMap = new Map<string, Wallet>();
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const mapped = mapSupabaseWallet(row);
        walletMap.set(mapped.id, mapped);
      }
    }

    return GAMES_CATALOG.map((g) => ({
      id: g.id,
      code: g.code,
      name: g.name,
      status: GameStatus.ACTIVE,
      poolWalletId: g.poolWalletId,
      poolBalance: walletMap.get(g.poolWalletId)?.balance ?? '0',
      minBet: g.minBet,
      maxBet: g.maxBet,
      description: g.description,
      iconName: g.iconName,
      route: g.route,
    }));
  }

  public async getSafeUserById(userId: string): Promise<User | null> {
    if (this.supabase) {
      const { data, error } = await this.supabase
        .from('app_users')
        .select('id, username, email, role, parent_id, referral_code, referred_by, upi_id, upi_qr_code, payment_account_name, created_at, updated_at')
        .eq('id', userId)
        .maybeSingle();
      if (!error && data) {
        return {
          id: data.id,
          username: data.username,
          email: data.email,
          role: data.role as UserRole,
          parentId: data.parent_id ?? null,
          referralCode: data.referral_code ?? undefined,
          referredBy: data.referred_by ?? null,
          upiId: data.upi_id ?? undefined,
          upiQrCode: data.upi_qr_code ?? undefined,
          paymentAccountName: data.payment_account_name ?? undefined,
          createdAt: data.created_at,
          updatedAt: data.updated_at,
        };
      }
    }

    const local = db.getUserById(userId);
    if (!local) return null;
    const { passwordHash: _, ...safe } = local;
    return safe;
  }
}

export const backendWalletBridge = new SupabaseBackendBridge();
