import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Delete, Lock, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { isNativeAndroid } from '../utils/notifications';
import ludoHomeBg from '../assets/images/ludo_home_bg_1797020725870.jpg';

export const PIN_HASH_KEY = 'ludostar_vault_pin_hash_v1';
export const PIN_ENABLED_KEY = 'ludostar_vault_pin_enabled_v1';
const CHAT_PROFILE_STORAGE_KEY = 'ludostar_secret_guest_v1';

export function isChatPinRequired(): boolean {
  try {
    return localStorage.getItem(PIN_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setChatPinRequired(enabled: boolean) {
  try {
    localStorage.setItem(PIN_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

function sha256Fallback(bytes: Uint8Array): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return H.map((v) => v.toString(16).padStart(8, '0')).join('');
}

async function hashPin(pin: string): Promise<string> {
  const data = new TextEncoder().encode(`ludostar-pin-salt:${pin}`);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256Fallback(data);
}

interface PinLockModalProps {
  initialMode?: 'unlock' | 'create' | 'change';
  onSuccess: () => void;
  onCancel: () => void;
}

export const PinLockModal: React.FC<PinLockModalProps> = ({
  initialMode = 'unlock',
  onSuccess,
  onCancel,
}) => {
  const useWebControllerTheme = !isNativeAndroid();

  const [savedHash, setSavedHash] = useState<string | null>(() =>
    localStorage.getItem(PIN_HASH_KEY)
  );
  const [step, setStep] = useState<'enter' | 'verify_old' | 'create' | 'confirm'>(() => {
    const hasExisting = Boolean(localStorage.getItem(PIN_HASH_KEY));
    if (initialMode === 'create') return 'create';
    if (initialMode === 'change') return hasExisting ? 'verify_old' : 'create';
    return hasExisting ? 'enter' : 'create';
  });
  const [pin, setPin] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
    };
  }, []);

  const triggerError = useCallback((msg: string) => {
    setErrorMsg(msg);
    setShake(true);
    setPin('');
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = window.setTimeout(() => {
      setShake(false);
      shakeTimerRef.current = null;
    }, 400);
  }, []);

  const submitCurrentPin = useCallback(
    async (value: string) => {
      if (value.length !== 4) {
        triggerError('Enter all 4 digits');
        return;
      }

      if (step === 'verify_old' && savedHash) {
        const hashed = await hashPin(value);
        if (hashed === savedHash) {
          setPin('');
          setErrorMsg(null);
          setStep('create');
        } else {
          triggerError('Incorrect current PIN');
        }
        return;
      }

      if (step === 'create') {
        setFirstPin(value);
        setPin('');
        setErrorMsg(null);
        setStep('confirm');
        return;
      }

      if (step === 'confirm') {
        if (value !== firstPin) {
          triggerError('PINs did not match. Try again.');
          setFirstPin('');
          setStep('create');
          return;
        }
        const hashed = await hashPin(value);
        localStorage.setItem(PIN_HASH_KEY, hashed);
        setChatPinRequired(true);
        setSavedHash(hashed);
        onSuccess();
        return;
      }

      if (step === 'enter' && savedHash) {
        const hashed = await hashPin(value);
        if (hashed === savedHash) {
          onSuccess();
        } else {
          triggerError('Incorrect 4-digit PIN');
        }
      }
    },
    [step, savedHash, firstPin, onSuccess, triggerError]
  );

  useEffect(() => {
    if (pin.length !== 4) return;
    void submitCurrentPin(pin);
  }, [pin, submitCurrentPin]);

  const handleDigit = useCallback((d: string) => {
    setErrorMsg(null);
    setPin((prev) => (prev.length >= 4 ? prev : prev + d));
  }, []);

  const handleBackspace = useCallback(() => {
    setErrorMsg(null);
    setPin((prev) => prev.slice(0, -1));
  }, []);

  useEffect(() => {
    if (!useWebControllerTheme) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmReset) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [useWebControllerTheme, confirmReset, handleDigit, handleBackspace, onCancel]);

  const executeResetPin = (clearLocalShortcuts: boolean) => {
    localStorage.removeItem(PIN_HASH_KEY);
    if (clearLocalShortcuts) {
      try {
        const raw = localStorage.getItem(CHAT_PROFILE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          delete parsed.roomCode;
          parsed.savedChannels = [];
          localStorage.setItem(CHAT_PROFILE_STORAGE_KEY, JSON.stringify(parsed));
          window.dispatchEvent(new Event('ludostar:prefs-updated'));
        }
      } catch {
        localStorage.removeItem(CHAT_PROFILE_STORAGE_KEY);
      }
    }
    setSavedHash(null);
    setFirstPin('');
    setPin('');
    setErrorMsg(null);
    setConfirmReset(false);
    setStep('create');
  };

  const handleResetPin = () => {
    if ((step === 'enter' || step === 'verify_old') && savedHash) {
      setConfirmReset(true);
      setErrorMsg(null);
      return;
    }
    executeResetPin(false);
  };

  const title =
    step === 'verify_old'
      ? 'Enter Current PIN'
      : step === 'create'
      ? initialMode === 'change'
        ? 'Enter New 4-Digit PIN'
        : 'Set 4-Digit Secret PIN'
      : step === 'confirm'
      ? 'Confirm 4-Digit PIN'
      : 'Enter 4-Digit PIN';

  const subtitle =
    step === 'verify_old'
      ? 'Verify your current PIN before changing it'
      : step === 'create'
      ? 'Create a 4-digit PIN to protect your private chat'
      : step === 'confirm'
      ? 'Re-enter your 4-digit PIN to save'
      : 'Unlock private guest chat';

  // Web-only Controller Mode theme styled to match Ludo Star's royal plum, gold & emerald palette
  if (useWebControllerTheme) {
    const webHeading =
      step === 'enter'
        ? 'Join a game'
        : step === 'verify_old'
        ? 'Verify pairing code'
        : step === 'confirm'
        ? 'Confirm pairing code'
        : 'Set pairing code';

    const webSubtitle =
      step === 'enter'
        ? "Scan the game's QR code or enter its pairing code."
        : step === 'verify_old'
        ? 'Enter your current 4-digit pairing code to change it.'
        : step === 'confirm'
        ? 'Re-enter your 4-digit pairing code to save.'
        : 'Create a 4-digit pairing code to lock access on this browser.';

    const webPrimaryLabel =
      step === 'enter'
        ? 'Pair with Game'
        : step === 'verify_old'
        ? 'Verify Code'
        : step === 'confirm'
        ? 'Save Pairing Code'
        : 'Continue';

    return (
      <div className="fixed inset-0 z-50 bg-[#1a020e] flex flex-col justify-between text-white select-none overflow-hidden">
        {/* Subtle Ludo game atmosphere backdrop */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
          <img
            src={ludoHomeBg}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover object-[50%_38%] opacity-25 blur-xl scale-110 select-none"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#4e0d2e]/85 via-[#2b0618]/92 to-[#14010a]/98" />
        </div>

        {/* Top Bar */}
        <div className="relative z-10 flex items-center justify-center px-5 pt-[max(1.1rem,env(safe-area-inset-top))] pb-3 bg-[#390820]/80 backdrop-blur-md border-b border-amber-300/15 shrink-0">
          <h1
            className="font-display font-extrabold text-[15px] tracking-wide text-amber-100"
            style={{ textShadow: '0 1px 2px rgba(0,0,0,0.45)' }}
          >
            Controller Mode
          </h1>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="absolute right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-[#240414]/90 hover:bg-[#5e1237] border border-amber-300/25 active:scale-95 flex items-center justify-center text-amber-100 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Center Card */}
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 py-4 overflow-y-auto no-scrollbar">
          <div className="w-full max-w-[400px] rounded-[24px] bg-[#360920]/90 backdrop-blur-md border border-amber-400/25 border-t-amber-200/30 px-5 pt-5 pb-4 shadow-[0_20px_50px_rgba(0,0,0,0.65)]">
            <h2
              className="font-display font-extrabold text-[22px] tracking-tight text-white"
              style={{ textShadow: '0 2px 4px rgba(0,0,0,0.4)' }}
            >
              {webHeading}
            </h2>
            <p className="text-[13px] leading-snug text-rose-100/75 mt-1">
              {webSubtitle}
            </p>

            {confirmReset ? (
              <div className="mt-5 space-y-3 rounded-2xl bg-[#240515] border border-rose-400/35 p-4">
                <p className="text-xs text-rose-100/85 leading-relaxed">
                  Forgot your pairing code? Resetting clears saved room shortcuts from this browser before setting a new 4-digit code.
                </p>
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="flex-1 h-11 rounded-xl bg-[#4c1230] hover:bg-[#5d183b] border border-white/10 text-xs font-display font-bold text-white transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => executeResetPin(true)}
                    className="flex-1 h-11 rounded-xl bg-gradient-to-b from-rose-500 to-rose-700 hover:from-rose-400 hover:to-rose-600 text-xs font-display font-bold text-white shadow-md transition cursor-pointer"
                  >
                    Reset Code
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Four-digit pairing code box */}
                <div
                  className={`mt-4 h-12 w-full rounded-xl bg-[#220413] border ${
                    errorMsg ? 'border-rose-400/80' : 'border-amber-400/30'
                  } px-4 flex items-center justify-center shadow-inner ${shake ? 'animate-shake' : ''}`}
                >
                  {pin.length === 0 ? (
                    <span className="text-[14px] text-rose-100/45 font-medium tracking-wide">
                      Four-digit pairing code
                    </span>
                  ) : (
                    <div className="flex items-center gap-4">
                      {[0, 1, 2, 3].map((idx) => {
                        const filled = idx < pin.length;
                        return (
                          <span
                            key={idx}
                            className={`w-3.5 h-3.5 rounded-full transition-all duration-150 ${
                              filled
                                ? 'bg-gradient-to-b from-[#fde047] to-[#f59e0b] scale-110 shadow-[0_0_10px_rgba(251,191,36,0.75)]'
                                : 'bg-[#4f1634] border border-white/10'
                            }`}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Primary Ludo Green 3D CTA */}
                <button
                  type="button"
                  onClick={() => void submitCurrentPin(pin)}
                  className="mt-3.5 w-full h-12 rounded-xl bg-gradient-to-b from-[#9be227] via-[#78c61c] to-[#52a611] border-t border-[#d7ff82] shadow-[0_4px_0_#1f6801,0_8px_16px_rgba(0,0,0,0.4)] active:translate-y-0.5 active:shadow-[0_2px_0_#1f6801] transition-all font-display font-extrabold text-[15px] tracking-wide text-white cursor-pointer"
                  style={{ textShadow: '0 1px 2px rgba(0,0,0,0.38)' }}
                >
                  {webPrimaryLabel}
                </button>

                {/* Secondary Gold-Trimmed Plum Button */}
                <button
                  type="button"
                  onClick={handleResetPin}
                  className="mt-3 w-full h-11 rounded-xl bg-[#290618] hover:bg-[#33081f] border border-amber-400/25 active:scale-[0.985] transition font-display font-bold text-[13px] text-amber-300 cursor-pointer"
                >
                  Reset Pairing Code
                </button>

                <div className="mt-3.5 min-h-[18px] text-[12px]">
                  {errorMsg ? (
                    <span className="text-rose-300 font-semibold">{errorMsg}</span>
                  ) : (
                    <span className="text-rose-100/55">Nearby games appear below.</span>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Bottom Numeric Keypad Dock */}
        <div className="relative z-10 bg-[#1e0310]/95 backdrop-blur-md border-t border-amber-400/15 px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] shrink-0 shadow-[0_-10px_30px_rgba(0,0,0,0.4)]">
          <div className="grid grid-cols-3 gap-2.5 max-w-[380px] mx-auto">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <button
                key={d}
                type="button"
                disabled={confirmReset}
                onClick={() => handleDigit(d)}
                className="h-12 rounded-full bg-gradient-to-b from-[#5d173c] to-[#420d28] hover:from-[#6f1c48] hover:to-[#4f1031] border-t border-white/15 shadow-[0_3px_0_#18020d] active:translate-y-0.5 active:shadow-[0_1px_0_#18020d] active:from-amber-500/40 active:to-amber-600/40 disabled:opacity-45 transition-all font-mono-num text-[22px] font-bold tabular-nums text-white flex items-center justify-center cursor-pointer"
              >
                {d}
              </button>
            ))}
            <div aria-hidden="true" className="h-12" />
            <button
              type="button"
              disabled={confirmReset}
              onClick={() => handleDigit('0')}
              className="h-12 rounded-full bg-gradient-to-b from-[#5d173c] to-[#420d28] hover:from-[#6f1c48] hover:to-[#4f1031] border-t border-white/15 shadow-[0_3px_0_#18020d] active:translate-y-0.5 active:shadow-[0_1px_0_#18020d] active:from-amber-500/40 active:to-amber-600/40 disabled:opacity-45 transition-all font-mono-num text-[22px] font-bold tabular-nums text-white flex items-center justify-center cursor-pointer"
            >
              0
            </button>
            <button
              type="button"
              disabled={confirmReset}
              onClick={handleBackspace}
              aria-label="Backspace"
              className="h-12 rounded-full hover:bg-white/10 active:scale-90 disabled:opacity-45 transition text-amber-200 hover:text-white flex items-center justify-center cursor-pointer"
            >
              <Delete className="w-6 h-6" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-[#0d0a18]/95 backdrop-blur-md flex flex-col items-center justify-center p-5 text-white select-none">
      <button
        onClick={onCancel}
        aria-label="Back to Ludo"
        className="absolute top-5 right-5 w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition"
      >
        <X className="w-5 h-5" />
      </button>

      <div className="w-full max-w-xs flex flex-col items-center">
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center mb-4">
          {step === 'enter' ? (
            <Lock className="w-7 h-7 text-indigo-300" />
          ) : (
            <ShieldCheck className="w-7 h-7 text-emerald-300" />
          )}
        </div>

        <h2 className="font-display font-bold text-xl text-center">{title}</h2>
        <p className="text-xs text-slate-400 text-center mt-1 mb-6">{subtitle}</p>

        {/* 4 PIN Dots */}
        <div className={`flex items-center gap-4 mb-4 ${shake ? 'animate-shake' : ''}`}>
          {[0, 1, 2, 3].map((idx) => {
            const filled = idx < pin.length;
            return (
              <div
                key={idx}
                className={`w-4 h-4 rounded-full border-2 transition-all duration-150 ${
                  filled
                    ? 'bg-indigo-400 border-indigo-300 scale-110 shadow-[0_0_12px_rgba(129,140,248,0.7)]'
                    : 'bg-transparent border-slate-500'
                }`}
              />
            );
          })}
        </div>

        <div className="h-5 mb-3 text-xs text-rose-400 font-medium text-center">
          {errorMsg || ''}
        </div>

        {confirmReset ? (
          <div className="w-full max-w-[270px] rounded-2xl bg-white/10 border border-rose-400/35 p-4 text-center space-y-3">
            <p className="text-xs text-slate-200 leading-relaxed">
              Forgot your PIN? Resetting removes saved channel shortcuts from this device before creating a new PIN.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="flex-1 h-10 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeResetPin(true)}
                className="flex-1 h-10 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold"
              >
                Reset PIN
              </button>
            </div>
          </div>
        ) : (
        /* Numeric Keypad */
        <div className="grid grid-cols-3 gap-3.5 w-full max-w-[260px]">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => handleDigit(d)}
              className="h-16 rounded-2xl bg-white/10 hover:bg-white/15 active:bg-indigo-500/40 active:scale-95 transition font-mono-num text-2xl font-bold flex items-center justify-center"
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            onClick={handleResetPin}
            title="Reset PIN"
            className="h-16 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition flex flex-col items-center justify-center gap-0.5 text-[10px]"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={() => handleDigit('0')}
            className="h-16 rounded-2xl bg-white/10 hover:bg-white/15 active:bg-indigo-500/40 active:scale-95 transition font-mono-num text-2xl font-bold flex items-center justify-center"
          >
            0
          </button>
          <button
            type="button"
            onClick={handleBackspace}
            aria-label="Backspace"
            className="h-16 rounded-2xl bg-white/5 hover:bg-white/10 active:scale-95 transition flex items-center justify-center text-slate-300"
          >
            <Delete className="w-6 h-6" />
          </button>
        </div>
        )}
      </div>
    </div>
  );
};
