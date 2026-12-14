import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import type { PushSubscription } from 'web-push';
import { WebSocket, WebSocketServer } from 'ws';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof import('web-push');

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, '.data');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const PUSH_STORE_PATH = path.join(DATA_DIR, 'push-store.json');
const CLOUD_STORE_PATH = path.join(DATA_DIR, 'cloud-chat-store.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(MEDIA_DIR)) {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

interface StoredPushSub {
  guestId: string;
  guestName: string;
  roomCode: string;
  discreetMode: boolean;
  chatPreview?: boolean;
  notifyOnline: boolean;
  panelNotification: boolean;
  vibration: boolean;
  subscription: PushSubscription;
  updatedAt: number;
}

interface PushStore {
  vapidKeys: { publicKey: string; privateKey: string };
  subscriptions: StoredPushSub[];
}

function loadPushStore(): PushStore {
  let store: PushStore | null = null;
  if (fs.existsSync(PUSH_STORE_PATH)) {
    try {
      store = JSON.parse(fs.readFileSync(PUSH_STORE_PATH, 'utf-8')) as PushStore;
    } catch {
      store = null;
    }
  }

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();

  if (!store || !store.vapidKeys?.publicKey || !store.vapidKeys?.privateKey) {
    const generated = webpush.generateVAPIDKeys();
    store = {
      vapidKeys: {
        publicKey: envPub || generated.publicKey,
        privateKey: envPriv || generated.privateKey,
      },
      subscriptions: store?.subscriptions || [],
    };
    fs.writeFileSync(PUSH_STORE_PATH, JSON.stringify(store, null, 2));
  } else if (envPub && envPriv) {
    store.vapidKeys = { publicKey: envPub, privateKey: envPriv };
  }

  return store;
}

let pushStore = loadPushStore();

function savePushStore() {
  try {
    fs.writeFileSync(PUSH_STORE_PATH, JSON.stringify(pushStore, null, 2));
  } catch (err) {
    console.error('Failed to persist push store:', err);
  }
}

const DEFAULT_VAPID_SUBJECT = 'mailto:notifications@ludostar.app';

function resolveVapidSubject(raw?: string): string {
  const candidate = raw?.trim();
  if (!candidate) return DEFAULT_VAPID_SUBJECT;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return candidate;
    }
  } catch {
    if (candidate.includes('@') && !candidate.includes(' ') && !candidate.includes(':')) {
      return `mailto:${candidate}`;
    }
  }
  return DEFAULT_VAPID_SUBJECT;
}

const vapidSubject = resolveVapidSubject(process.env.VAPID_SUBJECT);
try {
  webpush.setVapidDetails(
    vapidSubject,
    pushStore.vapidKeys.publicKey,
    pushStore.vapidKeys.privateKey
  );
} catch (err) {
  console.warn('Invalid VAPID configuration, regenerating push keys:', err);
  pushStore = {
    vapidKeys: webpush.generateVAPIDKeys(),
    subscriptions: pushStore.subscriptions || [],
  };
  savePushStore();
  webpush.setVapidDetails(
    DEFAULT_VAPID_SUBJECT,
    pushStore.vapidKeys.publicKey,
    pushStore.vapidKeys.privateKey
  );
}

// Ephemeral + disk-backed media store (purged automatically when vanished or after 24h)
interface StoredMedia {
  buffer: Buffer;
  mimeType: string;
  roomCode: string;
  createdAt: number;
}
const mediaStore = new Map<string, StoredMedia>();

function saveMediaToDisk(mediaId: string, item: StoredMedia) {
  try {
    const ext = item.mimeType.split('/')[1]?.split(';')[0]?.replace(/[^a-z0-9]/gi, '') || 'bin';
    const filePath = path.join(MEDIA_DIR, `${mediaId}.${ext}`);
    const metaPath = path.join(MEDIA_DIR, `${mediaId}.json`);
    fs.writeFileSync(filePath, item.buffer);
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        mediaId,
        fileName: `${mediaId}.${ext}`,
        mimeType: item.mimeType,
        roomCode: item.roomCode,
        createdAt: item.createdAt,
      })
    );
  } catch (err) {
    console.warn('Could not persist media file:', err);
  }
}

function loadMediaFromStoreOrDisk(mediaId: string): StoredMedia | null {
  const cached = mediaStore.get(mediaId);
  if (cached) return cached;
  try {
    const metaPath = path.join(MEDIA_DIR, `${mediaId}.json`);
    if (!fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
      fileName: string;
      mimeType: string;
      roomCode: string;
      createdAt: number;
    };
    const filePath = path.join(MEDIA_DIR, meta.fileName);
    if (!fs.existsSync(filePath)) return null;
    const buffer = fs.readFileSync(filePath);
    const loaded: StoredMedia = {
      buffer,
      mimeType: meta.mimeType,
      roomCode: meta.roomCode,
      createdAt: meta.createdAt,
    };
    mediaStore.set(mediaId, loaded);
    return loaded;
  } catch {
    return null;
  }
}

function deleteMediaEverywhere(mediaId?: string) {
  if (!mediaId) return;
  mediaStore.delete(mediaId);
  try {
    const metaPath = path.join(MEDIA_DIR, `${mediaId}.json`);
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { fileName?: string };
      if (meta.fileName) {
        const filePath = path.join(MEDIA_DIR, meta.fileName);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
      fs.unlinkSync(metaPath);
    }
  } catch {
    // ignore cleanup errors
  }
}

// Clean up stale media older than 24h every 30 min (in-memory + disk)
setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [id, item] of mediaStore.entries()) {
    if (item.createdAt < cutoff) {
      deleteMediaEverywhere(id);
    }
  }
  try {
    if (fs.existsSync(MEDIA_DIR)) {
      for (const file of fs.readdirSync(MEDIA_DIR)) {
        if (!file.endsWith('.json')) continue;
        const metaPath = path.join(MEDIA_DIR, file);
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
            mediaId?: string;
            createdAt?: number;
          };
          if (typeof meta.createdAt === 'number' && meta.createdAt < cutoff) {
            deleteMediaEverywhere(meta.mediaId || file.replace(/\.json$/, ''));
          }
        } catch {
          // ignore unreadable metadata file
        }
      }
    }
  } catch {
    // ignore directory scan errors
  }
}, 30 * 60 * 1000);

// Persistent Cloud Guest Accounts & Group Channels (no Gmail required)
interface StoredCloudAccount {
  guestHandle: string;
  displayName: string;
  passwordHash: string;
  passwordSalt: string;
  sessionTokens: string[];
  activeChannelCode: string;
  savedChannels: string[];
  vanishTimerSec: number;
  createdAt: number;
  updatedAt: number;
}

interface StoredCloudChannel {
  roomCode: string;
  memberHandles: string[];
  memberNames: Record<string, string>;
  vanishMode: boolean;
  vanishTimerSec: number;
  messages: ServerChatMessage[];
  updatedAt: number;
}

interface CloudChatStore {
  accounts: Record<string, StoredCloudAccount>;
  channels: Record<string, StoredCloudChannel>;
}

function loadCloudStore(): CloudChatStore {
  if (fs.existsSync(CLOUD_STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CLOUD_STORE_PATH, 'utf-8')) as Partial<CloudChatStore>;
      return {
        accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
        channels: parsed.channels && typeof parsed.channels === 'object' ? parsed.channels : {},
      };
    } catch {
      // fall through
    }
  }
  return { accounts: {}, channels: {} };
}

const cloudStore: CloudChatStore = loadCloudStore();
let cloudSaveTimer: NodeJS.Timeout | null = null;

function saveCloudStore(immediate = false) {
  const flush = () => {
    try {
      fs.writeFileSync(CLOUD_STORE_PATH, JSON.stringify(cloudStore, null, 2));
    } catch (err) {
      console.error('Failed to persist cloud chat store:', err);
    }
  };
  if (immediate) {
    if (cloudSaveTimer) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = null;
    }
    flush();
    return;
  }
  if (!cloudSaveTimer) {
    cloudSaveTimer = setTimeout(() => {
      cloudSaveTimer = null;
      flush();
    }, 150);
  }
}

function normalizeHandle(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 20);
}

function normalizeChannel(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
}

function hashAccountPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(`ludostar:${password}`, saltHex, 32).toString('hex');
}

function findAccountByToken(req: express.Request): StoredCloudAccount | null {
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerToken = String(req.headers['x-session-token'] || '').trim();
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token = bearer || headerToken || queryToken;
  if (!token) return null;
  for (const acc of Object.values(cloudStore.accounts)) {
    if (Array.isArray(acc.sessionTokens) && acc.sessionTokens.includes(token)) {
      return acc;
    }
  }
  return null;
}

function sanitizeAccountResponse(acc: StoredCloudAccount) {
  return {
    guestHandle: acc.guestHandle,
    displayName: acc.displayName,
    activeChannelCode: acc.activeChannelCode || '',
    savedChannels: Array.isArray(acc.savedChannels) ? acc.savedChannels : [],
    vanishTimerSec: typeof acc.vanishTimerSec === 'number' ? acc.vanishTimerSec : 10,
  };
}

function getOrCreateCloudChannel(roomCode: string): StoredCloudChannel {
  const code = normalizeChannel(roomCode);
  let ch = cloudStore.channels[code];
  if (!ch) {
    ch = {
      roomCode: code,
      memberHandles: [],
      memberNames: {},
      vanishMode: false,
      vanishTimerSec: 10,
      messages: [],
      updatedAt: Date.now(),
    };
    cloudStore.channels[code] = ch;
  }
  return ch;
}

// In-memory Private Chat rooms keyed by normalized roomCode
interface MemberState {
  guestId: string;
  guestName: string;
  online: boolean;
  lastOnlineAt: number | null;
  lastOfflineAt: number | null;
  tabVisible: boolean;
  inChat: boolean;
  sockets: Set<WebSocket>;
}

interface PresenceEvent {
  id: string;
  guestId: string;
  guestName: string;
  event: 'came_online' | 'went_offline';
  timestamp: number;
}

interface ServerChatReplyTarget {
  id: string;
  senderId: string;
  senderName: string;
  type: 'text' | 'photo' | 'video' | 'voice';
  preview: string;
}

interface ServerChatMessage {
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
  replyTo?: ServerChatReplyTarget;
  vanish: boolean;
  createdAt: number;
  seenBy: string[];
  viewedOnceBy: string[];
}

interface ChatRoom {
  roomCode: string;
  vanishMode: boolean;
  vanishTimerSec: number;
  members: Map<string, MemberState>;
  messages: ServerChatMessage[];
  presenceLog: PresenceEvent[];
}

const MAX_CHANNEL_MEMBERS = 3;
const chatRooms = new Map<string, ChatRoom>();

function getOrCreateChatRoom(rawCode: string): ChatRoom {
  const roomCode = normalizeChannel(rawCode);
  let room = chatRooms.get(roomCode);
  if (!room) {
    const cloudCh = cloudStore.channels[roomCode];
    const members = new Map<string, MemberState>();
    if (cloudCh) {
      for (const handle of cloudCh.memberHandles) {
        members.set(handle, {
          guestId: handle,
          guestName: cloudCh.memberNames[handle] || handle,
          online: false,
          lastOnlineAt: cloudCh.updatedAt || null,
          lastOfflineAt: cloudCh.updatedAt || null,
          tabVisible: false,
          inChat: false,
          sockets: new Set(),
        });
      }
    }
    room = {
      roomCode,
      vanishMode: cloudCh ? Boolean(cloudCh.vanishMode) : false,
      vanishTimerSec: cloudCh && typeof cloudCh.vanishTimerSec === 'number' ? cloudCh.vanishTimerSec : 10,
      members,
      messages: cloudCh ? [...cloudCh.messages] : [],
      presenceLog: [],
    };
    chatRooms.set(roomCode, room);
  }
  return room;
}

function serializeMembers(room: ChatRoom) {
  return Array.from(room.members.values()).map((m) => ({
    guestId: m.guestId,
    guestName: m.guestName,
    online: m.online,
    lastOnlineAt: m.lastOnlineAt,
    lastOfflineAt: m.lastOfflineAt,
    tabVisible: m.tabVisible,
    inChat: m.inChat,
  }));
}

function broadcastToRoom(room: ChatRoom, payload: unknown, excludeSocket?: WebSocket) {
  const data = JSON.stringify(payload);
  for (const member of room.members.values()) {
    for (const sock of member.sockets) {
      if (sock !== excludeSocket && sock.readyState === WebSocket.OPEN) {
        sock.send(data);
      }
    }
  }
}

async function sendPushToRoomMembers(
  room: ChatRoom,
  senderId: string,
  senderName: string,
  kind: 'message' | 'photo' | 'video' | 'voice' | 'online',
  previewText?: string
) {
  const subs = pushStore.subscriptions.filter(
    (s) => s.roomCode === room.roomCode && s.guestId !== senderId
  );

  for (const sub of subs) {
    if (sub.panelNotification === false) continue;
    if (kind === 'online' && !sub.notifyOnline) continue;

    // Only skip push if recipient is actively focused inside this exact secret chat right now
    const member = room.members.get(sub.guestId);
    const isActivelyViewing = Boolean(
      member && member.online && member.tabVisible && member.inChat
    );
    if (isActivelyViewing) continue;

    let title = 'Ludo Star';
    let body = 'Your bonus turn is ready! Come back and roll the dice.';

    if (!sub.discreetMode) {
      const showPreview = sub.chatPreview !== false;
      if (kind === 'online') {
        title = `${senderName} is online`;
        body = showPreview ? `Came online in room ${room.roomCode}` : 'Online now';
      } else if (kind === 'photo') {
        title = `${senderName} sent a photo snap`;
        body = showPreview && previewText ? previewText.slice(0, 80) : 'Tap to open';
      } else if (kind === 'video') {
        title = `${senderName} sent a video snap`;
        body = showPreview && previewText ? previewText.slice(0, 80) : 'Tap to watch';
      } else if (kind === 'voice') {
        title = `${senderName} sent a voice message`;
        body = 'Tap to listen';
      } else {
        title = `${senderName}`;
        body = showPreview
          ? (previewText || 'Sent a private message').slice(0, 110)
          : 'New message (preview hidden)';
      }
    }

    try {
      await webpush.sendNotification(
        sub.subscription,
        JSON.stringify({
          title,
          body,
          tag: `ludo-room-${room.roomCode}`,
          roomCode: room.roomCode,
          url: '/',
          vibrate: sub.vibration !== false,
        })
      );
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        pushStore.subscriptions = pushStore.subscriptions.filter(
          (item) => item.subscription.endpoint !== sub.subscription.endpoint
        );
        savePushStore();
      }
    }
  }
}

// Ludo Multiplayer Rooms keyed by ludoCode
interface LudoPlayerSocket {
  playerId: string;
  playerName: string;
  avatarId: number;
  color: 'red' | 'green' | 'yellow' | 'blue';
  ws: WebSocket;
}

interface LudoRoom {
  ludoCode: string;
  players: LudoPlayerSocket[];
  maxPlayers: number;
  started: boolean;
  lastState: unknown | null;
}

const ludoRooms = new Map<string, LudoRoom>();
const COLOR_ORDER: Array<'red' | 'yellow' | 'green' | 'blue'> = ['red', 'yellow', 'green', 'blue'];

function broadcastLudoRoom(room: LudoRoom, payload: unknown, excludeWs?: WebSocket) {
  const data = JSON.stringify(payload);
  for (const p of room.players) {
    if (p.ws !== excludeWs && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(data);
    }
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Session-Token,X-Room-Code,X-Mime-Type,Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Accept-Ranges,Content-Length,Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    '/api/chat/media-bin',
    express.raw({
      type: ['image/*', 'video/*', 'audio/*', 'application/octet-stream'],
      limit: '48mb',
    })
  );
  app.use('/api/chat/media', express.json({ limit: '48mb' }));
  app.use(express.json({ limit: '2mb' }));

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Guest ID + Password Cloud Accounts (No Gmail / Google login required)
  app.post('/api/chat/account/register', (req, res) => {
    const { guestHandle, displayName, password } = req.body || {};
    const handle = normalizeHandle(guestHandle);
    const name = String(displayName || '').trim().slice(0, 30);
    const pass = String(password || '');

    if (handle.length < 3) {
      res.status(400).json({ error: 'Guest ID must be at least 3 characters (letters, numbers, or _).' });
      return;
    }
    if (!name) {
      res.status(400).json({ error: 'Please enter your name.' });
      return;
    }
    if (pass.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' });
      return;
    }
    if (cloudStore.accounts[handle]) {
      res.status(409).json({ error: `Guest ID "${handle}" is already taken. Login instead or pick another ID.` });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashAccountPassword(pass, salt);
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const now = Date.now();

    const account: StoredCloudAccount = {
      guestHandle: handle,
      displayName: name,
      passwordHash: hash,
      passwordSalt: salt,
      sessionTokens: [sessionToken],
      activeChannelCode: '',
      savedChannels: [],
      vanishTimerSec: 10,
      createdAt: now,
      updatedAt: now,
    };
    cloudStore.accounts[handle] = account;
    saveCloudStore(true);

    res.json({
      ok: true,
      sessionToken,
      profile: sanitizeAccountResponse(account),
    });
  });

  app.post('/api/chat/account/login', (req, res) => {
    const { guestHandle, password } = req.body || {};
    const handle = normalizeHandle(guestHandle);
    const pass = String(password || '');
    const account = cloudStore.accounts[handle];

    if (!account) {
      res.status(404).json({ error: `Guest ID "@${handle}" not found.` });
      return;
    }
    const candidateHash = hashAccountPassword(pass, account.passwordSalt);
    if (candidateHash !== account.passwordHash) {
      res.status(401).json({ error: 'Incorrect password for this Guest ID.' });
      return;
    }

    const sessionToken = crypto.randomBytes(24).toString('hex');
    account.sessionTokens = [sessionToken, ...(account.sessionTokens || [])].slice(0, 10);
    account.updatedAt = Date.now();
    saveCloudStore(true);

    res.json({
      ok: true,
      sessionToken,
      profile: sanitizeAccountResponse(account),
    });
  });

  app.get('/api/chat/account/session', (req, res) => {
    const account = findAccountByToken(req);
    if (!account) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }
    // Check if activeChannelCode still includes this member
    if (account.activeChannelCode) {
      const ch = cloudStore.channels[account.activeChannelCode];
      if (!ch || !ch.memberHandles.includes(account.guestHandle)) {
        account.activeChannelCode = '';
        saveCloudStore();
      }
    }
    res.json({
      ok: true,
      profile: sanitizeAccountResponse(account),
    });
  });

  app.post('/api/chat/account/profile', (req, res) => {
    const account = findAccountByToken(req);
    if (!account) {
      res.status(401).json({ error: 'Session expired.' });
      return;
    }
    const { displayName, activeChannelCode, vanishTimerSec } = req.body || {};
    if (typeof displayName === 'string' && displayName.trim()) {
      account.displayName = displayName.trim().slice(0, 30);
      for (const code of account.savedChannels) {
        const ch = cloudStore.channels[code];
        if (ch && ch.memberHandles.includes(account.guestHandle)) {
          ch.memberNames[account.guestHandle] = account.displayName;
        }
      }
    }
    if (typeof activeChannelCode === 'string') {
      account.activeChannelCode = activeChannelCode ? normalizeChannel(activeChannelCode) : '';
    }
    if (typeof vanishTimerSec === 'number' && vanishTimerSec >= 0) {
      account.vanishTimerSec = Math.min(86400, Math.floor(vanishTimerSec));
    }
    account.updatedAt = Date.now();
    saveCloudStore();
    res.json({ ok: true, profile: sanitizeAccountResponse(account) });
  });

  app.post('/api/chat/account/logout', (req, res) => {
    const account = findAccountByToken(req);
    if (account) {
      const authHeader = String(req.headers.authorization || '');
      const token =
        (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '') ||
        String(req.headers['x-session-token'] || '').trim();
      if (token) {
        account.sessionTokens = account.sessionTokens.filter((t) => t !== token);
        saveCloudStore();
      }
    }
    res.json({ ok: true });
  });

  app.get('/api/chat/channel/:code', (req, res) => {
    const normalized = normalizeChannel(req.params.code);
    const guestId = typeof req.query.guestId === 'string' ? normalizeHandle(req.query.guestId) || req.query.guestId.trim().slice(0, 64) : '';
    if (!normalized || normalized.length < 2) {
      res.status(400).json({ error: 'Invalid channel code' });
      return;
    }
    const liveRoom = chatRooms.get(normalized);
    const cloudCh = cloudStore.channels[normalized];
    const memberSet = new Set<string>([
      ...(cloudCh ? cloudCh.memberHandles : []),
      ...(liveRoom ? Array.from(liveRoom.members.keys()) : []),
    ]);
    const memberCount = memberSet.size;
    const alreadyMember = Boolean(guestId && memberSet.has(guestId));
    res.json({
      roomCode: normalized,
      memberCount,
      maxMembers: MAX_CHANNEL_MEMBERS,
      isFull: !alreadyMember && memberCount >= MAX_CHANNEL_MEMBERS,
      alreadyMember,
    });
  });

  app.post('/api/chat/channel/join', (req, res) => {
    const account = findAccountByToken(req);
    const body = req.body || {};
    const rawGuest = String(body.guestId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 64);
    const handle = account?.guestHandle || rawGuest;
    const displayName =
      String(body.displayName || account?.displayName || handle || 'Guest').trim().slice(0, 30) || 'Guest';
    const code = normalizeChannel(body.roomCode);
    const timerSec = typeof body.vanishTimerSec === 'number' ? body.vanishTimerSec : account?.vanishTimerSec ?? 10;

    if (!handle || code.length < 2) {
      res.status(400).json({ error: 'Invalid guest ID or channel code.' });
      return;
    }

    const isNewChannel = !cloudStore.channels[code];
    const cloudCh = getOrCreateCloudChannel(code);
    const liveRoom = getOrCreateChatRoom(code);
    const memberSet = new Set<string>([...cloudCh.memberHandles, ...Array.from(liveRoom.members.keys())]);
    const alreadyMember = memberSet.has(handle);

    if (!alreadyMember && memberSet.size >= MAX_CHANNEL_MEMBERS) {
      res.status(403).json({
        error: `Channel ${code} is full (${memberSet.size}/${MAX_CHANNEL_MEMBERS} people).`,
        isFull: true,
        memberCount: memberSet.size,
        maxMembers: MAX_CHANNEL_MEMBERS,
      });
      return;
    }

    if (!cloudCh.memberHandles.includes(handle)) {
      cloudCh.memberHandles.push(handle);
    }
    cloudCh.memberNames[handle] = displayName;
    if (isNewChannel || cloudCh.memberHandles.length === 1) {
      cloudCh.vanishTimerSec = Math.min(86400, Math.max(0, Math.floor(timerSec)));
    }
    cloudCh.updatedAt = Date.now();

    if (account) {
      account.activeChannelCode = code;
      account.savedChannels = Array.from(new Set([code, ...(account.savedChannels || [])])).slice(0, 10);
      account.updatedAt = Date.now();
    }
    saveCloudStore(true);

    res.json({
      ok: true,
      roomCode: code,
      savedChannels: account ? account.savedChannels : [code],
      memberCount: cloudCh.memberHandles.length,
      maxMembers: MAX_CHANNEL_MEMBERS,
      vanishMode: cloudCh.vanishMode,
      vanishTimerSec: cloudCh.vanishTimerSec,
      messages: cloudCh.messages,
    });
  });

  app.post('/api/chat/clear', (req, res) => {
    const { roomCode, guestId } = req.body || {};
    if (typeof roomCode !== 'string' || typeof guestId !== 'string' || !roomCode.trim()) {
      res.status(400).json({ error: 'Missing roomCode or guestId' });
      return;
    }

    const room = getOrCreateChatRoom(roomCode);
    for (const m of room.messages) {
      if (m.mediaId) deleteMediaEverywhere(m.mediaId);
    }
    room.messages = [];
    const cloudCh = cloudStore.channels[room.roomCode];
    if (cloudCh) {
      for (const m of cloudCh.messages) {
        if (m.mediaId) deleteMediaEverywhere(m.mediaId);
      }
      cloudCh.messages = [];
      cloudCh.updatedAt = Date.now();
      saveCloudStore();
    }
    broadcastToRoom(room, { type: 'chat:cleared', clearedBy: guestId.slice(0, 64) });
    res.json({ ok: true });
  });

  app.post('/api/chat/leave', (req, res) => {
    const account = findAccountByToken(req);
    const { roomCode, guestId } = req.body || {};
    if (typeof roomCode !== 'string' || !roomCode.trim()) {
      res.status(400).json({ error: 'Missing roomCode' });
      return;
    }

    const normalized = normalizeChannel(roomCode);
    const cleanGuestId = account?.guestHandle || String(guestId || '').trim().slice(0, 64);
    if (!cleanGuestId) {
      res.status(400).json({ error: 'Missing guestId' });
      return;
    }

    const room = chatRooms.get(normalized);
    if (room && room.members.has(cleanGuestId)) {
      const member = room.members.get(cleanGuestId);
      const leavingName = member?.guestName || 'Guest';
      room.members.delete(cleanGuestId);
      room.presenceLog.push({
        id: crypto.randomUUID(),
        guestId: cleanGuestId,
        guestName: leavingName,
        event: 'went_offline',
        timestamp: Date.now(),
      });
      if (room.presenceLog.length > 60) {
        room.presenceLog = room.presenceLog.slice(-60);
      }
      broadcastToRoom(room, {
        type: 'chat:presence',
        members: serializeMembers(room),
        presenceLog: room.presenceLog.slice(-40),
      });
    }

    const cloudCh = cloudStore.channels[normalized];
    if (cloudCh) {
      cloudCh.memberHandles = cloudCh.memberHandles.filter((h) => h !== cleanGuestId);
      delete cloudCh.memberNames[cleanGuestId];
      cloudCh.updatedAt = Date.now();
    }
    if (account) {
      account.savedChannels = account.savedChannels.filter((c) => c !== normalized);
      if (account.activeChannelCode === normalized) {
        account.activeChannelCode = '';
      }
      account.updatedAt = Date.now();
    }
    saveCloudStore(true);

    const prevLen = pushStore.subscriptions.length;
    pushStore.subscriptions = pushStore.subscriptions.filter(
      (s) => !(s.guestId === cleanGuestId && s.roomCode === normalized)
    );
    if (pushStore.subscriptions.length !== prevLen) {
      savePushStore();
    }

    res.json({ ok: true });
  });

  app.post('/api/chat/kick', (req, res) => {
    const { roomCode, targetGuestId } = req.body || {};
    if (typeof roomCode !== 'string' || typeof targetGuestId !== 'string') {
      res.status(400).json({ error: 'Missing roomCode or targetGuestId' });
      return;
    }
    const normalized = normalizeChannel(roomCode);
    const cleanTargetId = targetGuestId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!normalized || !cleanTargetId) {
      res.status(400).json({ error: 'Invalid roomCode or targetGuestId' });
      return;
    }

    const room = chatRooms.get(normalized);
    if (room) {
      broadcastToRoom(room, {
        type: 'chat:kicked',
        roomCode: normalized,
        targetGuestId: cleanTargetId,
      });
      room.members.delete(cleanTargetId);
      broadcastToRoom(room, {
        type: 'chat:presence',
        members: serializeMembers(room),
        presenceLog: room.presenceLog.slice(-40),
      });
    }

    const cloudCh = cloudStore.channels[normalized];
    if (cloudCh) {
      cloudCh.memberHandles = cloudCh.memberHandles.filter((h) => h !== cleanTargetId);
      delete cloudCh.memberNames[cleanTargetId];
      cloudCh.updatedAt = Date.now();
      saveCloudStore(true);
    }

    const prevLen = pushStore.subscriptions.length;
    pushStore.subscriptions = pushStore.subscriptions.filter(
      (s) => !(s.guestId === cleanTargetId && s.roomCode === normalized)
    );
    if (pushStore.subscriptions.length !== prevLen) {
      savePushStore();
    }

    res.json({ ok: true });
  });

  // Push Notification Endpoints
  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({ publicKey: pushStore.vapidKeys.publicKey });
  });

  app.post('/api/push/subscribe', (req, res) => {
    const {
      guestId,
      guestName,
      roomCode,
      discreetMode,
      chatPreview,
      notifyOnline,
      panelNotification,
      vibration,
      subscription,
    } = req.body || {};
    if (
      typeof guestId !== 'string' ||
      typeof roomCode !== 'string' ||
      !subscription ||
      typeof subscription.endpoint !== 'string'
    ) {
      res.status(400).json({ error: 'Invalid subscription payload' });
      return;
    }

    const normalizedRoom = roomCode.trim().toUpperCase().slice(0, 24);
    pushStore.subscriptions = pushStore.subscriptions.filter(
      (s) => s.subscription.endpoint !== subscription.endpoint
    );
    pushStore.subscriptions.push({
      guestId: guestId.slice(0, 64),
      guestName: typeof guestName === 'string' ? guestName.slice(0, 40) : 'Guest',
      roomCode: normalizedRoom,
      discreetMode: Boolean(discreetMode),
      chatPreview: chatPreview !== false,
      notifyOnline: notifyOnline !== false,
      panelNotification: panelNotification !== false,
      vibration: vibration !== false,
      subscription,
      updatedAt: Date.now(),
    });
    savePushStore();
    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    const { endpoint, guestId } = req.body || {};
    pushStore.subscriptions = pushStore.subscriptions.filter((s) => {
      if (typeof endpoint === 'string' && s.subscription.endpoint === endpoint) return false;
      if (typeof guestId === 'string' && !endpoint && s.guestId === guestId) return false;
      return true;
    });
    savePushStore();
    res.json({ ok: true });
  });

  app.post('/api/push/preferences', (req, res) => {
    const {
      endpoint,
      guestId,
      discreetMode,
      chatPreview,
      notifyOnline,
      panelNotification,
      vibration,
    } = req.body || {};
    for (const sub of pushStore.subscriptions) {
      if (
        (typeof endpoint === 'string' && sub.subscription.endpoint === endpoint) ||
        (typeof guestId === 'string' && sub.guestId === guestId)
      ) {
        if (typeof discreetMode === 'boolean') sub.discreetMode = discreetMode;
        if (typeof chatPreview === 'boolean') sub.chatPreview = chatPreview;
        if (typeof notifyOnline === 'boolean') sub.notifyOnline = notifyOnline;
        if (typeof panelNotification === 'boolean') sub.panelNotification = panelNotification;
        if (typeof vibration === 'boolean') sub.vibration = vibration;
        sub.updatedAt = Date.now();
      }
    }
    savePushStore();
    res.json({ ok: true });
  });

  app.post('/api/push/test', async (req, res) => {
    const { endpoint, guestId, discreetMode, chatPreview, vibration } = req.body || {};
    const target = pushStore.subscriptions.find(
      (s) =>
        (typeof endpoint === 'string' && s.subscription.endpoint === endpoint) ||
        (typeof guestId === 'string' && s.guestId === guestId)
    );
    if (!target) {
      res.status(404).json({ error: 'No active push subscription found' });
      return;
    }
    const showPreview = typeof chatPreview === 'boolean' ? chatPreview : target.chatPreview !== false;
    try {
      await webpush.sendNotification(
        target.subscription,
        JSON.stringify({
          title: discreetMode ? 'Ludo Star' : 'Private Chat Notifications Active',
          body: discreetMode
            ? 'Your daily dice reward is waiting!'
            : showPreview
            ? 'Chat preview is ON: Hello, how are you?'
            : 'New message (chat preview hidden)',
          tag: 'ludo-star-test',
          url: '/',
          vibrate: typeof vibration === 'boolean' ? vibration : target.vibration !== false,
        })
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Push delivery failed', detail: String(err) });
    }
  });

  // Binary upload for Snapchat-style photos, recorded videos & voice notes (no base64 RAM bloat)
  app.post('/api/chat/media-bin', (req, res) => {
    const roomCode = normalizeChannel(req.headers['x-room-code'] || req.query.roomCode);
    const rawMime = String(req.headers['x-mime-type'] || req.headers['content-type'] || req.query.mimeType || 'application/octet-stream');
    const cleanMime = rawMime.split(';')[0].trim().toLowerCase();
    const buffer = Buffer.isBuffer(req.body) ? req.body : null;

    if (!roomCode || !buffer || buffer.length === 0) {
      res.status(400).json({ error: 'Missing media payload or roomCode' });
      return;
    }
    if (
      !cleanMime.startsWith('image/') &&
      !cleanMime.startsWith('video/') &&
      !cleanMime.startsWith('audio/')
    ) {
      res.status(400).json({ error: `Unsupported media type: ${cleanMime}` });
      return;
    }
    if (buffer.length > 45 * 1024 * 1024) {
      res.status(413).json({ error: 'Media exceeds 45MB limit' });
      return;
    }

    const mediaId = crypto.randomUUID();
    const item: StoredMedia = {
      buffer,
      mimeType: cleanMime,
      roomCode,
      createdAt: Date.now(),
    };
    mediaStore.set(mediaId, item);
    saveMediaToDisk(mediaId, item);

    res.json({
      mediaId,
      mediaUrl: `/api/chat/media/${mediaId}`,
      mimeType: cleanMime,
    });
  });

  // Media upload (dataUrl fallback)
  app.post('/api/chat/media', (req, res) => {
    const { dataUrl, mimeType, roomCode } = req.body || {};
    if (typeof dataUrl !== 'string' || typeof roomCode !== 'string') {
      res.status(400).json({ error: 'Missing media data or roomCode' });
      return;
    }

    const base64Marker = ';base64,';
    const markerIdx = dataUrl.indexOf(base64Marker);
    if (!dataUrl.startsWith('data:') || markerIdx === -1) {
      res.status(400).json({ error: 'Invalid data URL' });
      return;
    }

    const headerMime = dataUrl.slice(5, markerIdx).trim();
    const base64Payload = dataUrl.slice(markerIdx + base64Marker.length);
    const rawMime = (typeof mimeType === 'string' && mimeType.trim()) || headerMime;
    const cleanMime = rawMime.split(';')[0].trim().toLowerCase();

    if (
      !cleanMime.startsWith('image/') &&
      !cleanMime.startsWith('video/') &&
      !cleanMime.startsWith('audio/')
    ) {
      res.status(400).json({ error: 'Unsupported media type' });
      return;
    }

    const buffer = Buffer.from(base64Payload, 'base64');
    if (buffer.length === 0) {
      res.status(400).json({ error: 'Empty media payload' });
      return;
    }
    if (buffer.length > 45 * 1024 * 1024) {
      res.status(413).json({ error: 'Media exceeds 45MB limit' });
      return;
    }

    const mediaId = crypto.randomUUID();
    const item: StoredMedia = {
      buffer,
      mimeType: cleanMime,
      roomCode: normalizeChannel(roomCode),
      createdAt: Date.now(),
    };
    mediaStore.set(mediaId, item);
    saveMediaToDisk(mediaId, item);

    res.json({
      mediaId,
      mediaUrl: `/api/chat/media/${mediaId}`,
      mimeType: cleanMime,
    });
  });

  // HTTP fallback to deliver chat messages/snaps even if WebSocket briefly reconnected
  app.post('/api/chat/message', (req, res) => {
    const {
      roomCode,
      senderId,
      senderName,
      id,
      kind,
      text,
      mediaId,
      mediaUrl,
      mimeType,
      caption,
      durationSec,
      replyTo,
      vanish,
    } = req.body || {};

    if (typeof roomCode !== 'string' || typeof senderId !== 'string') {
      res.status(400).json({ error: 'Missing roomCode or senderId' });
      return;
    }

    const room = getOrCreateChatRoom(roomCode);
    const cleanSenderId = senderId.slice(0, 64);
    const cloudCh = getOrCreateCloudChannel(room.roomCode);
    const isKnownMember =
      room.members.has(cleanSenderId) || cloudCh.memberHandles.includes(cleanSenderId);
    if (!isKnownMember && room.members.size >= MAX_CHANNEL_MEMBERS) {
      res.status(403).json({ error: `Channel is full (limit ${MAX_CHANNEL_MEMBERS} people).` });
      return;
    }
    const msgId = typeof id === 'string' && id ? id : crypto.randomUUID();
    if (!room.messages.some((m) => m.id === msgId)) {
      const msgKind =
        kind === 'photo' || kind === 'video' || kind === 'voice' ? kind : 'text';
      const cleanSenderName =
        typeof senderName === 'string' && senderName.trim()
          ? senderName.trim().slice(0, 40)
          : 'Guest';
      let sanitizedReply: ServerChatReplyTarget | undefined;
      if (replyTo && typeof replyTo === 'object' && typeof (replyTo as Record<string, unknown>).id === 'string') {
        const rt = replyTo as Record<string, unknown>;
        const rtType =
          rt.type === 'photo' || rt.type === 'video' || rt.type === 'voice' ? rt.type : 'text';
        sanitizedReply = {
          id: String(rt.id).slice(0, 128),
          senderId: String(rt.senderId || '').slice(0, 64),
          senderName: String(rt.senderName || 'Guest').slice(0, 30),
          type: rtType,
          preview: String(rt.preview || 'Message').slice(0, 200),
        };
      }
      const chatMsg: ServerChatMessage = {
        id: msgId,
        roomCode: room.roomCode,
        senderId: cleanSenderId,
        senderName: cleanSenderName,
        type: msgKind,
        text: typeof text === 'string' ? text.slice(0, 4000) : undefined,
        mediaUrl: typeof mediaUrl === 'string' ? mediaUrl : undefined,
        mediaId: typeof mediaId === 'string' ? mediaId : undefined,
        mimeType: typeof mimeType === 'string' ? mimeType : undefined,
        caption: typeof caption === 'string' ? caption.slice(0, 300) : undefined,
        durationSec: typeof durationSec === 'number' ? durationSec : undefined,
        ...(sanitizedReply ? { replyTo: sanitizedReply } : {}),
        vanish: Boolean(vanish ?? room.vanishMode),
        createdAt: Date.now(),
        seenBy: [cleanSenderId],
        viewedOnceBy: [],
      };
      room.messages.push(chatMsg);
      if (room.messages.length > 200) {
        room.messages = room.messages.slice(-200);
      }
      if (!chatMsg.vanish) {
        cloudCh.messages.push(chatMsg);
        if (cloudCh.messages.length > 200) {
          cloudCh.messages = cloudCh.messages.slice(-200);
        }
        cloudCh.updatedAt = Date.now();
        saveCloudStore();
      }
      broadcastToRoom(room, { type: 'chat:message', message: chatMsg });
      const pushKind =
        msgKind === 'photo'
          ? 'photo'
          : msgKind === 'video'
          ? 'video'
          : msgKind === 'voice'
          ? 'voice'
          : 'message';
      void sendPushToRoomMembers(
        room,
        cleanSenderId,
        cleanSenderName,
        pushKind,
        chatMsg.text || chatMsg.caption
      );
      res.json({ ok: true, message: chatMsg });
      return;
    }

    res.json({ ok: true });
  });

  app.get('/api/chat/media/:id', (req, res) => {
    const item = loadMediaFromStoreOrDisk(req.params.id);
    if (!item) {
      res.status(404).send('Media vanished or expired');
      return;
    }

    const total = item.buffer.length;
    const range = req.headers.range;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match || total === 0) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const [, startStr, endStr] = match;
      let start: number;
      let end: number;
      if (startStr === '' && endStr !== '') {
        const suffix = parseInt(endStr, 10);
        if (isNaN(suffix) || suffix <= 0) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else if (startStr !== '') {
        start = parseInt(startStr, 10);
        const parsedEnd = endStr !== '' ? parseInt(endStr, 10) : total - 1;
        end = Math.min(total - 1, parsedEnd);
      } else {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }

      if (isNaN(start) || isNaN(end) || start < 0 || start >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const chunk = item.buffer.subarray(start, end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', chunk.length);
      res.setHeader('Content-Type', item.mimeType);
      res.end(chunk);
      return;
    }

    res.setHeader('Content-Type', item.mimeType);
    res.setHeader('Content-Length', total);
    res.end(item.buffer);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as WebSocket & { isAlive?: boolean };
      if (tracked.isAlive === false) {
        tracked.terminate();
        continue;
      }
      tracked.isAlive = false;
      tracked.ping();
    }
  }, 20_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  server.on('upgrade', (request, socket, head) => {
    try {
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else if (process.env.DISABLE_HMR === 'true') {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    const trackedWs = ws as WebSocket & { isAlive?: boolean };
    trackedWs.isAlive = true;
    ws.on('pong', () => {
      trackedWs.isAlive = true;
    });

    let activeChatRoom: ChatRoom | null = null;
    let activeGuestId: string | null = null;
    let activeLudoRoom: LudoRoom | null = null;
    let activeLudoPlayerId: string | null = null;

    ws.on('message', async (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const type = String(msg.type || '');

      // ================= PRIVATE CHAT EVENTS =================
      if (type === 'chat:join') {
        const roomCode = String(msg.roomCode || '').trim().toUpperCase().slice(0, 24);
        const guestId = String(msg.guestId || '').trim().slice(0, 64);
        const guestName = String(msg.guestName || 'Guest').trim().slice(0, 40) || 'Guest';
        if (!roomCode || !guestId) return;

        // Clean up prior room socket if switching rooms
        if (activeChatRoom && activeGuestId && activeChatRoom.roomCode !== roomCode) {
          const prevMember = activeChatRoom.members.get(activeGuestId);
          if (prevMember) {
            prevMember.sockets.delete(ws);
            if (prevMember.sockets.size === 0) {
              prevMember.online = false;
              prevMember.lastOfflineAt = Date.now();
              activeChatRoom.presenceLog.push({
                id: crypto.randomUUID(),
                guestId: prevMember.guestId,
                guestName: prevMember.guestName,
                event: 'went_offline',
                timestamp: prevMember.lastOfflineAt,
              });
              broadcastToRoom(activeChatRoom, {
                type: 'chat:presence',
                members: serializeMembers(activeChatRoom),
                presenceLog: activeChatRoom.presenceLog.slice(-40),
              });
            }
          }
        }

        const room = getOrCreateChatRoom(roomCode);
        const alreadyMember = room.members.has(guestId);
        if (!alreadyMember && room.members.size >= MAX_CHANNEL_MEMBERS) {
          ws.send(
            JSON.stringify({
              type: 'chat:join_error',
              code: 'CHANNEL_FULL',
              roomCode: room.roomCode,
              memberCount: room.members.size,
              maxMembers: MAX_CHANNEL_MEMBERS,
              message: `Channel ${room.roomCode} is full (limit ${MAX_CHANNEL_MEMBERS} people).`,
            })
          );
          return;
        }

        activeChatRoom = room;
        activeGuestId = guestId;

        const now = Date.now();
        let member = room.members.get(guestId);
        const wasOffline = !member || !member.online;

        if (!member) {
          member = {
            guestId,
            guestName,
            online: true,
            lastOnlineAt: now,
            lastOfflineAt: null,
            tabVisible: msg.tabVisible !== false,
            inChat: msg.inChat !== false,
            sockets: new Set([ws]),
          };
          room.members.set(guestId, member);
        } else {
          member.guestName = guestName;
          member.online = true;
          member.lastOnlineAt = now;
          member.tabVisible = msg.tabVisible !== false;
          member.inChat = msg.inChat !== false;
          member.sockets.add(ws);
        }

        if (wasOffline) {
          room.presenceLog.push({
            id: crypto.randomUUID(),
            guestId,
            guestName,
            event: 'came_online',
            timestamp: now,
          });
          if (room.presenceLog.length > 60) {
            room.presenceLog = room.presenceLog.slice(-60);
          }
        }

        // Initial full sync to joining client
        ws.send(
          JSON.stringify({
            type: 'chat:sync',
            roomCode: room.roomCode,
            maxMembers: MAX_CHANNEL_MEMBERS,
            vanishMode: room.vanishMode,
            vanishTimerSec: room.vanishTimerSec,
            members: serializeMembers(room),
            messages: room.messages,
            presenceLog: room.presenceLog.slice(-40),
          })
        );

        // Notify others
        broadcastToRoom(
          room,
          {
            type: 'chat:presence',
            members: serializeMembers(room),
            presenceLog: room.presenceLog.slice(-40),
          },
          ws
        );

        if (wasOffline) {
          void sendPushToRoomMembers(room, guestId, guestName, 'online');
        }
        return;
      }

      if (type === 'chat:leave' && activeChatRoom && activeGuestId) {
        const room = activeChatRoom;
        const leavingId = activeGuestId;
        const member = room.members.get(leavingId);
        const leavingName = member?.guestName || 'Guest';

        room.members.delete(leavingId);

        const prevLen = pushStore.subscriptions.length;
        pushStore.subscriptions = pushStore.subscriptions.filter(
          (s) => !(s.guestId === leavingId && s.roomCode === room.roomCode)
        );
        if (pushStore.subscriptions.length !== prevLen) {
          savePushStore();
        }

        room.presenceLog.push({
          id: crypto.randomUUID(),
          guestId: leavingId,
          guestName: leavingName,
          event: 'went_offline',
          timestamp: Date.now(),
        });
        if (room.presenceLog.length > 60) {
          room.presenceLog = room.presenceLog.slice(-60);
        }

        broadcastToRoom(room, {
          type: 'chat:presence',
          members: serializeMembers(room),
          presenceLog: room.presenceLog.slice(-40),
        });

        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'chat:left', roomCode: room.roomCode }));
        }

        activeChatRoom = null;
        activeGuestId = null;
        return;
      }

      if (type === 'chat:visibility' && activeChatRoom && activeGuestId) {
        const member = activeChatRoom.members.get(activeGuestId);
        if (member) {
          member.tabVisible = Boolean(msg.tabVisible);
          member.inChat = Boolean(msg.inChat);
          broadcastToRoom(activeChatRoom, {
            type: 'chat:presence',
            members: serializeMembers(activeChatRoom),
            presenceLog: activeChatRoom.presenceLog.slice(-40),
          });
        }
        return;
      }

      if (type === 'chat:rename' && activeChatRoom && activeGuestId) {
        const nextName = String(msg.guestName || '').trim().slice(0, 24);
        if (!nextName) return;
        const member = activeChatRoom.members.get(activeGuestId);
        if (member) {
          member.guestName = nextName;
          broadcastToRoom(activeChatRoom, {
            type: 'chat:presence',
            members: serializeMembers(activeChatRoom),
            presenceLog: activeChatRoom.presenceLog.slice(-40),
          });
        }
        return;
      }

      if (type === 'chat:typing' && activeChatRoom && activeGuestId) {
        const member = activeChatRoom.members.get(activeGuestId);
        broadcastToRoom(
          activeChatRoom,
          {
            type: 'chat:typing',
            guestId: activeGuestId,
            guestName: member?.guestName || 'Guest',
            isTyping: Boolean(msg.isTyping),
          },
          ws
        );
        return;
      }

      if (type === 'chat:message' && activeChatRoom && activeGuestId) {
        const id = String(msg.id || crypto.randomUUID());
        if (activeChatRoom.messages.some((m) => m.id === id)) {
          return; // Idempotent guard
        }

        const member = activeChatRoom.members.get(activeGuestId);
        const senderName = member?.guestName || String(msg.senderName || 'Guest');
        const msgKind =
          msg.kind === 'photo' || msg.kind === 'video' || msg.kind === 'voice'
            ? msg.kind
            : 'text';

        let sanitizedReply: ServerChatReplyTarget | undefined;
        if (
          msg.replyTo &&
          typeof msg.replyTo === 'object' &&
          typeof (msg.replyTo as Record<string, unknown>).id === 'string'
        ) {
          const rt = msg.replyTo as Record<string, unknown>;
          const rtType =
            rt.type === 'photo' || rt.type === 'video' || rt.type === 'voice' ? rt.type : 'text';
          sanitizedReply = {
            id: String(rt.id).slice(0, 128),
            senderId: String(rt.senderId || '').slice(0, 64),
            senderName: String(rt.senderName || 'Guest').slice(0, 30),
            type: rtType,
            preview: String(rt.preview || 'Message').slice(0, 200),
          };
        }

        const chatMsg: ServerChatMessage = {
          id,
          roomCode: activeChatRoom.roomCode,
          senderId: activeGuestId,
          senderName,
          type: msgKind,
          text: typeof msg.text === 'string' ? msg.text.slice(0, 4000) : undefined,
          mediaUrl: typeof msg.mediaUrl === 'string' ? msg.mediaUrl : undefined,
          mediaId: typeof msg.mediaId === 'string' ? msg.mediaId : undefined,
          mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : undefined,
          caption: typeof msg.caption === 'string' ? msg.caption.slice(0, 300) : undefined,
          durationSec: typeof msg.durationSec === 'number' ? msg.durationSec : undefined,
          ...(sanitizedReply ? { replyTo: sanitizedReply } : {}),
          vanish: Boolean(msg.vanish ?? activeChatRoom.vanishMode),
          createdAt: Date.now(),
          seenBy: [activeGuestId],
          viewedOnceBy: [],
        };

        activeChatRoom.messages.push(chatMsg);
        if (activeChatRoom.messages.length > 200) {
          activeChatRoom.messages = activeChatRoom.messages.slice(-200);
        }

        if (!chatMsg.vanish) {
          const cloudCh = getOrCreateCloudChannel(activeChatRoom.roomCode);
          if (!cloudCh.memberHandles.includes(activeGuestId)) {
            cloudCh.memberHandles.push(activeGuestId);
          }
          cloudCh.memberNames[activeGuestId] = senderName;
          if (!cloudCh.messages.some((m) => m.id === chatMsg.id)) {
            cloudCh.messages.push(chatMsg);
            if (cloudCh.messages.length > 200) {
              cloudCh.messages = cloudCh.messages.slice(-200);
            }
          }
          cloudCh.updatedAt = Date.now();
          saveCloudStore();
        }

        broadcastToRoom(activeChatRoom, {
          type: 'chat:message',
          message: chatMsg,
        });

        const pushKind =
          msgKind === 'photo'
            ? 'photo'
            : msgKind === 'video'
            ? 'video'
            : msgKind === 'voice'
            ? 'voice'
            : 'message';
        void sendPushToRoomMembers(
          activeChatRoom,
          activeGuestId,
          senderName,
          pushKind,
          chatMsg.text || chatMsg.caption
        );
        return;
      }

      if (type === 'chat:seen' && activeChatRoom && activeGuestId) {
        const ids = Array.isArray(msg.messageIds) ? msg.messageIds.map(String) : [];
        if (ids.length === 0) return;

        const vanishedIds: string[] = [];
        let seenUpdated = false;
        for (const m of activeChatRoom.messages) {
          if (ids.includes(m.id) && m.senderId !== activeGuestId) {
            if (!m.seenBy.includes(activeGuestId)) {
              m.seenBy.push(activeGuestId);
              seenUpdated = true;
            }
            if (m.vanish && m.type === 'text' && msg.immediateVanish) {
              vanishedIds.push(m.id);
            }
          }
        }

        if (seenUpdated) {
          const cloudCh = cloudStore.channels[activeChatRoom.roomCode];
          if (cloudCh) {
            for (const cm of cloudCh.messages) {
              if (ids.includes(cm.id) && cm.senderId !== activeGuestId && !cm.seenBy.includes(activeGuestId)) {
                cm.seenBy.push(activeGuestId);
              }
            }
            saveCloudStore();
          }
        }

        if (vanishedIds.length > 0) {
          activeChatRoom.messages = activeChatRoom.messages.filter(
            (m) => !vanishedIds.includes(m.id)
          );
          broadcastToRoom(activeChatRoom, {
            type: 'chat:vanished',
            messageIds: vanishedIds,
          });
        } else {
          broadcastToRoom(activeChatRoom, {
            type: 'chat:seen_update',
            messageIds: ids,
            viewerId: activeGuestId,
          });
        }
        return;
      }

      if (type === 'chat:snap_viewed' && activeChatRoom && activeGuestId) {
        const messageId = String(msg.messageId || '');
        const target = activeChatRoom.messages.find((m) => m.id === messageId);
        if (!target) return;

        if (!target.viewedOnceBy.includes(activeGuestId)) {
          target.viewedOnceBy.push(activeGuestId);
        }

        if (target.vanish && target.senderId !== activeGuestId) {
          if (target.mediaId) {
            deleteMediaEverywhere(target.mediaId);
          }
          activeChatRoom.messages = activeChatRoom.messages.filter((m) => m.id !== messageId);
          broadcastToRoom(activeChatRoom, {
            type: 'chat:vanished',
            messageIds: [messageId],
          });
        }
        return;
      }

      if (type === 'chat:vanish_mode' && activeChatRoom && activeGuestId) {
        const enabled = Boolean(msg.enabled);
        activeChatRoom.vanishMode = enabled;
        if (typeof msg.vanishTimerSec === 'number' && msg.vanishTimerSec >= 0) {
          activeChatRoom.vanishTimerSec = Math.min(86400, Math.floor(msg.vanishTimerSec));
        }
        const cloudCh = getOrCreateCloudChannel(activeChatRoom.roomCode);
        cloudCh.vanishMode = activeChatRoom.vanishMode;
        cloudCh.vanishTimerSec = activeChatRoom.vanishTimerSec;
        cloudCh.updatedAt = Date.now();
        saveCloudStore();

        const vanishedIds: string[] = [];

        if (!enabled) {
          const remaining: ServerChatMessage[] = [];
          for (const m of activeChatRoom.messages) {
            if (m.vanish) {
              vanishedIds.push(m.id);
              if (m.mediaId) deleteMediaEverywhere(m.mediaId);
            } else {
              remaining.push(m);
            }
          }
          activeChatRoom.messages = remaining;
        }

        broadcastToRoom(activeChatRoom, {
          type: 'chat:vanish_mode',
          enabled,
          vanishTimerSec: activeChatRoom.vanishTimerSec,
          vanishedIds,
          toggledBy: activeGuestId,
        });
        return;
      }

      if (type === 'chat:sweep_vanish' && activeChatRoom) {
        const vanishedIds: string[] = [];
        const remaining: ServerChatMessage[] = [];
        for (const m of activeChatRoom.messages) {
          if (m.vanish && m.seenBy.length > 1) {
            vanishedIds.push(m.id);
            if (m.mediaId) deleteMediaEverywhere(m.mediaId);
          } else {
            remaining.push(m);
          }
        }
        activeChatRoom.messages = remaining;
        if (vanishedIds.length > 0) {
          broadcastToRoom(activeChatRoom, {
            type: 'chat:vanished',
            messageIds: vanishedIds,
          });
        }
        return;
      }

      if (type === 'chat:clear_all' && activeChatRoom && activeGuestId) {
        for (const m of activeChatRoom.messages) {
          if (m.mediaId) deleteMediaEverywhere(m.mediaId);
        }
        activeChatRoom.messages = [];
        const cloudCh = cloudStore.channels[activeChatRoom.roomCode];
        if (cloudCh) {
          for (const m of cloudCh.messages) {
            if (m.mediaId) deleteMediaEverywhere(m.mediaId);
          }
          cloudCh.messages = [];
          cloudCh.updatedAt = Date.now();
          saveCloudStore();
        }
        broadcastToRoom(activeChatRoom, {
          type: 'chat:cleared',
          clearedBy: activeGuestId,
        });
        return;
      }

      // ================= LUDO MULTIPLAYER EVENTS =================
      if (type === 'ludo:join') {
        const ludoCode = String(msg.ludoCode || '').trim().toUpperCase().slice(0, 12);
        const playerId = String(msg.playerId || '').trim().slice(0, 64);
        const playerName = String(msg.playerName || 'Player').trim().slice(0, 24);
        const avatarId = Number(msg.avatarId || 0);
        const maxPlayers = Number(msg.maxPlayers || 4) === 2 ? 2 : 4;
        if (!ludoCode || !playerId) return;

        let room = ludoRooms.get(ludoCode);
        if (!room) {
          room = {
            ludoCode,
            players: [],
            maxPlayers,
            started: false,
            lastState: null,
          };
          ludoRooms.set(ludoCode, room);
        }

        activeLudoRoom = room;
        activeLudoPlayerId = playerId;

        const existing = room.players.find((p) => p.playerId === playerId);
        if (existing) {
          existing.ws = ws;
          existing.playerName = playerName;
        } else {
          const usedColors = new Set(room.players.map((p) => p.color));
          const twoPlayerColors: Array<'red' | 'yellow'> = ['red', 'yellow'];
          const pool = room.maxPlayers === 2 ? twoPlayerColors : COLOR_ORDER;
          const nextColor = pool.find((c) => !usedColors.has(c)) || 'red';
          room.players.push({
            playerId,
            playerName,
            avatarId,
            color: nextColor,
            ws,
          });
        }

        const roster = room.players.map((p) => ({
          playerId: p.playerId,
          playerName: p.playerName,
          avatarId: p.avatarId,
          color: p.color,
          connected: true,
        }));

        broadcastLudoRoom(room, {
          type: 'ludo:roster',
          ludoCode: room.ludoCode,
          players: roster,
          started: room.started,
          lastState: room.lastState,
        });
        return;
      }

      if (type === 'ludo:start' && activeLudoRoom) {
        activeLudoRoom.started = true;
        broadcastLudoRoom(activeLudoRoom, {
          type: 'ludo:start',
          ludoCode: activeLudoRoom.ludoCode,
          players: activeLudoRoom.players.map((p) => ({
            playerId: p.playerId,
            playerName: p.playerName,
            avatarId: p.avatarId,
            color: p.color,
            connected: true,
          })),
        });
        return;
      }

      if (type === 'ludo:action' && activeLudoRoom) {
        if (msg.stateSnapshot) {
          activeLudoRoom.lastState = msg.stateSnapshot;
        }
        broadcastLudoRoom(
          activeLudoRoom,
          {
            type: 'ludo:action',
            action: msg.action,
          },
          ws
        );
      }
    });

    ws.on('close', () => {
      if (activeChatRoom && activeGuestId) {
        const member = activeChatRoom.members.get(activeGuestId);
        if (member) {
          member.sockets.delete(ws);
          if (member.sockets.size === 0) {
            const now = Date.now();
            member.online = false;
            member.lastOfflineAt = now;
            member.tabVisible = false;
            member.inChat = false;

            // When leaving, sweep seen vanish-mode messages
            const vanishedIds: string[] = [];
            if (activeChatRoom.vanishMode) {
              const remaining: ServerChatMessage[] = [];
              for (const m of activeChatRoom.messages) {
                if (m.vanish && m.seenBy.length > 1) {
                  vanishedIds.push(m.id);
                  if (m.mediaId) deleteMediaEverywhere(m.mediaId);
                } else {
                  remaining.push(m);
                }
              }
              activeChatRoom.messages = remaining;
            }

            activeChatRoom.presenceLog.push({
              id: crypto.randomUUID(),
              guestId: member.guestId,
              guestName: member.guestName,
              event: 'went_offline',
              timestamp: now,
            });
            if (activeChatRoom.presenceLog.length > 60) {
              activeChatRoom.presenceLog = activeChatRoom.presenceLog.slice(-60);
            }

            broadcastToRoom(activeChatRoom, {
              type: 'chat:presence',
              members: serializeMembers(activeChatRoom),
              presenceLog: activeChatRoom.presenceLog.slice(-40),
              vanishedIds,
            });
          }
        }
      }

      if (activeLudoRoom && activeLudoPlayerId) {
        activeLudoRoom.players = activeLudoRoom.players.filter(
          (p) => p.ws !== ws
        );
        broadcastLudoRoom(activeLudoRoom, {
          type: 'ludo:roster',
          ludoCode: activeLudoRoom.ludoCode,
          players: activeLudoRoom.players.map((p) => ({
            playerId: p.playerId,
            playerName: p.playerName,
            avatarId: p.avatarId,
            color: p.color,
            connected: true,
          })),
          started: activeLudoRoom.started,
        });
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(`import "/@vite/env";
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
    data: {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay extends HTMLElement {
  close() {}
}
if (typeof customElements !== 'undefined' && !customElements.get('vite-error-overlay')) {
  customElements.define('vite-error-overlay', ErrorOverlay);
}
`);
      });
    }

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server },
        ...(process.env.DISABLE_HMR === 'true' ? { ws: false as const } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Ludo Star server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
