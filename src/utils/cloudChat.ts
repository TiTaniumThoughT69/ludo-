import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, isFirestoreQuotaError, OperationType } from '../firebase';
import { ChatMember, ChatMessage, ChatReplyTarget } from '../types';

export const MAX_CHANNEL_MEMBERS = 3;
const FIRESTORE_MEDIA_PREFIX = 'firestore://';
const FIRESTORE_CHUNK_RAW_BYTES = 500 * 1024; // ~667KB base64 per chunk, safely below 750KB/1MB rule limits
export const MAX_FIRESTORE_MEDIA_BYTES = 14.5 * 1024 * 1024; // 14.5MB cap (<= 29 chunks, <= 15MB rule)

const CAPACITY_CACHE_TTL_MS = 45_000;
const QUOTA_COOLDOWN_MS = 60_000;

const cloudMediaObjectUrlCache = new Map<string, string>();
const cloudMediaBlobCache = new Map<string, Blob>();
const cloudMediaDataUrlCache = new Map<string, string>();
const cloudMediaLoadingPromises = new Map<string, Promise<string>>();
const channelCapacityCache = new Map<string, { info: CloudChannelInfo; expiresAt: number }>();
let quotaCooldownUntilMs = 0;

export function markFirestoreQuotaCooldown(durationMs = QUOTA_COOLDOWN_MS): void {
  quotaCooldownUntilMs = Math.max(quotaCooldownUntilMs, Date.now() + durationMs);
}

export function isFirestoreQuotaCooldownActive(): boolean {
  return Date.now() < quotaCooldownUntilMs;
}

export function invalidateChannelCapacityCache(channelCode?: string): void {
  if (!channelCode) {
    channelCapacityCache.clear();
    return;
  }
  channelCapacityCache.delete(normalizeChannelCode(channelCode));
}

export type MediaKindHint = 'photo' | 'video' | 'voice';

export function normalizePlayableMimeType(
  rawMime?: string,
  expectedKind?: MediaKindHint
): string {
  const clean = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (
    clean === 'video/quicktime' ||
    clean === 'video/x-m4v' ||
    clean === 'video/mp4v-es'
  ) {
    return 'video/mp4';
  }
  if (clean && clean !== 'application/octet-stream') {
    return clean;
  }
  if (expectedKind === 'video') return 'video/mp4';
  if (expectedKind === 'voice') return 'audio/webm';
  if (expectedKind === 'photo') return 'image/jpeg';
  return clean || 'application/octet-stream';
}

export function sniffMimeFromBytes(
  bytes: Uint8Array,
  rawMime?: string,
  expectedKind?: MediaKindHint
): string {
  if (bytes.length >= 12) {
    // EBML header -> WebM or Matroska (MKV)
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      const scanLen = Math.min(bytes.length, 96);
      let headerAscii = '';
      for (let i = 4; i < scanLen; i++) {
        const c = bytes[i];
        if (c >= 32 && c <= 126) headerAscii += String.fromCharCode(c).toLowerCase();
      }
      if (headerAscii.includes('matroska')) {
        return 'video/x-matroska';
      }
      if (expectedKind === 'voice' || (rawMime && rawMime.toLowerCase().startsWith('audio/'))) {
        return 'audio/webm';
      }
      return 'video/webm';
    }

    // ISO Base Media File Format ('ftyp' at offset 4) -> MP4 / M4A / MOV / 3GP
    if (
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
      if (brand === 'm4a ' || expectedKind === 'voice') {
        return 'audio/mp4';
      }
      if (brand.startsWith('3g')) {
        return 'video/3gpp';
      }
      return 'video/mp4';
    }

    // Ogg container ('OggS')
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return expectedKind === 'voice' ? 'audio/ogg' : 'video/ogg';
    }

    // RIFF container -> AVI or WebP
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      const tag = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (tag === 'AVI ') return 'video/x-msvideo';
      if (tag === 'WEBP') return 'image/webp';
    }

    // JPEG / PNG / GIF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return 'image/gif';
    }

    // FLV
    if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) {
      return 'video/x-flv';
    }
  }

  return normalizePlayableMimeType(rawMime, expectedKind);
}

export function normalizeChannelCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
}

export function sanitizeDeviceGuestId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned || `guest_${Math.random().toString(36).slice(2, 10)}`;
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export interface CloudChannelInfo {
  channelCode: string;
  memberCount: number;
  maxMembers: number;
  isFull: boolean;
  alreadyMember: boolean;
}

export interface CloudJoinedChannelState {
  channelCode: string;
  memberIds: string[];
  vanishMode: boolean;
  vanishTimerSec: number;
}

function toMillis(val: unknown): number | null {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return null;
}

export async function checkCloudChannelCapacity(
  channelCode: string,
  guestId: string,
  options?: { bypassCache?: boolean }
): Promise<CloudChannelInfo> {
  const code = normalizeChannelCode(channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(guestId);
  if (code.length < 2) {
    throw new Error('Channel code must be at least 2 characters.');
  }

  const cacheKey = `${code}:${cleanGuestId}`;
  if (!options?.bypassCache) {
    const cached = channelCapacityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.info;
    }
  }

  const path = `channels/${code}`;
  try {
    const snap = await getDoc(doc(db, 'channels', code));
    let info: CloudChannelInfo;
    if (!snap.exists()) {
      info = {
        channelCode: code,
        memberCount: 0,
        maxMembers: MAX_CHANNEL_MEMBERS,
        isFull: false,
        alreadyMember: false,
      };
    } else {
      const memberIds: string[] = Array.isArray(snap.data().memberIds)
        ? snap.data().memberIds.map(String)
        : [];
      const alreadyMember = memberIds.includes(cleanGuestId);
      info = {
        channelCode: code,
        memberCount: memberIds.length,
        maxMembers: MAX_CHANNEL_MEMBERS,
        isFull: !alreadyMember && memberIds.length >= MAX_CHANNEL_MEMBERS,
        alreadyMember,
      };
    }
    channelCapacityCache.set(cacheKey, { info, expiresAt: Date.now() + CAPACITY_CACHE_TTL_MS });
    return info;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooldown();
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function checkCloudChannelCapacityOptional(
  channelCode: string,
  guestId: string
): Promise<CloudChannelInfo | null> {
  const code = normalizeChannelCode(channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(guestId);
  if (code.length < 2) return null;

  const cacheKey = `${code}:${cleanGuestId}`;
  const cached = channelCapacityCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.info;
  }
  if (isFirestoreQuotaCooldownActive()) {
    return null;
  }

  try {
    const snap = await getDoc(doc(db, 'channels', code));
    const memberIds: string[] =
      snap.exists() && Array.isArray(snap.data().memberIds)
        ? snap.data().memberIds.map(String)
        : [];
    const alreadyMember = memberIds.includes(cleanGuestId);
    const info: CloudChannelInfo = {
      channelCode: code,
      memberCount: memberIds.length,
      maxMembers: MAX_CHANNEL_MEMBERS,
      isFull: !alreadyMember && memberIds.length >= MAX_CHANNEL_MEMBERS,
      alreadyMember,
    };
    channelCapacityCache.set(cacheKey, { info, expiresAt: Date.now() + CAPACITY_CACHE_TTL_MS });
    return info;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooldown();
    }
    return null;
  }
}

export async function joinCloudChannel(params: {
  guestId: string;
  displayName: string;
  channelCode: string;
  vanishTimerSec: number;
}): Promise<CloudJoinedChannelState> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(params.guestId);
  const cleanName = params.displayName.trim().slice(0, 30) || 'Guest';
  if (code.length < 2) {
    throw new Error('Channel code must be at least 2 characters.');
  }

  const channelRef = doc(db, 'channels', code);
  const memberRef = doc(db, 'channels', code, 'members', cleanGuestId);
  const path = `channels/${code}`;

  try {
    const channelSnap = await getDoc(channelRef);
    const batch = writeBatch(db);

    let vanishMode = false;
    let vanishTimerSec = Math.min(86400, Math.max(0, Math.floor(params.vanishTimerSec ?? 10)));
    let nextMembers: string[] = [cleanGuestId];

    if (!channelSnap.exists()) {
      batch.set(channelRef, {
        channelCode: code,
        createdBy: cleanGuestId,
        memberIds: [cleanGuestId],
        vanishMode: false,
        vanishTimerSec,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(memberRef, {
        id: cleanGuestId,
        channelCode: code,
        guestName: cleanName,
        online: true,
        joinedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      });
    } else {
      const data = channelSnap.data();
      const memberIds: string[] = Array.isArray(data.memberIds) ? data.memberIds.map(String) : [];
      const alreadyMember = memberIds.includes(cleanGuestId);
      vanishMode = Boolean(data.vanishMode);
      vanishTimerSec = typeof data.vanishTimerSec === 'number' ? data.vanishTimerSec : vanishTimerSec;

      if (!alreadyMember) {
        if (memberIds.length >= MAX_CHANNEL_MEMBERS) {
          throw new Error(`Channel ${code} is full (max ${MAX_CHANNEL_MEMBERS} people).`);
        }
        nextMembers = [...memberIds, cleanGuestId];
        batch.update(channelRef, {
          memberIds: arrayUnion(cleanGuestId),
          updatedAt: serverTimestamp(),
        });
        const memberSnap = await getDoc(memberRef);
        if (memberSnap.exists()) {
          batch.update(memberRef, {
            guestName: cleanName,
            online: true,
            lastSeenAt: serverTimestamp(),
          });
        } else {
          batch.set(memberRef, {
            id: cleanGuestId,
            channelCode: code,
            guestName: cleanName,
            online: true,
            joinedAt: serverTimestamp(),
            lastSeenAt: serverTimestamp(),
          });
        }
      } else {
        nextMembers = memberIds;
        const memberSnap = await getDoc(memberRef);
        if (memberSnap.exists()) {
          batch.update(memberRef, {
            guestName: cleanName,
            online: true,
            lastSeenAt: serverTimestamp(),
          });
        } else {
          batch.set(memberRef, {
            id: cleanGuestId,
            channelCode: code,
            guestName: cleanName,
            online: true,
            joinedAt: serverTimestamp(),
            lastSeenAt: serverTimestamp(),
          });
        }
      }
    }

    await batch.commit();
    invalidateChannelCapacityCache(code);

    return {
      channelCode: code,
      memberIds: nextMembers,
      vanishMode,
      vanishTimerSec,
    };
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooldown();
    }
    if (error instanceof Error && error.message.includes('is full')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function leaveCloudChannel(params: {
  guestId: string;
  channelCode: string;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(params.guestId);
  if (!code) return;

  const path = `channels/${code}`;
  try {
    const channelRef = doc(db, 'channels', code);
    const channelSnap = await getDoc(channelRef);
    const batch = writeBatch(db);

    if (channelSnap.exists()) {
      const memberIds: string[] = Array.isArray(channelSnap.data().memberIds)
        ? channelSnap.data().memberIds.map(String)
        : [];
      if (memberIds.includes(cleanGuestId)) {
        batch.update(channelRef, {
          memberIds: arrayRemove(cleanGuestId),
          updatedAt: serverTimestamp(),
        });
      }
      batch.delete(doc(db, 'channels', code, 'members', cleanGuestId));
    }
    await batch.commit();
    invalidateChannelCapacityCache(code);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function kickCloudMember(params: {
  channelCode: string;
  targetGuestId: string;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanTargetId = sanitizeDeviceGuestId(params.targetGuestId);
  if (!code || !cleanTargetId) return;

  const path = `channels/${code}`;
  try {
    const channelRef = doc(db, 'channels', code);
    const channelSnap = await getDoc(channelRef);
    if (!channelSnap.exists()) return;

    const memberIds: string[] = Array.isArray(channelSnap.data().memberIds)
      ? channelSnap.data().memberIds.map(String)
      : [];

    const batch = writeBatch(db);
    if (memberIds.includes(cleanTargetId)) {
      batch.update(channelRef, {
        memberIds: arrayRemove(cleanTargetId),
        updatedAt: serverTimestamp(),
      });
    }
    batch.delete(doc(db, 'channels', code, 'members', cleanTargetId));
    await batch.commit();
    invalidateChannelCapacityCache(code);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateCloudMemberPresence(params: {
  channelCode: string;
  guestId: string;
  guestName: string;
  online: boolean;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(params.guestId);
  const cleanName = params.guestName.trim().slice(0, 30) || 'Guest';
  if (!code) return;
  try {
    await updateDoc(doc(db, 'channels', code, 'members', cleanGuestId), {
      guestName: cleanName,
      online: params.online,
      lastSeenAt: serverTimestamp(),
      ...(params.online ? {} : { typingUntilMs: 0 }),
    });
  } catch {
    // ignore transient presence errors when member left or channel is transitioning
  }
}

export async function updateCloudMemberTyping(params: {
  channelCode: string;
  guestId: string;
  isTyping: boolean;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanGuestId = sanitizeDeviceGuestId(params.guestId);
  if (!code) return;
  try {
    await updateDoc(doc(db, 'channels', code, 'members', cleanGuestId), {
      typingUntilMs: params.isTyping ? Date.now() + 6500 : 0,
      lastSeenAt: serverTimestamp(),
    });
  } catch {
    // ignore transient typing errors
  }
}

export async function saveCloudMessage(params: {
  channelCode: string;
  message: ChatMessage;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanSenderId = sanitizeDeviceGuestId(params.message.senderId);
  const cleanMsgId = sanitizeDeviceGuestId(params.message.id);
  const path = `channels/${code}/messages/${cleanMsgId}`;

  const payload: Record<string, unknown> = {
    id: cleanMsgId,
    channelCode: code,
    senderId: cleanSenderId,
    senderName: params.message.senderName.trim().slice(0, 30) || 'Guest',
    type: params.message.type,
    vanish: Boolean(params.message.vanish),
    seenBy: (params.message.seenBy || [cleanSenderId]).map(sanitizeDeviceGuestId).slice(0, MAX_CHANNEL_MEMBERS),
    createdAtMs: Math.max(1, Math.floor(params.message.createdAt || Date.now())),
    createdAt: serverTimestamp(),
  };

  if (typeof params.message.text === 'string' && params.message.text.length > 0) {
    payload.text = params.message.text.slice(0, 4000);
  }
  if (typeof params.message.mediaUrl === 'string' && params.message.mediaUrl.length > 0) {
    payload.mediaUrl = params.message.mediaUrl.slice(0, 500);
  }
  if (typeof params.message.mediaId === 'string' && params.message.mediaId.length > 0) {
    payload.mediaId = params.message.mediaId.slice(0, 128);
  }
  if (typeof params.message.mimeType === 'string' && params.message.mimeType.length > 0) {
    payload.mimeType = params.message.mimeType.slice(0, 100);
  }
  if (typeof params.message.caption === 'string' && params.message.caption.trim()) {
    payload.caption = params.message.caption.slice(0, 300);
  }
  if (typeof params.message.durationSec === 'number') {
    payload.durationSec = Math.max(0, Math.min(3600, Math.floor(params.message.durationSec)));
  }
  if (params.message.replyTo && params.message.replyTo.id) {
    const rt = params.message.replyTo;
    const rtType =
      rt.type === 'photo' || rt.type === 'video' || rt.type === 'voice' ? rt.type : 'text';
    payload.replyTo = {
      id: sanitizeDeviceGuestId(rt.id),
      senderId: sanitizeDeviceGuestId(rt.senderId || 'guest'),
      senderName: (rt.senderName || 'Guest').trim().slice(0, 30) || 'Guest',
      type: rtType,
      preview: (rt.preview || 'Message').trim().slice(0, 200),
    };
  }

  try {
    await setDoc(doc(db, 'channels', code, 'messages', cleanMsgId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markCloudMessagesSeen(
  channelCode: string,
  messagesToMark: ChatMessage[],
  viewerId: string
): Promise<void> {
  const code = normalizeChannelCode(channelCode);
  const cleanViewer = sanitizeDeviceGuestId(viewerId);
  if (!code || messagesToMark.length === 0) return;

  const eligible = messagesToMark.filter(
    (m) => m.senderId !== cleanViewer && !m.seenBy.includes(cleanViewer) && m.seenBy.length < MAX_CHANNEL_MEMBERS
  );
  if (eligible.length === 0) return;

  const batch = writeBatch(db);
  for (const m of eligible.slice(0, 40)) {
    batch.update(doc(db, 'channels', code, 'messages', sanitizeDeviceGuestId(m.id)), {
      seenBy: arrayUnion(cleanViewer),
    });
  }
  await batch.commit().catch(() => {});
}

export async function deleteCloudMessages(channelCode: string, messageIds: string[]): Promise<void> {
  const code = normalizeChannelCode(channelCode);
  if (!code || messageIds.length === 0) return;
  const batch = writeBatch(db);
  for (const id of messageIds.slice(0, 100)) {
    batch.delete(doc(db, 'channels', code, 'messages', sanitizeDeviceGuestId(id)));
  }
  await batch.commit().catch(() => {});
}

export async function clearCloudMessages(channelCode: string): Promise<void> {
  const code = normalizeChannelCode(channelCode);
  const path = `channels/${code}/messages`;
  try {
    const snap = await getDocs(query(collection(db, 'channels', code, 'messages'), limit(200)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function updateCloudVanishConfig(params: {
  channelCode: string;
  vanishMode: boolean;
  vanishTimerSec: number;
}): Promise<void> {
  const code = normalizeChannelCode(params.channelCode);
  const path = `channels/${code}`;
  try {
    await updateDoc(doc(db, 'channels', code), {
      vanishMode: params.vanishMode,
      vanishTimerSec: Math.min(86400, Math.max(0, Math.floor(params.vanishTimerSec))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function uploadMediaToCloud(params: {
  channelCode: string;
  senderId: string;
  blob: Blob;
  mimeType: string;
}): Promise<{ mediaId: string; mediaUrl: string; mimeType: string }> {
  const code = normalizeChannelCode(params.channelCode);
  const cleanSenderId = sanitizeDeviceGuestId(params.senderId);
  const rawCleanMime = (params.mimeType || params.blob.type || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (params.blob.size === 0) {
    throw new Error('Cannot send an empty media file.');
  }
  if (params.blob.size > MAX_FIRESTORE_MEDIA_BYTES) {
    throw new Error('Media is too large for cloud backup (keep videos/files under 14.5MB).');
  }

  const mediaId = sanitizeDeviceGuestId(generateUuid());
  const bytes = new Uint8Array(await params.blob.arrayBuffer());
  const cleanMime = sniffMimeFromBytes(bytes, rawCleanMime);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += FIRESTORE_CHUNK_RAW_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + FIRESTORE_CHUNK_RAW_BYTES, bytes.length));
    chunks.push(uint8ToBase64(slice));
  }

  if (chunks.length > 30) {
    throw new Error('Media has too many chunks (max 14.5MB).');
  }

  const headerRef = doc(db, 'channels', code, 'media', mediaId);
  const path = `channels/${code}/media/${mediaId}`;
  try {
    await setDoc(headerRef, {
      id: mediaId,
      channelCode: code,
      senderId: cleanSenderId,
      mimeType: cleanMime.slice(0, 100),
      chunkCount: chunks.length,
      totalBytes: bytes.length,
      createdAt: serverTimestamp(),
    });

    // Write chunks in batches of 10 to stay well within Firestore batch size limits
    for (let i = 0; i < chunks.length; i += 10) {
      const batch = writeBatch(db);
      const end = Math.min(i + 10, chunks.length);
      for (let idx = i; idx < end; idx++) {
        batch.set(doc(db, 'channels', code, 'media', mediaId, 'chunks', String(idx)), {
          index: idx,
          channelCode: code,
          mediaId,
          data: chunks[idx],
        });
      }
      await batch.commit();
    }

    const mediaUrl = `${FIRESTORE_MEDIA_PREFIX}${code}/${mediaId}`;
    // Pre-cache locally so sender plays instantly without re-downloading
    const cachedBlob =
      params.blob.type === cleanMime ? params.blob : new Blob([bytes], { type: cleanMime });
    const objectUrl = URL.createObjectURL(cachedBlob);
    cloudMediaBlobCache.set(mediaUrl, cachedBlob);
    cloudMediaObjectUrlCache.set(mediaUrl, objectUrl);

    return { mediaId, mediaUrl, mimeType: cleanMime };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function isFirestoreMediaUrl(url?: string): boolean {
  return Boolean(url && url.startsWith(FIRESTORE_MEDIA_PREFIX));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode media data URL'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export async function resolveCloudMediaUrl(
  mediaUrl: string,
  expectedKind?: MediaKindHint
): Promise<string> {
  if (!isFirestoreMediaUrl(mediaUrl)) {
    return mediaUrl;
  }
  const existingBlob = cloudMediaBlobCache.get(mediaUrl);
  const cached = cloudMediaObjectUrlCache.get(mediaUrl);
  if (cached && existingBlob) {
    const fixedMime = normalizePlayableMimeType(existingBlob.type, expectedKind);
    if (fixedMime === existingBlob.type) {
      return cached;
    }
    const normalizedBlob = new Blob([existingBlob], { type: fixedMime });
    const nextUrl = URL.createObjectURL(normalizedBlob);
    cloudMediaBlobCache.set(mediaUrl, normalizedBlob);
    cloudMediaObjectUrlCache.set(mediaUrl, nextUrl);
    return nextUrl;
  }
  if (cached) return cached;

  const inflight = cloudMediaLoadingPromises.get(mediaUrl);
  if (inflight) return inflight;

  const task = (async () => {
    const rest = mediaUrl.slice(FIRESTORE_MEDIA_PREFIX.length);
    const [rawCode, rawMediaId] = rest.split('/');
    const code = normalizeChannelCode(rawCode || '');
    const mediaId = sanitizeDeviceGuestId(rawMediaId || '');
    if (!code || !mediaId) throw new Error('Invalid cloud media URL');

    const headerSnap = await getDoc(doc(db, 'channels', code, 'media', mediaId));
    if (!headerSnap.exists()) {
      throw new Error('Media expired or removed');
    }
    const headerData = headerSnap.data();
    const rawMime = String(headerData.mimeType || 'application/octet-stream');
    const expectedChunkCount = Number(headerData.chunkCount || 0);

    const chunksSnap = await getDocs(
      query(
        collection(db, 'channels', code, 'media', mediaId, 'chunks'),
        orderBy('index', 'asc'),
        limit(30)
      )
    );
    if (expectedChunkCount > 0 && chunksSnap.docs.length < expectedChunkCount) {
      throw new Error('Media download incomplete. Please retry.');
    }

    const partBuffers: Uint8Array[] = [];
    let totalLen = 0;
    for (const d of chunksSnap.docs) {
      const b64 = String(d.data().data || '');
      if (b64) {
        const arr = base64ToUint8(b64);
        partBuffers.push(arr);
        totalLen += arr.length;
      }
    }
    if (totalLen === 0) {
      throw new Error('Media content empty');
    }

    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const arr of partBuffers) {
      combined.set(arr, offset);
      offset += arr.length;
    }

    const mimeType = sniffMimeFromBytes(combined, rawMime, expectedKind);
    const blob = new Blob([combined], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    cloudMediaBlobCache.set(mediaUrl, blob);
    cloudMediaObjectUrlCache.set(mediaUrl, objectUrl);
    return objectUrl;
  })().finally(() => {
    cloudMediaLoadingPromises.delete(mediaUrl);
  });

  cloudMediaLoadingPromises.set(mediaUrl, task);
  return task;
}

export async function resolveCloudMediaBlob(
  rawUrl?: string,
  resolvedSrc?: string,
  expectedKind: MediaKindHint = 'photo'
): Promise<{ blob: Blob; mimeType: string }> {
  if (!rawUrl && !resolvedSrc) {
    throw new Error('Media URL unavailable');
  }
  let urlToLoad = rawUrl;
  if (rawUrl && isFirestoreMediaUrl(rawUrl) && !cloudMediaBlobCache.has(rawUrl)) {
    urlToLoad = await resolveCloudMediaUrl(rawUrl, expectedKind);
  }
  let blob = rawUrl ? cloudMediaBlobCache.get(rawUrl) : undefined;
  if (!blob) {
    const fetchTarget =
      resolvedSrc || (urlToLoad && !isFirestoreMediaUrl(urlToLoad) ? urlToLoad : undefined);
    if (!fetchTarget) {
      throw new Error('Media data unavailable');
    }
    const res = await fetch(fetchTarget);
    if (!res.ok) {
      throw new Error('Could not download media');
    }
    blob = await res.blob();
  }
  const mimeType = normalizePlayableMimeType(blob.type, expectedKind);
  const typedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return { blob: typedBlob, mimeType };
}

export async function getCloudMediaDataUrlFallback(
  rawUrl?: string,
  resolvedSrc?: string,
  expectedKind: MediaKindHint = 'video'
): Promise<string> {
  const cacheKey = rawUrl || resolvedSrc || '';
  if (cacheKey && cloudMediaDataUrlCache.has(cacheKey)) {
    return cloudMediaDataUrlCache.get(cacheKey)!;
  }

  const { blob } = await resolveCloudMediaBlob(rawUrl, resolvedSrc, expectedKind);
  if (blob.size === 0) {
    throw new Error('Video data unavailable');
  }

  const dataUrl = await blobToDataUrl(blob);
  if (cacheKey) {
    cloudMediaDataUrlCache.set(cacheKey, dataUrl);
  }
  return dataUrl;
}

export async function deleteSingleCloudMedia(channelCode: string, mediaId: string): Promise<void> {
  const code = normalizeChannelCode(channelCode);
  const cleanMediaId = sanitizeDeviceGuestId(mediaId);
  if (!code || !cleanMediaId) return;
  try {
    const chunksSnap = await getDocs(
      query(collection(db, 'channels', code, 'media', cleanMediaId, 'chunks'), limit(30))
    );
    const batch = writeBatch(db);
    chunksSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'channels', code, 'media', cleanMediaId));
    await batch.commit();
  } catch {
    // ignore cleanup errors
  }
}

export function subscribeToChannelRealtime(
  channelCode: string,
  callbacks: {
    onChannelConfig: (cfg: { vanishMode: boolean; vanishTimerSec: number; memberIds: string[] }) => void;
    onMembers: (members: ChatMember[]) => void;
    onMessages: (messages: ChatMessage[]) => void;
    onError?: (err: unknown) => void;
  },
  options?: {
    messageLimit?: number;
  }
): () => void {
  const code = normalizeChannelCode(channelCode);
  const messageLimit = Math.max(1, Math.min(100, options?.messageLimit ?? 50));
  let unsubMembers: (() => void) | null = null;
  let unsubMessages: (() => void) | null = null;

  const forwardError = (error: unknown) => {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooldown();
    }
    callbacks.onError?.(error);
  };

  const attachSubListeners = () => {
    if (!unsubMembers) {
      unsubMembers = onSnapshot(
        query(collection(db, 'channels', code, 'members'), limit(MAX_CHANNEL_MEMBERS + 2)),
        (snap) => {
          const list: ChatMember[] = snap.docs.map((d) => {
            const data = d.data();
            const online = Boolean(data.online);
            const lastSeen = toMillis(data.lastSeenAt) ?? Date.now();
            const typingUntilMs =
              typeof data.typingUntilMs === 'number' && Number.isFinite(data.typingUntilMs)
                ? data.typingUntilMs
                : 0;
            return {
              guestId: String(data.id || d.id),
              guestName: String(data.guestName || 'Guest'),
              online,
              lastOnlineAt: online ? lastSeen : null,
              lastOfflineAt: online ? null : lastSeen,
              tabVisible: online,
              inChat: online,
              typingUntilMs,
            };
          });
          callbacks.onMembers(list);
        },
        forwardError
      );
    }

    if (!unsubMessages) {
      unsubMessages = onSnapshot(
        query(
          collection(db, 'channels', code, 'messages'),
          orderBy('createdAtMs', 'desc'),
          limit(messageLimit)
        ),
        (snap) => {
          const list: ChatMessage[] = snap.docs.map((d) => {
            const data = d.data();
            let replyTo: ChatReplyTarget | undefined;
            if (data.replyTo && typeof data.replyTo === 'object') {
              const rt = data.replyTo as Record<string, unknown>;
              const rtId = typeof rt.id === 'string' ? rt.id : '';
              if (rtId) {
                const rtType =
                  rt.type === 'photo' || rt.type === 'video' || rt.type === 'voice'
                    ? rt.type
                    : 'text';
                replyTo = {
                  id: rtId,
                  senderId: typeof rt.senderId === 'string' ? rt.senderId : '',
                  senderName: typeof rt.senderName === 'string' ? rt.senderName : 'Guest',
                  type: rtType,
                  preview: typeof rt.preview === 'string' ? rt.preview : 'Message',
                };
              }
            }
            return {
              id: String(data.id || d.id),
              roomCode: code,
              senderId: String(data.senderId || ''),
              senderName: String(data.senderName || 'Guest'),
              type: (data.type as ChatMessage['type']) || 'text',
              text: typeof data.text === 'string' ? data.text : undefined,
              mediaUrl: typeof data.mediaUrl === 'string' ? data.mediaUrl : undefined,
              mediaId: typeof data.mediaId === 'string' ? data.mediaId : undefined,
              mimeType: typeof data.mimeType === 'string' ? data.mimeType : undefined,
              caption: typeof data.caption === 'string' ? data.caption : undefined,
              durationSec: typeof data.durationSec === 'number' ? data.durationSec : undefined,
              replyTo,
              vanish: Boolean(data.vanish),
              createdAt: typeof data.createdAtMs === 'number' ? data.createdAtMs : Date.now(),
              seenBy: Array.isArray(data.seenBy) ? data.seenBy.map(String) : [],
            };
          });
          // Reverse descending query slice back to chronological ascending order
          callbacks.onMessages(list.reverse());
        },
        forwardError
      );
    }
  };

  const detachSubListeners = () => {
    unsubMembers?.();
    unsubMembers = null;
    unsubMessages?.();
    unsubMessages = null;
  };

  const unsubChannel = onSnapshot(
    doc(db, 'channels', code),
    (snap) => {
      if (!snap.exists()) {
        detachSubListeners();
        return;
      }
      const d = snap.data();
      callbacks.onChannelConfig({
        vanishMode: Boolean(d.vanishMode),
        vanishTimerSec: typeof d.vanishTimerSec === 'number' ? d.vanishTimerSec : 10,
        memberIds: Array.isArray(d.memberIds) ? d.memberIds.map(String) : [],
      });
      attachSubListeners();
    },
    forwardError
  );

  return () => {
    unsubChannel();
    detachSubListeners();
  };
}
