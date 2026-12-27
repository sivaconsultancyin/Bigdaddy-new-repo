import React, { useState, useEffect } from 'react';
import { CricketAdminPanel } from '../components/owner/CricketAdminPanel';
import { FootballAdminManagement } from '../components/owner/FootballAdminManagement';
import { CricketAdminManagement } from '../components/owner/CricketAdminManagement';
import { useAuth } from '../context/AuthContext';
import { ApiClient } from '../api/client';
import {
  GameInfo,
  LedgerEntry,
  TokenRequest,
  TokenRequestStatus,
  WithdrawalRequest,
  WithdrawalRequestStatus,
  UserRole,
  User,
  Wallet,
  TokenSupplyInfo,
  AuditLog,
} from '../../../shared/src/types';
import { TokenRequestModal } from '../components/common/TokenRequestModal';
import { ApiHealthPanel } from '../components/owner/ApiHealthPanel';
import { AviatorEngineControl } from '../components/owner/AviatorEngineControl';
import { ReferralPoolPanel } from '../components/owner/ReferralPoolPanel';
import { TierBonusPoolPanel } from '../components/owner/TierBonusPoolPanel';
import { CreateUserModal } from '../components/common/CreateUserModal';
import { getFrontendGameModule } from '../games';
import { MobileTab } from '../components/common/MobileBottomNav';
import { AdminPaymentSettingsCard } from '../components/common/AdminPaymentSettingsCard';
import { PlayerAdminPaymentCard } from '../components/common/PlayerAdminPaymentCard';
import { AllocatePoolModal } from '../components/common/AllocatePoolModal';
import { ProofScreenshotModal } from '../components/common/ProofScreenshotModal';
import { GlobalLeaderboard } from '../components/player/GlobalLeaderboard';
import { TransactionHistoryPage } from './TransactionHistoryPage';
import { ClientDirectoryPage } from '../components/admin/ClientDirectoryPage';
import { AdminProfitLossPage } from '../components/admin/AdminProfitLossPage';
import { AdminHomePage } from '../components/admin/AdminHomePage';
import {
  Gamepad2,
  Coins,
  User as UserIcon,
  Plane,
  Disc,
  Club,
  Dice5,
  Flame,
  Layers,
  ArrowRight,
  Copy,
  Check,
  RefreshCw,
  Clock,
  Share2,
  LogOut,
  UserPlus,
  ShieldCheck,
  Send,
  CheckCircle,
  XCircle,
  ChevronDown,
  ChevronUp,
  Activity,
  Crown,
  Shield,
  UserCheck,
  Camera,
  Sparkles,
  Eye,
  QrCode,
  ArrowUpFromLine,
  X,
  Search,
  Users,
  Mail,
  ChevronRight,
  ArrowLeft,
} from 'lucide-react';

type StaffManagedUser = User & { wallet?: Wallet };

interface MobileDashboardProps {
  activeTab: MobileTab;
  setActiveTab: (tab: MobileTab) => void;
  activeGameCode: string | null;
  setActiveGameCode: (code: string | null) => void;
  onOpenTokenRequest: () => void;
  onOpenWithdrawal?: () => void;
  setPendingRequestsCount?: (count: number) => void;
  setPendingDepositCount?: (count: number) => void;
  setPendingWithdrawalCount?: (count: number) => void;
}

export const MobileDashboard: React.FC<MobileDashboardProps> = ({
  activeTab,
  setActiveTab,
  activeGameCode,
  setActiveGameCode,
  onOpenTokenRequest,
  onOpenWithdrawal,
  setPendingRequestsCount,
  setPendingDepositCount,
  setPendingWithdrawalCount,
}) => {
  const { user, wallet, refreshWallet, logout, configInfo } = useAuth();
  const [games, setGames] = useState<GameInfo[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([]);
  const [requests, setRequests] = useState<TokenRequest[]>([]);
  const [withdrawalRequests, setWithdrawalRequests] = useState<WithdrawalRequest[]>([]);
  const [users, setUsers] = useState<StaffManagedUser[]>([]);
  const [playerSearch, setPlayerSearch] = useState('');
  const [selectedSuperAdminId, setSelectedSuperAdminId] = useState<string | null>(null);
  const [selectedAdminId, setSelectedAdminId] = useState<string | null>(null);
  const [supply, setSupply] = useState<TokenSupplyInfo | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  // Modals & Drawers
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isAllocateModalOpen, setIsAllocateModalOpen] = useState(false);
  const [selectedProofRequest, setSelectedProofRequest] = useState<TokenRequest | null>(null);
  const [selectedWithdrawalQr, setSelectedWithdrawalQr] = useState<WithdrawalRequest | null>(null);
  const [selectedPoolGameId, setSelectedPoolGameId] = useState<string>('game-aviator');
  const [copiedReferral, setCopiedReferral] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [transactionHistoryType, setTransactionHistoryType] = useState<'deposit' | 'withdrawal' | null>(null);

  // Expandable Admin Controls
  const [expandedSection, setExpandedSection] = useState<'approvals' | 'transfer' | 'users' | null>(null);

  // Direct Transfer State
  const [transferTargetId, setTransferTargetId] = useState('');
  const [transferAmount, setTransferAmount] = useState('1000');
  const [transferLoading, setTransferLoading] = useState(false);

  const isOwner = user?.role === UserRole.OWNER;
  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;
  const isAdmin = user?.role === UserRole.ADMIN;
  const isStaffDepositPortal = isAdmin || isSuperAdmin;
  const hasStaffRole = isOwner || isSuperAdmin || isAdmin;
  const isPlayer = user?.role === UserRole.PLAYER;

  // Strict Role Guard: Owner, Super Admin, and Admin dashboards must NEVER display playable game canvases
  useEffect(() => {
    if (!isPlayer) {
      if (activeGameCode) {
        setActiveGameCode(null);
      }
      if (isOwner) {
        if (
          activeTab === 'dashboard' ||
          activeTab === 'games' ||
          activeTab === 'leaderboard' ||
          activeTab === 'wallet' ||
          activeTab === 'deposit' ||
          activeTab === 'withdrawal'
        ) {
          setActiveTab('management');
        }
      } else if (isStaffDepositPortal) {
        if (isAdmin && activeTab === 'clients') {
          // Clients is consolidated into the Admin Management page.
          setActiveTab('management');
        } else if (isAdmin && activeTab === 'dashboard') {
          // Admin login should land on the Admin Home dashboard.
          setActiveTab('home');
        } else if (
          activeTab === 'dashboard' ||
          activeTab === 'games' ||
          activeTab === 'leaderboard' ||
          activeTab === 'wallet' ||
          activeTab === 'game-pools' ||
          activeTab === 'referral-pool' ||
          activeTab === 'api-health' ||
          (isSuperAdmin && activeTab === 'withdrawal') ||
          (isAdmin && (activeTab === 'deposit' || activeTab === 'withdrawal'))
        ) {
          setActiveTab(isAdmin ? 'payments' : 'deposit');
        }
      } else {
        if (activeTab === 'api-health' || activeTab === 'game-pools' || activeTab === 'referral-pool' || activeTab === 'games-management') {
          setActiveTab('dashboard');
        }
        if (activeTab === 'games' || activeTab === 'leaderboard' || activeTab === 'deposit' || activeTab === 'withdrawal' || activeTab === 'management') {
          setActiveTab('dashboard');
        }
      }
    }
  }, [isPlayer, isOwner, isSuperAdmin, isStaffDepositPortal, activeGameCode, activeTab, setActiveGameCode, setActiveTab]);

  const loadData = async () => {
    try {
      const promises: Promise<any>[] = [
        ApiClient.getLedger().catch(() => ({ entries: [] })),
        ApiClient.getTokenRequests().catch(() => ({ requests: [] })),
        ApiClient.getWithdrawalRequests().catch(() => ({ requests: [] })),
      ];

      // Games catalog and liquidity pool balances are loaded for Players (to play) and Owners (to monitor & allocate game pools)
      if (isPlayer || isOwner || isSuperAdmin) {
        promises.push(ApiClient.getGames().catch(() => ({ games: [] })));
      }

      const results = await Promise.all(promises);
      const ledgerData = results[0];
      const reqsData = results[1];
      const wdData = results[2];
      const gamesData = (isPlayer || isOwner || isSuperAdmin) ? results[3] : null;

      if (gamesData?.games) setGames(gamesData.games);
      if (ledgerData.entries) setLedgerEntries(ledgerData.entries);
      const loadedWd: WithdrawalRequest[] = Array.isArray(wdData?.requests) ? wdData.requests : [];
      setWithdrawalRequests(loadedWd);

      if (reqsData.requests) {
        setRequests(reqsData.requests);
        const relevantTokenReqs: TokenRequest[] = isStaffDepositPortal
          ? reqsData.requests.filter((r: TokenRequest) => r.approverId === user?.id)
          : reqsData.requests;
        const pendingTokens = relevantTokenReqs.filter(
          (r: TokenRequest) => r.status === TokenRequestStatus.PENDING
        ).length;
        const pendingWithdrawals = isAdmin
          ? loadedWd.filter((w) => w.status === WithdrawalRequestStatus.PENDING && w.approverId === user?.id).length
          : isOwner
          ? loadedWd.filter((w) => w.status === WithdrawalRequestStatus.PENDING).length
          : 0;
        if (setPendingRequestsCount) setPendingRequestsCount(pendingTokens + pendingWithdrawals);
        if (setPendingDepositCount) setPendingDepositCount(pendingTokens);
        if (setPendingWithdrawalCount) setPendingWithdrawalCount(pendingWithdrawals);
      }

      if (hasStaffRole) {
        const usersPromise = ApiClient.getUsers().catch(() => ({ users: [] }));
        const auditPromise = isOwner ? ApiClient.getAuditLogs().catch(() => ({ logs: [] })) : Promise.resolve({ logs: [] });
        const supplyPromise = isOwner ? ApiClient.getSupplySummary().catch(() => null) : Promise.resolve(null);

        const [usersData, auditData, supp] = await Promise.all([
          usersPromise,
          auditPromise,
          supplyPromise,
        ]);

        if (usersData.users) {
          setUsers(usersData.users);
          const eligibleTargets = usersData.users.filter((u: User) =>
            isOwner
              ? u.role === UserRole.SUPER_ADMIN
              : isSuperAdmin
              ? u.role === UserRole.ADMIN
              : isAdmin
              ? u.role === UserRole.PLAYER
              : false
          );
          if (!transferTargetId && eligibleTargets.length > 0) {
            setTransferTargetId(eligibleTargets[0].id);
          }
        }
        if (auditData.logs) setAuditLogs(auditData.logs);
        if (supp) setSupply(supp);
      }
    } catch (err) {
      console.error('Error loading mobile dashboard data', err);
    }
  };

  useEffect(() => {
    loadData();
  }, [user?.role, isPlayer]);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await refreshWallet();
    await loadData();
    setTimeout(() => setIsRefreshing(false), 400);
  };

  const handleCopyReferral = () => {
    if (user?.referralCode) {
      navigator.clipboard.writeText(user.referralCode);
      setCopiedReferral(true);
      setTimeout(() => setCopiedReferral(false), 2000);
    }
  };

  const handleApproveRequest = async (id: string) => {
    try {
      await ApiClient.approveTokenRequest(id);
      setActionNotice('Token request approved & settled.');
      await refreshWallet();
      await loadData();
      setTimeout(() => setActionNotice(null), 3000);
    } catch (err: any) {
      setActionNotice(err.message || 'Approval failed');
      setTimeout(() => setActionNotice(null), 4000);
    }
  };

  const handleRejectRequest = async (id: string) => {
    try {
      await ApiClient.rejectTokenRequest(id);
      setActionNotice('Token request rejected.');
      await loadData();
      setTimeout(() => setActionNotice(null), 3000);
    } catch (err: any) {
      setActionNotice(err.message || 'Rejection failed');
      setTimeout(() => setActionNotice(null), 4000);
    }
  };

  const handleApproveWithdrawal = async (id: string) => {
    try {
      const res = await ApiClient.approveWithdrawalRequest(id);
      setActionNotice(res?.message || 'Withdrawal approved & tokens sent to Super Admin wallet.');
      await refreshWallet();
      await loadData();
      setTimeout(() => setActionNotice(null), 4000);
    } catch (err: any) {
      setActionNotice(err.message || 'Withdrawal approval failed');
      setTimeout(() => setActionNotice(null), 4000);
    }
  };

  const handleRejectWithdrawal = async (id: string) => {
    try {
      const res = await ApiClient.rejectWithdrawalRequest(id);
      setActionNotice(res?.message || 'Withdrawal rejected & tokens refunded to player.');
      await refreshWallet();
      await loadData();
      setTimeout(() => setActionNotice(null), 4000);
    } catch (err: any) {
      setActionNotice(err.message || 'Withdrawal rejection failed');
      setTimeout(() => setActionNotice(null), 4000);
    }
  };

  const handlePlayerStatusChange = async (playerId: string, isActive: boolean) => {
    try {
      await ApiClient.setPlayerActiveStatus(playerId, isActive);
      setActionNotice(isActive ? 'Player unblocked successfully.' : 'Player blocked successfully.');
      await loadData();
      setTimeout(() => setActionNotice(null), 3000);
    } catch (err: any) {
      setActionNotice(err.message || 'Player status update failed');
      setTimeout(() => setActionNotice(null), 4000);
      throw err;
    }
  };

  const handleDirectTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTargetId) return;
    setTransferLoading(true);
    try {
      await ApiClient.transferTokens({
        recipientId: transferTargetId,
        amount: transferAmount,
        note: `Direct mobile transfer from ${user?.username}`,
      });
      setActionNotice(`Transferred ${parseInt(transferAmount).toLocaleString()} tokens.`);
      await refreshWallet();
      await loadData();
      setExpandedSection(null);
      setTimeout(() => setActionNotice(null), 3000);
    } catch (err: any) {
      setActionNotice(err.message || 'Transfer failed');
      setTimeout(() => setActionNotice(null), 4000);
    } finally {
      setTransferLoading(false);
    }
  };

  const getGameIcon = (iconName: string) => {
    switch (iconName) {
      case 'Plane':
        return <Plane className="w-4 h-4 text-amber-400" />;
      case 'Disc':
        return <Disc className="w-4 h-4 text-rose-400" />;
      case 'Club':
        return <Club className="w-4 h-4 text-emerald-400" />;
      case 'Dice5':
        return <Dice5 className="w-4 h-4 text-blue-400" />;
      case 'Flame':
        return <Flame className="w-4 h-4 text-amber-500" />;
      case 'Layers':
      default:
        return <Layers className="w-4 h-4 text-purple-400" />;
    }
  };

  // If a game screen is active, render it exclusively for Player accounts via game module registry
  const activeGameModule = isPlayer ? getFrontendGameModule(activeGameCode) : undefined;
  // Dedicated Cricket Admin accounts receive only the isolated Cricket Admin workspace.
  if (String(user?.role || '') === 'CRICKET_ADMIN') {
    return <CricketAdminPanel />;
  }

  if (activeGameModule) {
    const ActiveGameComponent = activeGameModule.Component;
    return <ActiveGameComponent onBackToLobby={() => setActiveGameCode(null)} />;
  }

  if (transactionHistoryType) {
    return (
      <TransactionHistoryPage
        initialType={transactionHistoryType}
        deposits={requests}
        withdrawals={withdrawalRequests}
        isStaff={hasStaffRole}
        canApproveDeposits={isStaffDepositPortal}
        canApproveWithdrawals={isOwner || isAdmin}
        onBack={() => setTransactionHistoryType(null)}
        onApproveDeposit={handleApproveRequest}
        onRejectDeposit={handleRejectRequest}
        onApproveWithdrawal={handleApproveWithdrawal}
        onRejectWithdrawal={handleRejectWithdrawal}
        onRefresh={handleManualRefresh}
      />
    );
  }

  // Games Card is STRICTLY for Player accounts only!
  const showGamesCard = isPlayer && (activeTab === 'dashboard' || activeTab === 'games');
  const showStaffOverviewCard = false;
  const showAdminDepositCard = isStaffDepositPortal && (activeTab === 'deposit' || (isAdmin && activeTab === 'payments'));
  const showAdminProfitLoss = isAdmin && activeTab === 'profit-loss';
  const showAdminPaymentSettings = isAdmin && activeTab === 'payment-settings';
  const showAdminWithdrawalCard = isAdmin && (activeTab === 'withdrawal' || activeTab === 'payments');
  const showAdminManagementCard = isStaffDepositPortal && activeTab === 'management';
  const showAdminProfileCard = isStaffDepositPortal && activeTab === 'profile';
  const showOwnerManagementCard = isOwner && activeTab === 'management';
  const showOwnerGamesManagementCard = isOwner && activeTab === 'games-management';
  const showOwnerGamePoolsCard = isOwner && activeTab === 'game-pools';
  const showOwnerReferralPoolCard = isOwner && activeTab === 'referral-pool';
  const showOwnerTierBonusPoolCard = isOwner && activeTab === 'tier-bonus-pool';
  const showOwnerProfileCard = isOwner && activeTab === 'profile';
  const showWalletCard = isPlayer && (activeTab === 'dashboard' || activeTab === 'wallet');
  const showProfileCard = false;
  const crashGame = games.find((game) => game.code === 'aviator');
  const crashGameActive = crashGame?.status === 'ACTIVE';

  // Keep all five games visible when the API catalog is incomplete; this does not activate them.
  const playerGameCatalog: GameInfo[] = [
    { id: 'catalog-aviator', code: 'aviator', name: 'Aviator / Crash', status: 'COMING_SOON' as GameInfo['status'], poolWalletId: 'catalog-aviator-pool', poolBalance: '0', minBet: '10', maxBet: '100000', description: 'Crash game', iconName: 'Plane', route: '/games/aviator' },
    { id: 'catalog-roulette', code: 'roulette', name: 'European Roulette', status: 'COMING_SOON' as GameInfo['status'], poolWalletId: 'catalog-roulette-pool', poolBalance: '0', minBet: '10', maxBet: '100000', description: 'European roulette', iconName: 'Disc', route: '/games/roulette' },
    { id: 'catalog-dice', code: 'dice', name: 'Dice', status: 'COMING_SOON' as GameInfo['status'], poolWalletId: 'catalog-dice-pool', poolBalance: '0', minBet: '10', maxBet: '100000', description: 'Dice game', iconName: 'Dice5', route: '/games/dice' },
    { id: 'catalog-dragon-tiger', code: 'dragon-tiger', name: 'Dragon Tiger', status: 'COMING_SOON' as GameInfo['status'], poolWalletId: 'catalog-dragon-tiger-pool', poolBalance: '0', minBet: '10', maxBet: '100000', description: 'Dragon Tiger card game', iconName: 'Flame', route: '/games/dragon-tiger' },
    { id: 'catalog-andar-bahar', code: 'andar-bahar', name: 'Andar Bahar', status: 'COMING_SOON' as GameInfo['status'], poolWalletId: 'catalog-andar-bahar-pool', poolBalance: '0', minBet: '10', maxBet: '100000', description: 'Andar Bahar card game', iconName: 'Layers', route: '/games/andar-bahar' },
  ];
  const gamesForDisplay = playerGameCatalog.map((catalogGame) => {
    const apiGame = games.find((game) => game.code.replace(/-/g, '_') === catalogGame.code.replace(/-/g, '_'));
    return apiGame ? { ...catalogGame, ...apiGame } : catalogGame;
  });

  const incomingTokenRequests = isStaffDepositPortal
    ? requests.filter((r) => r.approverId === user?.id)
    : requests;
  const pendingRequests = incomingTokenRequests.filter((r) => r.status === TokenRequestStatus.PENDING);
  const pendingWithdrawalsCount = withdrawalRequests.filter(
    (w) => w.status === WithdrawalRequestStatus.PENDING && (!isAdmin || w.approverId === user?.id)
  ).length;
  const adminWithdrawalHistory = withdrawalRequests.filter((w) => !isAdmin || w.approverId === user?.id);
  const activeAdminWithdrawalRequests = adminWithdrawalHistory.filter((w) => w.status === WithdrawalRequestStatus.PENDING);
  const managedAccounts = isSuperAdmin
    ? users.filter((u) => u.role === UserRole.ADMIN && u.parentId === user?.id)
    : users.filter((u) => u.role === UserRole.PLAYER && u.parentId === user?.id);
  const normalizedPlayerSearch = playerSearch.trim().toLowerCase();
  const filteredManagedAccounts = normalizedPlayerSearch
    ? managedAccounts.filter(
        (u) =>
          u.username.toLowerCase().includes(normalizedPlayerSearch) ||
          u.email.toLowerCase().includes(normalizedPlayerSearch) ||
          (u.referralCode || '').toLowerCase().includes(normalizedPlayerSearch)
      )
    : managedAccounts;

  // Owner 3-level drill-down data
  const ownerSuperAdmins = users.filter((u) => u.role === UserRole.SUPER_ADMIN);
  const selectedSuperAdmin = ownerSuperAdmins.find((sa) => sa.id === selectedSuperAdminId) || null;
  const ownerAdminsUnderSelectedSA = selectedSuperAdmin
    ? users.filter((u) => u.role === UserRole.ADMIN && u.parentId === selectedSuperAdmin.id)
    : [];
  const selectedAdmin = ownerAdminsUnderSelectedSA.find((a) => a.id === selectedAdminId) || null;
  const ownerPlayersUnderSelectedAdmin = selectedAdmin
    ? users.filter((u) => u.role === UserRole.PLAYER && u.parentId === selectedAdmin.id)
    : [];
  const ownerActiveList = selectedAdmin
    ? ownerPlayersUnderSelectedAdmin
    : selectedSuperAdmin
    ? ownerAdminsUnderSelectedSA
    : ownerSuperAdmins;
  const filteredOwnerActiveList = normalizedPlayerSearch
    ? ownerActiveList.filter(
        (u) =>
          u.username.toLowerCase().includes(normalizedPlayerSearch) ||
          u.email.toLowerCase().includes(normalizedPlayerSearch) ||
          (u.referralCode || '').toLowerCase().includes(normalizedPlayerSearch)
      )
    : ownerActiveList;

  if (isAdmin && activeTab === 'history') {
    return (
      <TransactionHistoryPage
        initialType="deposit"
        deposits={incomingTokenRequests}
        withdrawals={adminWithdrawalHistory}
        isStaff={true}
        canApproveDeposits={isStaffDepositPortal}
        canApproveWithdrawals={isAdmin}
        onBack={() => setActiveTab('payments')}
        onApproveDeposit={handleApproveRequest}
        onRejectDeposit={handleRejectRequest}
        onApproveWithdrawal={handleApproveWithdrawal}
        onRejectWithdrawal={handleRejectWithdrawal}
        onRefresh={handleManualRefresh}
      />
    );
  }

  return (
    <div className={`w-full min-w-0 max-w-full overflow-x-clip px-3 py-2.5 space-y-3 ${isPlayer ? 'pb-6' : 'pb-24'} text-zinc-100`}>
      {isOwner && activeTab === 'api-health' ? (
        <ApiHealthPanel />
      ) : null}

      {showOwnerReferralPoolCard ? <ReferralPoolPanel /> : null}
      {showOwnerTierBonusPoolCard ? <TierBonusPoolPanel /> : null}

      {isOwner && activeTab === 'engine' ? (
        <AviatorEngineControl />
      ) : null}

      {isAdmin && activeTab === 'home' ? <AdminHomePage onCreatePlayer={() => setIsCreateModalOpen(true)} referralCode={user?.referralCode} /> : null}
      {showAdminProfitLoss ? <AdminProfitLossPage /> : null}
      {showAdminPaymentSettings ? <AdminPaymentSettingsCard onUpdated={loadData} /> : null}

      {/* Action Notification Banner */}
      {actionNotice && (
        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-2 animate-fadeIn">
          <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* =========================================================================
          STAFF ONLY: ADMINISTRATIVE & TREASURY OVERVIEW (NO GAMES!)
          ========================================================================= */}
      {showStaffOverviewCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3.5 shadow-xl relative overflow-hidden transition-all space-y-3">
          {/* Staff Authority Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-zinc-800/80">
            <div className="flex items-center gap-2.5">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shadow-md ${
                  isOwner
                    ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40 shadow-amber-500/20'
                    : isSuperAdmin
                    ? 'bg-purple-500/20 text-purple-400 border border-purple-500/40 shadow-purple-500/20'
                    : 'bg-blue-500/20 text-blue-400 border border-blue-500/40 shadow-blue-500/20'
                }`}
              >
                {isOwner ? (
                  <Crown className="w-5 h-5 text-amber-400" />
                ) : isSuperAdmin ? (
                  <Shield className="w-5 h-5 text-purple-400" />
                ) : (
                  <UserCheck className="w-5 h-5 text-blue-400" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-1.5 leading-tight">
                  <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider">
                    {isOwner
                      ? 'Owner Authority Console'
                      : isSuperAdmin
                      ? 'Super Admin Operations'
                      : 'Admin Agent Console'}
                  </h2>
                </div>
                <span className="text-[10px] text-zinc-400 font-medium">
                  {isOwner
                    ? 'Master Treasury & Reserve Governance'
                    : isSuperAdmin
                    ? 'Regional Allocation & Admin Supervision'
                    : 'Player Onboarding & Request Approvals'}
                </span>
              </div>
            </div>

            <span
              className={`text-[9px] font-bold px-2 py-0.5 rounded-full border uppercase ${
                isOwner
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : isSuperAdmin
                  ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                  : 'bg-blue-500/20 text-blue-300 border-blue-500/40'
              }`}
            >
              {user?.role}
            </span>
          </div>

          {/* Quick Stats Grid */}
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-2.5">
              <span className="text-[9px] text-zinc-500 uppercase font-bold block mb-0.5">
                {isOwner ? 'Treasury Balance' : 'Wallet Balance'}
              </span>
              <span className="text-base font-black font-mono text-amber-300 tracking-tight">
                {parseInt(wallet?.balance || '0').toLocaleString()} tokens
              </span>
            </div>

            <div className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-2.5">
              <span className="text-[9px] text-zinc-500 uppercase font-bold block mb-0.5">
                Pending Requests
              </span>
              <div className="flex items-center gap-1.5">
                <span
                  className={`text-base font-black font-mono tracking-tight ${
                    pendingRequests.length > 0 ? 'text-rose-400 animate-pulse' : 'text-emerald-400'
                  }`}
                >
                  {pendingRequests.length}
                </span>
                {pendingRequests.length > 0 && (
                  <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    Action Needed
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Token Supply Metrics (for Owner & Super Admin) */}
          {(isOwner || isSuperAdmin) && supply && (
            <div className="bg-gradient-to-r from-amber-950/30 via-zinc-900/90 to-zinc-950 border border-amber-500/30 rounded-xl p-2.5">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] font-bold text-amber-300 uppercase flex items-center gap-1">
                  <Activity className="w-3 h-3" />
                  <span>Total Token Supply</span>
                </span>
                <span className="text-[9px] font-mono font-bold text-emerald-400">
                  {parseInt(supply.maxSupply || '10000000000').toLocaleString()} tokens max
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
                <div className="bg-zinc-950/60 p-1.5 rounded border border-zinc-800">
                  <span className="text-zinc-500 text-[8px] uppercase block">Circulating</span>
                  <span className="text-zinc-200 font-bold">
                    {parseInt(supply.circulating || '0').toLocaleString()}
                  </span>
                </div>
                <div className="bg-zinc-950/60 p-1.5 rounded border border-zinc-800">
                  <span className="text-zinc-500 text-[8px] uppercase block">In Treasury</span>
                  <span className="text-amber-400 font-bold">
                    {parseInt(supply.treasuryBalance || '0').toLocaleString()}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Game Pools Liquidity Reserves (Owner Dashboard: Game pools visibility & allocation) */}
          {(isOwner || isSuperAdmin) && (
            <div className="pt-2 border-t border-zinc-800/80">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5">
                  <Coins className="w-3.5 h-3.5 text-amber-400" />
                  <h3 className="font-bold text-xs text-amber-200 uppercase font-serif tracking-wider">
                    Game Pools Reserves (గేమ్ పూల్స్ రిజర్వ్స్)
                  </h3>
                </div>
                {isOwner && (
                  <button
                    onClick={() => {
                      setSelectedPoolGameId(games[0]?.id || 'game-aviator');
                      setIsAllocateModalOpen(true);
                    }}
                    className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 transition active:scale-95 flex items-center gap-1 shadow-sm"
                  >
                    <span>+ Transfer to Pool</span>
                  </button>
                )}
              </div>

              {/* Game Pools Cards Grid */}
              <div className="grid grid-cols-2 gap-2">
                {games.map((g) => (
                  <div
                    key={g.id}
                    className="bg-zinc-900/90 border border-zinc-800 rounded-xl p-2.5 flex flex-col justify-between"
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <div className="w-6 h-6 rounded-lg bg-zinc-800 flex items-center justify-center border border-zinc-700/50">
                        {getGameIcon(g.iconName)}
                      </div>
                      <span className="text-[8px] uppercase font-mono font-bold px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        ● Solvency OK
                      </span>
                    </div>

                    <div>
                      <span className="text-xs font-bold text-zinc-200 block truncate">
                        {g.name}
                      </span>
                      <span className="text-[11px] font-mono font-black text-amber-300 block mt-0.5">
                        ₹{parseInt(g.poolBalance || '0').toLocaleString()}
                      </span>
                      <span className="text-[9px] text-zinc-500 font-mono block mt-0.5">
                        Min: ₹{parseInt(g.minBet || '10').toLocaleString()}
                      </span>
                    </div>

                    {isOwner && (
                      <button
                        onClick={() => {
                          setSelectedPoolGameId(g.id);
                          setIsAllocateModalOpen(true);
                        }}
                        className="mt-2 w-full py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[9px] font-bold transition flex items-center justify-center gap-1 active:scale-95"
                      >
                        <Coins className="w-2.5 h-2.5" />
                        <span>Transfer Chips</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quick Administrative Action Buttons */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setIsCreateModalOpen(true)}
              className="py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-black text-xs transition active:scale-95 flex items-center justify-center gap-1.5 shadow-md shadow-amber-500/20"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>+ Add Sub-Account</span>
            </button>

            <button
              onClick={() =>
                setExpandedSection(expandedSection === 'transfer' ? null : 'transfer')
              }
              className="py-2 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 font-bold text-xs transition active:scale-95 flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5 text-amber-400" />
              <span>Direct Transfer</span>
            </button>
          </div>
        </section>
      )}

      {/* =========================================================================
          CARD 1: GAMES CARD (PLAYERS ONLY!)
          ========================================================================= */}
      {showGamesCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl relative overflow-hidden transition-all">
          {/* Card Header */}
          <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <Gamepad2 className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  Games
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">Authoritative Casino Suite</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[9px] font-mono font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                {gamesForDisplay.filter((g) => g.status === 'ACTIVE').length} LIVE
              </span>
            </div>
          </div>

          {/* All Games Grid (Uniform 2-column cards of identical size) */}
          <div className="grid grid-cols-2 gap-2">
            {gamesForDisplay.map((g) => {
              const isLive = g.status === 'ACTIVE' || g.code === 'aviator';
              return (
                <button
                  key={g.id}
                  onClick={() => setActiveGameCode(g.code)}
                  className="bg-zinc-900/70 border border-zinc-800 hover:border-amber-500/40 rounded-xl p-2.5 text-left transition flex flex-col justify-between active:scale-[0.98] group relative overflow-hidden"
                >
                  <div className="relative -mx-2.5 -mt-2.5 mb-2 h-24 sm:h-28 overflow-hidden rounded-t-xl bg-zinc-950">
                    <img
                      src={({
                        aviator: '/images/aviator-game-thumbnail.png',
                        roulette: '/images/roulette-game-thumbnail.png',
                        dice: '/images/dice-game-thumbnail.png',
                        'dragon-tiger': '/images/dragon-tiger-game-thumbnail.png',
                        'andar-bahar': '/images/andar-bahar-game-thumbnail.png',
                      } as Record<string, string>)[g.code] || '/images/aviator-game-thumbnail.png'}
                      alt={`${g.name} game artwork`}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/15 to-black/10" />
                    <div className="absolute top-2 right-2">
                      <span
                        className={`text-[8px] uppercase font-bold px-1.5 py-0.5 rounded ${
                          isLive
                            ? 'bg-emerald-500/90 text-emerald-950 border border-emerald-300/40'
                            : 'bg-zinc-900/85 text-zinc-300 border border-zinc-700'
                        }`}
                      >
                        {isLive ? '● LIVE' : 'Preview'}
                      </span>
                    </div>
                    <div className="absolute bottom-2 left-2 flex items-center gap-1.5">
                      <div className="w-7 h-7 rounded-lg flex items-center justify-center border border-amber-400/40 bg-black/65 text-amber-300 shadow-lg backdrop-blur-sm">
                        {getGameIcon(g.iconName)}
                      </div>
                      <span className="text-[10px] font-semibold text-white/80 tracking-wide">BIGDADDY GAMES</span>
                    </div>
                  </div>

                  <div className="w-full">
                    <span className="text-xs font-bold text-zinc-100 block truncate leading-tight group-hover:text-amber-300">
                      {g.name}
                    </span>
                    <div className="flex items-center justify-between gap-1 mt-1 pt-1 border-t border-zinc-800/60 text-[9px] text-zinc-500 font-mono">
                      <span className="min-w-0 truncate">Pool: ₹{parseInt(g.poolBalance || '0').toLocaleString()}</span>
                      <span className="text-amber-400 font-bold group-hover:translate-x-0.5 transition-transform flex items-center shrink-0 whitespace-nowrap">
                        Play &gt;
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* =========================================================================
          GLOBAL LEADERBOARD (PLAYER LOGIN LEADERBOARD TAB ONLY)
          ========================================================================= */}
      {isPlayer && activeTab === 'leaderboard' && <GlobalLeaderboard />}

      {/* =========================================================================
          ADMIN DEPOSIT TAB: ONLY INCOMING DEPOSIT REQUESTS
          ========================================================================= */}
      {showAdminDepositCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl relative overflow-hidden transition-all space-y-2.5">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  Deposit Requests
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">
                  {pendingRequests.length} Active
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
            <button
              onClick={handleManualRefresh}
              className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
              title="Refresh deposit requests"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
            </button>
            </div>
          </div>

          {(isAdmin && activeTab === 'payments' ? pendingRequests : incomingTokenRequests).length === 0 ? (
            <div className="text-center py-6 text-[11px] text-zinc-500 bg-zinc-900/40 rounded-xl border border-zinc-800/60">
              No incoming deposit requests yet
            </div>
          ) : (
            <div className="space-y-2 max-h-[65vh] overflow-y-auto pr-0.5">
              {(isAdmin && activeTab === 'payments' ? pendingRequests : incomingTokenRequests).map((req) => (
                <div
                  key={req.id}
                  className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800 text-xs flex items-center justify-between gap-2"
                >
                  <div className="truncate flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-zinc-200 truncate">{req.requesterUsername}</span>
                      <span
                        className={`text-[8px] font-bold px-1.5 py-0.2 rounded uppercase ${
                          req.status === TokenRequestStatus.PENDING
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : req.status === TokenRequestStatus.APPROVED
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                        }`}
                      >
                        {req.status}
                      </span>
                    </div>
                    <div className="text-xs text-amber-300 font-mono font-bold mt-0.5">
                      ₹{parseInt(req.amount).toLocaleString()} chips
                    </div>
                    {req.note && (
                      <div className="text-[9px] text-zinc-400 truncate font-mono mt-0.5">
                        UTR: {req.note}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {req.proofScreenshot ? (
                      <button
                        type="button"
                        onClick={() => setSelectedProofRequest(req)}
                        className="p-1 px-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-bold flex items-center gap-1 transition active:scale-95 shadow-sm"
                        title="View Player Payment Screenshot"
                      >
                        <Camera className="w-3.5 h-3.5 text-amber-400" />
                        <span>Screenshot</span>
                      </button>
                    ) : (
                      <span className="text-[9px] text-zinc-600 font-mono px-1">No Screenshot</span>
                    )}

                    {req.status === TokenRequestStatus.PENDING && (
                      <>
                        <button
                          onClick={() => handleApproveRequest(req.id)}
                          className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 transition active:scale-90"
                          title="Approve & Credit"
                        >
                          <CheckCircle className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleRejectRequest(req.id)}
                          className="p-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition active:scale-90"
                          title="Reject"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* =========================================================================
          ADMIN WITHDRAWALS TAB: ONLY INCOMING WITHDRAWAL REQUESTS
          ========================================================================= */}
      {showAdminWithdrawalCard && (
        <section className="bg-zinc-950 rounded-2xl border border-rose-500/30 p-3 shadow-xl relative overflow-hidden transition-all space-y-2.5">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center border border-rose-500/30 shadow-sm">
                <ArrowUpFromLine className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-rose-200 font-serif uppercase tracking-wider leading-none">
                  Withdrawal Requests
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">
                  {activeAdminWithdrawalRequests.length} Active
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
            <button
              onClick={handleManualRefresh}
              className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
              title="Refresh withdrawal requests"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
            </button>
            </div>
          </div>

          {(isAdmin && activeTab === 'payments' ? activeAdminWithdrawalRequests : withdrawalRequests).length === 0 ? (
            <div className="text-center py-6 text-[11px] text-zinc-500 bg-zinc-900/40 rounded-xl border border-zinc-800/60">
              No incoming withdrawal requests yet
            </div>
          ) : (
            <div className="space-y-2 max-h-[65vh] overflow-y-auto pr-0.5">
              {(isAdmin && activeTab === 'payments' ? activeAdminWithdrawalRequests : withdrawalRequests).map((wd) => {
                const canDecide =
                  wd.status === WithdrawalRequestStatus.PENDING && wd.approverId === user?.id;
                return (
                  <div
                    key={wd.id}
                    className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="truncate flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-zinc-200 truncate">{wd.requesterUsername}</span>
                        <span
                          className={`text-[8px] font-bold px-1.5 py-0.2 rounded uppercase ${
                            wd.status === WithdrawalRequestStatus.PENDING
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                              : wd.status === WithdrawalRequestStatus.APPROVED
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          }`}
                        >
                          {wd.status}
                        </span>
                      </div>
                      <div className="text-xs text-amber-300 font-mono font-bold mt-0.5">
                        {parseInt(wd.amount).toLocaleString()} tokens → {wd.superAdminUsername}
                      </div>
                      <div className="text-[9px] text-zinc-400 truncate font-mono mt-0.5">
                        {wd.upiNumber ? `UPI No: ${wd.upiNumber}` : ''}
                        {wd.upiNumber && wd.upiId ? ' · ' : ''}
                        {wd.upiId ? `UPI ID: ${wd.upiId}` : ''}
                        {!wd.upiNumber && !wd.upiId && wd.qrCodeImage ? 'QR Code Attached' : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {wd.qrCodeImage && (
                        <button
                          type="button"
                          onClick={() => setSelectedWithdrawalQr(wd)}
                          className="p-1 px-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-bold flex items-center gap-1 transition active:scale-95"
                          title="View Player Payout QR Code"
                        >
                          <QrCode className="w-3.5 h-3.5 text-amber-400" />
                          <span>QR</span>
                        </button>
                      )}

                      {canDecide && (
                        <>
                          <button
                            onClick={() => handleApproveWithdrawal(wd.id)}
                            className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 transition active:scale-90"
                            title={`Approve & Send Tokens to Super Admin (${wd.superAdminUsername})`}
                          >
                            <CheckCircle className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleRejectWithdrawal(wd.id)}
                            className="p-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition active:scale-90"
                            title="Reject & Refund Player"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {showWalletCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl relative overflow-hidden transition-all">
          {/* Card Header */}
          <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <Coins className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  Wallet
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">Double-Entry Ledger</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
            <button onClick={() => setTransactionHistoryType('deposit')} className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] font-bold text-amber-200">History</button>
            <button
              onClick={handleManualRefresh}
              className="p-1 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
              title="Refresh wallet balance"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
            </button>
            </div>
          </div>

          {/* Balance Display */}
          <div className="bg-gradient-to-r from-zinc-900 via-zinc-900/90 to-zinc-900/60 rounded-xl p-3 border border-zinc-800 mb-2.5">
            <div className="flex items-center justify-between text-[9px] text-zinc-400 uppercase font-semibold mb-1">
              <span>{isOwner ? 'Treasury Reserve' : 'Available Balance'}</span>
              <span className="text-[8px] font-mono font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/20">
                {configInfo?.isSimulated ? 'SIMULATED TOKENS' : 'PERSISTENT TOKENS'}
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-amber-300 tracking-tight flex items-center gap-1.5 mb-1">
              <Coins className="w-5 h-5 text-amber-400 shrink-0" />
              <span>{wallet ? parseInt(wallet.balance).toLocaleString() : '0'}</span>
            </div>
            <span className="text-[10px] text-zinc-500 block leading-tight">
              {isOwner
                ? 'Genesis 10 Billion max supply authority'
                : configInfo?.isSimulated
                ? 'Isolated preview balance; in-memory ledger only.'
                : 'Stored in the in-memory double-entry ledger.'}
            </span>
          </div>

          {/* PLAYER ONLY: Admin Deposit UPI & QR Code Photo Card */}
          {isPlayer && (
            <div className="mb-3">
              <PlayerAdminPaymentCard onRequestTokens={() => setIsRequestModalOpen(true)} />
            </div>
          )}

          {/* Primary Action Buttons */}
          {isOwner ? (
            <div className="grid grid-cols-2 gap-2 mb-2.5">
              <button
                onClick={() => {
                  setSelectedPoolGameId(games[0]?.id || 'game-aviator');
                  setIsAllocateModalOpen(true);
                }}
                className="py-2.5 rounded-xl font-bold text-xs bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Coins className="w-3.5 h-3.5 text-zinc-950" />
                <span>Transfer to Game Pool</span>
              </button>
              <button
                onClick={() =>
                  setExpandedSection(expandedSection === 'transfer' ? null : 'transfer')
                }
                className="py-2.5 rounded-xl font-bold text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5 text-amber-400" />
                <span>Direct Transfer</span>
              </button>
            </div>
          ) : isPlayer && onOpenWithdrawal ? (
            <div className="grid grid-cols-2 gap-2 mb-2.5">
              <button
                onClick={() => setIsRequestModalOpen(true)}
                className="py-2.5 rounded-xl font-bold text-xs bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Coins className="w-3.5 h-3.5" />
                <span>Deposit</span>
              </button>
              <button
                onClick={onOpenWithdrawal}
                className="py-2.5 rounded-xl font-bold text-xs bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-200 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <ArrowUpFromLine className="w-3.5 h-3.5 text-rose-300" />
                <span>Withdrawals</span>
              </button>
            </div>
          ) : (
            <button
              onClick={() => setIsRequestModalOpen(true)}
              className="w-full py-2.5 rounded-xl font-bold text-xs bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-sm transition active:scale-[0.98] mb-2.5 flex items-center justify-center gap-1.5"
            >
              <Coins className="w-3.5 h-3.5" />
              <span>Request Additional Chips</span>
            </button>
          )}

          {/* Player Token Requests & Screenshot Verification Section (Staff Roles) */}
          {hasStaffRole && (
            <div className="mb-2.5 bg-zinc-900/90 border border-amber-500/30 rounded-xl p-2.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-bold text-amber-300 uppercase flex items-center gap-1 font-serif">
                  <Clock className="w-3 h-3 text-amber-400" />
                  <span>Player Token Requests ({requests.length})</span>
                </span>
                <button onClick={() => setTransactionHistoryType('deposit')} className="text-[9px] font-bold text-amber-300 underline">Full history</button>
              </div>

              {requests.length === 0 ? (
                <div className="text-center py-3 text-[11px] text-zinc-500">
                  No token requests submitted yet
                </div>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                  {requests.slice(0, 10).map((req) => (
                    <div
                      key={req.id}
                      className="p-2.5 rounded-xl bg-zinc-950/80 border border-zinc-800 text-xs flex items-center justify-between gap-2"
                    >
                      {/* Left: Requester Info, Chips & Note */}
                      <div className="truncate flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-zinc-200 truncate">{req.requesterUsername}</span>
                          <span
                            className={`text-[8px] font-bold px-1.5 py-0.2 rounded uppercase ${
                              req.status === TokenRequestStatus.PENDING
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                : req.status === TokenRequestStatus.APPROVED
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            }`}
                          >
                            {req.status}
                          </span>
                        </div>
                        <div className="text-xs text-amber-300 font-mono font-bold mt-0.5">
                          ₹{parseInt(req.amount).toLocaleString()} chips
                        </div>
                        {req.note && (
                          <div className="text-[9px] text-zinc-400 truncate font-mono mt-0.5">
                            UTR: {req.note}
                          </div>
                        )}
                      </div>

                      {/* Right: Screenshot preview & action buttons */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {req.proofScreenshot ? (
                          <button
                            type="button"
                            onClick={() => setSelectedProofRequest(req)}
                            className="p-1 px-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-bold flex items-center gap-1 transition active:scale-95 shadow-sm"
                            title="View Player Payment Screenshot"
                          >
                            <Camera className="w-3.5 h-3.5 text-amber-400" />
                            <span>Screenshot</span>
                          </button>
                        ) : (
                          <span className="text-[9px] text-zinc-600 font-mono px-1">No Screenshot</span>
                        )}

                        {req.status === TokenRequestStatus.PENDING && (
                          <>
                            <button
                              onClick={() => handleApproveRequest(req.id)}
                              className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 transition active:scale-90"
                              title="Approve & Credit"
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleRejectRequest(req.id)}
                              className="p-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition active:scale-90"
                              title="Reject"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Player Withdrawal Requests Section (Admin approves -> Tokens settle to Super Admin wallet) */}
          {hasStaffRole && (
            <div className="mb-2.5 bg-zinc-900/90 border border-rose-500/30 rounded-xl p-2.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-bold text-rose-300 uppercase flex items-center gap-1 font-serif">
                  <ArrowUpFromLine className="w-3 h-3 text-rose-400" />
                  <span>Player Withdrawals ({withdrawalRequests.length})</span>
                </span>
                <button onClick={() => setTransactionHistoryType('withdrawal')} className="text-[9px] font-bold text-rose-300 underline">Full history</button>
              </div>

              {withdrawalRequests.length === 0 ? (
                <div className="text-center py-3 text-[11px] text-zinc-500">
                  No withdrawal requests submitted yet
                </div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
                  {withdrawalRequests.slice(0, 15).map((wd) => {
                    const canDecide =
                      wd.status === WithdrawalRequestStatus.PENDING &&
                      (isOwner || (isAdmin && wd.approverId === user?.id));
                    return (
                      <div
                        key={wd.id}
                        className="p-2.5 rounded-xl bg-zinc-950/80 border border-zinc-800 text-xs flex items-center justify-between gap-2"
                      >
                        <div className="truncate flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-zinc-200 truncate">{wd.requesterUsername}</span>
                            <span
                              className={`text-[8px] font-bold px-1.5 py-0.2 rounded uppercase ${
                                wd.status === WithdrawalRequestStatus.PENDING
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                  : wd.status === WithdrawalRequestStatus.APPROVED
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                  : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                              }`}
                            >
                              {wd.status}
                            </span>
                          </div>
                          <div className="text-xs text-amber-300 font-mono font-bold mt-0.5">
                            {parseInt(wd.amount).toLocaleString()} tokens → {wd.superAdminUsername}
                          </div>
                          <div className="text-[9px] text-zinc-400 truncate font-mono mt-0.5">
                            {wd.upiNumber ? `UPI No: ${wd.upiNumber}` : ''}
                            {wd.upiNumber && wd.upiId ? ' · ' : ''}
                            {wd.upiId ? `UPI ID: ${wd.upiId}` : ''}
                            {!wd.upiNumber && !wd.upiId && wd.qrCodeImage ? 'QR Code Attached' : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {wd.qrCodeImage && (
                            <button
                              type="button"
                              onClick={() => setSelectedWithdrawalQr(wd)}
                              className="p-1 px-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[10px] font-bold flex items-center gap-1 transition active:scale-95"
                              title="View Player Payout QR Code"
                            >
                              <QrCode className="w-3.5 h-3.5 text-amber-400" />
                              <span>QR</span>
                            </button>
                          )}

                          {canDecide && (
                            <>
                              <button
                                onClick={() => handleApproveWithdrawal(wd.id)}
                                className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 transition active:scale-90"
                                title={`Approve & Send Tokens to Super Admin (${wd.superAdminUsername})`}
                              >
                                <CheckCircle className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleRejectWithdrawal(wd.id)}
                                className="p-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition active:scale-90"
                                title="Reject & Refund Player"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Direct Transfer Form Drawer */}
          {expandedSection === 'transfer' && (
            <form onSubmit={handleDirectTransfer} className="mb-2.5 p-2.5 rounded-xl bg-zinc-900/90 border border-zinc-800 space-y-2">
              <span className="text-[10px] font-bold text-amber-300 uppercase block">Direct Transfer</span>
              <div>
                <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">Recipient</label>
                <select
                  value={transferTargetId}
                  onChange={(e) => setTransferTargetId(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200"
                >
                  {users
                    .filter((u) =>
                      isOwner
                        ? u.role === UserRole.SUPER_ADMIN
                        : isSuperAdmin
                        ? u.role === UserRole.ADMIN
                        : isAdmin
                        ? u.role === UserRole.PLAYER
                        : false
                    )
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.username} ({u.role})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">Amount</label>
                <input
                  type="number"
                  min="1"
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200 font-mono"
                />
              </div>
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setExpandedSection(null)}
                  className="px-2.5 py-1 text-xs text-zinc-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferLoading}
                  className="px-3 py-1 bg-amber-500 text-zinc-950 font-bold text-xs rounded-lg"
                >
                  {transferLoading ? 'Sending...' : 'Send'}
                </button>
              </div>
            </form>
          )}

          {/* Recent Ledger History */}
          <div className="pt-2 border-t border-zinc-900">
            <div className="flex items-center justify-between text-[10px] font-bold text-zinc-400 mb-1.5">
              <div className="flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-400" />
                <span>Recent Ledger Entries</span>
              </div>
              <span className="text-[9px] text-zinc-500 font-mono">Immutable Log</span>
            </div>

            <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
              {ledgerEntries.length === 0 ? (
                <div className="text-center py-3 text-[10px] text-zinc-500">
                  No transaction history recorded yet
                </div>
              ) : (
                ledgerEntries.slice(0, 5).map((e) => (
                  <div
                    key={e.id}
                    className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-zinc-900/60 border border-zinc-800/80 text-[10px]"
                  >
                    <div className="flex items-center gap-1.5 truncate max-w-[190px]">
                      <span
                        className={`text-[8px] font-mono font-bold px-1 rounded ${
                          e.direction === 'CREDIT'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {e.direction}
                      </span>
                      <span className="text-zinc-300 truncate">{e.description}</span>
                    </div>
                    <span
                      className={`font-mono font-bold shrink-0 ${
                        e.direction === 'CREDIT' ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {e.direction === 'CREDIT' ? '+' : '-'}
                      {parseInt(e.amount).toLocaleString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      )}

      {/* =========================================================================
          ADMIN / SUPER ADMIN MANAGEMENT TAB: PLAYERS LIST (ADMIN) OR CREATED ADMINS (SUPER ADMIN)
          ========================================================================= */}
      {showAdminManagementCard && isAdmin ? (
        <ClientDirectoryPage
          clients={managedAccounts}
          deposits={requests}
          withdrawals={withdrawalRequests}
          onRefresh={handleManualRefresh}
          onBlockPlayer={handlePlayerStatusChange}
        />
      ) : showAdminManagementCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-2.5">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  {isSuperAdmin ? 'Admins List' : 'Players List'}
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">
                  {managedAccounts.length}{' '}
                  {isSuperAdmin
                    ? managedAccounts.length === 1
                      ? 'Admin Created'
                      : 'Admins Created'
                    : managedAccounts.length === 1
                    ? 'Player Registered'
                    : 'Players Registered'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleManualRefresh}
                className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
                title={isSuperAdmin ? 'Refresh admins' : 'Refresh players'}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
              </button>
              <button
                onClick={() => setIsCreateModalOpen(true)}
                className="text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 transition active:scale-95 flex items-center gap-1"
              >
                <UserPlus className="w-3 h-3" />
                <span>{isSuperAdmin ? 'Add Admin' : 'Add Player'}</span>
              </button>
            </div>
          </div>

          {/* Search Managed Accounts */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={playerSearch}
              onChange={(e) => setPlayerSearch(e.target.value)}
              placeholder={
                isSuperAdmin
                  ? 'Search admin username, email, or referral...'
                  : 'Search player username, email, or referral...'
              }
              className="w-full bg-zinc-900/80 border border-zinc-800 focus:border-amber-500/40 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none"
            />
          </div>

          {/* Managed Accounts List */}
          {filteredManagedAccounts.length === 0 ? (
            <div className="text-center py-6 text-xs text-zinc-500 bg-zinc-900/40 rounded-xl border border-zinc-800/60">
              {managedAccounts.length === 0
                ? isSuperAdmin
                  ? 'No admins created under your account yet.'
                  : 'No players registered under your account yet.'
                : isSuperAdmin
                ? 'No admins match your search.'
                : 'No players match your search.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-0.5">
              {filteredManagedAccounts.map((account) => {
                const accountBalance = account.wallet ? parseInt(account.wallet.balance || '0') : 0;
                return (
                  <div
                    key={account.id}
                    className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300 flex items-center justify-center shrink-0">
                          {isSuperAdmin ? (
                            <UserCheck className="w-3.5 h-3.5" />
                          ) : (
                            <UserIcon className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-zinc-100 truncate">
                              {account.username}
                            </span>
                            <span className="text-[8px] font-bold px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400 border border-zinc-700 uppercase">
                              {account.role}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 text-[10px] text-zinc-400 truncate">
                            <Mail className="w-2.5 h-2.5 text-zinc-500 shrink-0" />
                            <span className="truncate">{account.email}</span>
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[9px] text-zinc-500 uppercase font-semibold">Balance</div>
                        <div className="text-xs font-mono font-black text-amber-300">
                          {accountBalance.toLocaleString()} tokens
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1.5 border-t border-zinc-800/70 text-[10px] text-zinc-400">
                      <span>
                        Joined:{' '}
                        <strong className="text-zinc-300 font-mono">
                          {new Date(account.createdAt).toLocaleDateString()}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2">
                        {account.referralCode && (
                          <span className="font-mono text-zinc-400">
                            Ref: <strong className="text-zinc-200">{account.referralCode}</strong>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setTransferTargetId(account.id);
                            setExpandedSection(
                              expandedSection === 'transfer' && transferTargetId === account.id
                                ? null
                                : 'transfer'
                            );
                          }}
                          className="px-2 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold text-[10px] flex items-center gap-1 transition"
                        >
                          <Send className="w-2.5 h-2.5" />
                          <span>Send Chips</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick Direct Transfer Drawer for selected Account */}
          {expandedSection === 'transfer' && (
            <form onSubmit={handleDirectTransfer} className="p-2.5 rounded-xl bg-zinc-900/90 border border-amber-500/30 space-y-2">
              <span className="text-[10px] font-bold text-amber-300 uppercase block">
                {isSuperAdmin ? 'Send Chips to Admin' : 'Send Chips to Player'}
              </span>
              <div>
                <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">
                  {isSuperAdmin ? 'Admin' : 'Player'}
                </label>
                <select
                  value={transferTargetId}
                  onChange={(e) => setTransferTargetId(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200"
                >
                  {managedAccounts.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.username} ({parseInt(u.wallet?.balance || '0').toLocaleString()} tokens)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">Amount</label>
                <input
                  type="number"
                  min="1"
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200 font-mono"
                />
              </div>
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setExpandedSection(null)}
                  className="px-2.5 py-1 text-xs text-zinc-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferLoading || managedAccounts.length === 0}
                  className="px-3 py-1 bg-amber-500 text-zinc-950 font-bold text-xs rounded-lg"
                >
                  {transferLoading ? 'Sending...' : 'Send'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* =========================================================================
          ADMIN / SUPER ADMIN PROFILE VIEW (Opened from Header top-right Profile button)
          ========================================================================= */}
      {showAdminProfileCard && (
        <div className="space-y-3">
          <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-2.5">
            <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                  <UserIcon className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                    {isSuperAdmin ? 'Super Admin Profile' : 'Admin Profile'}
                  </h2>
                  <span className="text-[9px] text-zinc-500 font-medium">Account, Wallet & Settings</span>
                </div>
              </div>
              <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 uppercase">
                {user?.role}
              </span>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
                <span className="text-zinc-400 text-[11px]">Username:</span>
                <span className="font-bold text-zinc-100">{user?.username}</span>
              </div>
              {user?.email && (
                <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
                  <span className="text-zinc-400 text-[11px]">Email:</span>
                  <span className="font-mono text-[11px] text-zinc-200">{user.email}</span>
                </div>
              )}
              <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
                <span className="text-zinc-400 text-[11px]">Available Chips:</span>
                <span className="font-mono font-black text-amber-300">
                  {wallet ? parseInt(wallet.balance).toLocaleString() : '0'} tokens
                </span>
              </div>
            </div>

            <button
              onClick={() => setIsRequestModalOpen(true)}
              className="w-full py-2 rounded-xl font-bold text-xs bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
            >
              <Coins className="w-3.5 h-3.5" />
              <span>Request Additional Chips</span>
            </button>

            <div className="bg-gradient-to-r from-amber-950/30 to-zinc-900 p-2.5 rounded-xl border border-amber-500/20">
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1 text-[11px] text-amber-300 font-bold">
                  <Share2 className="w-3.5 h-3.5" />
                  <span>My Referral Code</span>
                </div>
                <span className="text-[9px] text-zinc-500">Account Registration</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 bg-zinc-950 border border-amber-500/40 rounded-lg px-2.5 py-1 text-center font-mono font-black text-amber-300 text-xs tracking-wider">
                  {user?.referralCode || 'BIGDADDY777'}
                </div>
                <button
                  onClick={handleCopyReferral}
                  className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition flex items-center gap-1 shrink-0"
                >
                  {copiedReferral ? <Check className="w-3 h-3 text-emerald-950" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedReferral ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <button
              onClick={logout}
              className="w-full py-2 rounded-xl text-xs font-semibold text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </section>
 
        </div>
      )}

      {/* =========================================================================
          OWNER MANAGEMENT TAB: 3-LEVEL HIERARCHY (SUPER ADMINS -> ADMINS -> PLAYERS)
          ========================================================================= */}
      {showOwnerGamesManagementCard && (
        <div className="space-y-3">
          <section className="rounded-2xl border border-amber-500/30 bg-zinc-950 p-3.5 shadow-xl">
            <h2 className="text-sm font-black text-amber-200">Games Management</h2>
            <p className="mt-1 text-[10px] text-zinc-500">Create and manage separate Cricket and Football Admin logins.</p>
          </section>
          <CricketAdminManagement />
          <FootballAdminManagement />
        </div>
      )}
      {showOwnerManagementCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-2.5">
          {/* Header */}
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2 min-w-0">
              {(selectedSuperAdmin || selectedAdmin) && (
                <button
                  type="button"
                  onClick={() => {
                    setPlayerSearch('');
                    if (selectedAdmin) {
                      setSelectedAdminId(null);
                    } else {
                      setSelectedSuperAdminId(null);
                    }
                  }}
                  className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-amber-300 hover:bg-zinc-800 transition shrink-0"
                  title="Go back"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
              )}
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm shrink-0">
                {selectedAdmin ? (
                  <UserIcon className="w-4 h-4" />
                ) : selectedSuperAdmin ? (
                  <UserCheck className="w-4 h-4" />
                ) : (
                  <Shield className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none truncate">
                  {selectedAdmin
                    ? `${selectedAdmin.username} · Players`
                    : selectedSuperAdmin
                    ? `${selectedSuperAdmin.username} · Admins`
                    : 'Total Super Admins'}
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium block truncate">
                  {selectedAdmin
                    ? `${ownerPlayersUnderSelectedAdmin.length} ${
                        ownerPlayersUnderSelectedAdmin.length === 1 ? 'Player' : 'Players'
                      }`
                    : selectedSuperAdmin
                    ? `${ownerAdminsUnderSelectedSA.length} ${
                        ownerAdminsUnderSelectedSA.length === 1 ? 'Admin' : 'Admins'
                      }`
                    : `${ownerSuperAdmins.length} Super Admins · ${
                        users.filter((u) => u.role === UserRole.ADMIN).length
                      } Admins · ${users.filter((u) => u.role === UserRole.PLAYER).length} Players`}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={handleManualRefresh}
                className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
                title="Refresh list"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
              </button>
              {!selectedSuperAdmin && !selectedAdmin && (
                <button
                  onClick={() => setIsCreateModalOpen(true)}
                  className="text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 transition active:scale-95 flex items-center gap-1"
                >
                  <UserPlus className="w-3 h-3" />
                  <span>Add Super Admin</span>
                </button>
              )}
            </div>
          </div>

          {/* Breadcrumb Trail */}
          {(selectedSuperAdmin || selectedAdmin) && (
            <div className="flex flex-wrap items-center gap-1 text-[10px] bg-zinc-900/70 border border-zinc-800 rounded-xl px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedSuperAdminId(null);
                  setSelectedAdminId(null);
                  setPlayerSearch('');
                }}
                className="text-amber-300 font-semibold hover:underline"
              >
                Super Admins
              </button>
              {selectedSuperAdmin && (
                <>
                  <ChevronRight className="w-3 h-3 text-zinc-500" />
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAdminId(null);
                      setPlayerSearch('');
                    }}
                    className={
                      selectedAdmin
                        ? 'text-amber-300 font-semibold hover:underline'
                        : 'text-zinc-200 font-bold'
                    }
                  >
                    {selectedSuperAdmin.username}
                  </button>
                </>
              )}
              {selectedAdmin && (
                <>
                  <ChevronRight className="w-3 h-3 text-zinc-500" />
                  <span className="text-zinc-200 font-bold">{selectedAdmin.username}</span>
                </>
              )}
            </div>
          )}

          {/* Search Current Level */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={playerSearch}
              onChange={(e) => setPlayerSearch(e.target.value)}
              placeholder={
                selectedAdmin
                  ? 'Search players under this admin...'
                  : selectedSuperAdmin
                  ? 'Search admins under this super admin...'
                  : 'Search super admin username or email...'
              }
              className="w-full bg-zinc-900/80 border border-zinc-800 focus:border-amber-500/40 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none"
            />
          </div>

          {/* Current Level List */}
          {filteredOwnerActiveList.length === 0 ? (
            <div className="text-center py-6 text-xs text-zinc-500 bg-zinc-900/40 rounded-xl border border-zinc-800/60">
              {selectedAdmin
                ? 'No players found under this admin.'
                : selectedSuperAdmin
                ? 'No admins found under this super admin.'
                : 'No super admins found.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[62vh] overflow-y-auto pr-0.5">
              {filteredOwnerActiveList.map((account) => {
                const accountBalance = account.wallet ? parseInt(account.wallet.balance || '0') : 0;
                const isSuperAdminItem = account.role === UserRole.SUPER_ADMIN;
                const isAdminItem = account.role === UserRole.ADMIN;
                const isClickable = isSuperAdminItem || isAdminItem;

                const subAdmins = isSuperAdminItem
                  ? users.filter((u) => u.role === UserRole.ADMIN && u.parentId === account.id)
                  : [];
                const subAdminIds = new Set(subAdmins.map((a) => a.id));
                const subPlayersCount = isSuperAdminItem
                  ? users.filter((u) => u.role === UserRole.PLAYER && u.parentId && subAdminIds.has(u.parentId)).length
                  : isAdminItem
                  ? users.filter((u) => u.role === UserRole.PLAYER && u.parentId === account.id).length
                  : 0;

                return (
                  <div
                    key={account.id}
                    onClick={() => {
                      if (isSuperAdminItem) {
                        setSelectedSuperAdminId(account.id);
                        setSelectedAdminId(null);
                        setPlayerSearch('');
                      } else if (isAdminItem) {
                        setSelectedAdminId(account.id);
                        setPlayerSearch('');
                      }
                    }}
                    className={`p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800 space-y-1.5 ${
                      isClickable
                        ? 'cursor-pointer hover:border-amber-500/40 active:scale-[0.99] transition'
                        : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                            isSuperAdminItem
                              ? 'bg-purple-500/15 border-purple-500/30 text-purple-300'
                              : isAdminItem
                              ? 'bg-blue-500/15 border-blue-500/30 text-blue-300'
                              : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          }`}
                        >
                          {isSuperAdminItem ? (
                            <Shield className="w-3.5 h-3.5" />
                          ) : isAdminItem ? (
                            <UserCheck className="w-3.5 h-3.5" />
                          ) : (
                            <UserIcon className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-zinc-100 truncate">
                              {account.username}
                            </span>
                            <span className="text-[8px] font-bold px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400 border border-zinc-700 uppercase">
                              {account.role}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 text-[10px] text-zinc-400 truncate">
                            <Mail className="w-2.5 h-2.5 text-zinc-500 shrink-0" />
                            <span className="truncate">{account.email}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <div className="text-[9px] text-zinc-500 uppercase font-semibold">Balance</div>
                          <div className="text-xs font-mono font-black text-amber-300">
                            {accountBalance.toLocaleString()} tokens
                          </div>
                        </div>
                        {isClickable && <ChevronRight className="w-4 h-4 text-zinc-500" />}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1.5 border-t border-zinc-800/70 text-[10px] text-zinc-400">
                      <span>
                        Joined:{' '}
                        <strong className="text-zinc-300 font-mono">
                          {new Date(account.createdAt).toLocaleDateString()}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2">
                        {isSuperAdminItem && (
                          <span className="font-mono text-purple-300 font-semibold">
                            {subAdmins.length} Admins · {subPlayersCount} Players
                          </span>
                        )}
                        {isAdminItem && (
                          <span className="font-mono text-blue-300 font-semibold">
                            {subPlayersCount} {subPlayersCount === 1 ? 'Player' : 'Players'}
                          </span>
                        )}
                        {!isClickable && account.referralCode && (
                          <span className="font-mono text-zinc-400">
                            Ref: <strong className="text-zinc-200">{account.referralCode}</strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* =========================================================================
          OWNER PROFILE VIEW (Opened from Header top-right Profile button)
          ========================================================================= */}
      {showOwnerProfileCard && (
        <div className="space-y-3">
          <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-2.5">
            <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                  <Crown className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                    Owner Profile
                  </h2>
                  <span className="text-[9px] text-zinc-500 font-medium">Treasury, Pools & Account</span>
                </div>
              </div>
              <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 uppercase">
                {user?.role}
              </span>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
                <span className="text-zinc-400 text-[11px]">Username:</span>
                <span className="font-bold text-zinc-100">{user?.username}</span>
              </div>
              <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
                <span className="text-zinc-400 text-[11px]">Treasury Reserve:</span>
                <span className="font-mono font-black text-amber-300">
                  {wallet ? parseInt(wallet.balance).toLocaleString() : '0'} tokens
                </span>
              </div>
            </div>

            {supply && (
              <div className="bg-gradient-to-r from-amber-950/30 via-zinc-900/90 to-zinc-950 border border-amber-500/30 rounded-xl p-2.5">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[10px] font-bold text-amber-300 uppercase flex items-center gap-1">
                    <Activity className="w-3 h-3" />
                    <span>Total Token Supply</span>
                  </span>
                  <span className="text-[9px] font-mono font-bold text-emerald-400">
                    {parseInt(supply.maxSupply || '10000000000').toLocaleString()} max
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
                  <div className="bg-zinc-950/60 p-1.5 rounded border border-zinc-800">
                    <span className="text-zinc-500 text-[8px] uppercase block">Circulating</span>
                    <span className="text-zinc-200 font-bold">
                      {parseInt(supply.circulating || '0').toLocaleString()}
                    </span>
                  </div>
                  <div className="bg-zinc-950/60 p-1.5 rounded border border-zinc-800">
                    <span className="text-zinc-500 text-[8px] uppercase block">In Treasury</span>
                    <span className="text-amber-400 font-bold">
                      {parseInt(supply.treasuryBalance || '0').toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => {
                  setSelectedPoolGameId(games[0]?.id || 'game-aviator');
                  setIsAllocateModalOpen(true);
                }}
                className="py-2 rounded-xl font-bold text-xs bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Coins className="w-3.5 h-3.5" />
                <span>Allocate Pool</span>
              </button>
              <button
                onClick={() =>
                  setExpandedSection(expandedSection === 'transfer' ? null : 'transfer')
                }
                className="py-2 rounded-xl font-bold text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 shadow-sm transition active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5 text-amber-400" />
                <span>Direct Transfer</span>
              </button>
            </div>

            {expandedSection === 'transfer' && (
              <form onSubmit={handleDirectTransfer} className="p-2.5 rounded-xl bg-zinc-900/90 border border-amber-500/30 space-y-2">
                <span className="text-[10px] font-bold text-amber-300 uppercase block">Transfer to Super Admin</span>
                <div>
                  <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">Super Admin</label>
                  <select
                    value={transferTargetId}
                    onChange={(e) => setTransferTargetId(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200"
                  >
                    {ownerSuperAdmins.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.username} ({parseInt(u.wallet?.balance || '0').toLocaleString()} tokens)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[9px] text-zinc-400 uppercase block mb-0.5">Amount</label>
                  <input
                    type="number"
                    min="1"
                    value={transferAmount}
                    onChange={(e) => setTransferAmount(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200 font-mono"
                  />
                </div>
                <div className="flex justify-end gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setExpandedSection(null)}
                    className="px-2.5 py-1 text-xs text-zinc-400"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={transferLoading || ownerSuperAdmins.length === 0}
                    className="px-3 py-1 bg-amber-500 text-zinc-950 font-bold text-xs rounded-lg"
                  >
                    {transferLoading ? 'Sending...' : 'Send'}
                  </button>
                </div>
              </form>
            )}

            <button
              onClick={logout}
              className="w-full py-2 rounded-xl text-xs font-semibold text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </section>
        </div>
      )}

      {/* =========================================================================
          OWNER GAME POOLS TAB: LIQUIDITY RESERVES & ALLOCATION
          ========================================================================= */}
      {showOwnerGamePoolsCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <Coins className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  Game Pools
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">
                  Liquidity Reserves & Allocation
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleManualRefresh}
                className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-amber-400 transition"
                title="Refresh game pools"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
              </button>
              <button
                onClick={() => {
                  setSelectedPoolGameId(games[0]?.id || 'game-aviator');
                  setIsAllocateModalOpen(true);
                }}
                className="text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 transition active:scale-95 flex items-center gap-1 shadow-sm"
              >
                <span>+ Transfer to Pool</span>
              </button>
            </div>
          </div>

          {/* Treasury Reserve Summary */}
          <div className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-2.5 flex items-center justify-between">
            <div>
              <span className="text-[9px] text-zinc-500 uppercase font-bold block">
                Treasury Available
              </span>
              <span className="text-sm font-black font-mono text-amber-300">
                {wallet ? parseInt(wallet.balance).toLocaleString() : '0'} tokens
              </span>
            </div>
            {supply && (
              <div className="text-right">
                <span className="text-[9px] text-zinc-500 uppercase font-bold block">
                  Total in Game Pools
                </span>
                <span className="text-sm font-black font-mono text-emerald-400">
                  {parseInt(supply.gamePoolsBalance || '0').toLocaleString()} tokens
                </span>
              </div>
            )}
          </div>

          {/* Game Pools Cards Grid */}
          {games.length === 0 ? (
            <div className="text-center py-6 text-xs text-zinc-500 bg-zinc-900/40 rounded-xl border border-zinc-800/60">
              No game pools available yet.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {games.map((g) => (
                <div
                  key={g.id}
                  className="bg-zinc-900/90 border border-zinc-800 rounded-xl p-2.5 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="w-6 h-6 rounded-lg bg-zinc-800 flex items-center justify-center border border-zinc-700/50">
                      {getGameIcon(g.iconName)}
                    </div>
                    <span className="text-[8px] uppercase font-mono font-bold px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                      ● Solvency OK
                    </span>
                  </div>

                  <div>
                    <span className="text-xs font-bold text-zinc-200 block truncate">
                      {g.name}
                    </span>
                    <span className="text-[11px] font-mono font-black text-amber-300 block mt-0.5">
                      ₹{parseInt(g.poolBalance || '0').toLocaleString()}
                    </span>
                    <span className="text-[9px] text-zinc-500 font-mono block mt-0.5">
                      Min: ₹{parseInt(g.minBet || '10').toLocaleString()}
                    </span>
                  </div>

                  <button
                    onClick={() => {
                      setSelectedPoolGameId(g.id);
                      setIsAllocateModalOpen(true);
                    }}
                    className="mt-2 w-full py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[9px] font-bold transition flex items-center justify-center gap-1 active:scale-95"
                  >
                    <Coins className="w-2.5 h-2.5" />
                    <span>Transfer Chips</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showProfileCard && (
        <section className="bg-zinc-950 rounded-2xl border border-amber-500/30 p-3 shadow-xl relative overflow-hidden transition-all">
          {/* Card Header */}
          <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30 shadow-sm">
                <UserIcon className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-black text-amber-200 font-serif uppercase tracking-wider leading-none">
                  Profile
                </h2>
                <span className="text-[9px] text-zinc-500 font-medium">Identity & Permissions</span>
              </div>
            </div>
            <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 uppercase">
              {user?.role}
            </span>
          </div>

          {/* Account Details */}
          <div className="space-y-1.5 mb-2.5 text-xs">
            <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
              <span className="text-zinc-400 text-[11px]">Username:</span>
              <span className="font-bold text-zinc-100">{user?.username}</span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
              <span className="text-zinc-400 text-[11px]">Role Authority:</span>
              <span className="font-mono font-bold text-amber-400">{user?.role}</span>
            </div>
          </div>

          {/* Referral Code Share Widget */}
          <div className="bg-gradient-to-r from-amber-950/30 to-zinc-900 p-2.5 rounded-xl border border-amber-500/20 mb-2.5">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1 text-[11px] text-amber-300 font-bold">
                <Share2 className="w-3.5 h-3.5" />
                <span>My Referral Code</span>
              </div>
              <span className="text-[9px] text-zinc-500">Player Registration</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex-1 bg-zinc-950 border border-amber-500/40 rounded-lg px-2.5 py-1 text-center font-mono font-black text-amber-300 text-xs tracking-wider">
                {user?.referralCode || 'BIGDADDY777'}
              </div>
              <button
                onClick={handleCopyReferral}
                className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition flex items-center gap-1 shrink-0"
              >
                {copiedReferral ? <Check className="w-3 h-3 text-emerald-950" /> : <Copy className="w-3 h-3" />}
                <span>{copiedReferral ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {/* Staff Sub-Accounts / Team Management Drawer */}
          {hasStaffRole && (
            <div className="mb-2.5 p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-bold text-zinc-300 uppercase flex items-center gap-1">
                  <UserPlus className="w-3 h-3 text-amber-400" />
                  <span>Sub-Account Hierarchy</span>
                </span>
                <button
                  onClick={() => setIsCreateModalOpen(true)}
                  className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-zinc-950 transition hover:bg-amber-400"
                >
                  + Add User
                </button>
              </div>

              <div className="space-y-1 max-h-28 overflow-y-auto pr-0.5">
                {users.length === 0 ? (
                  <div className="text-[10px] text-zinc-500 text-center py-1">No subordinate accounts</div>
                ) : (
                  users.slice(0, 4).map((u) => (
                    <div
                      key={u.id}
                      className="flex items-center justify-between p-1.5 rounded-md bg-zinc-950/60 border border-zinc-800/80 text-[10px]"
                    >
                      <span className="font-semibold text-zinc-300 truncate">{u.username}</span>
                      <span className="text-[9px] font-mono text-zinc-500 px-1 rounded bg-zinc-900 border border-zinc-800">
                        {u.role}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Sign Out Button */}
          <button
            onClick={logout}
            className="w-full py-2 rounded-xl text-xs font-semibold text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </section>
      )}

      {/* =========================================================================
          GLOBAL MODALS (Mobile Constrained)
          ========================================================================= */}
      <TokenRequestModal
        isOpen={isRequestModalOpen}
        onClose={() => setIsRequestModalOpen(false)}
        onRequestSubmitted={handleManualRefresh}
      />

      <CreateUserModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onUserCreated={loadData}
      />

      {/* Owner Game Pool Liquidity Allocation Modal */}
      <AllocatePoolModal
        isOpen={isAllocateModalOpen}
        games={games}
        initialGameId={selectedPoolGameId}
        onClose={() => setIsAllocateModalOpen(false)}
        onAllocated={handleManualRefresh}
      />

      {/* Admin Payment Proof Screenshot Verification Modal */}
      <ProofScreenshotModal
        request={selectedProofRequest}
        isOpen={!!selectedProofRequest}
        onClose={() => setSelectedProofRequest(null)}
        onApprove={(id) => {
          handleApproveRequest(id);
          setSelectedProofRequest(null);
        }}
        onReject={(id) => {
          handleRejectRequest(id);
          setSelectedProofRequest(null);
        }}
      />

      {selectedWithdrawalQr && (
        <div
          onClick={() => setSelectedWithdrawalQr(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-3"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-zinc-950 border border-amber-500/40 rounded-2xl w-full max-w-[360px] p-4 shadow-2xl relative text-zinc-100 space-y-3"
          >
            <button
              type="button"
              onClick={() => setSelectedWithdrawalQr(null)}
              className="absolute top-3 right-3 p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800"
            >
              <X className="w-4 h-4" />
            </button>
            <div>
              <h3 className="text-xs font-black text-amber-300 uppercase font-serif">
                Player Withdrawal Payout QR
              </h3>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                {selectedWithdrawalQr.requesterUsername} ·{' '}
                <strong className="text-amber-300 font-mono">
                  {parseInt(selectedWithdrawalQr.amount).toLocaleString()} tokens
                </strong>
              </p>
            </div>
            {selectedWithdrawalQr.qrCodeImage && (
              <div className="mx-auto w-56 h-56 rounded-xl bg-white p-2">
                <img
                  src={selectedWithdrawalQr.qrCodeImage}
                  alt={`QR for ${selectedWithdrawalQr.requesterUsername}`}
                  className="w-full h-full object-contain"
                />
              </div>
            )}
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5 text-[11px] font-mono space-y-1">
              {selectedWithdrawalQr.upiNumber && <div>UPI No: {selectedWithdrawalQr.upiNumber}</div>}
              {selectedWithdrawalQr.upiId && <div>UPI ID: {selectedWithdrawalQr.upiId}</div>}
              {selectedWithdrawalQr.note && <div className="font-sans text-zinc-300">Note: {selectedWithdrawalQr.note}</div>}
              <div className="text-emerald-300">
                On Approval → {selectedWithdrawalQr.superAdminUsername} wallet
              </div>
            </div>
            {selectedWithdrawalQr.status === WithdrawalRequestStatus.PENDING &&
              (isOwner || (isAdmin && selectedWithdrawalQr.approverId === user?.id)) && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const id = selectedWithdrawalQr.id;
                      setSelectedWithdrawalQr(null);
                      void handleRejectWithdrawal(id);
                    }}
                    className="flex-1 py-2 rounded-xl bg-rose-500/20 text-rose-300 border border-rose-500/40 text-xs font-bold"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = selectedWithdrawalQr.id;
                      setSelectedWithdrawalQr(null);
                      void handleApproveWithdrawal(id);
                    }}
                    className="flex-1 py-2 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-black"
                  >
                    Approve → Super Admin
                  </button>
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
};
