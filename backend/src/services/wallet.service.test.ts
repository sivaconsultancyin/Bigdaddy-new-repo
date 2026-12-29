import assert from 'node:assert/strict';
import test from 'node:test';
import { UserRole, WalletType } from '../../../shared/src/types';
import { db } from '../db/storage';
import { postgresStore } from '../db/postgres';
import { backendWalletService } from './wallet.service';

test('wallet service returns the current Supabase balance instead of the stale in-memory snapshot', async () => {
  const store = postgresStore as any;
  const storage = db as any;
  const originalIsReady = store.isReady;
  const originalFetchWalletById = store.fetchWalletById;
  const originalGetWalletByUserId = storage.getWalletByUserId;
  const originalGetWallet = storage.getWallet;

  const cachedWallet = {
    id: 'wallet-player-test',
    userId: 'player-test',
    walletType: WalletType.PLAYER,
    balance: '1000',
    reservedBalance: '0',
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };

  try {
    store.isReady = () => true;
    store.fetchWalletById = async (walletId: string) => ({
      ...cachedWallet,
      id: walletId,
      balance: '750',
      updatedAt: new Date().toISOString(),
    });
    storage.getWalletByUserId = () => cachedWallet;
    storage.getWallet = () => cachedWallet;

    const playerWallet = await backendWalletService.getWalletByUserId('player-test', UserRole.PLAYER);
    assert.equal(playerWallet?.balance, '750');

    const poolWallet = await backendWalletService.getWallet('wallet-pool-andar-bahar');
    assert.equal(poolWallet?.balance, '750');
  } finally {
    store.isReady = originalIsReady;
    store.fetchWalletById = originalFetchWalletById;
    storage.getWalletByUserId = originalGetWalletByUserId;
    storage.getWallet = originalGetWallet;
  }
});
