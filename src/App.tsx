import { useEffect, useRef, useState } from 'react';
import { AppScreen, LudoMode, UserProfile } from './types';
import { LoginScreen } from './components/LoginScreen';
import { LobbyScreen } from './components/LobbyScreen';
import { LudoGameScreen } from './components/LudoGameScreen';
import { isChatPinRequired, PinLockModal } from './components/PinLockModal';
import { PrivateChatRoom } from './components/PrivateChatRoom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InAppAlertBanner, InAppAlertPayload } from './components/InAppAlertBanner';
import {
  isFirestoreQuotaCooldownActive,
  normalizeChannelCode,
  sanitizeDeviceGuestId,
  subscribeToChannelRealtime,
} from './utils/cloudChat';
import { isFirestoreQuotaError } from './firebase';
import {
  consumeNativePendingOpenChat,
  isNativeAndroid,
  setNativeChatScreenActive,
  syncNativeNotificationConfig,
} from './utils/notifications';
import { soundFX } from './utils/sound';

const PROFILE_STORAGE_KEY = 'ludostar_profile_v1';
const CHAT_PROFILE_KEY = 'ludostar_secret_guest_v1';

interface StoredNotifConfig {
  roomCode?: string;
  notifEnabled?: boolean;
  discreetMode?: boolean;
  chatPreview?: boolean;
  notifyOnline?: boolean;
  vibration?: boolean;
  stayInChat?: boolean;
  openChatOnLaunch?: boolean;
  versityMode?: boolean;
}

function readStoredNotifConfig(): StoredNotifConfig {
  try {
    return JSON.parse(localStorage.getItem(CHAT_PROFILE_KEY) || '{}') as StoredNotifConfig;
  } catch {
    return {};
  }
}

function createInitialProfile(): UserProfile {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as UserProfile;
      if (parsed.name === 'Omega Mist') {
        parsed.name = 'Player 1';
      }
      return parsed;
    }
  } catch {
    // ignore
  }
  const randomId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `guest-${Math.random().toString(36).slice(2, 10)}`;

  return {
    guestId: randomId,
    name: 'Player 1',
    avatarId: 0,
    coins: 2700,
    gems: 60,
    level: 1,
    stars: 0,
    maxStars: 15,
    soundEnabled: true,
    offerClaimed: false,
    lastChestClaim: 0,
  };
}

export default function App() {
  const [profile, setProfile] = useState<UserProfile>(createInitialProfile);
  const [screen, setScreen] = useState<AppScreen>('login');
  const [activeMode, setActiveMode] = useState<LudoMode>('2player_bot');
  const [ludoRoomCode, setLudoRoomCode] = useState<string | undefined>(undefined);
  const [gameReturnScreen, setGameReturnScreen] = useState<'login' | 'lobby'>('lobby');
  const [showPinGate, setShowPinGate] = useState(false);

  const [notifCfg, setNotifCfg] = useState<StoredNotifConfig>(readStoredNotifConfig);
  const [globalAlert, setGlobalAlert] = useState<InAppAlertPayload | null>(null);
  const alertTimerRef = useRef<number | null>(null);
  const screenRef = useRef<AppScreen>(screen);
  screenRef.current = screen;

  useEffect(() => {
    return () => {
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    soundFX.enabled = profile.soundEnabled;
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));

    const savedChat = readStoredNotifConfig();
    if (isNativeAndroid() && savedChat.notifEnabled === undefined) {
      const updatedChat = { ...savedChat, notifEnabled: true };
      localStorage.setItem(CHAT_PROFILE_KEY, JSON.stringify(updatedChat));
      setNotifCfg(updatedChat);
      syncNativeNotificationConfig({
        enabled: true,
        guestId: sanitizeDeviceGuestId(profile.guestId),
      });
    } else {
      syncNativeNotificationConfig({
        enabled: savedChat.notifEnabled !== undefined ? Boolean(savedChat.notifEnabled) : false,
        guestId: sanitizeDeviceGuestId(profile.guestId),
      });
    }
  }, [profile]);

  // Keep native Android foreground service informed whether chat screen is open
  useEffect(() => {
    setNativeChatScreenActive(screen === 'private_chat');
    if (screen === 'private_chat') {
      setGlobalAlert(null);
    }
    setNotifCfg(readStoredNotifConfig());
  }, [screen]);

  useEffect(() => {
    const refreshCfg = () => setNotifCfg(readStoredNotifConfig());
    const handleNativePermission = () => {
      const savedChat = readStoredNotifConfig();
      const shouldEnable =
        savedChat.notifEnabled !== undefined ? Boolean(savedChat.notifEnabled) : isNativeAndroid();
      syncNativeNotificationConfig({
        enabled: shouldEnable,
        guestId: sanitizeDeviceGuestId(profile.guestId),
      });
    };
    window.addEventListener('ludostar:prefs-updated', refreshCfg);
    window.addEventListener('storage', refreshCfg);
    window.addEventListener('ludostar:native-permission', handleNativePermission);
    window.addEventListener('ludostar:native-resume', handleNativePermission);
    return () => {
      window.removeEventListener('ludostar:prefs-updated', refreshCfg);
      window.removeEventListener('storage', refreshCfg);
      window.removeEventListener('ludostar:native-permission', handleNativePermission);
      window.removeEventListener('ludostar:native-resume', handleNativePermission);
    };
  }, [profile.guestId]);

  const showFloatingAlert = (payload: InAppAlertPayload) => {
    setGlobalAlert(payload);
    if (alertTimerRef.current !== null) {
      window.clearTimeout(alertTimerRef.current);
    }
    alertTimerRef.current = window.setTimeout(() => {
      setGlobalAlert((cur) => (cur?.id === payload.id ? null : cur));
    }, 3800);
  };

  // Global In-App Pop-up Alerts (typing, online, new message) even while on Ludo screens
  useEffect(() => {
    const roomCode = normalizeChannelCode(notifCfg.roomCode || '');
    if (
      screen === 'private_chat' ||
      !notifCfg.notifEnabled ||
      roomCode.length < 2 ||
      isFirestoreQuotaCooldownActive()
    ) {
      return;
    }

    const selfId = sanitizeDeviceGuestId(profile.guestId);
    const discreet = Boolean(notifCfg.discreetMode);
    const preview = notifCfg.chatPreview !== false;
    const notifyOnline = notifCfg.notifyOnline !== false;
    const vibrate = notifCfg.vibration !== false;

    let initialMembersDone = false;
    let initialMsgsDone = false;
    let selfConfirmedInRoom = false;
    const prevOnline = new Map<string, boolean>();
    const prevTyping = new Map<string, boolean>();
    const knownMsgs = new Set<string>();

    let disposed = false;
    let unsub: (() => void) | null = null;
    unsub = subscribeToChannelRealtime(
      roomCode,
      {
        onChannelConfig: (cfg) => {
          if (cfg.memberIds.includes(selfId)) {
            selfConfirmedInRoom = true;
            return;
          }
          if (selfConfirmedInRoom) {
            try {
              const raw = JSON.parse(
                localStorage.getItem('ludostar_secret_guest_v1') || '{}'
              ) as Record<string, unknown>;
              raw.roomCode = '';
              localStorage.setItem('ludostar_secret_guest_v1', JSON.stringify(raw));
            } catch {
              // ignore
            }
            syncNativeNotificationConfig({ roomCode: '' });
            window.dispatchEvent(new Event('ludostar:prefs-updated'));
          }
        },
        onMembers: (list) => {
          const now = Date.now();
          if (initialMembersDone) {
            for (const m of list) {
              if (m.guestId === selfId) continue;
              const wasOnline = prevOnline.get(m.guestId) ?? false;
              const wasTyping = prevTyping.get(m.guestId) ?? false;
              const isTypingNow = Boolean(m.typingUntilMs && m.typingUntilMs > now);

              if (!wasOnline && m.online && notifyOnline) {
                showFloatingAlert({
                  id: `online-${m.guestId}-${now}`,
                  kind: 'online',
                  title: discreet ? 'Ludo Star' : m.guestName,
                  body: discreet ? 'Friend joined match table!' : 'Came online now',
                });
              } else if (!wasTyping && isTypingNow) {
                showFloatingAlert({
                  id: `typing-${m.guestId}-${now}`,
                  kind: 'typing',
                  title: discreet ? 'Ludo Star' : m.guestName,
                  body: discreet ? 'Table update...' : 'Is typing...',
                });
              }
            }
          }
          prevOnline.clear();
          prevTyping.clear();
          for (const m of list) {
            prevOnline.set(m.guestId, m.online);
            prevTyping.set(m.guestId, Boolean(m.typingUntilMs && m.typingUntilMs > now));
          }
          initialMembersDone = true;
        },
        onMessages: (list) => {
          if (!initialMsgsDone) {
            for (const m of list) knownMsgs.add(m.id);
            initialMsgsDone = true;
            return;
          }
          for (const msg of list) {
            if (knownMsgs.has(msg.id)) continue;
            knownMsgs.add(msg.id);
            if (msg.senderId === selfId) continue;

            soundFX.playMessageChime();
            if (vibrate && typeof navigator !== 'undefined' && navigator.vibrate) {
              navigator.vibrate([120, 60, 120]);
            }
            showFloatingAlert({
              id: `msg-${msg.id}`,
              kind: 'message',
              title: discreet ? 'Ludo Star' : msg.senderName,
              body: discreet
                ? 'Your bonus turn is ready!'
                : !preview
                ? 'Sent a new message'
                : msg.type === 'text'
                ? msg.text || 'New message'
                : msg.type === 'voice'
                ? 'Sent a voice message'
                : `Sent a ${msg.type} snap`,
            });
          }
        },
        onError: (err) => {
          if (isFirestoreQuotaError(err) && !disposed) {
            disposed = true;
            unsub?.();
            unsub = null;
          }
        },
      },
      { messageLimit: 5 }
    );

    return () => {
      disposed = true;
      unsub?.();
      unsub = null;
    };
  }, [
    screen,
    profile.guestId,
    notifCfg.roomCode,
    notifCfg.notifEnabled,
    notifCfg.discreetMode,
    notifCfg.chatPreview,
    notifCfg.notifyOnline,
    notifCfg.vibration,
  ]);

  // Direct-open Private Chat on APK (via stayInChat/openChatOnLaunch) or on Web (via Versity Mode; OFF by default)
  useEffect(() => {
    const enterChatIfUnlocked = () => {
      setGlobalAlert(null);
      setScreen((cur) => {
        if (cur === 'private_chat') {
          return cur;
        }
        if (isChatPinRequired()) {
          setShowPinGate(true);
          return cur;
        }
        setShowPinGate(false);
        return 'private_chat';
      });
    };

    const tryOpenChatOnLaunchOrNotification = (fromNotificationEvent = false) => {
      const pendingNative = consumeNativePendingOpenChat();

      const params = new URLSearchParams(window.location.search);
      const hasOpenChatParam = params.has('openChat');
      if (hasOpenChatParam) {
        params.delete('openChat');
        const nextQs = params.toString();
        const nextUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
      }

      const cfg = readStoredNotifConfig();

      if (!isNativeAndroid()) {
        // Web-only Versity Mode combines both Stay in Chat & Direct Open + Direct Open Chat on App Launch
        if (cfg.versityMode) {
          enterChatIfUnlocked();
        }
        return;
      }

      const shouldOpenFromLaunch = !fromNotificationEvent && Boolean(cfg.openChatOnLaunch);
      const shouldOpenFromNotif =
        (fromNotificationEvent || pendingNative) && Boolean(cfg.stayInChat);

      if (shouldOpenFromLaunch || shouldOpenFromNotif) {
        enterChatIfUnlocked();
      }
    };

    // Check APK cold-start launch preference or pending notification intent
    tryOpenChatOnLaunchOrNotification(false);

    const onOpenChatEvent = () => tryOpenChatOnLaunchOrNotification(true);
    const onNativeResume = () => {
      if (!isNativeAndroid()) return;
      const pendingNative = consumeNativePendingOpenChat();
      const cfg = readStoredNotifConfig();
      if ((pendingNative && cfg.stayInChat) || cfg.openChatOnLaunch) {
        enterChatIfUnlocked();
      }
    };

    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data && (ev.data as { type?: string }).type === 'OPEN_CHAT_FROM_NOTIFICATION') {
        onOpenChatEvent();
      }
    };

    window.addEventListener('ludostar:open-chat-from-notification', onOpenChatEvent);
    window.addEventListener('ludostar:native-resume', onNativeResume);
    navigator.serviceWorker?.addEventListener('message', onSwMessage);

    return () => {
      window.removeEventListener('ludostar:open-chat-from-notification', onOpenChatEvent);
      window.removeEventListener('ludostar:native-resume', onNativeResume);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
    };
  }, []);

  // Return to Ludo Star Home on background/exit when Private Chat is open (unless APK stayInChat/openChatOnLaunch or Web Versity Mode is ON)
  useEffect(() => {
    const returnToHome = () => {
      const cfg = readStoredNotifConfig();
      if (isNativeAndroid()) {
        if (cfg.stayInChat || cfg.openChatOnLaunch) {
          return;
        }
      } else if (cfg.versityMode) {
        return;
      }
      setShowPinGate(false);
      if (screenRef.current === 'private_chat') {
        setScreen('login');
      }
    };

    const handleVisibilityChange = () => {
      const win = window as Window & {
        __ludostarPickingMedia?: boolean;
        __ludostarAuthInProgress?: boolean;
      };
      if (
        document.visibilityState === 'hidden' &&
        !win.__ludostarPickingMedia &&
        !win.__ludostarAuthInProgress
      ) {
        returnToHome();
      }
    };

    const handlePageHide = () => {
      const win = window as Window & {
        __ludostarPickingMedia?: boolean;
        __ludostarAuthInProgress?: boolean;
      };
      if (!win.__ludostarPickingMedia && !win.__ludostarAuthInProgress) {
        returnToHome();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, []);

  const updateProfile = (next: Partial<UserProfile>) => {
    setProfile((prev) => ({ ...prev, ...next }));
  };

  return (
    <div className="h-[100dvh] w-full overflow-hidden bg-[#12020b] md:flex md:items-center md:justify-center md:p-4">
      <InAppAlertBanner
        alert={globalAlert}
        onDismiss={() => setGlobalAlert(null)}
        onPress={() => {
          setGlobalAlert(null);
          if (isChatPinRequired()) {
            setShowPinGate(true);
          } else {
            setScreen('private_chat');
          }
        }}
      />

      <div className="relative w-full h-full md:h-[min(94dvh,780px)] md:w-full md:max-w-[430px] bg-[#230616] text-white overflow-hidden md:rounded-[32px] md:border md:border-white/15 md:shadow-[0_24px_80px_rgba(0,0,0,0.85)] [transform:translateZ(0)]">
      {screen === 'login' && (
        <LoginScreen
          profile={profile}
          onUpdateProfile={updateProfile}
          onPlay={() => setScreen('lobby')}
          onPlayOffline={(playerCount) => {
            setActiveMode(
              playerCount === 2
                ? '2player_local'
                : playerCount === 3
                ? '3player_local'
                : '4player_local'
            );
            setLudoRoomCode(undefined);
            setGameReturnScreen('login');
            setScreen('game');
          }}
          onJoinLudoCode={(code) => {
            setActiveMode('private_table');
            setLudoRoomCode(code);
            setGameReturnScreen('login');
            setScreen('game');
          }}
          onSecretHoldComplete={() => {
            if (isChatPinRequired()) {
              setShowPinGate(true);
            } else {
              setScreen('private_chat');
            }
          }}
        />
      )}

      {screen === 'lobby' && (
        <LobbyScreen
          profile={profile}
          onUpdateProfile={updateProfile}
          onStartMode={(mode, code) => {
            setActiveMode(mode);
            setLudoRoomCode(code);
            setGameReturnScreen('lobby');
            setScreen('game');
          }}
          onBackToLogin={() => setScreen('login')}
        />
      )}

      {screen === 'game' && (
        <LudoGameScreen
          mode={activeMode}
          roomCode={ludoRoomCode}
          profile={profile}
          onUpdateProfile={updateProfile}
          onExit={() => setScreen(gameReturnScreen)}
        />
      )}

      {screen === 'private_chat' && (
        <ErrorBoundary>
          <PrivateChatRoom
            guestId={profile.guestId}
            onExitToLudo={() => setScreen('login')}
          />
        </ErrorBoundary>
      )}

      {showPinGate && (
        <PinLockModal
          onCancel={() => setShowPinGate(false)}
          onSuccess={() => {
            setShowPinGate(false);
            setScreen('private_chat');
          }}
        />
      )}
      </div>
    </div>
  );
}
