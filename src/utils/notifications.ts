import firebaseConfig from '../../firebase-applet-config.json';
import { getApiUrl } from './network';

export interface LudoNativeBridge {
  isNativeAndroid: () => boolean;
  getNotificationPermissionState: () => string;
  requestNotificationPermission: () => void;
  openNotificationSettings: () => void;
  openNotificationChannelSettings: () => void;
  isIgnoringBatteryOptimizations: () => boolean;
  requestIgnoreBatteryOptimizations: () => void;
  openAppDetailsSettings: () => void;
  isBackgroundServiceRunning: () => boolean;
  setChatScreenActive: (active: boolean) => void;
  consumePendingOpenChat?: () => boolean;
  saveMediaToDownloads?: (dataUrl: string, fileName: string, mimeType: string) => boolean;
  cacheVideoFile?: (dataUrl: string, fileName: string) => string | null;
  beginNativeMediaWrite?: (fileName: string, mimeType: string) => string | null;
  appendNativeMediaChunk?: (sessionId: string, base64Chunk: string) => boolean;
  finishNativeMediaWrite?: (sessionId: string) => string | null;
  cancelNativeMediaWrite?: (sessionId: string) => void;
  getLocalMediaServerUrl?: () => string;
  getLocalMediaToken?: () => string;
  playNativeVideo?: (mediaIdOrUrl: string, title: string, mimeType: string) => void;
  updateNotificationConfig: (jsonConfig: string) => void;
  sendTestNotification: (title: string, body: string, vibrate: boolean) => void;
}

declare global {
  interface Window {
    LudoNative?: LudoNativeBridge;
    __ludostarPickingMedia?: boolean;
    __ludostarAuthInProgress?: boolean;
    __onLudoNativePermissionResult?: (state: string) => void;
  }
}

export function isNativeAndroid(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.LudoNative && window.LudoNative.isNativeAndroid?.())
  );
}

function holdVisibilityGuard(ms = 60000) {
  if (typeof window === 'undefined') return;
  window.__ludostarPickingMedia = true;
  let cleared = false;
  const clear = () => {
    if (cleared) return;
    cleared = true;
    window.removeEventListener('ludostar:native-resume', onResume);
    window.setTimeout(() => {
      window.__ludostarPickingMedia = false;
    }, 600);
  };
  const onResume = () => clear();
  window.addEventListener('ludostar:native-resume', onResume);
  window.setTimeout(clear, ms);
}

function getStoredChatProfile(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem('ludostar_secret_guest_v1') || '{}');
  } catch {
    return {};
  }
}

export function syncNativeNotificationConfig(overrides?: {
  enabled?: boolean;
  guestId?: string;
  guestName?: string;
  roomCode?: string;
  savedChannels?: string[];
  discreetMode?: boolean;
  chatPreview?: boolean;
  notifyOnline?: boolean;
  panelNotification?: boolean;
  vibration?: boolean;
  stayInChat?: boolean;
  openChatOnLaunch?: boolean;
}) {
  if (!isNativeAndroid() || !window.LudoNative) return;
  const saved = getStoredChatProfile();

  let guestId = overrides?.guestId;
  if (!guestId) {
    try {
      const prof = JSON.parse(localStorage.getItem('ludostar_profile_v1') || '{}') as {
        guestId?: string;
      };
      guestId = prof.guestId || '';
    } catch {
      guestId = '';
    }
  }

  const payload = {
    enabled:
      overrides?.enabled !== undefined
        ? overrides.enabled
        : Boolean(saved.notifEnabled),
    guestId: guestId || '',
    guestName:
      overrides?.guestName ||
      (typeof saved.guestName === 'string' ? saved.guestName : 'Guest'),
    channelCode:
      overrides?.roomCode !== undefined
        ? overrides.roomCode
        : typeof saved.roomCode === 'string'
        ? saved.roomCode
        : '',
    savedChannels:
      overrides?.savedChannels ||
      (Array.isArray(saved.savedChannels) ? saved.savedChannels : []),
    discreetMode:
      overrides?.discreetMode !== undefined
        ? overrides.discreetMode
        : Boolean(saved.discreetMode),
    chatPreview:
      overrides?.chatPreview !== undefined
        ? overrides.chatPreview
        : saved.chatPreview !== false,
    notifyOnline:
      overrides?.notifyOnline !== undefined
        ? overrides.notifyOnline
        : saved.notifyOnline !== false,
    panelNotification:
      overrides?.panelNotification !== undefined
        ? overrides.panelNotification
        : saved.panelNotification !== false,
    vibration:
      overrides?.vibration !== undefined
        ? overrides.vibration
        : saved.vibration !== false,
    stayInChat:
      overrides?.stayInChat !== undefined
        ? overrides.stayInChat
        : Boolean(saved.stayInChat),
    openChatOnLaunch:
      overrides?.openChatOnLaunch !== undefined
        ? overrides.openChatOnLaunch
        : Boolean(saved.openChatOnLaunch),
    firebaseProjectId: firebaseConfig.projectId,
    firestoreDatabaseId: firebaseConfig.firestoreDatabaseId || '(default)',
    firebaseApiKey: firebaseConfig.apiKey,
  };

  try {
    window.LudoNative.updateNotificationConfig(JSON.stringify(payload));
  } catch {
    // ignore bridge failure
  }
}

export function setNativeChatScreenActive(active: boolean) {
  if (!isNativeAndroid() || !window.LudoNative) return;
  try {
    window.LudoNative.setChatScreenActive(active);
  } catch {
    // ignore
  }
}

export function consumeNativePendingOpenChat(): boolean {
  if (!isNativeAndroid() || !window.LudoNative) return false;
  try {
    return Boolean(window.LudoNative.consumePendingOpenChat?.());
  } catch {
    return false;
  }
}

export function saveNativeMediaToDownloads(
  dataUrl: string,
  fileName: string,
  mimeType: string
): boolean {
  if (!isNativeAndroid() || !window.LudoNative?.saveMediaToDownloads) return false;
  try {
    return Boolean(window.LudoNative.saveMediaToDownloads(dataUrl, fileName, mimeType));
  } catch {
    return false;
  }
}

const nativeMediaUrlCache = new Map<string, string>();

export function cacheNativeVideoFile(dataUrl: string, fileName: string): string | null {
  if (!isNativeAndroid() || !window.LudoNative?.cacheVideoFile) return null;
  try {
    const res = window.LudoNative.cacheVideoFile(dataUrl, fileName);
    return res && res.length > 0 ? res : null;
  } catch {
    return null;
  }
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read blob'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function writeBlobViaChunkedBridge(
  blob: Blob,
  fileName: string,
  mimeType: string
): Promise<string | null> {
  const bridge = window.LudoNative;
  if (
    !bridge?.beginNativeMediaWrite ||
    !bridge?.appendNativeMediaChunk ||
    !bridge?.finishNativeMediaWrite
  ) {
    return null;
  }

  const sessionId = bridge.beginNativeMediaWrite(fileName, mimeType);
  if (!sessionId) return null;

  try {
    const CHUNK_BYTES = 192 * 1024;
    for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
      const slice = blob.slice(offset, Math.min(offset + CHUNK_BYTES, blob.size));
      const buf = new Uint8Array(await slice.arrayBuffer());
      const ok = bridge.appendNativeMediaChunk(sessionId, bytesToBase64(buf));
      if (!ok) {
        bridge.cancelNativeMediaWrite?.(sessionId);
        return null;
      }
    }
    const url = bridge.finishNativeMediaWrite(sessionId);
    return url && url.length > 0 ? url : null;
  } catch {
    bridge.cancelNativeMediaWrite?.(sessionId);
    return null;
  }
}

export async function prepareNativeMediaPlayback(
  blob: Blob,
  fileName: string,
  mimeType = 'video/mp4',
  cacheKey?: string
): Promise<string | null> {
  if (!isNativeAndroid() || !window.LudoNative || blob.size === 0) return null;

  if (cacheKey && nativeMediaUrlCache.has(cacheKey)) {
    const existing = nativeMediaUrlCache.get(cacheKey)!;
    if (existing.startsWith('/_capacitor_file_')) {
      return existing;
    }
    try {
      const check = await fetch(existing, { method: 'HEAD' });
      if (check.ok) return existing;
    } catch {
      // Fall through if server restarted or check blocked
    }
    nativeMediaUrlCache.delete(cacheKey);
  }

  // Primary path: Chunked JNI stream directly into Android app cache (bypasses PNA/CORS and multi-MB JNI strings)
  const chunkedUrl = await writeBlobViaChunkedBridge(blob, fileName, mimeType);
  if (chunkedUrl) {
    if (cacheKey) nativeMediaUrlCache.set(cacheKey, chunkedUrl);
    return chunkedUrl;
  }

  try {
    const baseUrl = window.LudoNative.getLocalMediaServerUrl?.() || '';
    const token = window.LudoNative.getLocalMediaToken?.() || '';
    if (baseUrl && token) {
      const uploadUrl = `${baseUrl}/upload?token=${encodeURIComponent(token)}&name=${encodeURIComponent(
        fileName
      )}&mime=${encodeURIComponent(mimeType)}`;
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Type': mimeType || 'application/octet-stream',
          'X-Token': token,
          'X-File-Name': fileName,
          'X-Mime-Type': mimeType,
        },
        body: blob,
      });
      if (res.ok) {
        const json = (await res.json()) as { id?: string; url?: string };
        if (json.url) {
          if (cacheKey) nativeMediaUrlCache.set(cacheKey, json.url);
          return json.url;
        }
      }
    }
  } catch {
    // Fall back to single-shot bridge write below
  }

  try {
    const dataUrl = await readBlobAsDataUrl(blob);
    const cachedUrl = cacheNativeVideoFile(dataUrl, fileName);
    if (cachedUrl) {
      if (cacheKey) nativeMediaUrlCache.set(cacheKey, cachedUrl);
      return cachedUrl;
    }
  } catch {
    // ignore
  }
  return null;
}

export function openNativeVideoPlayer(
  mediaIdOrUrl: string,
  title = 'Video Player',
  mimeType = 'video/mp4'
): boolean {
  if (!isNativeAndroid() || !window.LudoNative?.playNativeVideo || !mediaIdOrUrl) {
    return false;
  }
  try {
    window.LudoNative.playNativeVideo(mediaIdOrUrl, title, mimeType);
    return true;
  } catch {
    return false;
  }
}

export function getNativeBackgroundStatus(): {
  isAndroid: boolean;
  permission: NotificationPermission;
  batteryUnrestricted: boolean;
  serviceRunning: boolean;
} {
  if (!isNativeAndroid() || !window.LudoNative) {
    const perm =
      typeof window !== 'undefined' && 'Notification' in window
        ? Notification.permission
        : 'denied';
    return {
      isAndroid: false,
      permission: perm,
      batteryUnrestricted: true,
      serviceRunning: false,
    };
  }

  const rawPerm = window.LudoNative.getNotificationPermissionState?.() || 'default';
  const permission: NotificationPermission =
    rawPerm === 'granted' ? 'granted' : rawPerm === 'denied' ? 'denied' : 'default';

  return {
    isAndroid: true,
    permission,
    batteryUnrestricted: Boolean(window.LudoNative.isIgnoringBatteryOptimizations?.()),
    serviceRunning: Boolean(window.LudoNative.isBackgroundServiceRunning?.()),
  };
}

export function requestNativeBatteryUnrestricted() {
  if (!isNativeAndroid() || !window.LudoNative) return;
  holdVisibilityGuard(15000);
  window.LudoNative.requestIgnoreBatteryOptimizations();
}

export function openNativeNotificationSettings() {
  if (!isNativeAndroid() || !window.LudoNative) return;
  holdVisibilityGuard(15000);
  window.LudoNative.openNotificationSettings();
}

export function openNativeNotificationChannelSettings() {
  if (!isNativeAndroid() || !window.LudoNative) return;
  holdVisibilityGuard(15000);
  window.LudoNative.openNotificationChannelSettings();
}

export function openNativeAppDetailsSettings() {
  if (!isNativeAndroid() || !window.LudoNative) return;
  holdVisibilityGuard(15000);
  window.LudoNative.openAppDetailsSettings();
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  if (isNativeAndroid() && window.LudoNative) {
    const state = window.LudoNative.getNotificationPermissionState?.() || 'default';
    return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'default';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'denied';
  }
  return Notification.permission;
}

function requestAndroidPermissionAsync(): Promise<NotificationPermission> {
  return new Promise((resolve) => {
    if (!window.LudoNative) {
      resolve('denied');
      return;
    }

    const current = window.LudoNative.getNotificationPermissionState?.() || 'default';
    if (current === 'granted') {
      resolve('granted');
      return;
    }

    let settled = false;
    const finish = (state: string) => {
      if (settled) return;
      settled = true;
      window.__onLudoNativePermissionResult = undefined;
      window.removeEventListener('ludostar:native-resume', onResumeCheck);
      resolve(state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'default');
    };

    const onResumeCheck = () => {
      const updated = window.LudoNative?.getNotificationPermissionState?.() || 'denied';
      finish(updated);
    };

    window.__onLudoNativePermissionResult = (state: string) => {
      finish(state);
    };
    window.addEventListener('ludostar:native-resume', onResumeCheck);

    holdVisibilityGuard(15000);
    window.LudoNative.requestNotificationPermission();

    window.setTimeout(() => {
      const fallback = window.LudoNative?.getNotificationPermissionState?.() || 'denied';
      finish(fallback);
    }, 20000);
  });
}

export function isInsideIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export async function subscribeToBackgroundPush(params: {
  guestId: string;
  guestName: string;
  roomCode: string;
  savedChannels?: string[];
  discreetMode: boolean;
  chatPreview: boolean;
  notifyOnline: boolean;
  panelNotification: boolean;
  vibration: boolean;
}): Promise<{
  ok: boolean;
  permission: NotificationPermission;
  pushSupported: boolean;
  inAppOnly?: boolean;
  error?: string;
}> {
  // Native Android APK path (24/7 Sticky Foreground Service + Heads-Up Notifications)
  if (isNativeAndroid() && window.LudoNative) {
    const perm = await requestAndroidPermissionAsync();
    if (perm !== 'granted') {
      return {
        ok: false,
        permission: perm,
        pushSupported: true,
        error: 'Please allow Notifications in Android App Settings to receive 24/7 alerts.',
      };
    }

    syncNativeNotificationConfig({
      enabled: true,
      guestId: params.guestId,
      guestName: params.guestName,
      roomCode: params.roomCode,
      savedChannels: params.savedChannels,
      discreetMode: params.discreetMode,
      chatPreview: params.chatPreview,
      notifyOnline: params.notifyOnline,
      panelNotification: params.panelNotification,
      vibration: params.vibration,
    });

    return { ok: true, permission: 'granted', pushSupported: true };
  }

  // Web / PWA browser path
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: true,
      permission: 'denied',
      pushSupported: false,
      inAppOnly: true,
      error: 'Browser system notifications unsupported here',
    };
  }

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = 'denied';
    }
  }

  if (permission !== 'granted') {
    return {
      ok: true,
      permission,
      pushSupported: false,
      inAppOnly: true,
      error: isInsideIframe()
        ? 'System notifications are blocked inside embedded preview'
        : 'Browser notification permission is blocked',
    };
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: true, permission, pushSupported: false };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const keyRes = await fetch(getApiUrl('/api/push/vapid-public-key'));
    const { publicKey } = (await keyRes.json()) as { publicKey: string };

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      });
    }

    await fetch(getApiUrl('/api/push/subscribe'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...params,
        subscription: sub.toJSON(),
      }),
    });

    return { ok: true, permission, pushSupported: true };
  } catch (err) {
    return { ok: true, permission, pushSupported: false, error: String(err) };
  }
}

export async function updatePushPreferences(params: {
  guestId: string;
  discreetMode?: boolean;
  chatPreview?: boolean;
  notifyOnline?: boolean;
  panelNotification?: boolean;
  vibration?: boolean;
  stayInChat?: boolean;
  openChatOnLaunch?: boolean;
  versityMode?: boolean;
}) {
  if (isNativeAndroid()) {
    syncNativeNotificationConfig(params);
  }
  try {
    let endpoint: string | undefined;
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      endpoint = sub?.endpoint;
    }
    await fetch(getApiUrl('/api/push/preferences'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, endpoint }),
    });
  } catch {
    // ignore network failure
  }
}

export async function unsubscribeFromBackgroundPush(guestId: string) {
  if (isNativeAndroid()) {
    syncNativeNotificationConfig({ enabled: false, guestId });
  }
  try {
    let endpoint: string | undefined;
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      endpoint = sub?.endpoint;
      if (sub) await sub.unsubscribe();
    }
    await fetch(getApiUrl('/api/push/unsubscribe'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestId, endpoint }),
    });
  } catch {
    // ignore
  }
}

export async function triggerTestPush(
  guestId: string,
  discreetMode: boolean,
  vibration: boolean,
  chatPreview = true
): Promise<boolean> {
  if (vibration && typeof navigator !== 'undefined' && navigator.vibrate) {
    navigator.vibrate([140, 60, 140]);
  }

  const title = discreetMode ? 'Ludo Star' : 'Alex (Test)';
  const body = discreetMode
    ? 'Your daily dice reward is waiting!'
    : chatPreview
    ? 'Hey! Message text pops up right here even when the app is closed.'
    : 'New private message (preview hidden)';

  if (isNativeAndroid() && window.LudoNative) {
    window.LudoNative.sendTestNotification(title, body, vibration);
    return true;
  }

  try {
    let endpoint: string | undefined;
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      endpoint = sub?.endpoint;
    }
    const res = await fetch(getApiUrl('/api/push/test'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestId, endpoint, discreetMode, chatPreview, vibration }),
    });
    if (res.ok) return true;
  } catch {
    // fall back to local notification
  }

  if ('Notification' in window && Notification.permission === 'granted') {
    await showLocalBackgroundNotification(title, body, vibration);
    return true;
  }
  return false;
}

export async function showLocalBackgroundNotification(
  title: string,
  body: string,
  vibration = true
) {
  if (isNativeAndroid() && window.LudoNative) {
    window.LudoNative.sendTestNotification(title, body, vibration);
    return;
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && 'showNotification' in reg) {
        const opts: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag: `ludo-star-${Date.now()}`,
          renotify: true,
          ...(vibration ? { vibrate: [150, 75, 150] } : {}),
        };
        await reg.showNotification(title, opts);
        return;
      }
    }
    const notif = new Notification(title, { body, icon: '/pwa-192x192.png' });
    notif.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('ludostar:open-chat-from-notification'));
      notif.close();
    };
  } catch {
    // ignore inside restricted iframes
  }
}
