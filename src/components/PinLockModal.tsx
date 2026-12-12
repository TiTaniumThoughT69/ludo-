import React, { useEffect, useRef, useState } from 'react';
import { Delete, Lock, RotateCcw, ShieldCheck, X } from 'lucide-react';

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

  const triggerError = (msg: string) => {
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
  };

  useEffect(() => {
    if (pin.length !== 4) return;

    const processPin = async () => {
      if (step === 'verify_old' && savedHash) {
        const hashed = await hashPin(pin);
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
        setFirstPin(pin);
        setPin('');
        setErrorMsg(null);
        setStep('confirm');
        return;
      }

      if (step === 'confirm') {
        if (pin !== firstPin) {
          triggerError('PINs did not match. Try again.');
          setFirstPin('');
          setStep('create');
          return;
        }
        const hashed = await hashPin(pin);
        localStorage.setItem(PIN_HASH_KEY, hashed);
        setChatPinRequired(true);
        setSavedHash(hashed);
        onSuccess();
        return;
      }

      if (step === 'enter' && savedHash) {
        const hashed = await hashPin(pin);
        if (hashed === savedHash) {
          onSuccess();
        } else {
          triggerError('Incorrect 4-digit PIN');
        }
      }
    };

    void processPin();
  }, [pin, step, firstPin, savedHash, onSuccess]);

  const handleDigit = (d: string) => {
    if (pin.length >= 4) return;
    setErrorMsg(null);
    setPin((prev) => prev + d);
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
  };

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
