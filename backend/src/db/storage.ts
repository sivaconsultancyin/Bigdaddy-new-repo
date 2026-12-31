import fs from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import {
  User,
  UserRole,
  Wallet,
  WalletType,
  TokenRequest,
  TokenRequestStatus,
  WithdrawalRequest,
  WithdrawalRequestStatus,
  LedgerEntry,
  LedgerDirection,
  WalletTransaction,
  TransactionType,
  AuditLog,
  GameInfo,
  AviatorBet,
  BetStatus,
  RoundStatus,
  LeaderboardEntry,
  LeaderboardTrend,
  GlobalLeaderboardResponse,
} from '../../../shared/src/types';
import {
  MAX_TOKEN_SUPPLY_BIGINT,
  MAX_TOKEN_SUPPLY,
  SYSTEM_WALLETS,
  GAMES_CATALOG,
} from '../../../shared/src/constants';
import { postgresStore, StorageSnapshot } from './postgres';
import { toPaise, fromPaise } from '../../../shared/src/utils/money';

interface StoredUser extends User {
  passwordHash: string;
}

export class StorageEngine {
  private users: Map<string, StoredUser> = new Map();
  private wallets: Map<string, Wallet> = new Map();
  private ledger: LedgerEntry[] = [];
  private transactions: Map<string, WalletTransaction> = new Map();
  private idempotencyKeys: Set<string> = new Set();
  private tokenRequests: Map<string, TokenRequest> = new Map();
  private withdrawalRequests: Map<string, WithdrawalRequest> = new Map();
  private referralCodes: Map<string, { code: string; ownerUserId: string; adminId: string; active: boolean }> = new Map();
  private games: Map<string, GameInfo> = new Map();
  private auditLogs: AuditLog[] = [];
  private isInitialized = false;
  private snapshotFilePath: string | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private leaderboardRankState: Map<string, { rank: number; previousRank: number | null; updatedAt: number }> = new Map();

  constructor() {
    this.snapshotFilePath = this.resolveSnapshotPath();
    const isProductionRuntime =
      process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';
    if (!this.loadFromDisk() && !isProductionRuntime) {
      this.initializeGenesisState();
      this.flushToDisk();
    }
    this.refreshLeaderboardRankSnapshots(true);
  }

  public async init(): Promise<void> {
    if (!postgresStore.isConfigured()) {
      return;
    }

    const connected = await postgresStore.connectAndEnsureSchema();
    if (!connected) {
      return;
    }

    const transportLabel = postgresStore.isHttpsMode() ? 'Supabase HTTPS' : 'Supabase PostgreSQL';
    const snapshot = await postgresStore.loadSnapshot({ includeFinancialHistory: false });
    const hasStoredData = snapshot
      ? Object.entries(snapshot).some(([key, value]) =>
          key === 'hasFinancialHistory'
            ? value === true
            : Array.isArray(value) && value.length > 0
        )
      : false;

    if (snapshot && hasStoredData) {
      if (this.isProductionRuntime() && this.isRecoverableOwnerBootstrap(snapshot)) {
        const existingOwner = snapshot.users[0] as StoredUser;
        this.initializeProductionGenesis(
          { username: existingOwner.username, email: existingOwner.email, password: '' },
          existingOwner
        );
        await postgresStore.seedInitialState(this.exportSnapshot());
        console.log(`🗄️ Recovered incomplete production genesis without changing the existing Owner in ${transportLabel}`);
        return;
      }

      if (snapshot.users.length === 0 || snapshot.wallets.length === 0 || snapshot.games.length === 0) {
        throw new Error(
          'PRODUCTION_DATABASE_INCOMPLETE: Existing database records are partial. Refusing to seed over or repair financial data automatically.'
        );
      }
      this.applySnapshot(snapshot);
      this.validateTokenSupplyInvariant();
      console.log(`🗄️ Hydrated BigDaddy Casino ledger from ${transportLabel} (${this.users.size} users, ${this.wallets.size} wallets)`);
      return;
    }

    const isProductionRuntime =
      process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';
    if (isProductionRuntime) {
      const username = String(process.env.BOOTSTRAP_OWNER_USERNAME || '').trim();
      const email = String(process.env.BOOTSTRAP_OWNER_EMAIL || '').trim().toLowerCase();
      const password = String(process.env.BOOTSTRAP_OWNER_PASSWORD || '');
      if (!username || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
        throw new Error('PRODUCTION_BOOTSTRAP_REQUIRED: Set BOOTSTRAP_OWNER_USERNAME (3-32 letters, numbers, dots, underscores or hyphens).');
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('PRODUCTION_BOOTSTRAP_REQUIRED: Set a valid BOOTSTRAP_OWNER_EMAIL.');
      }
      if (password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
        throw new Error('PRODUCTION_BOOTSTRAP_REQUIRED: BOOTSTRAP_OWNER_PASSWORD must be at least 12 characters and include uppercase, lowercase, number, and symbol.');
      }

      this.initializeProductionGenesis({ username, email, password });
      await postgresStore.seedInitialState(this.exportSnapshot());
      console.log(`🗄️ Provisioned initial production Owner and system wallets in ${transportLabel}`);
      return;
    }

    await postgresStore.seedInitialState(this.exportSnapshot());
    console.log(`🗄️ Seeded initial BigDaddy Casino genesis state into ${transportLabel}`);
  }

  private isProductionRuntime(): boolean {
    return process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';
  }

  private isRecoverableOwnerBootstrap(snapshot: StorageSnapshot): boolean {
    return (
      snapshot.users.length === 1 &&
      snapshot.users[0].role === UserRole.OWNER &&
      snapshot.wallets.length === 0 &&
      snapshot.games.length === 0 &&
      snapshot.transactions.length === 0 &&
      snapshot.ledger.length === 0 &&
      snapshot.tokenRequests.length === 0 &&
      snapshot.hasTokenRequests !== true &&
      snapshot.withdrawalRequests.length === 0 &&
      snapshot.referralCodes.length === 0 &&
      snapshot.auditLogs.length === 0 &&
      snapshot.hasFinancialHistory !== true
    );
  }

  private initializeProductionGenesis(
    owner: { username: string; email: string; password: string },
    existingOwner?: StoredUser
  ) {
    this.users = new Map();
    this.wallets = new Map();
    this.ledger = [];
    this.transactions = new Map();
    this.idempotencyKeys = new Set();
    this.tokenRequests = new Map();
    this.withdrawalRequests = new Map();
    this.referralCodes = new Map();
    this.games = new Map();
    this.auditLogs = [];

    const now = new Date().toISOString();
    const ownerUser: StoredUser = existingOwner
      ? { ...existingOwner, role: UserRole.OWNER, parentId: null }
      : {
          id: `user-owner-${Date.now()}`,
          username: owner.username,
          email: owner.email,
          passwordHash: bcrypt.hashSync(owner.password, bcrypt.genSaltSync(12)),
          role: UserRole.OWNER,
          parentId: null,
          createdAt: now,
          updatedAt: now,
        };
    this.users.set(ownerUser.id, ownerUser);

    const treasuryWallet: Wallet = {
      id: SYSTEM_WALLETS.TREASURY,
      userId: null,
      walletType: WalletType.TREASURY,
      balance: MAX_TOKEN_SUPPLY,
      reservedBalance: '0',
      createdAt: now,
      updatedAt: now,
    };
    const escrowWallet: Wallet = {
      id: SYSTEM_WALLETS.BET_ESCROW,
      userId: null,
      walletType: WalletType.ESCROW,
      balance: '0',
      reservedBalance: '0',
      createdAt: now,
      updatedAt: now,
    };
    this.wallets.set(treasuryWallet.id, treasuryWallet);
    this.wallets.set(escrowWallet.id, escrowWallet);

    for (const game of GAMES_CATALOG) {
      const poolWallet: Wallet = {
        id: game.poolWalletId,
        userId: null,
        walletType: WalletType.GAME_POOL,
        gameId: game.id,
        balance: '0',
        reservedBalance: '0',
        createdAt: now,
        updatedAt: now,
      };
      this.wallets.set(poolWallet.id, poolWallet);
      this.games.set(game.id, {
        id: game.id,
        name: game.name,
        code: game.code,
        status: game.status as any,
        poolWalletId: game.poolWalletId,
        poolBalance: '0',
        minBet: game.minBet,
        maxBet: game.maxBet,
        description: game.description,
        iconName: game.iconName,
        route: game.route,
      });
    }

    const genesisTransaction: WalletTransaction = {
      id: 'tx-genesis-001',
      idempotencyKey: 'GENESIS_MINT',
      type: TransactionType.SYSTEM_INITIALIZATION,
      amount: MAX_TOKEN_SUPPLY,
      sourceWalletId: null,
      targetWalletId: SYSTEM_WALLETS.TREASURY,
      status: 'COMPLETED',
      metadata: { reason: 'Production genesis allocation to Owner Treasury' },
      createdAt: now,
    };
    this.transactions.set(genesisTransaction.id, genesisTransaction);
    this.idempotencyKeys.add(genesisTransaction.idempotencyKey);
    this.ledger.push({
      id: 'led-genesis-001',
      transactionId: genesisTransaction.id,
      walletId: SYSTEM_WALLETS.TREASURY,
      direction: LedgerDirection.CREDIT,
      amount: MAX_TOKEN_SUPPLY,
      balanceAfter: MAX_TOKEN_SUPPLY,
      description: 'Production genesis minting into Owner Treasury',
      timestamp: now,
    });

    this.isInitialized = true;
    this.validateTokenSupplyInvariant();
    this.refreshLeaderboardRankSnapshots(true);
  }

  public isPostgresConnected(): boolean {
    return postgresStore.isReady();
  }

  public async flushAll(): Promise<void> {
    this.flushToDisk();
    await postgresStore.flushAndClose();
  }

  private exportSnapshot(): StorageSnapshot {
    return {
      users: Array.from(this.users.values()),
      wallets: Array.from(this.wallets.values()),
      transactions: Array.from(this.transactions.values()),
      ledger: [...this.ledger],
      tokenRequests: Array.from(this.tokenRequests.values()),
      withdrawalRequests: Array.from(this.withdrawalRequests.values()),
      referralCodes: Array.from(this.referralCodes.values()),
      games: Array.from(this.games.values()),
      auditLogs: [...this.auditLogs],
    };
  }

  private applySnapshot(snapshot: StorageSnapshot) {
    this.users = new Map(snapshot.users.map((u) => [u.id, u]));
    this.wallets = new Map(snapshot.wallets.map((w) => [w.id, w]));
    this.transactions = new Map(snapshot.transactions.map((t) => [t.id, t]));
    this.idempotencyKeys = new Set(snapshot.transactions.map((t) => t.idempotencyKey));
    this.ledger = snapshot.ledger;
    this.tokenRequests = new Map(snapshot.tokenRequests.map((r) => [r.id, r]));
    this.withdrawalRequests = new Map(snapshot.withdrawalRequests.map((w) => [w.id, w]));
    this.referralCodes = new Map(snapshot.referralCodes.map((c) => [c.code, c]));
    // Backfill unique referral IDs for Admins created before Admin referrals existed.
    for (const admin of this.users.values()) {
      if (admin.role !== UserRole.ADMIN) continue;
      if (!admin.referralCode) {
        admin.referralCode = this.generateUniqueReferralCode('AD');
        const referral = { code: admin.referralCode, ownerUserId: admin.id, adminId: admin.id, active: true };
        this.referralCodes.set(referral.code, referral);
        postgresStore.persistUserCreated({ user: admin, referral });
      } else if (!this.referralCodes.has(admin.referralCode)) {
        const referral = { code: admin.referralCode, ownerUserId: admin.id, adminId: admin.id, active: true };
        this.referralCodes.set(referral.code, referral);
        postgresStore.persistUserCreated({ user: admin, referral });
      }
    }
    this.games = new Map(snapshot.games.map((g) => [g.id, g]));
    this.auditLogs = snapshot.auditLogs;
    this.isInitialized = true;
    this.refreshLeaderboardRankSnapshots(true);
  }

  private resolveSnapshotPath(): string | null {
    const rawDir = String(process.env.DATA_DIR || '').trim();
    if (!rawDir) return null;
    const baseDir = path.resolve(rawDir);
    const targetPath = path.resolve(baseDir, 'casino-state.json');
    if (!targetPath.startsWith(baseDir + path.sep)) {
      return null;
    }
    return targetPath;
  }

  private loadFromDisk(): boolean {
    if (!this.snapshotFilePath) return false;
    try {
      if (!fs.existsSync(this.snapshotFilePath)) return false;
      const raw = fs.readFileSync(this.snapshotFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed?.users) || !Array.isArray(parsed?.wallets)) return false;

      this.users = new Map(parsed.users);
      this.wallets = new Map(parsed.wallets);
      this.ledger = Array.isArray(parsed.ledger) ? parsed.ledger : [];
      this.transactions = new Map(Array.isArray(parsed.transactions) ? parsed.transactions : []);
      this.idempotencyKeys = new Set(Array.isArray(parsed.idempotencyKeys) ? parsed.idempotencyKeys : []);
      this.tokenRequests = new Map(Array.isArray(parsed.tokenRequests) ? parsed.tokenRequests : []);
      this.withdrawalRequests = new Map(Array.isArray(parsed.withdrawalRequests) ? parsed.withdrawalRequests : []);
      this.referralCodes = new Map(Array.isArray(parsed.referralCodes) ? parsed.referralCodes : []);
      this.games = new Map(Array.isArray(parsed.games) ? parsed.games : []);
      this.auditLogs = Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [];
      this.isInitialized = true;
      this.validateTokenSupplyInvariant();
      return true;
    } catch (err) {
      console.warn('Could not load storage snapshot, initializing fresh genesis state:', err);
      return false;
    }
  }

  private scheduleSave() {
    if (!this.snapshotFilePath || !this.isInitialized) return;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushToDisk();
    }, 500);
    if (typeof this.saveTimer.unref === 'function') {
      this.saveTimer.unref();
    }
  }

  public flushToDisk() {
    if (!this.snapshotFilePath || !this.isInitialized) return;
    try {
      const dir = path.dirname(this.snapshotFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.snapshotFilePath}.tmp`;
      const payload = JSON.stringify({
        users: Array.from(this.users.entries()),
        wallets: Array.from(this.wallets.entries()),
        ledger: this.ledger,
        transactions: Array.from(this.transactions.entries()),
        idempotencyKeys: Array.from(this.idempotencyKeys.values()),
        tokenRequests: Array.from(this.tokenRequests.entries()),
        withdrawalRequests: Array.from(this.withdrawalRequests.entries()),
        referralCodes: Array.from(this.referralCodes.entries()),
        games: Array.from(this.games.entries()),
        auditLogs: this.auditLogs,
      });
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, this.snapshotFilePath);
    } catch (err) {
      console.warn('Failed to persist storage snapshot to disk:', err);
    }
  }

  private initializeGenesisState() {
    if (this.isInitialized) return;

    // 1. Initialize System Wallets
    const treasuryWallet: Wallet = {
      id: SYSTEM_WALLETS.TREASURY,
      userId: null,
      walletType: WalletType.TREASURY,
      balance: MAX_TOKEN_SUPPLY, // 10,000,000,000
      reservedBalance: '0',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(treasuryWallet.id, treasuryWallet);

    const escrowWallet: Wallet = {
      id: SYSTEM_WALLETS.BET_ESCROW,
      userId: null,
      walletType: WalletType.ESCROW,
      balance: '0',
      reservedBalance: '0',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(escrowWallet.id, escrowWallet);

    // 2. Initialize Game Pools
    for (const game of GAMES_CATALOG) {
      const poolWallet: Wallet = {
        id: game.poolWalletId,
        userId: null,
        walletType: WalletType.GAME_POOL,
        gameId: game.id,
        balance: '0',
        reservedBalance: '0',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.wallets.set(poolWallet.id, poolWallet);

      this.games.set(game.id, {
        id: game.id,
        name: game.name,
        code: game.code,
        status: game.status as any,
        poolWalletId: game.poolWalletId,
        poolBalance: '0',
        minBet: game.minBet,
        maxBet: game.maxBet,
        description: game.description,
        iconName: game.iconName,
        route: game.route,
      });
    }

    // Record Genesis Ledger Entry
    const genesisTx: WalletTransaction = {
      id: 'tx-genesis-001',
      idempotencyKey: 'GENESIS_MINT',
      type: TransactionType.SYSTEM_INITIALIZATION,
      amount: MAX_TOKEN_SUPPLY,
      sourceWalletId: null,
      targetWalletId: SYSTEM_WALLETS.TREASURY,
      status: 'COMPLETED',
      metadata: { reason: 'Genesis 10 Billion Token Allocation' },
      createdAt: new Date().toISOString(),
    };
    this.transactions.set(genesisTx.id, genesisTx);
    this.idempotencyKeys.add('GENESIS_MINT');

    this.ledger.push({
      id: 'led-genesis-001',
      transactionId: genesisTx.id,
      walletId: SYSTEM_WALLETS.TREASURY,
      direction: LedgerDirection.CREDIT,
      amount: MAX_TOKEN_SUPPLY,
      balanceAfter: MAX_TOKEN_SUPPLY,
      description: 'Genesis minting into Owner Treasury',
      timestamp: new Date().toISOString(),
    });

    // 3. Seed Default Hierarchy Accounts for Instant Access & Verification
    // Passwords hashed using bcrypt
    const salt = bcrypt.genSaltSync(10);

    // OWNER
    const ownerUser: StoredUser = {
      id: 'user-owner-001',
      username: 'owner',
      email: 'owner@bigdaddy.casino',
      passwordHash: bcrypt.hashSync('Owner@1234', salt),
      role: UserRole.OWNER,
      parentId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(ownerUser.id, ownerUser);

    // SUPER ADMIN (created by Owner)
    const superAdminUser: StoredUser = {
      id: 'user-superadmin-001',
      username: 'superadmin_alpha',
      email: 'superadmin@bigdaddy.casino',
      passwordHash: bcrypt.hashSync('SuperAdmin@1234', salt),
      role: UserRole.SUPER_ADMIN,
      parentId: ownerUser.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(superAdminUser.id, superAdminUser);
    this.createWalletForUser(superAdminUser.id, WalletType.SUPER_ADMIN);

    // ADMIN (created by Super Admin)
    const adminUser: StoredUser = {
      id: 'user-admin-001',
      username: 'admin_bravo',
      email: 'admin@bigdaddy.casino',
      passwordHash: bcrypt.hashSync('Admin@1234', salt),
      role: UserRole.ADMIN,
      parentId: superAdminUser.id,
      upiId: 'admin.bravo@oksbi',
      paymentAccountName: 'BigDaddy Admin Bravo Official',
      upiQrCode: 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=upi://pay?pa=admin.bravo@oksbi%26pn=BigDaddy%20Admin%20Bravo%26cu=INR',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    adminUser.referralCode = 'ADADMIN001';
    this.users.set(adminUser.id, adminUser);
    this.referralCodes.set(adminUser.referralCode, {
      code: adminUser.referralCode, ownerUserId: adminUser.id, adminId: adminUser.id, active: true,
    });
    this.createWalletForUser(adminUser.id, WalletType.ADMIN);

    // PLAYER 1 (created by Admin Bravo)
    const playerCharlie: StoredUser = {
      id: 'user-player-001',
      username: 'player_charlie',
      email: 'charlie@gmail.com',
      passwordHash: bcrypt.hashSync('Player@1234', salt),
      role: UserRole.PLAYER,
      parentId: adminUser.id,
      referralCode: 'BIGDADDY777',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(playerCharlie.id, playerCharlie);
    this.createWalletForUser(playerCharlie.id, WalletType.PLAYER);

    // Register Player Charlie's Referral Code
    this.referralCodes.set('BIGDADDY777', {
      code: 'BIGDADDY777',
      ownerUserId: playerCharlie.id,
      adminId: adminUser.id,
      active: true,
    });

    // Initial Transfers for Demo/Testing:
    // 1. Allocate 2,000,000 tokens from Treasury to Aviator Game Pool
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: SYSTEM_WALLETS.AVIATOR_POOL,
      amount: '2000000',
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: 'SEED_POOL_AVIATOR',
      description: 'Initial seed allocation to Aviator Game Pool',
    });

    // Allocate 2,000,000 tokens from Treasury to European Roulette Game Pool
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: SYSTEM_WALLETS.ROULETTE_POOL,
      amount: '2000000',
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: 'SEED_POOL_ROULETTE',
      description: 'Initial seed allocation to European Roulette Game Pool',
    });

    // Allocate 2,000,000 tokens from Treasury to Dragon Tiger Game Pool
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: SYSTEM_WALLETS.DRAGON_TIGER_POOL,
      amount: '2000000',
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: 'SEED_POOL_DRAGON_TIGER',
      description: 'Initial seed allocation to Dragon Tiger Game Pool',
    });

    // Allocate 2,000,000 tokens from Treasury to Andar Bahar Game Pool
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: SYSTEM_WALLETS.ANDAR_BAHAR_POOL,
      amount: '2000000',
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: 'SEED_POOL_ANDAR_BAHAR',
      description: 'Initial seed allocation to Andar Bahar Game Pool',
    });

    // Allocate 2,000,000 tokens from Treasury to Lucky 10 Dice Game Pool
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: SYSTEM_WALLETS.DICE_POOL,
      amount: '2000000',
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: 'SEED_POOL_DICE',
      description: 'Initial seed allocation to Lucky 10 Dice Game Pool',
    });

    // 2. Transfer 5,000,000 tokens to SuperAdmin
    const saWallet = this.getWalletByUserId(superAdminUser.id)!;
    this.executeTransfer({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: saWallet.id,
      amount: '5000000',
      type: TransactionType.TREASURY_TO_ROLE,
      idempotencyKey: 'SEED_SA_ALPHA',
      description: 'Initial allocation to SuperAdmin Alpha',
    });

    // 3. Transfer 1,000,000 tokens from SuperAdmin to Admin
    const adminWallet = this.getWalletByUserId(adminUser.id)!;
    this.executeTransfer({
      sourceWalletId: saWallet.id,
      targetWalletId: adminWallet.id,
      amount: '1000000',
      type: TransactionType.ROLE_TO_ROLE,
      idempotencyKey: 'SEED_ADMIN_BRAVO',
      description: 'Initial allocation to Admin Bravo',
    });

    // 4. Transfer 10,000 tokens from Admin to Player Charlie
    const playerWallet = this.getWalletByUserId(playerCharlie.id)!;
    this.executeTransfer({
      sourceWalletId: adminWallet.id,
      targetWalletId: playerWallet.id,
      amount: '10000',
      type: TransactionType.ROLE_TO_PLAYER,
      idempotencyKey: 'SEED_PLAYER_CHARLIE',
      description: 'Initial welcome balance to Player Charlie',
    });

    // PLAYER 2 (Testing Player account created under Admin Bravo)
    const testPlayer: StoredUser = {
      id: 'user-player-test',
      username: 'testplayer',
      email: 'testplayer@bigdaddy.casino',
      passwordHash: bcrypt.hashSync('Test@1234', salt),
      role: UserRole.PLAYER,
      parentId: adminUser.id,
      referralCode: 'TEST777',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(testPlayer.id, testPlayer);
    const testPlayerWallet = this.createWalletForUser(testPlayer.id, WalletType.PLAYER);
    this.referralCodes.set('TEST777', {
      code: 'TEST777',
      ownerUserId: testPlayer.id,
      adminId: adminUser.id,
      active: true,
    });
    this.executeTransfer({
      sourceWalletId: adminWallet.id,
      targetWalletId: testPlayerWallet.id,
      amount: '50000',
      type: TransactionType.ROLE_TO_PLAYER,
      idempotencyKey: 'SEED_PLAYER_TEST',
      description: 'Initial testing balance to testplayer',
    });

    // 5. Seed a pending token request for demonstration
    this.createTokenRequest({
      requesterId: playerCharlie.id,
      amount: '5000',
      note: 'Need chips for Aviator night session',
    });

    this.isInitialized = true;
    this.validateTokenSupplyInvariant();
  }

  // --- WALLET MANAGEMENT ---

  public createWalletForUser(userId: string, walletType: WalletType): Wallet {
    const existing = this.getWalletByUserId(userId);
    if (existing) return existing;

    const wallet: Wallet = {
      id: `wallet-user-${userId}`,
      userId,
      walletType,
      balance: '0',
      reservedBalance: '0',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.wallets.set(wallet.id, wallet);
    return wallet;
  }

  public getWallet(walletId: string): Wallet | undefined {
    return this.wallets.get(walletId);
  }

  public syncWalletSnapshot(wallet: Wallet): void {
    if (!wallet?.id) throw new Error('INVALID_WALLET_SNAPSHOT');
    this.wallets.set(wallet.id, { ...wallet });
  }

  public async refreshWalletById(walletId: string): Promise<Wallet | undefined> {
    const freshWallet = await postgresStore.fetchWalletById(walletId);
    if (freshWallet) {
      this.syncWalletSnapshot(freshWallet);
      return freshWallet;
    }
    return this.getWallet(walletId);
  }

  public getWalletByUserId(userId: string): Wallet | undefined {
    for (const w of this.wallets.values()) {
      if (w.userId === userId) return w;
    }
    return undefined;
  }

  public getTreasuryWallet(): Wallet {
    return this.wallets.get(SYSTEM_WALLETS.TREASURY)!;
  }

  public getEscrowWallet(): Wallet {
    return this.wallets.get(SYSTEM_WALLETS.BET_ESCROW)!;
  }

  public getGamePoolWallet(gameCode: string): Wallet | undefined {
    const game = Array.from(this.games.values()).find((g) => g.code === gameCode);
    if (!game) return undefined;
    return this.wallets.get(game.poolWalletId);
  }

  public getAllWallets(): Wallet[] {
    return Array.from(this.wallets.values());
  }

  // --- TOKEN SUPPLY INVARIANT VERIFICATION ---

  public validateTokenSupplyInvariant(): boolean {
    // Wallet NUMERIC values are rupees. Compare exact paise integers so
    // PostgreSQL strings such as "1000144.00" never reach BigInt directly.
    let totalSumPaise = 0n;
    for (const wallet of this.wallets.values()) {
      const balancePaise = toPaise(wallet.balance);
      const reservedPaise = toPaise(wallet.reservedBalance);
      if (balancePaise < 0n || reservedPaise < 0n) {
        throw new Error(
          `Negative balance detected in wallet ${wallet.id}: balance=${wallet.balance}, reserved=${wallet.reservedBalance}`
        );
      }
      totalSumPaise += balancePaise + reservedPaise;
    }

    const maxSupplyPaise = MAX_TOKEN_SUPPLY_BIGINT * 100n;
    if (totalSumPaise !== maxSupplyPaise) {
      throw new Error(
        `CRITICAL INVARIANT VIOLATION: Total tokens in circulation (${fromPaise(totalSumPaise)} INR) does not match MAX_TOKEN_SUPPLY (${MAX_TOKEN_SUPPLY} INR)`
      );
    }
    return true;
  }

  public getSupplySummary() {
    let circulatingRoles = 0n;
    let gamePools = 0n;
    let treasury = 0n;
    let escrow = 0n;

    for (const wallet of this.wallets.values()) {
      const totalInWalletPaise = toPaise(wallet.balance) + toPaise(wallet.reservedBalance);
      if (wallet.walletType === WalletType.TREASURY) {
        treasury += totalInWalletPaise;
      } else if (wallet.walletType === WalletType.GAME_POOL) {
        gamePools += totalInWalletPaise;
      } else if (wallet.walletType === WalletType.ESCROW) {
        escrow += totalInWalletPaise;
      } else {
        circulatingRoles += totalInWalletPaise;
      }
    }

    const totalCalculatedPaise = treasury + gamePools + escrow + circulatingRoles;
    const isValid = totalCalculatedPaise === MAX_TOKEN_SUPPLY_BIGINT * 100n;

    return {
      maxSupply: MAX_TOKEN_SUPPLY,
      circulating: fromPaise(circulatingRoles + gamePools + escrow),
      treasuryBalance: fromPaise(treasury),
      gamePoolsBalance: fromPaise(gamePools),
      roleWalletsBalance: fromPaise(circulatingRoles),
      escrowBalance: fromPaise(escrow),
      totalCalculated: fromPaise(totalCalculatedPaise),
      isSupplyValid: isValid,
    };
  }

  // --- ATOMIC TRANSFERS & DOUBLE-ENTRY LEDGER ---

  public async executeTransferAtomic(params: {
    sourceWalletId: string;
    targetWalletId: string;
    amount: string;
    type: TransactionType;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, any>;
  }): Promise<WalletTransaction> {
    const amount = String(params.amount);
    // NUMERIC(30,2) stores rupees with up to 28 integer digits and 2 paise digits.
    if (!/^(?=.*[1-9])(?:0|[1-9][0-9]{0,27})(?:\.[0-9]{1,2})?$/.test(amount)) {
      throw new Error('Transfer amount must be positive with at most 2 decimal places and fit NUMERIC(30,2)');
    }
    const idempotencyKey = String(params.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 200) {
      throw new Error('A valid Idempotency-Key is required');
    }

    // Development/test mode keeps the existing in-memory behavior. Production must
    // use the database RPC and fail closed if the persistent store is unavailable.
    if (!postgresStore.isConfigured()) {
      return this.executeTransfer({ ...params, idempotencyKey });
    }
    if (!postgresStore.isReady()) {
      throw new Error('WALLET_DATABASE_NOT_READY: refusing to mutate an in-memory wallet');
    }

    const now = new Date().toISOString();
    const transactionId = `tx-${randomUUID()}`;
    const transaction: WalletTransaction = {
      id: transactionId,
      idempotencyKey,
      type: params.type,
      amount,
      sourceWalletId: params.sourceWalletId,
      targetWalletId: params.targetWalletId,
      status: 'COMPLETED',
      metadata: params.metadata,
      createdAt: now,
    };
    const debitEntry: LedgerEntry | undefined = params.sourceWalletId
      ? {
          id: `led-${randomUUID()}`,
          transactionId,
          walletId: params.sourceWalletId,
          direction: LedgerDirection.DEBIT,
          amount,
          balanceAfter: '0', // The database RPC calculates the authoritative balance_after.
          description: `DEBIT: ${params.description}`,
          timestamp: now,
        }
      : undefined;
    const creditEntry: LedgerEntry = {
      id: `led-${randomUUID()}`,
      transactionId,
      walletId: params.targetWalletId,
      direction: LedgerDirection.CREDIT,
      amount,
      balanceAfter: '0', // The database RPC calculates the authoritative balance_after.
      description: `CREDIT: ${params.description}`,
      timestamp: now,
    };

    const committed = await postgresStore.executeAtomicTransfer({
      transaction,
      debitEntry,
      creditEntry,
    });

    // Update this process's read cache only after the durable database commit.
    if (committed.sourceWallet) this.wallets.set(committed.sourceWallet.id, committed.sourceWallet);
    this.wallets.set(committed.targetWallet.id, committed.targetWallet);
    this.transactions.set(committed.transaction.id, committed.transaction);
    this.idempotencyKeys.add(committed.transaction.idempotencyKey);
    if (committed.debitEntry && !this.ledger.some((entry) => entry.id === committed.debitEntry!.id)) {
      this.ledger.push(committed.debitEntry);
    }
    if (!this.ledger.some((entry) => entry.id === committed.creditEntry.id)) {
      this.ledger.push(committed.creditEntry);
    }

    for (const wallet of [committed.sourceWallet, committed.targetWallet]) {
      if (wallet?.walletType === WalletType.GAME_POOL && wallet.gameId) {
        const game = this.games.get(wallet.gameId);
        if (game) game.poolBalance = wallet.balance;
      }
    }
    if (committed.transaction.type === TransactionType.BET_WIN_PAYOUT && !postgresStore.isConfigured()) {
      this.refreshLeaderboardRankSnapshots(false);
    }
    return committed.transaction;
  }

  public executeTransfer(params: {
    sourceWalletId: string | null;
    targetWalletId: string;
    amount: string;
    type: TransactionType;
    idempotencyKey: string;
    description: string;
    metadata?: Record<string, any>;
  }): WalletTransaction {
    const { sourceWalletId, targetWalletId, amount, type, idempotencyKey, description, metadata } = params;

    if (this.isInitialized && postgresStore.isConfigured()) {
      throw new Error('DURABLE_WALLET_TRANSFER_REQUIRED: use executeTransferAtomic() in persistent mode');
    }

    // Idempotency check
    if (this.idempotencyKeys.has(idempotencyKey)) {
      const existing = Array.from(this.transactions.values()).find(
        (t) => t.idempotencyKey === idempotencyKey
      );
      if (existing) return existing;
    }

    const amountBigInt = BigInt(amount);
    if (amountBigInt <= 0n) {
      throw new Error('Transfer amount must be strictly positive');
    }

    const targetWallet = this.wallets.get(targetWalletId);
    if (!targetWallet) {
      throw new Error(`Target wallet ${targetWalletId} does not exist`);
    }

    let sourceWallet: Wallet | undefined;
    if (sourceWalletId) {
      sourceWallet = this.wallets.get(sourceWalletId);
      if (!sourceWallet) {
        throw new Error(`Source wallet ${sourceWalletId} does not exist`);
      }
      const sourceBalance = BigInt(sourceWallet.balance);
      if (sourceBalance < amountBigInt) {
        throw new Error(`Insufficient funds: available ${sourceBalance}, required ${amountBigInt}`);
      }
    }

    // Atomic Execution
    const txId = `tx-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const now = new Date().toISOString();
    let debitEntry: LedgerEntry | undefined;

    if (sourceWallet) {
      const newSourceBalance = (BigInt(sourceWallet.balance) - amountBigInt).toString();
      sourceWallet.balance = newSourceBalance;
      sourceWallet.updatedAt = now;

      // Double-entry DEBIT
      debitEntry = {
        id: `led-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        transactionId: txId,
        walletId: sourceWallet.id,
        direction: LedgerDirection.DEBIT,
        amount,
        balanceAfter: newSourceBalance,
        description: `DEBIT: ${description}`,
        timestamp: now,
      };
      this.ledger.push(debitEntry);
    }

    const newTargetBalance = (BigInt(targetWallet.balance) + amountBigInt).toString();
    targetWallet.balance = newTargetBalance;
    targetWallet.updatedAt = now;

    // Double-entry CREDIT
    const creditEntry: LedgerEntry = {
      id: `led-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      transactionId: txId,
      walletId: targetWallet.id,
      direction: LedgerDirection.CREDIT,
      amount,
      balanceAfter: newTargetBalance,
      description: `CREDIT: ${description}`,
      timestamp: now,
    };
    this.ledger.push(creditEntry);

    const transaction: WalletTransaction = {
      id: txId,
      idempotencyKey,
      type,
      amount,
      sourceWalletId,
      targetWalletId,
      status: 'COMPLETED',
      metadata,
      createdAt: now,
    };

    this.transactions.set(txId, transaction);
    this.idempotencyKeys.add(idempotencyKey);

    // Update game pool balance cache if applicable
    const updatedGames: GameInfo[] = [];
    if (targetWallet.walletType === WalletType.GAME_POOL && targetWallet.gameId) {
      const g = this.games.get(targetWallet.gameId);
      if (g) {
        g.poolBalance = targetWallet.balance;
        updatedGames.push(g);
      }
    }
    if (sourceWallet && sourceWallet.walletType === WalletType.GAME_POOL && sourceWallet.gameId) {
      const g = this.games.get(sourceWallet.gameId);
      if (g) {
        g.poolBalance = sourceWallet.balance;
        updatedGames.push(g);
      }
    }

    // Strictly verify invariant
    this.validateTokenSupplyInvariant();
    if (type === TransactionType.BET_WIN_PAYOUT) {
      this.refreshLeaderboardRankSnapshots(false);
    }
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistTransfer({
        transaction,
        sourceWallet,
        targetWallet,
        debitEntry,
        creditEntry,
        updatedGames,
      });
    }

    return transaction;
  }

  // --- USERS & RBAC ---

  public getUserById(id: string): StoredUser | undefined {
    return this.users.get(id);
  }

  public getUserByUsername(username: string): StoredUser | undefined {
    for (const u of this.users.values()) {
      if (u.username.toLowerCase() === username.toLowerCase()) return u;
    }
    return undefined;
  }

  public getUserByEmail(email: string): StoredUser | undefined {
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === email.toLowerCase()) return u;
    }
    return undefined;
  }

  public getAllUsers(): User[] {
    return Array.from(this.users.values()).map(({ passwordHash, ...rest }) => rest);
  }

  private generateUniqueReferralCode(prefix: 'AD' | 'BD'): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = `${prefix}${randomBytes(5).toString('hex').toUpperCase()}`;
      if (!this.referralCodes.has(code) && !Array.from(this.users.values()).some((user) => user.referralCode === code)) {
        return code;
      }
    }
    throw new Error('Could not generate a unique referral ID');
  }

  public createUser(params: {
    username: string;
    email: string;
    password: string;
    role: UserRole;
    parentId: string | null;
    referredBy?: string | null;
  }): User {
    if (this.getUserByUsername(params.username)) {
      throw new Error(`Username ${params.username} is already taken`);
    }
    if (this.getUserByEmail(params.email)) {
      throw new Error(`Email ${params.email} is already registered`);
    }

    const salt = bcrypt.genSaltSync(10);
    const passwordHash = bcrypt.hashSync(params.password, salt);
    const id = `user-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();

    const referralCode =
      params.role === UserRole.ADMIN
        ? this.generateUniqueReferralCode('AD')
        : params.role === UserRole.PLAYER
        ? this.generateUniqueReferralCode('BD')
        : undefined;

    const storedUser: StoredUser = {
      id,
      username: params.username,
      email: params.email,
      passwordHash,
      role: params.role,
      parentId: params.parentId,
      referralCode,
      referredBy: params.referredBy || null,
      createdAt: now,
      updatedAt: now,
    };

    this.users.set(id, storedUser);

    // Create role wallet
    const walletType =
      params.role === UserRole.SUPER_ADMIN
        ? WalletType.SUPER_ADMIN
        : params.role === UserRole.ADMIN
        ? WalletType.ADMIN
        : WalletType.PLAYER;

    // Cricket Admin accounts are staff-only identities and must never receive a wallet.
    const createdWallet = params.role === UserRole.CRICKET_ADMIN ? undefined : this.createWalletForUser(id, walletType);

    // If Player has a referral code, register it
    let referralRecord: { code: string; ownerUserId: string; adminId: string; active: boolean } | undefined;
    if (referralCode && (params.role === UserRole.ADMIN || params.parentId)) {
      referralRecord = {
        code: referralCode,
        ownerUserId: id,
        adminId: params.role === UserRole.ADMIN ? id : params.parentId!,
        active: true,
      };
      this.referralCodes.set(referralCode, referralRecord);
    }

    const { passwordHash: _, ...safeUser } = storedUser;
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistUserCreated({
        user: storedUser,
        ...(createdWallet ? { wallet: createdWallet } : {}),
        referral: referralRecord,
      });
    }
    return safeUser;
  }

  public async updateUserPassword(userId: string, password: string): Promise<StoredUser> {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found');
    user.passwordHash = bcrypt.hashSync(password, bcrypt.genSaltSync(12));
    user.updatedAt = new Date().toISOString();
    this.users.set(userId, user);
    this.scheduleSave();
    if (postgresStore.isReady()) await postgresStore.persistUserPassword(userId, user.passwordHash, user.updatedAt);
    return user;
  }

  public async updateUserStatus(userId: string, isActive: boolean): Promise<StoredUser> {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found');
    user.isActive = isActive;
    user.updatedAt = new Date().toISOString();
    this.users.set(userId, user);
    this.scheduleSave();
    if (postgresStore.isReady()) await postgresStore.persistUserStatus(userId, isActive, user.updatedAt);
    return user;
  }

  public updateUserPaymentDetails(
    userId: string,
    details: { upiId?: string; upiQrCode?: string; paymentAccountName?: string }
  ): StoredUser {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found');
    if (details.upiId !== undefined) user.upiId = details.upiId;
    if (details.upiQrCode !== undefined) user.upiQrCode = details.upiQrCode;
    if (details.paymentAccountName !== undefined) user.paymentAccountName = details.paymentAccountName;
    user.updatedAt = new Date().toISOString();
    this.users.set(userId, user);
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistUserPaymentDetails(user);
    }
    return user;
  }

  // --- REFERRAL VALIDATION ---

  public getReferralCode(code: string) {
    return this.referralCodes.get(code.toUpperCase());
  }

  public getPlayerReferralStats(playerId: string): { referralCode: string | null; totalReferrals: number } {
    const player = this.users.get(playerId);
    if (!player || player.role !== UserRole.PLAYER) {
      throw new Error('Only players can view referral statistics');
    }
    const totalReferrals = Array.from(this.users.values()).filter(
      (candidate) => candidate.role === UserRole.PLAYER && candidate.referredBy === playerId
    ).length;
    return { referralCode: player.referralCode ?? null, totalReferrals };
  }

  // --- HIERARCHY-BASED FILTERING ---

  public getAuthorizedUsers(requesterId: string): User[] {
    const requester = this.getUserById(requesterId);
    if (!requester) return [];

    if (requester.role === UserRole.OWNER) {
      return this.getAllUsers().map((user) => {
        const { passwordHash: _passwordHash, ...safeUser } = user as StoredUser;
        return safeUser;
      });
    }

    if (requester.role === UserRole.SUPER_ADMIN) {
      // Super Admin sees only Admins they created and Players created by those Admins
      const myAdmins = Array.from(this.users.values()).filter((u) => u.parentId === requester.id);
      const myAdminIds = new Set(myAdmins.map((a) => a.id));
      const myPlayers = Array.from(this.users.values()).filter(
        (u) => u.parentId && myAdminIds.has(u.parentId)
      );
      return [...myAdmins, ...myPlayers].map(({ passwordHash, ...rest }) => rest);
    }

    if (requester.role === UserRole.ADMIN) {
      // Admin sees ONLY their own direct players
      return Array.from(this.users.values())
        .filter((u) => u.parentId === requester.id)
        .map(({ passwordHash, ...rest }) => rest);
    }

    // Player sees only themselves
    const { passwordHash, ...safePlayer } = requester;
    return [safePlayer];
  }

  // --- TOKEN REQUESTS WORKFLOW ---

  public createTokenRequest(params: {
    requesterId: string;
    amount: string;
    note?: string;
    proofScreenshot?: string;
  }): TokenRequest {
    const requester = this.getUserById(params.requesterId);
    if (!requester) throw new Error('Requester not found');

    let approverId: string;
    let approverUsername: string;

    if (requester.role === UserRole.PLAYER) {
      if (!requester.parentId) throw new Error('Player must have an assigned Admin');
      const admin = this.getUserById(requester.parentId);
      if (!admin || admin.role !== UserRole.ADMIN) {
        throw new Error('Assigned parent must be a valid Admin');
      }
      approverId = admin.id;
      approverUsername = admin.username;
    } else if (requester.role === UserRole.ADMIN) {
      if (!requester.parentId) throw new Error('Admin must have an assigned Super Admin');
      const superAdmin = this.getUserById(requester.parentId);
      if (!superAdmin || superAdmin.role !== UserRole.SUPER_ADMIN) {
        throw new Error('Assigned parent must be a valid Super Admin');
      }
      approverId = superAdmin.id;
      approverUsername = superAdmin.username;
    } else if (requester.role === UserRole.SUPER_ADMIN) {
      // Super Admin requests from Owner
      const owner = Array.from(this.users.values()).find((u) => u.role === UserRole.OWNER);
      if (!owner) throw new Error('System Owner not found');
      approverId = owner.id;
      approverUsername = owner.username;
    } else {
      throw new Error('Owner cannot request tokens from self');
    }

    const id = `req-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const request: TokenRequest = {
      id,
      requesterId: requester.id,
      requesterUsername: requester.username,
      requesterRole: requester.role,
      approverId,
      approverUsername,
      amount: params.amount,
      status: TokenRequestStatus.PENDING,
      note: params.note,
      proofScreenshot: params.proofScreenshot,
      createdAt: new Date().toISOString(),
    };

    this.tokenRequests.set(id, request);
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistTokenRequest(request);
    }
    return request;
  }

  public async loadAuthorizedTokenRequests(userId: string): Promise<TokenRequest[]> {
    const user = this.getUserById(userId);
    if (!user) return [];
    if (!postgresStore.isConfigured() || !postgresStore.isReady()) {
      return this.getAuthorizedTokenRequests(userId);
    }
    const requests = await postgresStore.fetchAuthorizedTokenRequests(user.id, user.role);
    // Include a just-created request whose queued durable write may still be in flight.
    const merged = new Map(this.getAuthorizedTokenRequests(userId).map((request) => [request.id, request]));
    for (const request of requests) merged.set(request.id, request);
    for (const request of merged.values()) this.tokenRequests.set(request.id, request);
    return Array.from(merged.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getAuthorizedTokenRequests(userId: string): TokenRequest[] {
    const user = this.getUserById(userId);
    if (!user) return [];

    const allRequests = Array.from(this.tokenRequests.values());

    if (user.role === UserRole.OWNER) {
      // Owner sees requests where they are approver or all system requests
      return allRequests;
    }

    if (user.role === UserRole.SUPER_ADMIN) {
      // Super Admin sees requests they made (as requester) AND requests from their Admins (as approver)
      return allRequests.filter(
        (r) => r.approverId === user.id || r.requesterId === user.id
      );
    }

    if (user.role === UserRole.ADMIN) {
      // Admin sees requests they made (to SuperAdmin) AND requests from their Players (as approver)
      return allRequests.filter(
        (r) => r.approverId === user.id || r.requesterId === user.id
      );
    }

    // Player sees only their own requests
    return allRequests.filter((r) => r.requesterId === user.id);
  }

  public async approveTokenRequest(params: {
    requestId: string;
    approverId: string;
    decisionNote?: string;
  }): Promise<{ request: TokenRequest; transaction: WalletTransaction }> {
    const request = this.tokenRequests.get(params.requestId);
    if (!request) throw new Error('Token request not found');

    if (request.status !== TokenRequestStatus.PENDING) {
      throw new Error(`Cannot approve request with status ${request.status}`);
    }

    const approver = this.getUserById(params.approverId);
    if (!approver) throw new Error('Approver not found');

    if (request.approverId !== approver.id && approver.role !== UserRole.OWNER) {
      throw new Error('Not authorized to approve this token request');
    }

    // Determine approver's wallet and requester's wallet
    let approverWallet: Wallet;
    if (approver.role === UserRole.OWNER) {
      approverWallet = this.getTreasuryWallet();
    } else {
      const w = this.getWalletByUserId(approver.id);
      if (!w) throw new Error('Approver wallet not found');
      approverWallet = w;
    }

    const requesterWallet = this.getWalletByUserId(request.requesterId);
    if (!requesterWallet) throw new Error('Requester wallet not found');

    // Atomic Transfer
    const idempotencyKey = `APPROVE_REQ_${request.id}`;
    let txType: TransactionType;
    if (approver.role === UserRole.OWNER) {
      txType = TransactionType.TREASURY_TO_ROLE;
    } else if (approver.role === UserRole.SUPER_ADMIN) {
      txType = TransactionType.ROLE_TO_ROLE;
    } else {
      txType = TransactionType.ROLE_TO_PLAYER;
    }

    const tx = await this.executeTransferAtomic({
      sourceWalletId: approverWallet.id,
      targetWalletId: requesterWallet.id,
      amount: request.amount,
      type: txType,
      idempotencyKey,
      description: `Token Request #${request.id} Approved by ${approver.username}`,
      metadata: { requestId: request.id, decisionNote: params.decisionNote },
    });

    request.status = TokenRequestStatus.APPROVED;
    request.decisionNote = params.decisionNote;
    request.transactionId = tx.id;
    request.resolvedAt = new Date().toISOString();
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistTokenRequest(request);
    }

    return { request, transaction: tx };
  }

  public rejectTokenRequest(params: {
    requestId: string;
    approverId: string;
    decisionNote?: string;
  }): TokenRequest {
    const request = this.tokenRequests.get(params.requestId);
    if (!request) throw new Error('Token request not found');

    if (request.status !== TokenRequestStatus.PENDING) {
      throw new Error(`Cannot reject request with status ${request.status}`);
    }

    const approver = this.getUserById(params.approverId);
    if (!approver) throw new Error('Approver not found');

    if (request.approverId !== approver.id && approver.role !== UserRole.OWNER) {
      throw new Error('Not authorized to reject this token request');
    }

    request.status = TokenRequestStatus.REJECTED;
    request.decisionNote = params.decisionNote;
    request.resolvedAt = new Date().toISOString();
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistTokenRequest(request);
    }

    return request;
  }

  // --- PLAYER WITHDRAWAL REQUESTS WORKFLOW ---
  // Player submits withdrawal -> tokens locked in Escrow -> goes to Admin ->
  // Admin approves -> tokens transferred from Escrow directly into Super Admin wallet.

  public async createWithdrawalRequest(params: {
    requesterId: string;
    amount: string;
    upiNumber?: string;
    upiId?: string;
    qrCodeImage?: string;
    note?: string;
    idempotencyKey?: string;
  }): Promise<WithdrawalRequest> {
    // Wallet amounts are decimal rupees; BigInt must only receive integer paise.
    // Normalize once so idempotency, escrow, and the stored request use identical precision.
    const normalizedAmount = fromPaise(toPaise(params.amount));
    const requester = this.getUserById(params.requesterId);
    if (!requester) throw new Error('Player account not found');
    if (requester.role !== UserRole.PLAYER) {
      throw new Error('Only players can submit withdrawal requests');
    }

    if (!requester.parentId) throw new Error('Player must have an assigned Admin');
    const admin = this.getUserById(requester.parentId);
    if (!admin || admin.role !== UserRole.ADMIN) {
      throw new Error('Assigned parent must be a valid Admin');
    }

    if (!admin.parentId) throw new Error('Assigned Admin must belong to a Super Admin');
    const superAdmin = this.getUserById(admin.parentId);
    if (!superAdmin || superAdmin.role !== UserRole.SUPER_ADMIN) {
      throw new Error('Assigned Admin must have a valid parent Super Admin');
    }

    if (!params.upiNumber && !params.upiId && !params.qrCodeImage) {
      throw new Error('Provide at least one payout method: UPI number, UPI ID, or QR code');
    }

    const requestKey = String(params.idempotencyKey || '').trim();
    if (postgresStore.isConfigured() && (!requestKey || requestKey.length > 160)) {
      throw new Error('IDEMPOTENCY_KEY_REQUIRED: provide a stable Idempotency-Key for withdrawal creation');
    }
    const requestId = requestKey
      ? `wd-${createHash('sha256').update(`WD_CREATE_${requester.id}_${requestKey}`).digest('hex').slice(0, 32)}`
      : `wd-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const existingRequest = this.withdrawalRequests.get(requestId);
    if (existingRequest) {
      if (
        existingRequest.requesterId !== requester.id ||
        existingRequest.amount !== normalizedAmount ||
        (existingRequest.upiNumber || '') !== (params.upiNumber || '') ||
        (existingRequest.upiId || '') !== (params.upiId || '') ||
        (existingRequest.qrCodeImage || '') !== (params.qrCodeImage || '') ||
        (existingRequest.note || '') !== (params.note || '')
      ) {
        throw new Error('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_WITHDRAWAL');
      }
      return existingRequest;
    }

    const playerWallet = this.getWalletByUserId(requester.id);
    if (!playerWallet) throw new Error('Player wallet not found');

    const amountBigInt = toPaise(normalizedAmount);
    if (amountBigInt <= 0n) {
      throw new Error('Withdrawal amount must be strictly positive');
    }
    if (toPaise(playerWallet.balance) < amountBigInt) {
      throw new Error(`Insufficient balance. Available: ${playerWallet.balance} tokens`);
    }

    const id = requestId;
    const escrowWallet = this.getEscrowWallet();

    const lockTx = await this.executeTransferAtomic({
      sourceWalletId: playerWallet.id,
      targetWalletId: escrowWallet.id,
      amount: normalizedAmount,
      type: TransactionType.WITHDRAWAL_ESCROW_LOCK,
      idempotencyKey: `WD_LOCK_${id}`,
      description: `Withdrawal #${id} tokens locked by ${requester.username} pending Admin approval`,
      metadata: {
        withdrawalId: id,
        requesterId: requester.id,
        approverId: admin.id,
        superAdminId: superAdmin.id,
        requestFingerprint: createHash('sha256').update(JSON.stringify({
          amount: normalizedAmount,
          upiNumber: params.upiNumber || '',
          upiId: params.upiId || '',
          qrCodeImage: params.qrCodeImage || '',
          note: params.note || '',
        })).digest('hex'),
      },
    });

    const request: WithdrawalRequest = {
      id,
      requesterId: requester.id,
      requesterUsername: requester.username,
      approverId: admin.id,
      approverUsername: admin.username,
      superAdminId: superAdmin.id,
      superAdminUsername: superAdmin.username,
      amount: normalizedAmount,
      upiNumber: params.upiNumber || undefined,
      upiId: params.upiId || undefined,
      qrCodeImage: params.qrCodeImage || undefined,
      note: params.note || undefined,
      status: WithdrawalRequestStatus.PENDING,
      lockTransactionId: lockTx.id,
      createdAt: new Date().toISOString(),
    };

    this.withdrawalRequests.set(id, request);
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistWithdrawalRequest(request);
    }
    return request;
  }

  public getAuthorizedWithdrawalRequests(userId: string): WithdrawalRequest[] {
    const user = this.getUserById(userId);
    if (!user) return [];

    const all = Array.from(this.withdrawalRequests.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    if (user.role === UserRole.OWNER) {
      return all;
    }
    if (user.role === UserRole.SUPER_ADMIN) {
      return all.filter((r) => r.superAdminId === user.id);
    }
    if (user.role === UserRole.ADMIN) {
      return all.filter((r) => r.approverId === user.id);
    }
    return all.filter((r) => r.requesterId === user.id);
  }

  public async approveWithdrawalRequest(params: {
    requestId: string;
    approverId: string;
    decisionNote?: string;
  }): Promise<{ request: WithdrawalRequest; transaction: WalletTransaction }> {
    const request = this.withdrawalRequests.get(params.requestId);
    if (!request) throw new Error('Withdrawal request not found');
    if (request.status !== WithdrawalRequestStatus.PENDING) {
      throw new Error(`Cannot approve withdrawal with status ${request.status}`);
    }

    const approver = this.getUserById(params.approverId);
    if (!approver) throw new Error('Approver not found');
    if (
      !(approver.role === UserRole.ADMIN && request.approverId === approver.id) &&
      approver.role !== UserRole.OWNER
    ) {
      throw new Error('Only the assigned Admin or Owner can approve this withdrawal request');
    }

    const superAdmin = this.getUserById(request.superAdminId);
    if (!superAdmin || superAdmin.role !== UserRole.SUPER_ADMIN) {
      throw new Error('Destination Super Admin account not found');
    }
    const superAdminWallet = this.getWalletByUserId(superAdmin.id);
    if (!superAdminWallet) {
      throw new Error('Destination Super Admin wallet not found');
    }

    const escrowWallet = this.getEscrowWallet();
    const tx = await this.executeTransferAtomic({
      sourceWalletId: escrowWallet.id,
      targetWalletId: superAdminWallet.id,
      amount: request.amount,
      type: TransactionType.WITHDRAWAL_SETTLED_TO_SUPER_ADMIN,
      idempotencyKey: `APPROVE_WD_${request.id}`,
      description: `Withdrawal #${request.id} from ${request.requesterUsername} approved by ${approver.username} -> Credited to Super Admin ${superAdmin.username}`,
      metadata: {
        withdrawalId: request.id,
        requesterId: request.requesterId,
        approverId: approver.id,
        superAdminId: superAdmin.id,
        decisionNote: params.decisionNote,
      },
    });

    request.status = WithdrawalRequestStatus.APPROVED;
    request.decisionNote = params.decisionNote;
    request.transactionId = tx.id;
    request.resolvedAt = new Date().toISOString();
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistWithdrawalRequest(request);
    }

    return { request, transaction: tx };
  }

  public async rejectWithdrawalRequest(params: {
    requestId: string;
    approverId: string;
    decisionNote?: string;
  }): Promise<{ request: WithdrawalRequest; transaction: WalletTransaction }> {
    const request = this.withdrawalRequests.get(params.requestId);
    if (!request) throw new Error('Withdrawal request not found');
    if (request.status !== WithdrawalRequestStatus.PENDING) {
      throw new Error(`Cannot reject withdrawal with status ${request.status}`);
    }

    const approver = this.getUserById(params.approverId);
    if (!approver) throw new Error('Approver not found');
    if (
      !(approver.role === UserRole.ADMIN && request.approverId === approver.id) &&
      approver.role !== UserRole.OWNER
    ) {
      throw new Error('Only the assigned Admin or Owner can reject this withdrawal request');
    }

    const playerWallet = this.getWalletByUserId(request.requesterId);
    if (!playerWallet) throw new Error('Player wallet not found');

    const escrowWallet = this.getEscrowWallet();
    const refundTx = await this.executeTransferAtomic({
      sourceWalletId: escrowWallet.id,
      targetWalletId: playerWallet.id,
      amount: request.amount,
      type: TransactionType.WITHDRAWAL_ESCROW_REFUND,
      idempotencyKey: `REJECT_WD_${request.id}`,
      description: `Withdrawal #${request.id} rejected by ${approver.username} -> Refunded to ${request.requesterUsername}`,
      metadata: {
        withdrawalId: request.id,
        requesterId: request.requesterId,
        approverId: approver.id,
        decisionNote: params.decisionNote,
      },
    });

    request.status = WithdrawalRequestStatus.REJECTED;
    request.decisionNote = params.decisionNote;
    request.transactionId = refundTx.id;
    request.resolvedAt = new Date().toISOString();
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistWithdrawalRequest(request);
    }

    return { request, transaction: refundTx };
  }

  // --- GAME POOL ALLOCATION (Owner only) ---

  public async allocateTokensToGamePool(params: {
    ownerId: string;
    gameId: string;
    amount: string;
  }): Promise<WalletTransaction> {
    const owner = this.getUserById(params.ownerId);
    if (!owner || owner.role !== UserRole.OWNER) {
      throw new Error('Only the Owner can allocate tokens to Game Pools');
    }

    const game = this.games.get(params.gameId);
    if (!game) throw new Error('Game not found');

    const tx = await this.executeTransferAtomic({
      sourceWalletId: SYSTEM_WALLETS.TREASURY,
      targetWalletId: game.poolWalletId,
      amount: params.amount,
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: `ALLOC_POOL_${game.id}_${Date.now()}`,
      description: `Owner pool allocation to ${game.name}`,
      metadata: { gameId: game.id, ownerId: params.ownerId },
    });

    // Update game pool balance cache
    const poolWallet = this.getWallet(game.poolWalletId);
    if (poolWallet) {
      game.poolBalance = poolWallet.balance;
    }

    return tx;
  }

  public getGames(): GameInfo[] {
    return Array.from(this.games.values())
      .filter((g) => GAMES_CATALOG.some((c) => c.id === g.id))
      .map((g) => {
        const poolWallet = this.getWallet(g.poolWalletId);
        return {
          ...g,
          poolBalance: poolWallet ? poolWallet.balance : '0',
        };
      });
  }

  // --- AUDIT LOGS ---

  public logAudit(params: {
    actorId: string;
    actorUsername: string;
    actorRole: UserRole;
    action: string;
    targetType: string;
    targetId: string;
    details: Record<string, any>;
  }): AuditLog {
    const log: AuditLog = {
      id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      actorId: params.actorId,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      details: params.details,
      timestamp: new Date().toISOString(),
    };
    this.auditLogs.unshift(log);
    if (this.auditLogs.length > 500) {
      this.auditLogs.pop();
    }
    this.scheduleSave();
    if (this.isInitialized) {
      postgresStore.persistAuditLog(log);
    }
    return log;
  }

  public getAuditLogs(limit = 100): AuditLog[] {
    return this.auditLogs.slice(0, limit);
  }

  public getLedgerEntries(walletId?: string, limit = 100): LedgerEntry[] {
    if (walletId) {
      return this.ledger
        .filter((l) => l.walletId === walletId)
        .slice(-limit)
        .reverse();
    }
    return this.ledger.slice(-limit).reverse();
  }

  public async getLedgerEntriesAsync(
    walletId?: string,
    limit = 100,
    cursor?: { timestamp: string; id: string }
  ): Promise<LedgerEntry[]> {
    if (postgresStore.isConfigured()) {
      if (!postgresStore.isReady()) throw new Error('LEDGER_DATABASE_NOT_READY');
      return postgresStore.fetchLedgerEntries(walletId, limit, cursor);
    }
    if (!cursor) return this.getLedgerEntries(walletId, limit);
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 1));
    return this.ledger
      .filter((entry) =>
        (!walletId || entry.walletId === walletId) &&
        (entry.timestamp < cursor.timestamp ||
          (entry.timestamp === cursor.timestamp && entry.id < cursor.id))
      )
      .sort((a, b) =>
        b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id)
      )
      .slice(0, safeLimit);
  }

  // --- GLOBAL PLAYER LEADERBOARD (TOP WINNINGS + RANK CHANGE TRACKING) ---

  private computeSortedPlayerWinnings(): Array<{
    userId: string;
    username: string;
    createdAt: string;
    totalWinnings: bigint;
    winCount: number;
  }> {
    const playerWalletToUserId = new Map<string, string>();
    const statsByUserId = new Map<
      string,
      { userId: string; username: string; createdAt: string; totalWinnings: bigint; winCount: number }
    >();

    for (const user of this.users.values()) {
      if (user.role !== UserRole.PLAYER) continue;
      statsByUserId.set(user.id, {
        userId: user.id,
        username: user.username,
        createdAt: user.createdAt,
        totalWinnings: 0n,
        winCount: 0,
      });
      const wallet = this.getWalletByUserId(user.id);
      if (wallet) {
        playerWalletToUserId.set(wallet.id, user.id);
      }
    }

    for (const tx of this.transactions.values()) {
      if (tx.status !== 'COMPLETED' || tx.type !== TransactionType.BET_WIN_PAYOUT || !tx.targetWalletId) {
        continue;
      }
      const userId = playerWalletToUserId.get(tx.targetWalletId);
      if (!userId) continue;
      const entry = statsByUserId.get(userId);
      if (!entry) continue;

      try {
        const amt = toPaise(tx.amount || '0');
        if (amt > 0n) {
          entry.totalWinnings += amt;
          entry.winCount += 1;
        }
      } catch {
        // Ignore malformed legacy amount
      }
    }

    return Array.from(statsByUserId.values()).sort((a, b) => {
      if (b.totalWinnings > a.totalWinnings) return 1;
      if (b.totalWinnings < a.totalWinnings) return -1;
      if (b.winCount !== a.winCount) return b.winCount - a.winCount;
      const createdDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (createdDiff !== 0) return createdDiff;
      return a.username.localeCompare(b.username);
    });
  }

  private refreshLeaderboardRankSnapshots(seedBaseline = false): Array<{
    userId: string;
    username: string;
    totalWinnings: bigint;
    winCount: number;
    rank: number;
    previousRank: number | null;
    rankChange: number | null;
    trend: LeaderboardTrend;
  }> {
    const sorted = this.computeSortedPlayerWinnings();
    const now = Date.now();
    const RANK_DELTA_TTL_MS = 15 * 60 * 1000;

    return sorted.map((player, index) => {
      const currentRank = index + 1;
      const existing = this.leaderboardRankState.get(player.userId);

      if (seedBaseline && !existing) {
        this.leaderboardRankState.set(player.userId, {
          rank: currentRank,
          previousRank: currentRank,
          updatedAt: now,
        });
        return {
          userId: player.userId,
          username: player.username,
          totalWinnings: player.totalWinnings,
          winCount: player.winCount,
          rank: currentRank,
          previousRank: currentRank,
          rankChange: 0,
          trend: 'SAME' as LeaderboardTrend,
        };
      }

      if (!existing) {
        this.leaderboardRankState.set(player.userId, {
          rank: currentRank,
          previousRank: null,
          updatedAt: now,
        });
        return {
          userId: player.userId,
          username: player.username,
          totalWinnings: player.totalWinnings,
          winCount: player.winCount,
          rank: currentRank,
          previousRank: null,
          rankChange: null,
          trend: 'NEW' as LeaderboardTrend,
        };
      }

      if (existing.rank !== currentRank) {
        const previousRank = existing.rank;
        const delta = previousRank - currentRank;
        this.leaderboardRankState.set(player.userId, {
          rank: currentRank,
          previousRank,
          updatedAt: now,
        });
        return {
          userId: player.userId,
          username: player.username,
          totalWinnings: player.totalWinnings,
          winCount: player.winCount,
          rank: currentRank,
          previousRank,
          rankChange: delta,
          trend: (delta > 0 ? 'UP' : delta < 0 ? 'DOWN' : 'SAME') as LeaderboardTrend,
        };
      }

      // Rank unchanged since last snapshot — preserve recent rank delta for UI visibility, then settle to SAME
      if (existing.previousRank === null) {
        if (now - existing.updatedAt <= RANK_DELTA_TTL_MS) {
          return {
            userId: player.userId,
            username: player.username,
            totalWinnings: player.totalWinnings,
            winCount: player.winCount,
            rank: currentRank,
            previousRank: null,
            rankChange: null,
            trend: 'NEW' as LeaderboardTrend,
          };
        }
        existing.previousRank = currentRank;
      }

      if (existing.previousRank !== currentRank && now - existing.updatedAt <= RANK_DELTA_TTL_MS) {
        const delta = existing.previousRank - currentRank;
        return {
          userId: player.userId,
          username: player.username,
          totalWinnings: player.totalWinnings,
          winCount: player.winCount,
          rank: currentRank,
          previousRank: existing.previousRank,
          rankChange: delta,
          trend: (delta > 0 ? 'UP' : delta < 0 ? 'DOWN' : 'SAME') as LeaderboardTrend,
        };
      }

      existing.previousRank = currentRank;
      return {
        userId: player.userId,
        username: player.username,
        totalWinnings: player.totalWinnings,
        winCount: player.winCount,
        rank: currentRank,
        previousRank: currentRank,
        rankChange: 0,
        trend: 'SAME' as LeaderboardTrend,
      };
    });
  }

  public async getGlobalPlayerLeaderboardAsync(currentUserId?: string, limit = 10): Promise<GlobalLeaderboardResponse> {
    if (!postgresStore.isConfigured() || !postgresStore.isReady()) {
      return this.getGlobalPlayerLeaderboard(currentUserId, limit);
    }
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 10);
    const rows = await postgresStore.fetchGlobalLeaderboardStats();
    const ranked = rows.map((row, index) => ({
      rank: index + 1,
      userId: row.user_id,
      username: row.username,
      totalWinnings: String(row.total_winnings || '0'),
      winCount: Number(row.win_count || 0),
      isCurrentUser: currentUserId ? row.user_id === currentUserId : false,
    }));
    const toEntry = (item: typeof ranked[number]): LeaderboardEntry => ({
      rank: item.rank,
      previousRank: item.rank,
      rankChange: 0,
      trend: 'SAME' as LeaderboardTrend,
      userId: item.userId,
      username: item.username,
      totalWinnings: item.totalWinnings,
      winCount: item.winCount,
      isCurrentUser: item.isCurrentUser,
    });
    const currentItem = currentUserId ? ranked.find((item) => item.userId === currentUserId) : undefined;
    return {
      entries: ranked.slice(0, safeLimit).map(toEntry),
      currentPlayerRank: currentItem ? toEntry(currentItem) : null,
      totalPlayers: ranked.length,
      updatedAt: new Date().toISOString(),
    };
  }

  public getGlobalPlayerLeaderboard(currentUserId?: string, limit = 10): GlobalLeaderboardResponse {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 10);
    const ranked = this.refreshLeaderboardRankSnapshots(false);

    const toEntry = (item: (typeof ranked)[number]): LeaderboardEntry => ({
      rank: item.rank,
      previousRank: item.previousRank,
      rankChange: item.rankChange,
      trend: item.trend,
      userId: item.userId,
      username: item.username,
      totalWinnings: fromPaise(item.totalWinnings),
      winCount: item.winCount,
      isCurrentUser: currentUserId ? item.userId === currentUserId : false,
    });

    const entries = ranked.slice(0, safeLimit).map(toEntry);
    const currentItem = currentUserId ? ranked.find((r) => r.userId === currentUserId) : undefined;

    return {
      entries,
      currentPlayerRank: currentItem ? toEntry(currentItem) : null,
      totalPlayers: ranked.length,
      updatedAt: new Date().toISOString(),
    };
  }
}

// Export singleton
export const db = new StorageEngine();
