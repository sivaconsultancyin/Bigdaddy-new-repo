import React, { Suspense, lazy, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from '../frontend/src/context/AuthContext';
import { GameStateProvider } from '../frontend/src/context/GameStateContext';
import { Header } from '../frontend/src/components/common/Header';
import { TokenRequestModal } from '../frontend/src/components/common/TokenRequestModal';
import { MobileBottomNav, MobileTab } from '../frontend/src/components/common/MobileBottomNav';
import { PlayerSideNav } from '../frontend/src/components/player/PlayerSideNav';
import { AlertTriangle } from 'lucide-react';
import { ApiStatusBanner } from '../frontend/src/components/common/ApiStatusBanner';
import { GameResultPopup } from '../frontend/src/components/common/GameResultPopup';
import { UserRole } from '../shared/src/types';

const MobileDashboard = lazy(() => import('../frontend/src/pages/MobileDashboard').then((module) => ({ default: module.MobileDashboard })));
const CricketLiveScores = lazy(() => import('../frontend/src/components/player/CricketLiveScores').then((module) => ({ default: module.CricketLiveScores })));
const PlayerProfilePage = lazy(() => import('../frontend/src/pages/PlayerProfilePage').then((module) => ({ default: module.PlayerProfilePage })));
const PlayerDepositPage = lazy(() => import('../frontend/src/pages/PlayerDepositPage').then((module) => ({ default: module.PlayerDepositPage })));
const PlayerWithdrawalPage = lazy(() => import('../frontend/src/pages/PlayerWithdrawalPage').then((module) => ({ default: module.PlayerWithdrawalPage })));
const PlayerReferralPage = lazy(() => import('../frontend/src/pages/PlayerReferralPage').then((module) => ({ default: module.PlayerReferralPage })));
const PlayerTierPage = lazy(() => import('../frontend/src/pages/PlayerTierPage').then((module) => ({ default: module.PlayerTierPage })));
const PlayerHistoryPage = lazy(() => import('../frontend/src/pages/PlayerHistoryPage').then((module) => ({ default: module.PlayerHistoryPage })));
const Login = lazy(() => import('../frontend/src/pages/Login').then((module) => ({ default: module.Login })));
const CricketAdminPanel = lazy(() => import('../frontend/src/components/owner/CricketAdminPanel').then((module) => ({ default: module.CricketAdminPanel })));
const FootballAdminPanel = lazy(() => import('../frontend/src/components/owner/FootballAdminPanel').then((module) => ({ default: module.FootballAdminPanel })));
const FootballLiveScores = lazy(() => import('../frontend/src/components/player/FootballLiveScores').then((module) => ({ default: module.FootballLiveScores })));

const PageLoading: React.FC = () => (
  <div className="flex min-h-[45vh] w-full items-center justify-center text-amber-300">
    <div className="flex flex-col items-center gap-3">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500/20 border-t-amber-400" />
      <span className="text-[10px] uppercase tracking-widest">Loading...</span>
    </div>
  </div>
);

const MainLayout: React.FC = () => {
  const { user, loading, refreshWallet, refreshUser, configError, authError, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<MobileTab>('games');
  const [activeGameCode, setActiveGameCode] = useState<string | null>(null);
  const [isCricketProfileOpen, setIsCricketProfileOpen] = useState(false);
  const [isTokenRequestOpen, setIsTokenRequestOpen] = useState(false);
  const [pendingRequestsCount, setPendingRequestsCount] = useState<number>(0);
  const [pendingDepositCount, setPendingDepositCount] = useState<number>(0);
  const [pendingWithdrawalCount, setPendingWithdrawalCount] = useState<number>(0);
  const isPlayer = user?.role === UserRole.PLAYER;
  const isOwner = user?.role === UserRole.OWNER;
  const isCricketAdmin = user?.role === UserRole.CRICKET_ADMIN;
  const isFootballAdmin = user?.role === UserRole.FOOTBALL_ADMIN;
  const isAdmin = user?.role === UserRole.ADMIN;
  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;
  const isStaffDepositPortal = isAdmin || isSuperAdmin;

  if (configError) {
    return (
      <div className="min-h-screen w-full bg-zinc-950 flex justify-center items-center p-3 text-center">
        <div className="w-full max-w-[430px] bg-zinc-950 border border-rose-500/30 rounded-3xl p-6 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto mb-3"><AlertTriangle className="w-7 h-7" /></div>
          <h1 className="text-xl font-bold text-rose-300 font-serif mb-2">Production Configuration Error</h1>
          <p className="text-xs text-zinc-400 leading-relaxed mb-4">The system was booted in Production Mode, but required production credentials are missing. Mock data and simulated settlements are strictly forbidden in Production Mode.</p>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-[11px] font-mono text-zinc-300 text-left mb-4 whitespace-pre-wrap">{configError}</div>
          <div className="text-[11px] text-zinc-500">For development preview, set <code className="text-amber-400 font-mono">APP_MODE=development</code> in <code className="text-zinc-300 font-mono">.env</code>.</div>
        </div>
      </div>
    );
  }

  if (loading) {
    return <div className="min-h-screen w-full bg-zinc-950 flex justify-center items-center p-4"><div className="w-full max-w-[430px] flex flex-col items-center justify-center text-zinc-400"><div className="w-10 h-10 rounded-full border-2 border-amber-500/20 border-t-amber-500 animate-spin mb-3" /><div className="text-[11px] uppercase tracking-widest font-mono text-amber-300">Loading BigDaddy Games...</div></div></div>;
  }

  if (!user) {
    const verificationUnavailable = Boolean(authError?.startsWith('Could not verify your session:'));
    if (verificationUnavailable) {
      return <div className="min-h-screen w-full bg-zinc-950 flex justify-center items-center p-4"><div className="w-full max-w-[430px] bg-zinc-950 border border-amber-500/30 rounded-3xl p-6 text-center shadow-2xl"><div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 flex items-center justify-center mx-auto mb-3"><AlertTriangle className="w-6 h-6" /></div><h1 className="text-lg font-bold text-amber-200 mb-2">Session verification temporarily unavailable</h1><p role="alert" className="text-xs text-zinc-300 leading-relaxed break-words mb-4">The server could not verify your saved session. Your login token has been kept; you do not need to sign in again.</p><button type="button" onClick={() => void refreshUser()} className="w-full rounded-xl bg-amber-400 px-4 py-3 text-sm font-bold text-zinc-950 active:scale-[0.99]">Retry session check</button></div></div>;
    }
    return <div className="min-h-screen w-full bg-zinc-950 flex justify-center items-start"><div className="w-full max-w-[430px] min-h-screen bg-zinc-950 border-x border-zinc-800/60 shadow-[0_0_50px_rgba(0,0,0,0.85)] flex flex-col relative overflow-x-hidden">{authError && <div role="alert" className="mx-4 mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 break-words">{authError}</div>}<Suspense fallback={<PageLoading />}><Login /></Suspense></div></div>;
  }

  if (isFootballAdmin) {
    return (
      <div className="min-h-[100dvh] w-full bg-zinc-950 flex justify-center items-start">
        <div className="w-full max-w-[430px] min-h-[100dvh] border-x border-zinc-800/60 bg-zinc-950 flex flex-col relative overflow-x-clip">
          <Header onOpenProfile={() => setIsCricketProfileOpen((open) => !open)} />
          {isCricketProfileOpen && <div className="absolute right-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-50 w-56 rounded-2xl border border-emerald-500/30 bg-zinc-900 p-3 shadow-2xl"><p className="mb-2 text-xs font-bold text-zinc-100">{user.username}</p><p className="mb-2 text-[10px] text-zinc-400">Football Admin</p><button type="button" onClick={() => { setIsCricketProfileOpen(false); logout(); }} className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-left text-xs font-bold text-rose-300">Logout</button></div>}
          <main className="min-h-0 flex-1 pb-2"><Suspense fallback={<PageLoading />}><FootballAdminPanel /></Suspense></main>
        </div>
      </div>
    );
  }

  if (isCricketAdmin) {
    return (
      <div className="min-h-[100dvh] w-full bg-zinc-950 flex justify-center items-start">
        <div className="w-full max-w-[430px] min-h-[100dvh] border-x border-zinc-800/60 bg-zinc-950 shadow-[0_0_60px_rgba(0,0,0,0.9)] flex flex-col relative overflow-x-clip">
          <Header onOpenProfile={() => setIsCricketProfileOpen((open) => !open)} />
          {isCricketProfileOpen && (
            <div className="absolute right-3 top-[calc(env(safe-area-inset-top)+3.75rem)] z-50 w-56 rounded-2xl border border-amber-500/30 bg-zinc-900 p-3 shadow-2xl">
              <div className="mb-2 border-b border-zinc-800 pb-2">
                <p className="text-xs font-bold text-zinc-100">{user.username}</p>
                <p className="mt-0.5 text-[10px] text-zinc-400">Cricket Admin</p>
              </div>
              <button type="button" onClick={() => { setIsCricketProfileOpen(false); logout(); }} className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-left text-xs font-bold text-rose-300">Logout</button>
            </div>
          )}
          <main className="min-h-0 flex-1 pb-2">
            <Suspense fallback={<PageLoading />}><CricketAdminPanel /></Suspense>
          </main>
        </div>
      </div>
    );
  }

  const playerNavigate = (tab: MobileTab) => {
    setActiveGameCode(null);
    setActiveTab(tab);
  };

  return (
    <div className="min-h-[100dvh] w-full bg-zinc-950 flex justify-center items-start selection:bg-amber-500 selection:text-zinc-950 font-sans overflow-x-clip">
      <div className="w-full max-w-[430px] min-h-[100dvh] bg-zinc-950 border-x border-zinc-800/60 shadow-[0_0_60px_rgba(0,0,0,0.9)] flex flex-col relative overflow-x-clip">
        <Header
          onOpenTokenRequest={() => setIsTokenRequestOpen(true)}
          onGoToLobby={() => playerNavigate(isPlayer ? 'games' : isOwner ? 'management' : isStaffDepositPortal ? 'deposit' : 'dashboard')}
          onOpenProfile={() => playerNavigate('profile')}
          onOpenDeposit={() => playerNavigate('deposit')}
          onOpenWithdrawal={() => playerNavigate('withdrawal')}
        />
        <div className={isPlayer && !activeGameCode ? 'flex flex-1 min-w-0 items-stretch' : 'flex-1 min-w-0 flex flex-col'}>
          {isPlayer && !activeGameCode && activeTab !== 'cricket' && activeTab !== 'football' && (
            <PlayerSideNav activeTab={activeTab} onSelectTab={playerNavigate} />
          )}
          <main className="flex-1 min-w-0">
            <Suspense fallback={<PageLoading />}>
            {isPlayer && activeTab === 'football' ? (
              <div className="w-full min-w-0">
                <button type="button" onClick={() => playerNavigate('games')} className="mx-3 mt-3 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-200">← Back to Games</button>
                <FootballLiveScores />
              </div>
            ) : isPlayer && activeTab === 'cricket' ? (
              <div className="w-full min-w-0 px-3 py-3 pb-6">
                <button
                  type="button"
                  onClick={() => playerNavigate('games')}
                  className="mb-3 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-200 hover:border-amber-500/40 hover:text-amber-300"
                >
                  ← Back to Games
                </button>
                <CricketLiveScores />
              </div>
            ) : isPlayer && activeTab === 'profile' ? (
              <PlayerProfilePage onBack={() => playerNavigate('games')} />
            ) : isPlayer && activeTab === 'history' ? (
              <PlayerHistoryPage onBack={() => playerNavigate('games')} />
            ) : isPlayer && activeTab === 'referral' ? (
              <PlayerReferralPage onBack={() => playerNavigate('games')} />
            ) : isPlayer && activeTab === 'tier' ? (
              <PlayerTierPage onBack={() => playerNavigate('games')} />
            ) : isPlayer && activeTab === 'deposit' ? (
              <PlayerDepositPage onBack={() => playerNavigate('games')} onOpenRequest={() => setIsTokenRequestOpen(true)} />
            ) : isPlayer && activeTab === 'withdrawal' ? (
              <PlayerWithdrawalPage onBack={() => playerNavigate('games')} />
            ) : (
              <MobileDashboard
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                activeGameCode={activeGameCode}
                setActiveGameCode={setActiveGameCode}
                onOpenTokenRequest={() => setIsTokenRequestOpen(true)}
                onOpenWithdrawal={() => playerNavigate('withdrawal')}
                setPendingRequestsCount={setPendingRequestsCount}
                setPendingDepositCount={setPendingDepositCount}
                setPendingWithdrawalCount={setPendingWithdrawalCount}
              />
            )}
            </Suspense>
          </main>
        </div>
        {!isPlayer && !activeGameCode && (
          <MobileBottomNav
            activeTab={activeTab}
            onSelectTab={(tab) => { setActiveTab(tab); setActiveGameCode(null); }}
            pendingRequestsCount={pendingRequestsCount}
            pendingDepositCount={pendingDepositCount}
            pendingWithdrawalCount={pendingWithdrawalCount}
          />
        )}
        <TokenRequestModal isOpen={isTokenRequestOpen} onClose={() => setIsTokenRequestOpen(false)} onRequestSubmitted={refreshWallet} />
      </div>
    </div>
  );
};

const AppShell: React.FC = () => <><ApiStatusBanner /><MainLayout /><GameResultPopup /></>;

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full bg-zinc-950 flex items-center justify-center p-4 text-center">
          <div className="w-full max-w-[400px] bg-zinc-900 border border-rose-500/30 rounded-2xl p-6 shadow-2xl space-y-3">
            <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
            <h1 className="text-base font-bold text-zinc-100">Something went wrong</h1>
            <p className="text-xs text-zinc-400">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <AppErrorBoundary>
      <AuthProvider>
        <GameStateProvider>
          <AppShell />
        </GameStateProvider>
      </AuthProvider>
    </AppErrorBoundary>
  );
}

export default App;
