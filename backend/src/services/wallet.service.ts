import {
  GameInfo,
  TransactionType,
  User,
  UserRole,
  Wallet,
  WalletTransaction,
} from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { db } from '../db/storage';
import { AuthService } from './auth.service';

class BackendWalletService {
  public async verifySessionToken(token: string): Promise<{
    id: string;
    username: string;
    role: UserRole;
    parentId: string | null;
  } | null> {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) return null;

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
    return db.getWallet(walletId) ?? null;
  }

  public async getWalletByUserId(userId: string, role?: UserRole): Promise<Wallet | null> {
    if (role === UserRole.OWNER) {
      return this.getWallet(SYSTEM_WALLETS.TREASURY);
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
    return db.executeTransferAtomic(params);
  }

  public async getGamesWithPoolBalances(): Promise<GameInfo[]> {
    return db.getGames();
  }

  public async getSafeUserById(userId: string): Promise<User | null> {
    const local = db.getUserById(userId);
    if (!local) return null;
    const { passwordHash: _, ...safe } = local;
    return safe;
  }
}

export const backendWalletService = new BackendWalletService();
