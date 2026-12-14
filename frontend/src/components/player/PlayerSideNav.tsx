import React from 'react';
import { Gamepad2, Trophy, Gift, History, Crown, Radio, Goal } from 'lucide-react';
import { MobileTab } from '../common/MobileBottomNav';

interface PlayerSideNavProps {
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
}

export const PlayerSideNav: React.FC<PlayerSideNavProps> = ({ activeTab, onSelectTab }) => {
  const navItems: Array<{
    id: MobileTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    isActive: boolean;
  }> = [
    {
      id: 'games',
      label: 'Games',
      icon: Gamepad2,
      isActive: activeTab === 'games' || activeTab === 'dashboard',
    },
    {
      id: 'cricket',
      label: 'Cricket',
      icon: Radio,
      isActive: activeTab === 'cricket',
    },
    {
      id: 'football',
      label: 'Football',
      icon: Goal,
      isActive: activeTab === 'football',
    },
    {
      id: 'leaderboard',
      label: 'Leaderboard',
      icon: Trophy,
      isActive: activeTab === 'leaderboard',
    },
    {
      id: 'referral',
      label: 'Referral',
      icon: Gift,
      isActive: activeTab === 'referral',
    },
    {
      id: 'tier',
      label: 'Tier',
      icon: Crown,
      isActive: activeTab === 'tier',
    },
    {
      id: 'history',
      label: 'History',
      icon: History,
      isActive: activeTab === 'history',
    },
  ];

  return (
    <aside
      aria-label="Player lobby navigation"
      className="w-[80px] shrink-0 border-r border-amber-500/20 bg-zinc-950/95 flex flex-col justify-between self-stretch select-none"
    >
      <nav className="sticky top-14 flex flex-col gap-2 px-1.5 py-3">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={item.isActive ? 'page' : undefined}
              className={`w-full min-h-[58px] rounded-xl border px-1 py-2 flex flex-col items-center justify-center gap-1.5 transition active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                item.isActive
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 shadow-inner'
                  : 'bg-zinc-900/40 border-zinc-800/70 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 hover:border-zinc-700'
              }`}
            >
              <Icon
                className={`h-5 w-5 shrink-0 ${
                  item.isActive ? 'text-amber-400' : 'text-zinc-400'
                }`}
              />
              <span className="text-[10px] font-semibold tracking-tight leading-none whitespace-nowrap">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
};
