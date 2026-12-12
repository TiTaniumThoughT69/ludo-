import {
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { LudoRoomPlayer, PlayerColor } from '../types';
import { normalizeChannelCode, sanitizeDeviceGuestId } from './cloudChat';

const LUDO_COLOR_POOL: PlayerColor[] = ['red', 'yellow', 'green', 'blue'];

export interface CloudLudoSnapshot {
  tokens: Record<PlayerColor, number[]>;
  turnIndex: number;
  diceValue: number;
  phase: 'roll' | 'move' | 'gameover';
  movableTokens: number[];
  winner: string | null;
}

export interface CloudLudoRoomState {
  roomCode: string;
  players: LudoRoomPlayer[];
  snapshot: CloudLudoSnapshot;
  bubble?: {
    text: string;
    color: PlayerColor;
    senderId: string;
    ts: number;
  };
}

const DEFAULT_TOKENS: Record<PlayerColor, number[]> = {
  red: [-1, -1, -1, -1],
  green: [-1, -1, -1, -1],
  yellow: [-1, -1, -1, -1],
  blue: [-1, -1, -1, -1],
};

function sanitizeTokens(raw: unknown): Record<PlayerColor, number[]> {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<PlayerColor, unknown>>;
  const fixRow = (arr: unknown): number[] => {
    if (!Array.isArray(arr) || arr.length !== 4) return [-1, -1, -1, -1];
    return arr.map((v) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= -1 && n <= 56 ? n : -1;
    });
  };
  return {
    red: fixRow(src.red),
    green: fixRow(src.green),
    yellow: fixRow(src.yellow),
    blue: fixRow(src.blue),
  };
}

function sanitizePlayers(rawPlayers: unknown): LudoRoomPlayer[] {
  if (!Array.isArray(rawPlayers)) return [];
  return rawPlayers
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .slice(0, 4)
    .map((p) => {
      const colorCandidate = String(p.color || 'red');
      const color: PlayerColor =
        colorCandidate === 'red' ||
        colorCandidate === 'green' ||
        colorCandidate === 'yellow' ||
        colorCandidate === 'blue'
          ? colorCandidate
          : 'red';
      return {
        playerId: sanitizeDeviceGuestId(String(p.playerId || 'player')),
        playerName: String(p.playerName || 'Player').trim().slice(0, 24) || 'Player',
        avatarId: Number.isFinite(Number(p.avatarId)) ? Math.max(0, Math.min(20, Math.floor(Number(p.avatarId)))) : 0,
        color,
        connected: true,
      };
    });
}

export async function joinCloudLudoRoom(params: {
  roomCode: string;
  playerId: string;
  playerName: string;
  avatarId: number;
}): Promise<{ players: LudoRoomPlayer[]; myColor: PlayerColor; snapshot: CloudLudoSnapshot }> {
  const code = normalizeChannelCode(params.roomCode);
  const cleanId = sanitizeDeviceGuestId(params.playerId);
  const cleanName = params.playerName.trim().slice(0, 24) || 'Player';
  const cleanAvatar = Number.isFinite(params.avatarId) ? Math.max(0, Math.min(20, Math.floor(params.avatarId))) : 0;

  if (code.length < 2) {
    throw new Error('Table code must be at least 2 characters.');
  }

  const roomRef = doc(db, 'ludoRooms', code);
  const path = `ludoRooms/${code}`;

  try {
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);

      if (!snap.exists()) {
        const firstPlayer: LudoRoomPlayer = {
          playerId: cleanId,
          playerName: cleanName,
          avatarId: cleanAvatar,
          color: 'red',
          connected: true,
        };
        const initialSnapshot: CloudLudoSnapshot = {
          tokens: {
            red: [-1, -1, -1, -1],
            green: [-1, -1, -1, -1],
            yellow: [-1, -1, -1, -1],
            blue: [-1, -1, -1, -1],
          },
          turnIndex: 0,
          diceValue: 6,
          phase: 'roll',
          movableTokens: [],
          winner: null,
        };

        tx.set(roomRef, {
          roomCode: code,
          createdBy: cleanId,
          playerIds: [cleanId],
          players: [
            {
              playerId: firstPlayer.playerId,
              playerName: firstPlayer.playerName,
              avatarId: firstPlayer.avatarId,
              color: firstPlayer.color,
            },
          ],
          tokens: initialSnapshot.tokens,
          turnIndex: 0,
          diceValue: 6,
          phase: 'roll',
          movableTokens: [],
          winner: '',
          bubbleText: '',
          bubbleColor: 'red',
          bubbleSenderId: '',
          bubbleTs: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return { players: [firstPlayer], myColor: 'red' as PlayerColor, snapshot: initialSnapshot };
      }

      const data = snap.data();
      const existingPlayers = sanitizePlayers(data.players);
      const existingIds: string[] = Array.isArray(data.playerIds)
        ? data.playerIds.map((id) => sanitizeDeviceGuestId(String(id)))
        : existingPlayers.map((p) => p.playerId);

      const alreadyIdx = existingPlayers.findIndex((p) => p.playerId === cleanId);
      let nextPlayers = [...existingPlayers];
      let nextIds = [...existingIds];
      let assignedColor: PlayerColor = 'red';

      if (alreadyIdx >= 0) {
        assignedColor = existingPlayers[alreadyIdx].color;
        nextPlayers[alreadyIdx] = {
          ...existingPlayers[alreadyIdx],
          playerName: cleanName,
          avatarId: cleanAvatar,
          connected: true,
        };
      } else if (existingIds.length < 4) {
        const usedColors = new Set(existingPlayers.map((p) => p.color));
        assignedColor = LUDO_COLOR_POOL.find((c) => !usedColors.has(c)) || 'red';
        const joined: LudoRoomPlayer = {
          playerId: cleanId,
          playerName: cleanName,
          avatarId: cleanAvatar,
          color: assignedColor,
          connected: true,
        };
        nextPlayers.push(joined);
        nextIds = Array.from(new Set([...existingIds, cleanId])).slice(0, 4);
      } else {
        // Room already has 4 players: keep spectator/first view without failing
        assignedColor = existingPlayers[0]?.color || 'red';
      }

      if (alreadyIdx >= 0 || existingIds.length < 4) {
        tx.update(roomRef, {
          playerIds: nextIds,
          players: nextPlayers.map((p) => ({
            playerId: p.playerId,
            playerName: p.playerName,
            avatarId: p.avatarId,
            color: p.color,
          })),
          updatedAt: serverTimestamp(),
        });
      }

      const snapshot: CloudLudoSnapshot = {
        tokens: sanitizeTokens(data.tokens),
        turnIndex: typeof data.turnIndex === 'number' ? data.turnIndex : 0,
        diceValue: typeof data.diceValue === 'number' ? Math.max(1, Math.min(6, data.diceValue)) : 6,
        phase: data.phase === 'move' || data.phase === 'gameover' ? data.phase : 'roll',
        movableTokens: Array.isArray(data.movableTokens)
          ? data.movableTokens.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 3).slice(0, 4)
          : [],
        winner: typeof data.winner === 'string' && data.winner ? data.winner : null,
      };

      return { players: nextPlayers, myColor: assignedColor, snapshot };
    });

    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeCloudLudoRoom(
  roomCode: string,
  onUpdate: (state: CloudLudoRoomState) => void,
  onError?: (err: unknown) => void
): () => void {
  const code = normalizeChannelCode(roomCode);
  return onSnapshot(
    doc(db, 'ludoRooms', code),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      const players = sanitizePlayers(d.players);
      const snapshot: CloudLudoSnapshot = {
        tokens: sanitizeTokens(d.tokens || DEFAULT_TOKENS),
        turnIndex: typeof d.turnIndex === 'number' ? d.turnIndex : 0,
        diceValue: typeof d.diceValue === 'number' ? Math.max(1, Math.min(6, d.diceValue)) : 6,
        phase: d.phase === 'move' || d.phase === 'gameover' ? d.phase : 'roll',
        movableTokens: Array.isArray(d.movableTokens)
          ? d.movableTokens.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 3).slice(0, 4)
          : [],
        winner: typeof d.winner === 'string' && d.winner ? d.winner : null,
      };

      const bubbleTs = typeof d.bubbleTs === 'number' ? d.bubbleTs : 0;
      const bubbleText = typeof d.bubbleText === 'string' ? d.bubbleText : '';
      const rawColor = String(d.bubbleColor || 'red');
      const bubbleColor: PlayerColor =
        rawColor === 'red' || rawColor === 'green' || rawColor === 'yellow' || rawColor === 'blue'
          ? rawColor
          : 'red';

      onUpdate({
        roomCode: code,
        players,
        snapshot,
        bubble:
          bubbleTs > 0 && bubbleText
            ? {
                text: bubbleText,
                color: bubbleColor,
                senderId: String(d.bubbleSenderId || ''),
                ts: bubbleTs,
              }
            : undefined,
      });
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function syncCloudLudoSnapshot(
  roomCode: string,
  snapshot: CloudLudoSnapshot
): Promise<void> {
  const code = normalizeChannelCode(roomCode);
  if (!code) return;
  const path = `ludoRooms/${code}`;
  try {
    const ref = doc(db, 'ludoRooms', code);
    const existsSnap = await getDoc(ref);
    if (!existsSnap.exists()) return;

    await updateDoc(ref, {
      tokens: sanitizeTokens(snapshot.tokens),
      turnIndex: Math.max(0, Math.min(10, Math.floor(snapshot.turnIndex))),
      diceValue: Math.max(1, Math.min(6, Math.floor(snapshot.diceValue))),
      phase: snapshot.phase,
      movableTokens: snapshot.movableTokens
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 3)
        .slice(0, 4),
      winner: (snapshot.winner || '').slice(0, 40),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function sendCloudLudoBubble(params: {
  roomCode: string;
  text: string;
  color: PlayerColor;
  senderId: string;
}): Promise<void> {
  const code = normalizeChannelCode(params.roomCode);
  if (!code || !params.text.trim()) return;
  try {
    await updateDoc(doc(db, 'ludoRooms', code), {
      bubbleText: params.text.trim().slice(0, 120),
      bubbleColor: params.color,
      bubbleSenderId: sanitizeDeviceGuestId(params.senderId),
      bubbleTs: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // ignore transient bubble errors
  }
}
