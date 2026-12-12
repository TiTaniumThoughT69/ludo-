export type AppScreen = 'login' | 'lobby' | 'game' | 'private_chat';

export type PlayerColor = 'red' | 'green' | 'yellow' | 'blue';

export type LudoMode =
  | '2player_bot'
  | '2player_local'
  | '3player_local'
  | '4player_bot'
  | '4player_local'
  | 'private_table'
  | 'team_online'
  | 'team_friends';

export interface UserProfile {
  guestId: string;
  name: string;
  avatarId: number;
  coins: number;
  gems: number;
  level: number;
  stars: number;
  maxStars: number;
  soundEnabled: boolean;
  offerClaimed: boolean;
  lastChestClaim: number;
}

export interface ChatMember {
  guestId: string;
  guestName: string;
  online: boolean;
  lastOnlineAt: number | null;
  lastOfflineAt: number | null;
  tabVisible: boolean;
  inChat: boolean;
  typingUntilMs?: number;
}

export interface PresenceLogEntry {
  id: string;
  guestId: string;
  guestName: string;
  event: 'came_online' | 'went_offline';
  timestamp: number;
}

export interface ChatReplyTarget {
  id: string;
  senderId: string;
  senderName: string;
  type: 'text' | 'photo' | 'video' | 'voice';
  preview: string;
}

export interface ChatMessage {
  id: string;
  roomCode: string;
  senderId: string;
  senderName: string;
  type: 'text' | 'photo' | 'video' | 'voice';
  text?: string;
  mediaUrl?: string;
  mediaId?: string;
  mimeType?: string;
  caption?: string;
  durationSec?: number;
  replyTo?: ChatReplyTarget;
  vanish: boolean;
  createdAt: number;
  seenBy: string[];
  viewedOnceBy?: string[];
}

export interface LudoRoomPlayer {
  playerId: string;
  playerName: string;
  color: PlayerColor;
  avatarId: number;
  connected: boolean;
}

export interface LudoBoardAction {
  type: 'roll' | 'move' | 'sync' | 'emoji' | 'chat';
  playerId: string;
  color: PlayerColor;
  diceValue?: number;
  tokenIndex?: number;
  emoji?: string;
  text?: string;
  stateSnapshot?: unknown;
}
