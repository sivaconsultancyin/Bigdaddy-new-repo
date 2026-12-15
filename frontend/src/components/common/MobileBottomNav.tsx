import React from 'react';
import { Home, Coins, Users, Activity, Settings2, Gamepad2, ArrowDownToLine, Gift, CreditCard, History } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { UserRole } from '../../../../shared/src/types';

export type MobileTab = 'dashboard' | 'games' | 'cricket' | 'football' | 'leaderboard' | 'wallet' | 'profile' | 'management' | 'games-management' | 'game-pools' | 'api-health' | 'engine' | 'deposit' | 'withdrawal' | 'payments' | 'referral' | 'history' | 'referral-pool' | 'tier-bonus-pool' | 'tier' | 'clients' | 'profit-loss' | 'payment-settings' | 'home';

interface MobileBottomNavProps {
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
  pendingRequestsCount?: number;
  pendingDepositCount?: number;
  pendingWithdrawalCount?: number;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  onSelectTab,
  pendingRequestsCount = 0,
  pendingDepositCount = 0,
  pendingWithdrawalCount = 0,
}) => {
  const { user } = useAuth();
  const isPlayer = user?.role === UserRole.PLAYER;
  const isOwner = user?.role === UserRole.OWNER;
  const isAdmin = user?.role === UserRole.ADMIN;
  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;
  if (isPlayer) return null;

  const tabs = isAdmin
    ? [
        { id: 'home' as MobileTab, label: 'Home', icon: Home },
        { id: 'payments' as MobileTab, label: 'Payments', icon: Coins, badge: pendingDepositCount + pendingWithdrawalCount > 0 ? pendingDepositCount + pendingWithdrawalCount : undefined },
        { id: 'history' as MobileTab, label: 'Transaction History', icon: History },
        { id: 'management' as MobileTab, label: 'Management', icon: Users },
        { id: 'profit-loss' as MobileTab, label: 'P/L', icon: Activity },
        { id: 'payment-settings' as MobileTab, label: 'Payment Settings', icon: CreditCard },
      ]
    : isSuperAdmin
    ? [
        { id: 'deposit' as MobileTab, label: 'Deposit', icon: ArrowDownToLine, badge: pendingDepositCount > 0 ? pendingDepositCount : undefined },
        { id: 'management' as MobileTab, label: 'Management', icon: Users },
      ]
    : isOwner
    ? [
        { id: 'management' as MobileTab, label: 'Management', icon: Users },
        { id: 'games-management' as MobileTab, label: 'Games Management', icon: Gamepad2 },
        { id: 'game-pools' as MobileTab, label: 'Game Pools', icon: Coins },
        { id: 'referral-pool' as MobileTab, label: 'Referral Pool', icon: Coins },
        { id: 'tier-bonus-pool' as MobileTab, label: 'Bonus', icon: Gift },
        { id: 'api-health' as MobileTab, label: 'API Health', icon: Activity },
        { id: 'engine' as MobileTab, label: 'Engine', icon: Settings2 },
      ]
    : [
        { id: 'dashboard' as MobileTab, label: 'Overview', icon: Home },
        { id: 'wallet' as MobileTab, label: 'Requests', icon: Coins, badge: pendingRequestsCount > 0 ? pendingRequestsCount : undefined },
        { id: 'profile' as MobileTab, label: 'Management', icon: Users },
      ];

  return (
    <nav className="fixed bottom-0 left-1/2 z-40 w-full max-w-[430px] -translate-x-1/2 border-t border-amber-500/20 bg-zinc-950/95 px-2 pb-[env(safe-area-inset-bottom)] pt-1 shadow-[0_-8px_20px_rgba(0,0,0,0.6)] backdrop-blur-xl">
      <div className="flex h-13 items-center justify-around">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return <button key={tab.id} onClick={() => onSelectTab(tab.id)} className={`relative flex flex-1 flex-col items-center justify-center py-1 transition active:scale-90 ${active ? 'font-bold text-amber-400' : 'font-medium text-zinc-500'}`}>
            {active && <span className="absolute -top-1 h-1 w-8 rounded-full bg-gradient-to-r from-amber-400 to-yellow-500" />}
            <span className="relative"><Icon className={`h-5 w-5 ${active ? 'text-amber-400' : 'text-zinc-400'}`} />{tab.badge !== undefined && <span className="absolute -right-2 -top-1 rounded-full border border-zinc-950 bg-rose-500 px-1 font-mono text-[9px] font-bold text-white">{tab.badge}</span>}</span>
            <span className="mt-0.5 text-[10px] leading-none tracking-tight">{tab.label}</span>
          </button>;
        })}
      </div>
    </nav>
  );
};
