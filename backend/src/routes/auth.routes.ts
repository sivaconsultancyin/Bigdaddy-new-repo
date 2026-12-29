import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../db/storage';
import { postgresStore } from '../db/postgres';
import { AuthService } from '../services/auth.service';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { loginSchema, createUserSchema, referralRegisterSchema, updatePaymentDetailsSchema } from '../../../shared/src/schemas';
import { UserRole, TransactionType } from '../../../shared/src/types';
import { config } from '../config';

export const authRouter = Router();

// POST /api/auth/login
authRouter.post('/login', async (req, res: Response) => {
  const parseResult = loginSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  const { username, password } = parseResult.data;

  try {
    const user = db.getUserByUsername(username);
    if (!user || user.isActive === false || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    const token = AuthService.generateToken(user);
    const wallet = user.role === UserRole.OWNER ? db.getTreasuryWallet() : db.getWalletByUserId(user.id);
    const { passwordHash: _, ...safeUser } = user;
    return res.json({ token, user: safeUser, wallet });
  } catch (error) {
    console.error('Login account lookup failed:', error);
    return res.status(503).json({ error: 'Login service is temporarily unavailable. Please try again.' });
  }
});

// POST /api/auth/register-referral
// Only allowed via a valid, active referral code belonging to an active Player
authRouter.post('/register-referral', async (req, res: Response) => {
  const parseResult = referralRegisterSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  const { username, email, password, referralCode } = parseResult.data;

  const referral = db.getReferralCode(referralCode);
  if (!referral || !referral.active) {
    return res.status(400).json({ error: 'Invalid or inactive referral code' });
  }

  // An Admin referral assigns the new Player directly to that Admin.
  // A Player referral preserves the existing Player-to-Player attribution.
  const referrer = db.getUserById(referral.ownerUserId);
  const assignedAdmin = db.getUserById(referral.adminId);
  const isAdminReferral =
    !!referrer &&
    referrer.role === UserRole.ADMIN &&
    assignedAdmin?.role === UserRole.ADMIN &&
    assignedAdmin.id === referrer.id;
  const isPlayerReferral =
    !!referrer &&
    referrer.role === UserRole.PLAYER &&
    !!assignedAdmin &&
    assignedAdmin.role === UserRole.ADMIN &&
    referrer.parentId === assignedAdmin.id;
  if (!isAdminReferral && !isPlayerReferral) {
    return res.status(400).json({ error: 'Referral code is not linked to a valid Admin or Player' });
  }

  // Prevent duplicate username or email
  if (db.getUserByUsername(username)) {
    return res.status(409).json({ error: 'Username is already taken' });
  }
  if (db.getUserByEmail(email)) {
    return res.status(409).json({ error: 'Email is already registered' });
  }

  try {
    const newUser = db.createUser({
      username,
      email,
      password,
      role: UserRole.PLAYER, // Always PLAYER, no escalation
      parentId: referral.adminId, // Responsible Admin from either Admin or Player referral
      referredBy: isPlayerReferral ? referral.ownerUserId : null, // Only Player referrals get Player attribution
    });

    const token = AuthService.generateToken(newUser);
    const wallet = db.getWalletByUserId(newUser.id);

    db.logAudit({
      actorId: newUser.id,
      actorUsername: newUser.username,
      actorRole: UserRole.PLAYER,
      action: 'REFERRAL_REGISTRATION',
      targetType: 'USER',
      targetId: newUser.id,
      details: { referralCode, referrerId: referral.ownerUserId, referrerRole: isAdminReferral ? UserRole.ADMIN : UserRole.PLAYER, adminId: referral.adminId },
    });

    return res.status(201).json({
      message: 'Account successfully registered via referral',
      token,
      user: newUser,
      wallet,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// POST /api/auth/create-user
// Strictly enforced hierarchical user creation:
// - Owner can create Super Admin only
// - Super Admin can create Admin only
// - Admin can create Player only
// - Player cannot create users
authRouter.post('/create-user', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const creator = req.user!;
  const parseResult = createUserSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  const { username, email, password, role, initialTokens } = parseResult.data;

  // Strict Hierarchy Permission Validation
  if (creator.role === UserRole.OWNER) {
    if (role !== UserRole.SUPER_ADMIN) {
      return res.status(403).json({ error: 'Owner can only create Super Admin accounts' });
    }
  } else if (creator.role === UserRole.SUPER_ADMIN) {
    if (role !== UserRole.ADMIN) {
      return res.status(403).json({ error: 'Super Admin can only create Admin accounts' });
    }
  } else if (creator.role === UserRole.ADMIN) {
    if (role !== UserRole.PLAYER) {
      return res.status(403).json({ error: 'Admin can only create Player accounts' });
    }
  } else {
    return res.status(403).json({ error: 'Players cannot create other accounts directly' });
  }

  try {
    const newUser = db.createUser({
      username,
      email,
      password,
      role,
      parentId: creator.id, // Linked to responsible creator
    });

    // Initial allocations must use the same durable atomic ledger path as
    // manual wallet transfers. Never silently create an unfunded account when
    // the required source or target wallet is unavailable.
    const initialTokensBigInt = BigInt(initialTokens || '0');
    if (initialTokensBigInt > 0n) {
      const creatorWallet =
        creator.role === UserRole.OWNER
          ? db.getTreasuryWallet()
          : db.getWalletByUserId(creator.id);
      const targetWallet = db.getWalletByUserId(newUser.id);

      if (!creatorWallet || !targetWallet) {
        throw new Error('Wallets not available for initial token allocation');
      }

      await db.executeTransferAtomic({
        sourceWalletId: creatorWallet.id,
        targetWalletId: targetWallet.id,
        amount: initialTokens,
        type:
          creator.role === UserRole.OWNER
            ? TransactionType.TREASURY_TO_ROLE
            : creator.role === UserRole.SUPER_ADMIN
            ? TransactionType.ROLE_TO_ROLE
            : TransactionType.ROLE_TO_PLAYER,
        idempotencyKey: `INIT_TOKEN_${newUser.id}`,
        description: `Initial balance from ${creator.username} to new ${role} ${newUser.username}`,
        metadata: { senderId: creator.id, recipientId: newUser.id, initialAllocation: true },
      });
    }

    db.logAudit({
      actorId: creator.id,
      actorUsername: creator.username,
      actorRole: creator.role,
      action: 'USER_CREATED',
      targetType: 'USER',
      targetId: newUser.id,
      details: { newRole: role, initialTokens },
    });

    return res.status(201).json({
      message: `${role} account created successfully`,
      user: newUser,
      wallet: db.getWalletByUserId(newUser.id),
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// Owner-only Cricket Admin account management. These accounts have no wallet.
authRouter.get('/owner/cricket-admins', authenticateJWT, requireRole(UserRole.OWNER), (req: AuthenticatedRequest, res: Response) => {
  const admins = db.getAllUsers().filter((user) => user.role === UserRole.CRICKET_ADMIN && user.parentId === req.user!.id);
  return res.json({ admins });
});

authRouter.post('/owner/cricket-admins', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3–30 letters, numbers or underscores' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
  }
  try {
    const email = `cricket-admin+${username.toLowerCase()}@accounts.bigdaddy.local`;
    const user = db.createUser({ username, email, password, role: UserRole.CRICKET_ADMIN, parentId: req.user!.id });
    db.logAudit({
      actorId: req.user!.id, actorUsername: req.user!.username, actorRole: UserRole.OWNER,
      action: 'CRICKET_ADMIN_CREATED', targetType: 'USER', targetId: user.id, details: { username },
    });
    return res.status(201).json({ admin: user, message: 'Cricket Admin account created' });
  } catch (error: any) {
    return res.status(409).json({ error: error.message || 'CRICKET_ADMIN_CREATE_FAILED' });
  }
});

authRouter.patch('/owner/cricket-admins/:userId/password', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const password = String(req.body?.password || '');
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
  }
  const admin = db.getUserById(String(req.params.userId || ''));
  if (!admin || admin.role !== UserRole.CRICKET_ADMIN || admin.parentId !== req.user!.id) {
    return res.status(404).json({ error: 'CRICKET_ADMIN_NOT_FOUND' });
  }
  try {
    const updated = await db.updateUserPassword(admin.id, password);
    db.logAudit({
      actorId: req.user!.id, actorUsername: req.user!.username, actorRole: UserRole.OWNER,
      action: 'CRICKET_ADMIN_PASSWORD_CHANGED', targetType: 'USER', targetId: admin.id, details: { username: admin.username },
    });
    const { passwordHash: _passwordHash, ...safeUser } = updated;
    return res.json({ admin: safeUser, message: 'Cricket Admin password updated' });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_ADMIN_PASSWORD_UPDATE_FAILED' });
  }
});

// Owner-only Football Admin account management. Football Admins have no wallet.
authRouter.get('/owner/football-admins', authenticateJWT, requireRole(UserRole.OWNER), (req: AuthenticatedRequest, res: Response) => {
  const admins = db.getAllUsers().filter((user) => user.role === UserRole.FOOTBALL_ADMIN && user.parentId === req.user!.id);
  return res.json({ admins });
});
authRouter.post('/owner/football-admins', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) return res.status(400).json({ error: 'Username must be 3–30 letters, numbers or underscores' });
  if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
  try {
    const user = db.createUser({ username, email: `football-admin+${username.toLowerCase()}@accounts.bigdaddy.local`, password, role: UserRole.FOOTBALL_ADMIN, parentId: req.user!.id });
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:UserRole.OWNER, action:'FOOTBALL_ADMIN_CREATED', targetType:'USER', targetId:user.id, details:{username} });
    return res.status(201).json({ admin:user, message:'Football Admin account created' });
  } catch (error:any) { return res.status(409).json({ error:error.message || 'FOOTBALL_ADMIN_CREATE_FAILED' }); }
});
authRouter.patch('/owner/football-admins/:userId/password', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const password=String(req.body?.password||'');
  if(password.length<8||password.length>128)return res.status(400).json({error:'Password must be between 8 and 128 characters'});
  const admin=db.getUserById(String(req.params.userId||''));
  if(!admin||admin.role!==UserRole.FOOTBALL_ADMIN||admin.parentId!==req.user!.id)return res.status(404).json({error:'FOOTBALL_ADMIN_NOT_FOUND'});
  try {
    const updated=await db.updateUserPassword(admin.id,password);
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:UserRole.OWNER,action:'FOOTBALL_ADMIN_PASSWORD_CHANGED',targetType:'USER',targetId:admin.id,details:{username:admin.username}});
    const { passwordHash: _passwordHash, ...safeAdmin } = updated;
    return res.json({admin:safeAdmin,message:'Football Admin password updated'});
  } catch(error:any){return res.status(503).json({error:error.message||'FOOTBALL_ADMIN_PASSWORD_UPDATE_FAILED'});}
});

// GET /api/auth/me
authRouter.get('/me', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = db.getUserById(req.user!.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { passwordHash: _, ...safeUser } = user;
  const wallet = user.role === UserRole.OWNER ? db.getTreasuryWallet() : db.getWalletByUserId(user.id);
  return res.json({ user: safeUser, wallet });
});

// GET /api/auth/referral-stats
// Players can only see the count associated with their own referral code.
authRouter.get('/referral-stats', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const stats = db.getPlayerReferralStats(req.user!.id);
    const welcomeBonus = postgresStore.isConfigured()
      ? await postgresStore.getReferralWelcomeBonusStatus(req.user!.id)
      : { eligible: false, credited: false, amount: 0 };
    const referrerBonusHistory = postgresStore.isConfigured()
      ? await postgresStore.getPlayerReferrerBonusHistory(req.user!.id)
      : [];
    const referrerBonus = {
      totalCredited: referrerBonusHistory.reduce((sum: number, item: { amount: string }) => sum + Number(item.amount || 0), 0),
      creditedCount: referrerBonusHistory.length,
      history: referrerBonusHistory,
    };
    return res.json({ ...stats, welcomeBonus, referrerBonus });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// GET /api/auth/referral-commission-stats (PLAYER only)
authRouter.get('/referral-commission-stats', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await postgresStore.getPlayerReferralCommissionStats(req.user!.id));
  } catch (err: any) {
    console.error('[auth] Referral commission stats failed:', err);
    return res.status(503).json({ error: 'REFERRAL_COMMISSION_STATS_UNAVAILABLE' });
  }
});

// GET /api/auth/admin/profit-loss (ADMIN only)
authRouter.get(
  '/admin/profit-loss',
  authenticateJWT,
  requireRole(UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await postgresStore.fetchAdminProfitLoss(req.user!.id);
      return res.json(report);
    } catch (err: any) {
      console.error('[auth] Admin profit/loss report failed:', err);
      return res.status(503).json({ error: 'ADMIN_PROFIT_LOSS_UNAVAILABLE' });
    }
  }
);

authRouter.get(
  '/admin/top10-leaderboards',
  authenticateJWT,
  requireRole(UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      return res.json(await postgresStore.fetchAdminTop10Leaderboards(req.user!.id));
    } catch (err: any) {
      console.error('[auth] Admin top 10 leaderboards failed:', err);
      return res.status(503).json({ error: 'ADMIN_TOP10_LEADERBOARDS_UNAVAILABLE' });
    }
  }
);

// GET /api/auth/users/:userId/game-activity (ADMIN only)
// Only the authenticated Admin's directly managed Player account can be queried.
authRouter.get(
  '/users/:userId/game-activity',
  authenticateJWT,
  requireRole(UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.userId || '').trim();
    if (!clientId || clientId.length > 200) {
      return res.status(400).json({ error: 'INVALID_CLIENT_ID' });
    }

    const client = db.getUserById(clientId);
    if (!client || client.role !== UserRole.PLAYER || client.parentId !== req.user!.id) {
      return res.status(404).json({ error: 'CLIENT_NOT_FOUND' });
    }

    try {
      const activity = await postgresStore.fetchAdminClientGameActivity(req.user!.id, clientId);
      return res.json({ clientId, ...activity });
    } catch (err: any) {
      console.error('[auth] Admin client game activity failed:', err);
      return res.status(503).json({ error: 'CLIENT_GAME_ACTIVITY_UNAVAILABLE' });
    }
  }
);

// PATCH /api/auth/users/:userId/status (ADMIN only)
// Admins may block or unblock only their directly managed Players.
authRouter.patch(
  '/users/:userId/status',
  authenticateJWT,
  requireRole(UserRole.ADMIN),
  async (req: AuthenticatedRequest, res: Response) => {
    const playerId = String(req.params.userId || '').trim();
    if (typeof req.body?.isActive !== 'boolean') {
      return res.status(400).json({ error: 'INVALID_ACCOUNT_STATUS' });
    }
    const player = db.getUserById(playerId);
    if (!player || player.role !== UserRole.PLAYER || player.parentId !== req.user!.id) {
      return res.status(404).json({ error: 'PLAYER_NOT_FOUND' });
    }
    try {
      const updated = await db.updateUserStatus(playerId, req.body.isActive);
      db.logAudit({
        actorId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        action: req.body.isActive ? 'PLAYER_UNBLOCKED' : 'PLAYER_BLOCKED',
        targetType: 'USER',
        targetId: playerId,
        details: { isActive: req.body.isActive },
      });
      const { passwordHash: _passwordHash, ...safeUser } = updated;
      return res.json({ user: safeUser, message: req.body.isActive ? 'Player unblocked' : 'Player blocked' });
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'PLAYER_STATUS_UPDATE_FAILED' });
    }
  }
);

// GET /api/auth/users
// Returns users strictly partitioned by hierarchy
authRouter.get('/users', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const authorizedUsers = db.getAuthorizedUsers(req.user!.id);
  // Attach wallet balances
  const usersWithWallets = authorizedUsers.map((u) => ({
    ...u,
    wallet: db.getWalletByUserId(u.id),
  }));
  return res.json({ users: usersWithWallets });
});

// GET /api/auth/admin-payment-info
// For players to view their assigned Admin's UPI and QR code photo
authRouter.get('/admin-payment-info', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const currentUser = db.getUserById(req.user!.id);
  if (!currentUser) return res.status(404).json({ error: 'User not found' });

  // Locate assigned Admin
  let admin = null;
  if (currentUser.parentId) {
    const parent = db.getUserById(currentUser.parentId);
    if (parent && (parent.role === UserRole.ADMIN || parent.role === UserRole.SUPER_ADMIN)) {
      admin = parent;
    }
  }

  // Fallback by referral
  if (!admin && currentUser.referredBy) {
    const referrer = db.getUserById(currentUser.referredBy);
    if (referrer?.parentId) {
      admin = db.getUserById(referrer.parentId) || null;
    }
  }

  if (!admin) {
    return res.status(404).json({ error: 'ASSIGNED_ADMIN_NOT_FOUND' });
  }

  const upiId = admin.upiId || '';
  const paymentAccountName = admin.paymentAccountName || admin.username;
  const generatedQr = upiId
    ? `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(`upi://pay?pa=${upiId}&pn=${paymentAccountName}&cu=INR`)}`
    : '';
  const upiQrCode = admin.upiQrCode || generatedQr;

  if (!upiId && !upiQrCode) {
    return res.status(404).json({ error: 'ADMIN_PAYMENT_DETAILS_NOT_CONFIGURED' });
  }

  return res.json({
    adminId: admin.id,
    adminUsername: admin.username,
    upiId,
    upiQrCode,
    paymentAccountName,
  });
});

// PUT /api/auth/payment-details
// For Admin, Super Admin, or Owner to update their UPI ID and QR code photo
authRouter.put(
  '/payment-details',
  authenticateJWT,
  requireRole(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.OWNER),
  (req: AuthenticatedRequest, res: Response) => {
    const parseResult = updatePaymentDetailsSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
    }

    const { upiId, upiQrCode, paymentAccountName } = parseResult.data;
    const user = db.getUserById(req.user!.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    try {
      const updatedUser = db.updateUserPaymentDetails(user.id, {
        upiId: upiId !== undefined ? upiId : user.upiId,
        upiQrCode: upiQrCode !== undefined ? (upiQrCode || undefined) : user.upiQrCode,
        paymentAccountName: paymentAccountName !== undefined ? paymentAccountName : user.paymentAccountName,
      });

    db.logAudit({
      actorId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'PAYMENT_DETAILS_UPDATED',
      targetType: 'USER',
      targetId: user.id,
      details: { upiId: updatedUser.upiId, hasQrPhoto: !!updatedUser.upiQrCode },
    });

    const { passwordHash: _, ...safeUser } = updatedUser;
    return res.json({
      message: 'Payment details successfully updated',
      user: safeUser,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});
