import React, { useState } from 'react';
import {
  Bell,
  Download,
  Gift,
  Globe,
  Home,
  Lock,
  Mic,
  Plus,
  Settings,
  ShoppingCart,
  Star,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { LudoMode, UserProfile } from '../types';
import { PlayerAvatar } from './Avatars';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { normalizeChannelCode } from '../utils/cloudChat';

interface LobbyScreenProps {
  profile: UserProfile;
  onUpdateProfile: (next: Partial<UserProfile>) => void;
  onStartMode: (mode: LudoMode, customCode?: string) => void;
  onBackToLogin: () => void;
}

type LobbyTab = 'shop' | 'friends' | 'home' | 'clubs' | 'chest';

export const LobbyScreen: React.FC<LobbyScreenProps> = ({
  profile,
  onUpdateProfile,
  onStartMode,
  onBackToLogin,
}) => {
  const [activeTab, setActiveTab] = useState<LobbyTab>('home');
  const [showSettings, setShowSettings] = useState(false);
  const [showPrivateModal, setShowPrivateModal] = useState(false);
  const [showModeChoice, setShowModeChoice] = useState<'2p' | '4p' | null>(null);
  const [privateCode, setPrivateCode] = useState(() =>
    Math.random().toString(36).substring(2, 8).toUpperCase()
  );
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = React.useRef<number | null>(null);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  React.useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const notifyToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  };

  const handleClaimOffer = () => {
    if (profile.offerClaimed) {
      notifyToast('Starter Offer already claimed!');
      return;
    }
    onUpdateProfile({
      coins: profile.coins + 5000,
      gems: profile.gems + 150,
      offerClaimed: true,
    });
    notifyToast('+5,000 Coins & +150 Gems added!');
  };

  const handleClaimChest = () => {
    const now = Date.now();
    if (now - profile.lastChestClaim < 60_000) {
      notifyToast('Chest refilling! Come back in a minute.');
      return;
    }
    onUpdateProfile({
      coins: profile.coins + 500,
      gems: profile.gems + 10,
      lastChestClaim: now,
    });
    notifyToast('Daily Chest opened: +500 Coins & +10 Gems!');
  };

  return (
    <div className="relative w-full h-full min-h-0 flex flex-col justify-between bg-gradient-to-b from-[#66123b] via-[#4c0b2b] to-[#2e0519] text-white overflow-hidden select-none">
      {/* Top Status Header matching Screenshot 2 */}
      <header className="relative z-20 shrink-0 flex items-center justify-between gap-1.5 px-2.5 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] bg-[#470927]/90 border-b border-white/10">
        {/* Profile Avatar + Star XP */}
        <button
          onClick={() => setShowSettings(true)}
          className="relative flex flex-col items-center shrink-0"
        >
          <PlayerAvatar avatarId={profile.avatarId} size={40} />
          <div className="-mt-2 px-1.5 py-0.5 rounded-full bg-[#240615] border border-amber-400/70 flex items-center gap-0.5 text-[9px] font-mono-num font-bold shadow">
            <Star className="w-2.5 h-2.5 text-amber-400 fill-amber-400" />
            <span>
              {profile.stars}/{profile.maxStars}
            </span>
          </div>
        </button>

        {/* Currency Bars */}
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
          {/* Shield / Dice */}
          <div className="hidden min-[360px]:flex relative items-center bg-[#230614] border border-white/15 rounded-full pl-1.5 pr-1.5 py-0.5 gap-1">
            <div className="w-4 h-4 rounded-full bg-slate-300 flex items-center justify-center text-[10px] text-slate-900 font-bold">
              🎲
            </div>
            <span className="font-mono-num text-[11px] font-bold">0</span>
            <button
              onClick={() => setActiveTab('shop')}
              className="w-3.5 h-3.5 rounded-full bg-emerald-500 flex items-center justify-center text-white"
            >
              <Plus className="w-2.5 h-2.5 stroke-[3]" />
            </button>
          </div>

          {/* Coins */}
          <div className="relative flex items-center bg-[#230614] border border-white/15 rounded-full pl-1.5 pr-1.5 py-0.5 gap-1">
            <span className="w-4 h-4 rounded-full bg-gradient-to-b from-yellow-300 to-amber-500 border border-amber-200 flex items-center justify-center text-[9px] font-black text-amber-950">
              $
            </span>
            <span className="font-mono-num text-[11px] font-bold">{profile.coins}</span>
            <button
              onClick={() => setActiveTab('shop')}
              className="w-3.5 h-3.5 rounded-full bg-emerald-500 flex items-center justify-center text-white"
            >
              <Plus className="w-2.5 h-2.5 stroke-[3]" />
            </button>
          </div>

          {/* Gems */}
          <div className="relative flex items-center bg-[#230614] border border-white/15 rounded-full pl-1.5 pr-1.5 py-0.5 gap-1">
            <span className="w-3.5 h-3.5 rotate-45 bg-gradient-to-br from-emerald-300 to-green-600 border border-emerald-100 rounded-[2px]" />
            <span className="font-mono-num text-[11px] font-bold">{profile.gems}</span>
            <button
              onClick={() => setActiveTab('shop')}
              className="w-3.5 h-3.5 rounded-full bg-emerald-500 flex items-center justify-center text-white"
            >
              <Plus className="w-2.5 h-2.5 stroke-[3]" />
            </button>
          </div>
        </div>

        {/* Settings Gear */}
        <button
          onClick={() => setShowSettings(true)}
          aria-label="Settings"
          className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/15 flex items-center justify-center shrink-0 transition"
        >
          <Settings className="w-4 h-4 text-white" />
        </button>
      </header>

      {/* Main Scrollable Lobby Body */}
      <main className="relative z-10 flex-1 min-h-0 overflow-y-auto px-3.5 pt-2.5 pb-4 flex flex-col items-center max-w-md mx-auto w-full">
        {activeTab === 'home' && (
          <>
            {/* Top feature icons row */}
            <div className="w-full flex items-center justify-between gap-2 mb-3">
              <button
                onClick={handleClaimChest}
                className="w-12 h-12 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 border-2 border-amber-200 shadow-md flex items-center justify-center active:scale-95 transition"
                title="Daily Spin Bonus"
              >
                <span className="text-xl">🎲</span>
              </button>

              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => notifyToast('Unlocks at Level 4! Play matches to earn stars.')}
                  className="flex flex-col items-center opacity-85 hover:opacity-100"
                >
                  <div className="w-12 h-12 rounded-xl bg-[#72214b] border border-pink-300/30 flex items-center justify-center text-xl">
                    👑
                  </div>
                  <span className="mt-0.5 text-[10px] text-white/80 flex items-center gap-0.5">
                    <Lock className="w-2.5 h-2.5 text-amber-400" /> Level 4
                  </span>
                </button>
                <button
                  onClick={() => notifyToast('MEGA WIN unlocks at Level 5!')}
                  className="flex flex-col items-center opacity-90 hover:opacity-100"
                >
                  <div className="w-12 h-12 rounded-xl bg-gradient-to-b from-amber-400 to-orange-600 border border-yellow-200 flex items-center justify-center font-display font-black text-[10px] leading-tight text-center text-white shadow">
                    MEGA
                    <br />
                    WIN
                  </div>
                  <span className="mt-0.5 text-[10px] text-white/80 flex items-center gap-0.5">
                    <Lock className="w-2.5 h-2.5 text-amber-400" /> Level 5
                  </span>
                </button>
              </div>

              <button
                onClick={() => setActiveTab('clubs')}
                className="w-12 h-12 rounded-xl bg-black/25 border border-white/10 flex flex-col items-center justify-center relative"
              >
                <Users className="w-5 h-5 text-white/60" />
                <Lock className="w-3 h-3 text-amber-400 absolute top-1 left-1" />
              </button>
            </div>

            {/* 8X Value One Time Offer Banner */}
            <div className="w-full rounded-2xl bg-gradient-to-r from-[#2c1557] via-[#4a1c7a] to-[#28134f] border border-purple-300/30 p-3 shadow-lg mb-5 relative overflow-hidden">
              <div className="flex items-center justify-between mb-2">
                <span className="px-2.5 py-0.5 rounded-full bg-gradient-to-r from-rose-500 to-pink-500 text-[11px] font-display font-bold shadow">
                  8X Value
                </span>
                <span className="font-display font-bold text-sm text-amber-100">
                  One Time Offer
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/10 text-center">
                    <div className="text-xs">💎</div>
                    <div className="font-mono-num text-[11px] font-bold text-emerald-300">150</div>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/10 text-center">
                    <div className="text-xs">🪙</div>
                    <div className="font-mono-num text-[11px] font-bold text-amber-300">5000</div>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/10 text-center">
                    <div className="text-xs">🦉</div>
                    <div className="font-display text-[10px] font-bold text-sky-300">OWL</div>
                  </div>
                </div>
                <button
                  onClick={handleClaimOffer}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-b from-[#9ce623] to-[#4fa000] border-t border-lime-200 shadow-[0_3px_0_#2b5700] font-display font-extrabold text-sm text-white active:translate-y-0.5 transition shrink-0"
                >
                  {profile.offerClaimed ? 'Claimed' : '30 BDT'}
                </button>
              </div>
            </div>

            {/* Subtle Center Emblem */}
            <div className="my-auto py-3 text-center opacity-20 pointer-events-none">
              <div className="font-display font-black text-3xl tracking-tight">LUDO</div>
              <div className="font-display font-black text-2xl -mt-2">ST★R</div>
            </div>

            {/* Primary 2-Player & 4-Player Cards */}
            <div className="w-full grid grid-cols-2 gap-3 mb-2.5">
              <button
                onClick={() => setShowModeChoice('2p')}
                className="group relative rounded-2xl bg-gradient-to-b from-[#fbb02d] to-[#d97706] border-t-2 border-amber-200 p-2.5 pb-3 shadow-[0_6px_0_#92400e,0_12px_20px_rgba(0,0,0,0.35)] active:translate-y-1 transition-all flex flex-col items-center"
              >
                <div className="h-16 min-[380px]:h-22 flex items-center justify-center relative w-full">
                  <div className="w-9 h-9 rounded-full bg-blue-500 border-2 border-white shadow flex items-center justify-center text-white text-xs -mr-1">
                    👑
                  </div>
                  <span
                    className="font-display font-black text-5xl min-[380px]:text-6xl text-amber-300 drop-shadow-[0_4px_0_#9a3412] z-10"
                    style={{ WebkitTextStroke: '2px #7c2d12' }}
                  >
                    2
                  </span>
                  <div className="w-9 h-9 rounded-full bg-rose-500 border-2 border-white shadow flex items-center justify-center text-white text-xs -ml-1">
                    👑
                  </div>
                </div>
                <span className="font-display font-extrabold text-sm min-[380px]:text-base text-white drop-shadow">
                  2 Player
                </span>
              </button>

              <button
                onClick={() => setShowModeChoice('4p')}
                className="group relative rounded-2xl bg-gradient-to-b from-[#9b7bff] to-[#6d42d9] border-t-2 border-purple-200 p-2.5 pb-3 shadow-[0_6px_0_#4c1d95,0_12px_20px_rgba(0,0,0,0.35)] active:translate-y-1 transition-all flex flex-col items-center"
              >
                <div className="h-16 min-[380px]:h-22 flex items-center justify-center relative w-full">
                  <div className="w-7 h-7 rounded-lg bg-sky-500 border border-white/70 rotate-[-12deg] shadow mr-1" />
                  <span
                    className="font-display font-black text-5xl min-[380px]:text-6xl text-amber-300 drop-shadow-[0_4px_0_#831843] z-10"
                    style={{ WebkitTextStroke: '2px #831843' }}
                  >
                    4
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-emerald-500 border border-white/70 rotate-12 shadow ml-1" />
                </div>
                <span className="font-display font-extrabold text-sm min-[380px]:text-base text-white drop-shadow">
                  4 Player
                </span>
              </button>
            </div>

            {/* Secondary 3 Mode Cards */}
            <div className="w-full grid grid-cols-3 gap-2.5">
              <button
                onClick={() => setShowPrivateModal(true)}
                className="rounded-2xl bg-gradient-to-b from-[#8c70ec] to-[#5e3bc7] border-t border-purple-200/70 p-2.5 shadow-[0_5px_0_#3b218a] active:translate-y-0.5 transition flex flex-col items-center"
              >
                <div className="h-14 flex items-center justify-center text-2xl">💝</div>
                <span className="font-display font-bold text-xs leading-tight text-center">
                  Private Table
                </span>
              </button>

              <button
                onClick={() => onStartMode('team_online')}
                className="rounded-2xl bg-gradient-to-b from-[#8c70ec] to-[#5e3bc7] border-t border-purple-200/70 p-2.5 shadow-[0_5px_0_#3b218a] active:translate-y-0.5 transition flex flex-col items-center"
              >
                <div className="h-14 flex items-center justify-center">
                  <Globe className="w-8 h-8 text-sky-300" />
                </div>
                <span className="font-display font-bold text-xs leading-tight text-center">
                  Team Up Online
                </span>
              </button>

              <button
                onClick={() => onStartMode('team_friends')}
                className="rounded-2xl bg-gradient-to-b from-[#8c70ec] to-[#5e3bc7] border-t border-purple-200/70 p-2.5 shadow-[0_5px_0_#3b218a] active:translate-y-0.5 transition flex flex-col items-center"
              >
                <div className="h-14 flex items-center justify-center text-2xl">😎</div>
                <span className="font-display font-bold text-xs leading-tight text-center">
                  Team Up Friends
                </span>
              </button>
            </div>
          </>
        )}

        {activeTab === 'shop' && (
          <div className="w-full space-y-3 pt-2">
            <h2 className="font-display font-bold text-xl">Star Shop</h2>
            <div className="rounded-2xl bg-white/10 border border-white/10 p-4 flex items-center justify-between">
              <div>
                <div className="font-display font-bold">2,500 Coins Pack</div>
                <div className="text-xs text-white/70">Use coins for high-stakes tables</div>
              </div>
              <button
                onClick={() => {
                  if (profile.gems < 15) {
                    notifyToast('Need 15 Gems!');
                    return;
                  }
                  onUpdateProfile({ gems: profile.gems - 15, coins: profile.coins + 2500 });
                  notifyToast('Purchased 2,500 Coins!');
                }}
                className="px-4 py-2 rounded-xl bg-emerald-500 font-display font-bold text-xs shadow"
              >
                15 Gems
              </button>
            </div>
            <div className="rounded-2xl bg-white/10 border border-white/10 p-4 flex items-center justify-between">
              <div>
                <div className="font-display font-bold">Free Daily Gems</div>
                <div className="text-xs text-white/70">Collect +15 Gems now</div>
              </div>
              <button
                onClick={() => {
                  onUpdateProfile({ gems: profile.gems + 15 });
                  notifyToast('+15 Gems claimed!');
                }}
                className="px-4 py-2 rounded-xl bg-amber-500 text-amber-950 font-display font-bold text-xs shadow"
              >
                Claim Free
              </button>
            </div>
          </div>
        )}

        {activeTab === 'friends' && (
          <div className="w-full space-y-3 pt-2">
            <h2 className="font-display font-bold text-xl">Play With Friends</h2>
            <div className="rounded-2xl bg-white/10 border border-white/10 p-4 space-y-3">
              <p className="text-sm text-white/80">
                Create a Private Table code and invite friends to play live Ludo together.
              </p>
              <button
                onClick={() => setShowPrivateModal(true)}
                className="w-full h-11 rounded-xl bg-gradient-to-b from-[#9ce623] to-[#4fa000] font-display font-bold text-sm"
              >
                Open Private Table
              </button>
            </div>
          </div>
        )}

        {activeTab === 'clubs' && (
          <div className="w-full space-y-3 pt-2">
            <h2 className="font-display font-bold text-xl">Ludo Clubs</h2>
            <div className="rounded-2xl bg-white/10 border border-white/10 p-4 space-y-2">
              <div className="font-display font-bold text-amber-300">Royal Star Club</div>
              <p className="text-xs text-white/75">
                Earn Stars by winning 2-Player, 4-Player, and Team Up matches to unlock Level 4 & Level 5 tournaments.
              </p>
              <button
                onClick={() => setShowModeChoice('4p')}
                className="mt-2 px-4 py-2 rounded-xl bg-purple-500 font-display font-bold text-xs"
              >
                Play 4-Player Match
              </button>
            </div>
          </div>
        )}

        {activeTab === 'chest' && (
          <div className="w-full space-y-3 pt-2">
            <h2 className="font-display font-bold text-xl">Treasure Chest</h2>
            <div className="rounded-2xl bg-white/10 border border-white/10 p-5 text-center space-y-3">
              <div className="text-5xl">🧰</div>
              <div className="font-display font-bold text-lg">Star Reward Chest</div>
              <p className="text-xs text-white/75">Open to claim 500 Coins and 10 Gems.</p>
              <button
                onClick={handleClaimChest}
                className="w-full h-12 rounded-xl bg-gradient-to-b from-amber-400 to-orange-600 font-display font-bold text-sm shadow-lg"
              >
                Open Chest
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Bottom 5-Tab Navigation Bar matching Screenshot 2 */}
      <nav className="relative z-30 shrink-0 w-full bg-[#3a0922]/95 backdrop-blur-md border-t border-white/15 pb-[env(safe-area-inset-bottom)]">
        <div className="max-w-md mx-auto grid grid-cols-5 h-15 items-center">
          {(
            [
              { id: 'shop', label: 'Shop', icon: ShoppingCart },
              { id: 'friends', label: 'Friends', icon: Users },
              { id: 'home', label: 'Home', icon: Home },
              { id: 'clubs', label: 'Clubs', icon: Mic, badge: 1 },
              { id: 'chest', label: 'Chest', icon: Gift },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex flex-col items-center justify-center h-full transition ${
                  active ? 'text-white' : 'text-white/65 hover:text-white'
                }`}
              >
                {active && (
                  <div className="absolute -top-3 w-16 h-12 rounded-t-2xl bg-[#661b44] border-t border-x border-white/15 -z-10" />
                )}
                <div className={`relative ${active ? '-translate-y-1.5 scale-110' : ''} transition-transform`}>
                  <Icon className={`w-5 h-5 ${active ? 'text-amber-300' : ''}`} />
                  {'badge' in tab && tab.badge && (
                    <span className="absolute -top-1.5 -right-2.5 w-4 h-4 rounded-full bg-rose-500 text-[10px] font-bold flex items-center justify-center">
                      {tab.badge}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-display font-bold mt-0.5">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast */}
      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-black/85 border border-amber-400/50 text-amber-200 text-xs font-medium shadow-xl whitespace-nowrap">
          {toast}
        </div>
      )}

      {/* 2-Player / 4-Player Bot vs Pass & Play Modal */}
      {showModeChoice && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-amber-400/30 p-5 text-white shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg">
                {showModeChoice === '2p' ? '2 Player Match' : '4 Player Match'}
              </h3>
              <button
                onClick={() => setShowModeChoice(null)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <button
              onClick={() => {
                const mode = showModeChoice === '2p' ? '2player_bot' : '4player_bot';
                setShowModeChoice(null);
                onStartMode(mode);
              }}
              className="w-full h-13 rounded-2xl bg-gradient-to-b from-[#9ce623] to-[#4fa000] font-display font-bold text-base shadow-lg"
            >
              Play vs Smart Computer
            </button>
            <button
              onClick={() => {
                const mode = showModeChoice === '2p' ? '2player_local' : '4player_local';
                setShowModeChoice(null);
                onStartMode(mode);
              }}
              className="w-full h-13 rounded-2xl bg-gradient-to-b from-sky-400 to-blue-600 font-display font-bold text-base shadow-lg"
            >
              Pass & Play (Offline Friends)
            </button>
          </div>
        </div>
      )}

      {/* Private Table Room Code Modal */}
      {showPrivateModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-purple-400/30 p-5 text-white shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg">Private Ludo Table</h3>
              <button
                onClick={() => setShowPrivateModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-white/70 mb-1.5">Table Code (Share with friends)</label>
              <input
                value={privateCode}
                onChange={(e) => setPrivateCode(normalizeChannelCode(e.target.value))}
                maxLength={10}
                className="w-full h-12 px-4 rounded-xl bg-black/40 border border-white/20 font-mono-num text-center text-lg tracking-widest uppercase focus:outline-none focus:border-purple-400"
              />
            </div>
            <button
              disabled={normalizeChannelCode(privateCode).length < 2}
              onClick={() => {
                const clean = normalizeChannelCode(privateCode);
                if (clean.length < 2) return;
                setShowPrivateModal(false);
                onStartMode('private_table', clean);
              }}
              className="w-full h-12 rounded-xl bg-gradient-to-b from-purple-400 to-purple-700 disabled:opacity-45 font-display font-bold text-base shadow-lg"
            >
              Enter Private Table
            </button>
          </div>
        </div>
      )}

      {/* Settings & PWA Install Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-white/15 p-5 text-white shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg">Game Settings</h3>
              <button
                onClick={() => setShowSettings(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-2xl bg-black/25">
              <div className="flex items-center gap-2.5">
                {profile.soundEnabled ? (
                  <Volume2 className="w-5 h-5 text-emerald-400" />
                ) : (
                  <VolumeX className="w-5 h-5 text-white/50" />
                )}
                <span className="text-sm font-medium">Game Sound Effects</span>
              </div>
              <button
                onClick={() => onUpdateProfile({ soundEnabled: !profile.soundEnabled })}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                  profile.soundEnabled ? 'bg-emerald-500 text-white' : 'bg-white/15 text-white/70'
                }`}
              >
                {profile.soundEnabled ? 'ON' : 'OFF'}
              </button>
            </div>

            {!isInstalled && isInstallable && (
              <button
                onClick={install}
                className="w-full h-11 rounded-xl bg-sky-500 hover:bg-sky-600 flex items-center justify-center gap-2 font-display font-bold text-sm"
              >
                <Download className="w-4 h-4" />
                Install Ludo Star App
              </button>
            )}

            {!isInstalled && isIOS && (
              <button
                onClick={() => setShowIOSGuide(true)}
                className="w-full h-11 rounded-xl bg-white/10 hover:bg-white/15 flex items-center justify-center gap-2 text-sm font-semibold"
              >
                <Bell className="w-4 h-4 text-amber-300" />
                Install on iPhone / iPad
              </button>
            )}

            <button
              onClick={() => {
                setShowSettings(false);
                onBackToLogin();
              }}
              className="w-full h-11 rounded-xl bg-white/10 hover:bg-white/15 text-sm font-semibold"
            >
              Back to Title Screen
            </button>
          </div>
        </div>
      )}

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#2b0518] border border-white/20 p-5 text-white">
            <h4 className="font-display font-bold text-lg mb-2">Install on iPhone / iPad</h4>
            <p className="text-sm text-white/80 leading-relaxed mb-4">
              1. Tap the <strong>Share</strong> icon in Safari.<br />
              2. Scroll down and tap <strong>Add to Home Screen</strong> to enable background notifications.
            </p>
            <button
              onClick={() => setShowIOSGuide(false)}
              className="w-full h-11 rounded-xl bg-amber-500 text-amber-950 font-display font-bold text-sm"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
