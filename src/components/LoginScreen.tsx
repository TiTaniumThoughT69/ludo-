import React, { useEffect, useRef, useState } from 'react';
import { Check, Lock, Sparkles, User, Users, X } from 'lucide-react';
import { UserProfile } from '../types';
import { PlayerAvatar } from './Avatars';
import ludoHomeBg from '../assets/images/ludo_home_bg_1797020725870.jpg';
import { normalizeChannelCode } from '../utils/cloudChat';

interface LoginScreenProps {
  profile: UserProfile;
  onUpdateProfile: (next: Partial<UserProfile>) => void;
  onPlay: () => void;
  onPlayOffline: (playerCount: 2 | 3 | 4) => void;
  onJoinLudoCode: (code: string) => void;
  onSecretHoldComplete: () => void;
}

const HOLD_DURATION_MS = 1400;

export const LoginScreen: React.FC<LoginScreenProps> = ({
  profile,
  onUpdateProfile,
  onPlay,
  onPlayOffline,
  onJoinLudoCode,
  onSecretHoldComplete,
}) => {
  const [agreed, setAgreed] = useState(true);
  const [showGuestModal, setShowGuestModal] = useState(false);
  const [showOfflineModal, setShowOfflineModal] = useState(false);
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [tempName, setTempName] = useState(profile.name);
  const [tempAvatar, setTempAvatar] = useState(profile.avatarId);
  const [ludoCodeInput, setLudoCodeInput] = useState('');
  const [shakeAgree, setShakeAgree] = useState(false);

  // Invisible 1.4-second secret hold timer on "OR" (no visible ring/indicator)
  const holdTimerRef = useRef<number | null>(null);

  const cancelHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      cancelHold();
    };
  }, []);

  const startHold = (e: React.PointerEvent) => {
    e.preventDefault();
    cancelHold();
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([35, 30, 50]);
      }
      onSecretHoldComplete();
    }, HOLD_DURATION_MS);
  };

  const requireTerms = (action: () => void) => {
    if (!agreed) {
      setShakeAgree(true);
      setTimeout(() => setShakeAgree(false), 400);
      return;
    }
    action();
  };

  return (
    <div className="relative w-full h-full flex flex-col items-center justify-between overflow-hidden bg-[#220314] select-none">
      {/* Crisp high-resolution background artwork */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <img
          src={ludoHomeBg}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover object-[50%_38%] select-none pointer-events-none"
        />
        {/* Subtle top & bottom vignettes for crisp button/text legibility matching the original mood */}
        <div className="absolute top-0 inset-x-0 h-28 bg-gradient-to-b from-[#1a0112]/70 to-transparent" />
        <div className="absolute bottom-0 inset-x-0 h-[52%] bg-gradient-to-t from-[#1a0112]/95 via-[#220314]/70 to-transparent" />
      </div>

      {/* Top PLAY OFFLINE button */}
      <div className="relative z-10 pt-[max(0.85rem,env(safe-area-inset-top))] flex justify-center w-full px-4 shrink-0">
        <button
          type="button"
          onClick={() => requireTerms(() => setShowOfflineModal(true))}
          className="px-7 min-h-[44px] min-[380px]:min-h-[48px] rounded-xl bg-[#1a0019]/85 hover:bg-[#1a0019] border border-white/10 text-white font-display font-bold tracking-wider text-xs min-[380px]:text-sm shadow-lg active:scale-95 transition cursor-pointer"
        >
          PLAY OFFLINE
        </button>
      </div>

      {/* Center spacer keeping LUDO STAR logo, marquee star & crown dice unobstructed */}
      <div className="relative z-10 flex-1 w-full pointer-events-none" />

      {/* Bottom Action Buttons Stack */}
      <div className="relative z-10 w-full max-w-[340px] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-3 min-[380px]:gap-3.5 shrink-0">
        {/* Green Play Button */}
        <button
          type="button"
          onClick={() => requireTerms(onPlay)}
          className="w-[238px] min-[380px]:w-[264px] h-12 min-[380px]:h-[54px] rounded-2xl bg-gradient-to-b from-[#a8e929] via-[#81ce1e] to-[#57b113] border-t-2 border-[#d5ff78] shadow-[0_5px_0_#227201,0_10px_20px_rgba(0,0,0,0.45)] active:translate-y-1 active:shadow-[0_2px_0_#227201] transition-all font-display font-extrabold text-xl min-[380px]:text-2xl text-white tracking-wide cursor-pointer"
          style={{ textShadow: '0 2px 2px rgba(0,0,0,0.4)' }}
        >
          Play
        </button>

        {/* Blue Login Button */}
        <button
          type="button"
          onClick={() =>
            requireTerms(() => {
              setTempName(profile.name);
              setTempAvatar(profile.avatarId);
              setShowGuestModal(true);
            })
          }
          className="w-[238px] min-[380px]:w-[264px] h-12 min-[380px]:h-[54px] rounded-2xl bg-gradient-to-b from-[#2fc7ec] via-[#2298ca] to-[#166ead] border-t-2 border-[#8ee8ff] shadow-[0_5px_0_#013173,0_10px_20px_rgba(0,0,0,0.45)] active:translate-y-1 active:shadow-[0_2px_0_#013173] transition-all font-display font-extrabold text-xl min-[380px]:text-2xl text-white tracking-wide cursor-pointer"
          style={{ textShadow: '0 2px 2px rgba(0,0,0,0.4)' }}
        >
          Login
        </button>

        {/* OR Divider — Invisible 1.4-second Secret Hold Trigger */}
        <div className="w-[238px] min-[380px]:w-[264px] flex items-center gap-3 my-0.5">
          <div className="flex-1 h-[1.5px] bg-white/45 rounded-full" />
          <button
            type="button"
            onPointerDown={startHold}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onContextMenu={(e) => e.preventDefault()}
            aria-label="OR"
            className="px-2 py-1.5 min-h-[38px] min-w-[46px] flex items-center justify-center font-display font-bold text-base min-[380px]:text-lg tracking-widest text-white/95 cursor-pointer touch-none select-none"
          >
            OR
          </button>
          <div className="flex-1 h-[1.5px] bg-white/45 rounded-full" />
        </div>

        {/* Pink Join with code Button */}
        <button
          type="button"
          onClick={() => requireTerms(() => setShowCodeModal(true))}
          className="w-[200px] min-[380px]:w-[222px] h-12 min-[380px]:h-[54px] rounded-2xl bg-gradient-to-b from-[#db429c] via-[#c62b85] to-[#b11f70] border-t-2 border-[#ff9bd4] shadow-[0_5px_0_#71174d,0_10px_20px_rgba(0,0,0,0.45)] active:translate-y-1 active:shadow-[0_2px_0_#71174d] transition-all font-display font-extrabold text-lg min-[380px]:text-xl text-white tracking-wide cursor-pointer"
          style={{ textShadow: '0 2px 2px rgba(0,0,0,0.4)' }}
        >
          Join with code
        </button>

        {/* Terms of Service & Privacy Policy Checkbox */}
        <div
          className={`mt-2 min-[380px]:mt-3 flex items-center gap-2.5 text-left text-[11px] min-[380px]:text-xs text-white/90 px-1 ${
            shakeAgree ? 'animate-shake' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => setAgreed((v) => !v)}
            aria-label="Agree to terms"
            className="w-5 h-5 min-w-[20px] rounded-[4px] border border-white/50 bg-[#1d0315] flex items-center justify-center transition cursor-pointer"
          >
            {agreed && <Check className="w-4 h-4 text-[#7ee042] stroke-[3.2]" />}
          </button>
          <p className="leading-snug text-white/90">
            I have read and agreed to the{' '}
            <button
              type="button"
              onClick={() => setShowTermsModal(true)}
              className="underline font-medium text-white hover:text-amber-300 cursor-pointer"
            >
              Terms of Service
            </button>{' '}
            and{' '}
            <button
              type="button"
              onClick={() => setShowTermsModal(true)}
              className="underline font-medium text-white hover:text-amber-300 cursor-pointer"
            >
              Privacy policy
            </button>
          </p>
        </div>
      </div>

      {/* Guest Login Modal */}
      {showGuestModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-amber-400/30 p-5 shadow-2xl text-white">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <User className="w-5 h-5 text-sky-400" />
                <h2 className="font-display font-bold text-lg">Guest Profile</h2>
              </div>
              <button
                onClick={() => setShowGuestModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center hover:bg-white/20"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col items-center gap-4">
              <PlayerAvatar avatarId={tempAvatar} size={76} />
              <div className="flex gap-2">
                {[0, 1, 2, 3, 4].map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTempAvatar(id)}
                    className={`rounded-full p-0.5 transition ${
                      tempAvatar === id ? 'ring-2 ring-amber-400 scale-110' : 'opacity-65 hover:opacity-100'
                    }`}
                  >
                    <PlayerAvatar avatarId={id} size={40} />
                  </button>
                ))}
              </div>
              <div className="w-full">
                <label className="block text-xs text-white/75 mb-1.5 font-medium">
                  Display Name (No account required)
                </label>
                <input
                  value={tempName}
                  onChange={(e) => setTempName(e.target.value)}
                  maxLength={18}
                  placeholder="Enter player name"
                  className="w-full h-11 px-3.5 rounded-xl bg-black/35 border border-white/15 text-white placeholder:text-white/40 focus:outline-none focus:border-sky-400"
                />
              </div>
              <button
                onClick={() => {
                  onUpdateProfile({
                    name: tempName.trim() || 'Player 1',
                    avatarId: tempAvatar,
                  });
                  setShowGuestModal(false);
                  onPlay();
                }}
                className="w-full h-12 rounded-xl bg-gradient-to-b from-sky-400 to-blue-600 font-display font-bold text-base shadow-lg active:scale-95 transition"
              >
                Continue as Guest
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Join with Ludo Code Modal */}
      {showCodeModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-pink-400/30 p-5 shadow-2xl text-white">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-pink-400" />
                <h2 className="font-display font-bold text-lg">Join Ludo Table</h2>
              </div>
              <button
                onClick={() => setShowCodeModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center hover:bg-white/20"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-white/75 mb-3">
              Enter a shared Ludo room code to play live with friends.
            </p>
            <input
              value={ludoCodeInput}
              onChange={(e) => setLudoCodeInput(normalizeChannelCode(e.target.value))}
              maxLength={10}
              placeholder="e.g. LUDO42"
              className="w-full h-12 px-4 rounded-xl bg-black/40 border border-white/15 font-mono-num text-center text-lg tracking-widest text-white uppercase focus:outline-none focus:border-pink-400 mb-4"
            />
            <button
              disabled={normalizeChannelCode(ludoCodeInput).length < 2}
              onClick={() => {
                const clean = normalizeChannelCode(ludoCodeInput);
                if (clean.length < 2) return;
                setShowCodeModal(false);
                onJoinLudoCode(clean);
              }}
              className="w-full h-12 rounded-xl bg-gradient-to-b from-pink-400 to-rose-600 disabled:opacity-45 font-display font-bold text-base shadow-lg active:scale-95 transition"
            >
              Join Match
            </button>
          </div>
        </div>
      )}

      {/* Terms Modal */}
      {showTermsModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#3c0b24] border border-white/15 p-5 shadow-2xl text-white">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-400" />
                <h2 className="font-display font-bold text-lg">Terms & Privacy</h2>
              </div>
              <button
                onClick={() => setShowTermsModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-white/80 leading-relaxed mb-4">
              Ludo Star lets you play classic offline, bot, and live room-code Ludo matches without creating an account. Game preferences and guest profile details are stored locally on your device.
            </p>
            <div className="flex items-center gap-2 text-xs text-white/60 mb-4">
              <Lock className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Private rooms only connect participants who share the same code.</span>
            </div>
            <button
              onClick={() => {
                setAgreed(true);
                setShowTermsModal(false);
              }}
              className="w-full h-11 rounded-xl bg-emerald-500 hover:bg-emerald-600 font-display font-bold text-sm"
            >
              I Agree
            </button>
          </div>
        </div>
      )}

      {/* Play Offline Mode Picker Modal (2, 3, or 4 Players) */}
      {showOfflineModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#3c0b24] border border-amber-400/35 p-5 shadow-2xl text-white space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-amber-400" />
                <h2 className="font-display font-bold text-lg">Play Offline</h2>
              </div>
              <button
                onClick={() => setShowOfflineModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center hover:bg-white/20"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-white/75">
              Choose how many players will play on this device:
            </p>
            <div className="space-y-2.5">
              <button
                onClick={() => {
                  setShowOfflineModal(false);
                  onPlayOffline(2);
                }}
                className="w-full h-12 rounded-2xl bg-gradient-to-b from-[#fbb02d] to-[#d97706] border-t border-amber-200 shadow-[0_4px_0_#92400e] active:translate-y-0.5 font-display font-extrabold text-base flex items-center justify-center gap-2 transition"
              >
                <span>2 Player</span>
              </button>
              <button
                onClick={() => {
                  setShowOfflineModal(false);
                  onPlayOffline(3);
                }}
                className="w-full h-12 rounded-2xl bg-gradient-to-b from-[#34befa] to-[#0a6eb8] border-t border-sky-200 shadow-[0_4px_0_#07477a] active:translate-y-0.5 font-display font-extrabold text-base flex items-center justify-center gap-2 transition"
              >
                <span>3 Player</span>
              </button>
              <button
                onClick={() => {
                  setShowOfflineModal(false);
                  onPlayOffline(4);
                }}
                className="w-full h-12 rounded-2xl bg-gradient-to-b from-[#9b7bff] to-[#6d42d9] border-t border-purple-200 shadow-[0_4px_0_#4c1d95] active:translate-y-0.5 font-display font-extrabold text-base flex items-center justify-center gap-2 transition"
              >
                <span>4 Player</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
