import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Eye,
  Film,
  Gift,
  Menu,
  MessageSquare,
  RotateCcw,
  Smile,
  Trophy,
  X,
} from 'lucide-react';
import { LudoMode, LudoRoomPlayer, PlayerColor, UserProfile } from '../types';
import { PlayerAvatar } from './Avatars';
import { LudoBoard } from './LudoBoard';
import {
  getGlobalTrackIndex,
  getMovableTokenIndices,
  pickSmartBotToken,
  SAFE_GLOBAL_INDICES,
} from '../utils/ludoEngine';
import { soundFX } from '../utils/sound';
import { getFriendlyFirestoreErrorMessage } from '../firebase';
import {
  CloudLudoSnapshot,
  joinCloudLudoRoom,
  sendCloudLudoBubble,
  subscribeCloudLudoRoom,
  syncCloudLudoSnapshot,
} from '../utils/cloudLudo';
import { sanitizeDeviceGuestId } from '../utils/cloudChat';

interface LudoGameScreenProps {
  mode: LudoMode;
  roomCode?: string;
  profile: UserProfile;
  onUpdateProfile: (next: Partial<UserProfile>) => void;
  onExit: () => void;
}

const PLAYER_DEFAULT_NAMES: Record<PlayerColor, string> = {
  red: 'Player 1',
  green: 'Player 2',
  yellow: 'Player 3',
  blue: 'Player 4',
};

const QUICK_EMOJIS = ['😂', '😎', '🔥', '👏', '😭', '🎲'];
const QUICK_CHATS = ['Nice move!', 'Good luck!', 'Roll a 6!', 'Hurry up!', 'Well played!'];

const DieFace: React.FC<{ value: number; rolling: boolean }> = ({ value, rolling }) => {
  const pips: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };
  const active = pips[value] || pips[6];

  return (
    <div
      className={`w-11 h-11 rounded-xl bg-gradient-to-br from-white to-slate-200 border-2 border-slate-300 shadow-inner grid grid-cols-3 grid-rows-3 p-1.5 gap-0.5 ${
        rolling ? 'animate-spin' : ''
      }`}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-center">
          {active.includes(idx) && <span className="w-2 h-2 rounded-full bg-rose-600" />}
        </div>
      ))}
    </div>
  );
};

export const LudoGameScreen: React.FC<LudoGameScreenProps> = ({
  mode,
  roomCode,
  profile,
  onUpdateProfile,
  onExit,
}) => {
  const isTwoPlayer = mode === '2player_bot' || mode === '2player_local';
  const isThreePlayer = mode === '3player_local';
  const isPassAndPlay =
    mode === '2player_local' ||
    mode === '3player_local' ||
    mode === '4player_local' ||
    mode === 'team_friends';
  const isOnlineRoom = mode === 'private_table';
  const isTeamMode = mode === 'team_online' || mode === 'team_friends';

  const [onlinePlayers, setOnlinePlayers] = useState<LudoRoomPlayer[]>([]);
  const [myOnlineColor, setMyOnlineColor] = useState<PlayerColor>('red');
  const myOnlineColorRef = useRef<PlayerColor>('red');
  myOnlineColorRef.current = myOnlineColor;
  const lastBubbleTsRef = useRef<number>(Date.now());
  const rollTimerRef = useRef<number | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  const activeColors = useMemo<PlayerColor[]>(() => {
    if (isTwoPlayer) return ['red', 'yellow'];
    if (isThreePlayer) return ['red', 'green', 'yellow'];
    if (isOnlineRoom) {
      if (onlinePlayers.length <= 2) return ['red', 'yellow'];
      if (onlinePlayers.length === 3) return ['red', 'green', 'yellow'];
    }
    return ['red', 'green', 'yellow', 'blue'];
  }, [isTwoPlayer, isThreePlayer, isOnlineRoom, onlinePlayers.length]);

  const hideTopLeftSeat = isTwoPlayer || (isOnlineRoom && onlinePlayers.length <= 2);
  const hideBottomRightSeat =
    isTwoPlayer || isThreePlayer || (isOnlineRoom && onlinePlayers.length <= 3);

  const [tokens, setTokens] = useState<Record<PlayerColor, number[]>>({
    red: [-1, -1, -1, -1],
    green: [-1, -1, -1, -1],
    yellow: [-1, -1, -1, -1],
    blue: [-1, -1, -1, -1],
  });
  const [turnIndex, setTurnIndex] = useState(0);
  const [diceValue, setDiceValue] = useState(6);
  const [phase, setPhase] = useState<'roll' | 'move' | 'gameover'>('roll');
  const [rolling, setRolling] = useState(false);
  const [movableTokens, setMovableTokens] = useState<number[]>([]);
  const [winner, setWinner] = useState<string | null>(null);
  const [turnTimer, setTurnTimer] = useState(20);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showChatPicker, setShowChatPicker] = useState(false);
  const [showMenuModal, setShowMenuModal] = useState(false);
  const [showWinModal, setShowWinModal] = useState(false);
  const [floatingBubble, setFloatingBubble] = useState<{ text: string; fromBottom: boolean } | null>(null);

  const clearActionTimers = useCallback(() => {
    if (rollTimerRef.current !== null) {
      window.clearTimeout(rollTimerRef.current);
      rollTimerRef.current = null;
    }
    if (bubbleTimerRef.current !== null) {
      window.clearTimeout(bubbleTimerRef.current);
      bubbleTimerRef.current = null;
    }
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearActionTimers();
    };
  }, [clearActionTimers]);

  const flashBanner = useCallback((text: string, durationMs = 1600) => {
    setStatusBanner(text);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setStatusBanner(null);
      bannerTimerRef.current = null;
    }, durationMs);
  }, []);

  const getPlayerName = useCallback(
    (color: PlayerColor) => {
      if (isOnlineRoom) {
        const online = onlinePlayers.find((p) => p.color === color);
        if (online?.playerName) {
          return online.playerName;
        }
        return 'Waiting...';
      }
      const idx = activeColors.indexOf(color);
      const seatLabel = idx >= 0 ? `Player ${idx + 1}` : PLAYER_DEFAULT_NAMES[color];
      return seatLabel;
    },
    [isOnlineRoom, onlinePlayers, activeColors]
  );

  const currentTurnColor = activeColors[turnIndex % activeColors.length];
  const waitingForOpponent = isOnlineRoom && onlinePlayers.length < 2;

  const isHumanTurn = (() => {
    if (waitingForOpponent) return false;
    if (isPassAndPlay) return true;
    if (isOnlineRoom) return currentTurnColor === myOnlineColor;
    // vs Bot: Red is user, others bots
    return currentTurnColor === 'red';
  })();

  const showBubble = useCallback((text: string, fromBottom: boolean) => {
    setFloatingBubble({ text, fromBottom });
    if (bubbleTimerRef.current !== null) {
      window.clearTimeout(bubbleTimerRef.current);
    }
    bubbleTimerRef.current = window.setTimeout(() => {
      setFloatingBubble(null);
      bubbleTimerRef.current = null;
    }, 2400);
  }, []);

  // Connect Cloud Firestore real-time room if Private Table (works inside APK & browser)
  useEffect(() => {
    if (!isOnlineRoom || !roomCode) return;
    let active = true;
    let unsubscribe: (() => void) | null = null;
    const cleanMyId = sanitizeDeviceGuestId(profile.guestId);

    const applySnapshot = (snap: CloudLudoSnapshot) => {
      setTokens(snap.tokens);
      setTurnIndex(snap.turnIndex);
      setDiceValue(snap.diceValue);
      setPhase(snap.phase);
      setMovableTokens(snap.movableTokens || []);
      setWinner(snap.winner || null);
    };

    joinCloudLudoRoom({
      roomCode,
      playerId: cleanMyId,
      playerName: profile.name,
      avatarId: profile.avatarId,
    })
      .then((joined) => {
        if (!active) return;
        setOnlinePlayers(joined.players);
        setMyOnlineColor(joined.myColor);
        applySnapshot(joined.snapshot);

        unsubscribe = subscribeCloudLudoRoom(
          roomCode,
          (state) => {
            if (!active) return;
            setOnlinePlayers(state.players);
            const me = state.players.find((p) => p.playerId === cleanMyId);
            if (me) setMyOnlineColor(me.color);
            applySnapshot(state.snapshot);

            if (state.bubble && state.bubble.ts > lastBubbleTsRef.current) {
              lastBubbleTsRef.current = state.bubble.ts;
              if (state.bubble.senderId !== cleanMyId) {
                showBubble(
                  state.bubble.text,
                  state.bubble.color === (me?.color || myOnlineColorRef.current)
                );
              }
            }
          },
          () => {
            if (active) {
              setStatusBanner('Reconnecting room...');
            }
          }
        );
      })
      .catch((err) => {
        if (active) {
          setStatusBanner(getFriendlyFirestoreErrorMessage(err, 'Could not connect to online table.'));
        }
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [isOnlineRoom, roomCode, profile.guestId, profile.name, profile.avatarId, showBubble]);

  const syncOnlineSnapshot = useCallback(
    (snapshot: CloudLudoSnapshot) => {
      if (isOnlineRoom && roomCode) {
        void syncCloudLudoSnapshot(roomCode, snapshot).catch(() => {});
      }
    },
    [isOnlineRoom, roomCode]
  );

  const advanceTurn = useCallback(
    (nextTokens: Record<PlayerColor, number[]>, nextDice: number, keepTurn: boolean) => {
      const nextTurnIndex = keepTurn ? turnIndex : (turnIndex + 1) % activeColors.length;
      setTurnIndex(nextTurnIndex);
      setPhase('roll');
      setMovableTokens([]);
      setTurnTimer(20);
      syncOnlineSnapshot({
        tokens: nextTokens,
        turnIndex: nextTurnIndex,
        diceValue: nextDice,
        phase: 'roll',
        movableTokens: [],
        winner: null,
      });
    },
    [turnIndex, activeColors.length, syncOnlineSnapshot]
  );

  const executeTokenMove = useCallback(
    (color: PlayerColor, tokenIdx: number, rolledDice: number) => {
      const curProg = tokens[color][tokenIdx];
      const nextProg = curProg === -1 ? 0 : curProg + rolledDice;
      const nextTokens: Record<PlayerColor, number[]> = {
        red: [...tokens.red],
        green: [...tokens.green],
        yellow: [...tokens.yellow],
        blue: [...tokens.blue],
      };
      nextTokens[color][tokenIdx] = nextProg;

      let captured = false;
      const landedGlobal = getGlobalTrackIndex(color, nextProg);
      if (landedGlobal !== null && !SAFE_GLOBAL_INDICES.has(landedGlobal)) {
        for (const other of activeColors) {
          if (other === color) continue;
          if (
            isTeamMode &&
            ((color === 'red' && other === 'yellow') ||
              (color === 'yellow' && other === 'red') ||
              (color === 'green' && other === 'blue') ||
              (color === 'blue' && other === 'green'))
          ) {
            continue;
          }
          nextTokens[other] = nextTokens[other].map((p) => {
            const og = getGlobalTrackIndex(other, p);
            if (og === landedGlobal) {
              captured = true;
              return -1;
            }
            return p;
          });
        }
      }

      if (captured) {
        soundFX.playCapture();
        flashBanner('Captured! Bonus roll!', 1600);
      } else if (nextProg === 56) {
        soundFX.playHome();
        flashBanner('Token reached Home! Bonus roll!', 1600);
      } else {
        soundFX.playStep();
      }

      // Check victory
      const allHome = nextTokens[color].every((p) => p === 56);
      if (allHome) {
        soundFX.playWin();
        const winName = getPlayerName(color);
        setTokens(nextTokens);
        setWinner(winName);
        setPhase('gameover');
        const mySeatColor = isOnlineRoom ? myOnlineColor : 'red';
        if (color === mySeatColor) {
          onUpdateProfile({
            coins: profile.coins + 400,
            stars: Math.min(profile.maxStars, profile.stars + 3),
          });
        }
        syncOnlineSnapshot({
          tokens: nextTokens,
          turnIndex,
          diceValue: rolledDice,
          phase: 'gameover',
          movableTokens: [],
          winner: winName,
        });
        return;
      }

      setTokens(nextTokens);
      const bonusRoll = rolledDice === 6 || captured || nextProg === 56;
      advanceTurn(nextTokens, rolledDice, bonusRoll);
    },
    [
      tokens,
      activeColors,
      isTeamMode,
      getPlayerName,
      flashBanner,
      profile.coins,
      profile.stars,
      profile.maxStars,
      onUpdateProfile,
      turnIndex,
      advanceTurn,
      syncOnlineSnapshot,
      isOnlineRoom,
      myOnlineColor,
    ]
  );

  const performRoll = useCallback(
    (forceRoll = false) => {
      if (waitingForOpponent || rolling || (!forceRoll && phase !== 'roll')) return;
      setRolling(true);
      soundFX.playDiceRoll();

      const rolled = Math.floor(Math.random() * 6) + 1;
      if (rollTimerRef.current !== null) {
        window.clearTimeout(rollTimerRef.current);
      }
      rollTimerRef.current = window.setTimeout(() => {
        rollTimerRef.current = null;
        setRolling(false);
        setDiceValue(rolled);

        const valid = getMovableTokenIndices(tokens[currentTurnColor], rolled);
        if (valid.length === 0) {
          flashBanner('No valid moves', 1000);
          advanceTurn(tokens, rolled, false);
        } else {
          setPhase('move');
          setMovableTokens(valid);
          setTurnTimer(20);
          syncOnlineSnapshot({
            tokens,
            turnIndex,
            diceValue: rolled,
            phase: 'move',
            movableTokens: valid,
            winner: null,
          });
        }
      }, 340);
    },
    [
      waitingForOpponent,
      rolling,
      phase,
      tokens,
      currentTurnColor,
      flashBanner,
      advanceTurn,
      syncOnlineSnapshot,
      turnIndex,
    ]
  );

  // Bot automation
  useEffect(() => {
    if (phase === 'gameover' || isHumanTurn || isOnlineRoom) return;

    if (phase === 'roll' && !rolling) {
      const t = setTimeout(() => {
        performRoll();
      }, 650);
      return () => clearTimeout(t);
    }

    if (phase === 'move' && movableTokens.length > 0) {
      const t = setTimeout(() => {
        const chosen = pickSmartBotToken(
          currentTurnColor,
          tokens,
          activeColors,
          diceValue,
          isTeamMode
        );
        if (chosen >= 0) {
          executeTokenMove(currentTurnColor, chosen, diceValue);
        }
      }, 650);
      return () => clearTimeout(t);
    }
  }, [
    phase,
    isHumanTurn,
    isOnlineRoom,
    rolling,
    movableTokens,
    currentTurnColor,
    tokens,
    activeColors,
    diceValue,
    isTeamMode,
    performRoll,
    executeTokenMove,
  ]);

  // Turn countdown timer
  useEffect(() => {
    if (phase === 'gameover' || rolling || waitingForOpponent) return;
    const id = window.setInterval(() => {
      setTurnTimer((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase, rolling, waitingForOpponent]);

  // Auto-roll or auto-move when human turn timer reaches 0
  useEffect(() => {
    if (turnTimer !== 0 || phase === 'gameover' || rolling || waitingForOpponent) return;
    if (!isHumanTurn) return;
    if (isOnlineRoom && currentTurnColor !== myOnlineColor) return;

    if (phase === 'roll') {
      performRoll();
    } else if (phase === 'move') {
      if (movableTokens.length > 0) {
        const smartIdx = pickSmartBotToken(
          currentTurnColor,
          tokens,
          activeColors,
          diceValue,
          isTeamMode
        );
        const chosen = movableTokens.includes(smartIdx) ? smartIdx : movableTokens[0];
        executeTokenMove(currentTurnColor, chosen, diceValue);
      } else {
        advanceTurn(tokens, diceValue, false);
      }
    }
  }, [
    turnTimer,
    phase,
    rolling,
    waitingForOpponent,
    isHumanTurn,
    isOnlineRoom,
    currentTurnColor,
    myOnlineColor,
    performRoll,
    movableTokens,
    tokens,
    activeColors,
    diceValue,
    isTeamMode,
    executeTokenMove,
    advanceTurn,
  ]);

  const handleReroll = () => {
    if (!isHumanTurn || phase !== 'move' || profile.gems < 2) return;
    onUpdateProfile({ gems: profile.gems - 2 });
    setPhase('roll');
    setMovableTokens([]);
    performRoll(true);
  };

  const resetMatch = () => {
    clearActionTimers();
    setRolling(false);
    setStatusBanner(null);
    setFloatingBubble(null);
    const freshTokens: Record<PlayerColor, number[]> = {
      red: [-1, -1, -1, -1],
      green: [-1, -1, -1, -1],
      yellow: [-1, -1, -1, -1],
      blue: [-1, -1, -1, -1],
    };
    setTokens(freshTokens);
    setTurnIndex(0);
    setDiceValue(6);
    setPhase('roll');
    setMovableTokens([]);
    setWinner(null);
    setTurnTimer(20);
    syncOnlineSnapshot({
      tokens: freshTokens,
      turnIndex: 0,
      diceValue: 6,
      phase: 'roll',
      movableTokens: [],
      winner: null,
    });
  };

  const topOpponentColor: PlayerColor = 'yellow';
  const topOpponentName = getPlayerName(topOpponentColor);

  const sendReaction = (emoji: string | undefined, text: string | undefined) => {
    const payloadText = emoji || text || '';
    showBubble(payloadText, true);
    if (isOnlineRoom && roomCode && payloadText) {
      lastBubbleTsRef.current = Date.now();
      void sendCloudLudoBubble({
        roomCode,
        text: payloadText,
        color: myOnlineColor,
        senderId: profile.guestId,
      });
    }
    setShowEmojiPicker(false);
    setShowChatPicker(false);
  };

  return (
    <div
      className="relative w-full h-full min-h-0 flex flex-col justify-between bg-[#370c22] text-white overflow-hidden select-none"
      style={{
        backgroundImage:
          'radial-gradient(circle at 50% 45%, rgba(92,20,58,0.65) 0%, rgba(42,8,26,0.98) 100%)',
      }}
    >
      {/* Top Bar matching Screenshot 3 */}
      <header className="shrink-0 flex items-center justify-between px-2.5 py-1.5 pt-[max(0.45rem,env(safe-area-inset-top))] z-20">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowMenuModal(true)}
            aria-label="Game Menu"
            className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/15 flex items-center justify-center"
          >
            <Menu className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowWinModal(true)}
            className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/15 flex flex-col items-center justify-center text-[8px] font-display font-bold"
          >
            <Trophy className="w-3.5 h-3.5 text-amber-300" />
            <span>WIN</span>
          </button>
          <div className="relative w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center">
            <Eye className="w-4 h-4 text-white/80" />
            <span className="absolute -top-1 -right-1 px-1 rounded bg-rose-600 text-[9px] font-mono-num font-bold">
              {isOnlineRoom ? onlinePlayers.length || 0 : activeColors.length}
            </span>
          </div>
        </div>

        {roomCode && (
          <div className="px-2 py-0.5 rounded-lg bg-black/35 border border-white/15 font-mono-num text-[11px] font-bold tracking-wider">
            Room: {roomCode}
          </div>
        )}

        <div className="flex items-center gap-1.5 bg-black/45 border border-white/15 rounded-full pl-2 pr-2.5 py-1">
          <span className="w-3.5 h-3.5 rotate-45 bg-gradient-to-br from-emerald-300 to-green-600 rounded-[2px]" />
          <span className="font-mono-num text-xs font-bold">{profile.gems}</span>
        </div>
      </header>

      {/* Center Stage: Opponent + Ludo Board + Player */}
      <main className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-evenly px-2.5 max-w-md mx-auto w-full relative">
        {/* Top Players Row: Green (Top-Left) & Yellow (Top-Right) */}
        <div className="w-full flex items-end justify-between mb-1 px-1 min-h-[60px] shrink-0">
          {/* Top-Left: Green (3/4-player mode) */}
          {!hideTopLeftSeat ? (
            <div className="flex items-end gap-2">
              <div className="flex flex-col items-start">
                <div className="relative flex items-center justify-center">
                  <PlayerAvatar avatarId={2} size={42} />
                  {currentTurnColor === 'green' && (
                    <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none">
                      <circle
                        cx="32"
                        cy="32"
                        r="29"
                        fill="none"
                        stroke="#22c55e"
                        strokeWidth="4"
                        strokeDasharray={2 * Math.PI * 29}
                        strokeDashoffset={2 * Math.PI * 29 * (1 - turnTimer / 20)}
                      />
                    </svg>
                  )}
                </div>
                <span className="text-[11px] font-semibold text-emerald-200 mt-1 max-w-[82px] truncate">
                  {getPlayerName('green')}
                </span>
              </div>

              {/* Dice beside Green when it is Green's turn */}
              {currentTurnColor === 'green' && (
                <div className="flex items-center gap-1.5 mb-4">
                  <div className="relative flex flex-col items-center">
                    {isHumanTurn && phase === 'roll' && (
                      <div className="absolute -top-7 animate-bounce pointer-events-none">
                        <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shadow-lg border border-lime-200">
                          <ArrowDown className="w-3.5 h-3.5 text-white stroke-[3]" />
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={!isHumanTurn || phase !== 'roll' || rolling}
                      onClick={() => performRoll()}
                      aria-label="Roll Dice"
                      className="p-1.5 rounded-2xl border-2 bg-[#0c4a21] border-emerald-400 shadow-[0_0_16px_rgba(52,211,153,0.45)] active:scale-95 transition"
                    >
                      <DieFace value={diceValue} rolling={rolling} />
                    </button>
                  </div>
                  {isHumanTurn && (
                    <button
                      onClick={handleReroll}
                      disabled={phase !== 'move' || profile.gems < 2}
                      className="flex flex-col items-center gap-0.5 disabled:opacity-35 active:scale-95 transition"
                      title="Re-roll dice (2 Gems)"
                    >
                      <div className="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center">
                        <RotateCcw className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-[10px] font-mono-num font-bold text-emerald-300">💎2</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div />
          )}

          {/* Top-Right: Yellow */}
          <div className="flex items-end gap-2">
            {/* Dice beside Yellow on the left side when it is Yellow's turn */}
            {currentTurnColor === 'yellow' && (
              <div className="flex items-center gap-1.5 mb-4">
                {isHumanTurn && (
                  <button
                    onClick={handleReroll}
                    disabled={phase !== 'move' || profile.gems < 2}
                    className="flex flex-col items-center gap-0.5 disabled:opacity-35 active:scale-95 transition"
                    title="Re-roll dice (2 Gems)"
                  >
                    <div className="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-[10px] font-mono-num font-bold text-emerald-300">💎2</span>
                  </button>
                )}
                <div className="relative flex flex-col items-center">
                  {isHumanTurn && phase === 'roll' && (
                    <div className="absolute -top-7 animate-bounce pointer-events-none">
                      <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shadow-lg border border-lime-200">
                        <ArrowDown className="w-3.5 h-3.5 text-white stroke-[3]" />
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!isHumanTurn || phase !== 'roll' || rolling}
                    onClick={() => performRoll()}
                    aria-label="Roll Dice"
                    className="p-1.5 rounded-2xl border-2 bg-[#5c4207] border-amber-400 shadow-[0_0_16px_rgba(250,204,21,0.45)] active:scale-95 transition"
                  >
                    <DieFace value={diceValue} rolling={rolling} />
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col items-end">
              <div className="relative flex items-center justify-center">
                <PlayerAvatar avatarId={1} size={44} />
                {currentTurnColor === 'yellow' && (
                  <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none">
                    <circle
                      cx="32"
                      cy="32"
                      r="29"
                      fill="none"
                      stroke="#22c55e"
                      strokeWidth="4"
                      strokeDasharray={2 * Math.PI * 29}
                      strokeDashoffset={2 * Math.PI * 29 * (1 - turnTimer / 20)}
                    />
                  </svg>
                )}
                <span className="absolute -top-1 -left-2 w-5 h-5 rounded-full bg-black/65 border border-white/20 flex items-center justify-center">
                  <Gift className="w-3 h-3 text-amber-300" />
                </span>
              </div>
              <span className="text-[11px] font-semibold text-amber-100 mt-1 max-w-[96px] truncate">
                {topOpponentName}
              </span>
            </div>
          </div>
        </div>

        {/* Floating Bubble / Status Banner */}
        {(statusBanner || waitingForOpponent) && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-xl bg-black/85 border border-amber-400/60 text-amber-200 text-xs font-bold shadow-lg whitespace-nowrap">
            {statusBanner || `Waiting for friend to join room ${roomCode || ''}...`}
          </div>
        )}
        {floatingBubble && (
          <div
            className={`absolute ${
              floatingBubble.fromBottom ? 'bottom-24 left-12' : 'top-20 right-12'
            } z-40 px-3 py-1.5 rounded-2xl bg-white text-slate-900 font-bold text-sm shadow-xl`}
          >
            {floatingBubble.text}
          </div>
        )}

        {/* 15x15 Ludo Board */}
        <LudoBoard
          tokens={tokens}
          activeColors={activeColors}
          currentTurn={currentTurnColor}
          movableTokens={isHumanTurn ? movableTokens : []}
          onTokenClick={(color, idx) => {
            if (isHumanTurn && phase === 'move' && color === currentTurnColor) {
              executeTokenMove(color, idx, diceValue);
            }
          }}
        />

        {/* Bottom Players Row: Red (Bottom-Left) & Blue (Bottom-Right) */}
        <div className="w-full flex items-start justify-between mt-1 px-1 min-h-[60px] shrink-0">
          {/* Bottom-Left: Red (Player) */}
          <div className="flex items-center gap-2">
            <div className="flex flex-col items-start">
              <span className="text-[11px] font-semibold text-white/95 mb-0.5 max-w-[90px] truncate">
                {getPlayerName('red')}
              </span>
              <div className="relative flex items-center justify-center">
                <PlayerAvatar avatarId={profile.avatarId} size={44} />
                {currentTurnColor === 'red' && (
                  <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none">
                    <circle
                      cx="32"
                      cy="32"
                      r="29"
                      fill="none"
                      stroke="#22c55e"
                      strokeWidth="4"
                      strokeDasharray={2 * Math.PI * 29}
                      strokeDashoffset={2 * Math.PI * 29 * (1 - turnTimer / 20)}
                    />
                  </svg>
                )}
              </div>
            </div>

            {/* Dice beside Red when it is Red's turn */}
            {currentTurnColor === 'red' && (
              <div className="flex items-center gap-2 mt-3">
                <div className="relative flex flex-col items-center">
                  {isHumanTurn && phase === 'roll' && (
                    <div className="absolute -top-7 animate-bounce pointer-events-none">
                      <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shadow-lg border border-lime-200">
                        <ArrowDown className="w-3.5 h-3.5 text-white stroke-[3]" />
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!isHumanTurn || phase !== 'roll' || rolling}
                    onClick={() => performRoll()}
                    aria-label="Roll Dice"
                    className="p-1.5 rounded-2xl border-2 bg-[#6b1420] border-rose-500 shadow-[0_0_16px_rgba(244,63,94,0.45)] active:scale-95 transition"
                  >
                    <DieFace value={diceValue} rolling={rolling} />
                  </button>
                </div>

                {isHumanTurn && (
                  <button
                    onClick={handleReroll}
                    disabled={phase !== 'move' || profile.gems < 2}
                    className="flex flex-col items-center gap-0.5 disabled:opacity-40 active:scale-95 transition"
                    title="Re-roll dice (2 Gems)"
                  >
                    <div className="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-[10px] font-mono-num font-bold text-emerald-300">
                      💎2
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bottom-Right: Blue (4-player mode only) */}
          {!hideBottomRightSeat && (
            <div className="flex items-center gap-2">
              {/* Dice beside Blue on the left side when it is Blue's turn */}
              {currentTurnColor === 'blue' && (
                <div className="flex items-center gap-1.5 mt-3">
                  {isHumanTurn && (
                    <button
                      onClick={handleReroll}
                      disabled={phase !== 'move' || profile.gems < 2}
                      className="flex flex-col items-center gap-0.5 disabled:opacity-35 active:scale-95 transition"
                      title="Re-roll dice (2 Gems)"
                    >
                      <div className="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center">
                        <RotateCcw className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-[10px] font-mono-num font-bold text-emerald-300">💎2</span>
                    </button>
                  )}
                  <div className="relative flex flex-col items-center">
                    {isHumanTurn && phase === 'roll' && (
                      <div className="absolute -top-7 animate-bounce pointer-events-none">
                        <div className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shadow-lg border border-lime-200">
                          <ArrowDown className="w-3.5 h-3.5 text-white stroke-[3]" />
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={!isHumanTurn || phase !== 'roll' || rolling}
                      onClick={() => performRoll()}
                      aria-label="Roll Dice"
                      className="p-1.5 rounded-2xl border-2 bg-[#0e3266] border-sky-400 shadow-[0_0_16px_rgba(56,189,248,0.45)] active:scale-95 transition"
                    >
                      <DieFace value={diceValue} rolling={rolling} />
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-col items-end">
                <span className="text-[11px] font-semibold text-sky-200 mb-0.5 max-w-[82px] truncate">
                  {getPlayerName('blue')}
                </span>
                <div className="relative flex items-center justify-center">
                  <PlayerAvatar avatarId={3} size={42} />
                  {currentTurnColor === 'blue' && (
                    <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none">
                      <circle
                        cx="32"
                        cy="32"
                        r="29"
                        fill="none"
                        stroke="#22c55e"
                        strokeWidth="4"
                        strokeDasharray={2 * Math.PI * 29}
                        strokeDashoffset={2 * Math.PI * 29 * (1 - turnTimer / 20)}
                      />
                    </svg>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Bottom Action Bar: EMOJI, CHAT, GET 3 Gems */}
      <footer className="shrink-0 relative z-20 flex items-center justify-between px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] max-w-md mx-auto w-full">
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setShowEmojiPicker((v) => !v);
              setShowChatPicker(false);
            }}
            className="px-4 h-10 rounded-xl bg-white/15 hover:bg-white/20 font-display font-bold text-xs flex items-center gap-1.5"
          >
            <Smile className="w-4 h-4 text-amber-300" />
            EMOJI
          </button>
          <button
            onClick={() => {
              setShowChatPicker((v) => !v);
              setShowEmojiPicker(false);
            }}
            className="px-4 h-10 rounded-xl bg-white/15 hover:bg-white/20 font-display font-bold text-xs flex items-center gap-1.5"
          >
            <MessageSquare className="w-4 h-4 text-sky-300" />
            CHAT
          </button>
        </div>

        <button
          onClick={() => {
            onUpdateProfile({ gems: profile.gems + 3 });
            flashBanner('+3 Gems claimed!', 1500);
          }}
          className="px-3.5 h-10 rounded-xl bg-white/15 hover:bg-white/20 font-display font-bold text-xs flex items-center gap-1.5"
        >
          <Film className="w-4 h-4 text-emerald-300" />
          <span>GET</span>
          <span className="text-emerald-300 font-mono-num">💎 3</span>
        </button>

        {/* Emoji Picker Popover */}
        {showEmojiPicker && (
          <div className="absolute bottom-16 left-3 bg-[#240615] border border-white/20 rounded-2xl p-2 flex gap-1.5 shadow-2xl">
            {QUICK_EMOJIS.map((em) => (
              <button
                key={em}
                onClick={() => sendReaction(em, undefined)}
                className="w-10 h-10 rounded-xl hover:bg-white/10 text-xl flex items-center justify-center"
              >
                {em}
              </button>
            ))}
          </div>
        )}

        {/* Quick Chat Popover */}
        {showChatPicker && (
          <div className="absolute bottom-16 left-3 bg-[#240615] border border-white/20 rounded-2xl p-2 flex flex-col gap-1 shadow-2xl w-48">
            {QUICK_CHATS.map((phrase) => (
              <button
                key={phrase}
                onClick={() => sendReaction(undefined, phrase)}
                className="px-3 py-2 rounded-xl hover:bg-white/10 text-left text-xs font-medium"
              >
                {phrase}
              </button>
            ))}
          </div>
        )}
      </footer>

      {/* Pause / Menu Modal */}
      {showMenuModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#3c0b24] border border-white/15 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg">Match Menu</h3>
              <button
                onClick={() => setShowMenuModal(false)}
                className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <button
              onClick={() => {
                setShowMenuModal(false);
                resetMatch();
              }}
              className="w-full h-11 rounded-xl bg-amber-500 text-amber-950 font-display font-bold text-sm"
            >
              Restart Match
            </button>
            <button
              onClick={onExit}
              className="w-full h-11 rounded-xl bg-rose-600 font-display font-bold text-sm"
            >
              Leave Match
            </button>
          </div>
        </div>
      )}

      {/* Win Info Modal */}
      {showWinModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#3c0b24] border border-amber-400/30 p-5 space-y-3 text-center">
            <Trophy className="w-10 h-10 text-amber-400 mx-auto" />
            <h3 className="font-display font-bold text-lg">Match Prize</h3>
            <p className="text-sm text-white/80">Win this match to earn +400 Coins and +3 Stars!</p>
            <button
              onClick={() => setShowWinModal(false)}
              className="w-full h-10 rounded-xl bg-white/15 font-display font-bold text-sm"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Game Over Victory Modal */}
      {phase === 'gameover' && winner && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#3c0b24] border-2 border-amber-400 p-6 text-center space-y-4 shadow-2xl">
            <Trophy className="w-14 h-14 text-amber-300 mx-auto" />
            <h2 className="font-display font-black text-2xl text-amber-300">{winner} Wins!</h2>
            <p className="text-xs text-white/80">All 4 tokens safely reached the center home.</p>
            <div className="flex flex-col gap-2">
              <button
                onClick={resetMatch}
                className="w-full h-12 rounded-xl bg-gradient-to-b from-[#9ce623] to-[#4fa000] font-display font-bold text-base"
              >
                Play Again
              </button>
              <button
                onClick={onExit}
                className="w-full h-11 rounded-xl bg-white/15 font-display font-bold text-sm"
              >
                Back to Lobby
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
