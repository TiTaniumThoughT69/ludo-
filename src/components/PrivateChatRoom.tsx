import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BatteryCharging,
  Bell,
  BellOff,
  Camera,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Ghost,
  GraduationCap,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  Play,
  Reply,
  RotateCcw,
  Send,
  Settings,
  Shield,
  Smartphone,
  Timer,
  Trash2,
  UserX,
  Users,
  Vibrate,
  Video,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ChatMember, ChatMessage, ChatReplyTarget } from '../types';
import { SnapchatCamera } from './SnapchatCamera';
import { InAppAlertBanner, InAppAlertPayload } from './InAppAlertBanner';
import {
  isChatPinRequired,
  PIN_HASH_KEY,
  PinLockModal,
  setChatPinRequired,
} from './PinLockModal';
import {
  getNativeBackgroundStatus,
  getNotificationPermission,
  isInsideIframe,
  isNativeAndroid,
  openNativeAppDetailsSettings,
  openNativeNotificationChannelSettings,
  openNativeNotificationSettings,
  openNativeVideoPlayer,
  prepareNativeMediaPlayback,
  requestNativeBatteryUnrestricted,
  saveNativeMediaToDownloads,
  showLocalBackgroundNotification,
  subscribeToBackgroundPush,
  syncNativeNotificationConfig,
  triggerTestPush,
  unsubscribeFromBackgroundPush,
  updatePushPreferences,
} from '../utils/notifications';
import { soundFX } from '../utils/sound';
import { getApiUrl, getServerBaseUrl, getWsUrl, resolveMediaUrl } from '../utils/network';
import { getFriendlyFirestoreErrorMessage, isFirestoreQuotaError } from '../firebase';
import {
  clearCloudMessages,
  deleteCloudMessages,
  deleteSingleCloudMedia,
  generateUuid,
  isFirestoreMediaUrl,
  isFirestoreQuotaCooldownActive,
  joinCloudChannel,
  kickCloudMember,
  leaveCloudChannel,
  markCloudMessagesSeen,
  markFirestoreQuotaCooldown,
  MAX_CHANNEL_MEMBERS,
  MAX_FIRESTORE_MEDIA_BYTES,
  MediaKindHint,
  normalizeChannelCode,
  normalizePlayableMimeType,
  resolveCloudMediaBlob,
  resolveCloudMediaUrl,
  sanitizeDeviceGuestId,
  saveCloudMessage,
  subscribeToChannelRealtime,
  updateCloudMemberPresence,
  updateCloudMemberTyping,
  updateCloudVanishConfig,
  uploadMediaToCloud,
} from '../utils/cloudChat';

const CHAT_PROFILE_KEY = 'ludostar_secret_guest_v1';

function deleteVanishedMessagesAndMedia(channelCode: string, targets: ChatMessage[]) {
  if (!channelCode || targets.length === 0) return;
  void deleteCloudMessages(
    channelCode,
    targets.map((m) => m.id)
  );
  for (const m of targets) {
    if (m.mediaId && isFirestoreMediaUrl(m.mediaUrl)) {
      void deleteSingleCloudMedia(channelCode, m.mediaId);
    }
  }
}

const SENDER_ACCENTS = [
  { name: 'text-sky-300', border: 'border-sky-400/30' },
  { name: 'text-emerald-300', border: 'border-emerald-400/30' },
  { name: 'text-amber-300', border: 'border-amber-400/30' },
];

function getSenderAccent(senderId: string) {
  let hash = 0;
  for (let i = 0; i < senderId.length; i++) {
    hash = (hash * 31 + senderId.charCodeAt(i)) >>> 0;
  }
  return SENDER_ACCENTS[hash % SENDER_ACCENTS.length];
}

function useResolvedMediaSrc(rawUrl?: string, expectedKind?: MediaKindHint) {
  const [state, setState] = useState<{ src: string | undefined; loading: boolean; error: boolean }>(() => {
    if (!rawUrl) return { src: undefined, loading: false, error: false };
    if (!isFirestoreMediaUrl(rawUrl)) return { src: resolveMediaUrl(rawUrl), loading: false, error: false };
    return { src: undefined, loading: true, error: false };
  });

  useEffect(() => {
    if (!rawUrl) {
      setState({ src: undefined, loading: false, error: false });
      return;
    }
    if (!isFirestoreMediaUrl(rawUrl)) {
      setState({ src: resolveMediaUrl(rawUrl), loading: false, error: false });
      return;
    }

    let cancelled = false;
    setState({ src: undefined, loading: true, error: false });
    resolveCloudMediaUrl(rawUrl, expectedKind)
      .then((blobUrl) => {
        if (!cancelled) setState({ src: blobUrl, loading: false, error: false });
      })
      .catch(() => {
        if (!cancelled) setState({ src: undefined, loading: false, error: true });
      });

    return () => {
      cancelled = true;
    };
  }, [rawUrl, expectedKind]);

  return state;
}

const videoPosterCache = new Map<string, string>();
let posterQueueTail: Promise<void> = Promise.resolve();

function extractVideoPosterOnce(videoSrc: string): Promise<string | null> {
  if (!videoSrc) return Promise.resolve(null);
  const existing = videoPosterCache.get(videoSrc);
  if (existing) return Promise.resolve(existing);

  const job = new Promise<string | null>((resolve) => {
    let settled = false;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const cleanup = () => {
      try {
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onloadeddata = null;
        video.onerror = null;
        video.pause();
        video.removeAttribute('src');
      } catch {
        // ignore cleanup error
      }
    };

    const finish = (poster: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      cleanup();
      if (poster) {
        videoPosterCache.set(videoSrc, poster);
      }
      resolve(poster);
    };

    const timerId = window.setTimeout(() => finish(null), 2000);

    const capture = () => {
      try {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (!vw || !vh) {
          finish(null);
          return;
        }
        const scale = Math.min(1, 360 / Math.max(vw, vh));
        const cw = Math.max(2, Math.round(vw * scale));
        const ch = Math.max(2, Math.round(vh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(video, 0, 0, cw, ch);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        finish(dataUrl.startsWith('data:image/') ? dataUrl : null);
      } catch {
        finish(null);
      }
    };

    video.onloadedmetadata = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        capture();
        return;
      }
      try {
        video.currentTime = Math.min(0.15, Math.max(0.01, (video.duration || 1) * 0.05));
      } catch {
        // wait for loadeddata
      }
    };
    video.onseeked = capture;
    video.onloadeddata = () => {
      if (video.videoWidth > 0) capture();
    };
    video.onerror = () => finish(null);
    video.src = videoSrc;
  });

  // Serialize poster extraction 1 at a time so Android hardware MediaCodec decoders are never exhausted
  const queued = posterQueueTail.then(() => job);
  posterQueueTail = queued.then(
    () => undefined,
    () => undefined
  );
  return queued;
}

const CloudPhoto: React.FC<{
  mediaUrl?: string;
  alt: string;
  className: string;
}> = ({ mediaUrl, alt, className }) => {
  const { src, loading, error } = useResolvedMediaSrc(mediaUrl, 'photo');
  if (loading) {
    return (
      <div className="min-h-[140px] min-w-[180px] bg-zinc-900 flex items-center justify-center">
        <Loader2 className="w-5 h-5 text-indigo-300 animate-spin" />
      </div>
    );
  }
  if (error || !src) {
    return (
      <div className="min-h-[120px] min-w-[160px] bg-zinc-900 flex items-center justify-center px-3 text-xs text-slate-400">
        Photo unavailable
      </div>
    );
  }
  return <img src={src} alt={alt} className={className} />;
};

function mimeToFileExt(mimeType: string, kindHint?: MediaKindHint): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('video/webm')) return 'webm';
  if (lower.includes('video/quicktime')) return 'mov';
  if (lower.includes('matroska')) return 'mkv';
  if (lower.includes('3gpp')) return '3gp';
  if (lower.includes('msvideo') || lower.includes('avi')) return 'avi';
  if (lower.includes('x-flv')) return 'flv';
  if (lower.includes('mp2t')) return 'ts';
  if (lower.includes('ms-wmv')) return 'wmv';
  if (lower.includes('video/ogg')) return 'ogv';
  if (lower.includes('video/mpeg')) return 'mpeg';
  if (lower.startsWith('video/')) return 'mp4';
  if (lower.includes('image/png')) return 'png';
  if (lower.includes('image/webp')) return 'webp';
  if (lower.includes('image/gif')) return 'gif';
  if (lower.startsWith('image/')) return 'jpg';
  if (lower.includes('audio/ogg')) return 'ogg';
  if (lower.includes('audio/webm')) return 'webm';
  if (lower.startsWith('audio/')) return 'm4a';
  if (kindHint === 'video') return 'mp4';
  if (kindHint === 'voice') return 'm4a';
  return 'jpg';
}

function inferVideoMimeFromFilename(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.3gp')) return 'video/3gpp';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.flv')) return 'video/x-flv';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.m2ts')) return 'video/mp2t';
  if (lower.endsWith('.wmv')) return 'video/x-ms-wmv';
  if (lower.endsWith('.ogv')) return 'video/ogg';
  if (lower.endsWith('.mpg') || lower.endsWith('.mpeg')) return 'video/mpeg';
  return 'video/mp4';
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Could not convert file for download.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read media file.'));
    reader.readAsDataURL(blob);
  });
}

const ZoomableCloudPhoto: React.FC<{
  mediaUrl?: string;
  alt: string;
}> = ({ mediaUrl, alt }) => {
  const { src, loading, error } = useResolvedMediaSrc(mediaUrl, 'photo');
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const gestureRef = useRef<{
    mode: 'none' | 'pan' | 'pinch';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    startDist: number;
    origScale: number;
    lastTapAt: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    startDist: 0,
    origScale: 1,
    lastTapAt: 0,
  });

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [mediaUrl]);

  const applyScale = useCallback((nextScale: number) => {
    const clamped = Math.min(4, Math.max(1, Number(nextScale.toFixed(2))));
    setScale(clamped);
    if (clamped <= 1) {
      setOffset({ x: 0, y: 0 });
    }
  }, []);

  if (loading) {
    return (
      <div className="min-h-[160px] min-w-[180px] flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-indigo-300 animate-spin" />
      </div>
    );
  }

  if (error || !src) {
    return (
      <div className="min-h-[120px] min-w-[160px] flex items-center justify-center px-4 text-xs text-slate-400">
        Photo unavailable
      </div>
    );
  }

  const getTouchDist = (t1: React.Touch, t2: React.Touch) =>
    Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  return (
    <div
      className="relative w-full h-full flex items-center justify-center overflow-hidden touch-none select-none"
      onWheel={(e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.35 : -0.35;
        applyScale(scale + delta);
      }}
      onDoubleClick={() => {
        if (scale > 1.05) {
          applyScale(1);
        } else {
          setOffset({ x: 0, y: 0 });
          setScale(2.5);
        }
      }}
      onMouseDown={(e) => {
        if (scale <= 1) return;
        gestureRef.current.mode = 'pan';
        gestureRef.current.startX = e.clientX;
        gestureRef.current.startY = e.clientY;
        gestureRef.current.origX = offset.x;
        gestureRef.current.origY = offset.y;
      }}
      onMouseMove={(e) => {
        if (gestureRef.current.mode !== 'pan' || scale <= 1) return;
        setOffset({
          x: gestureRef.current.origX + (e.clientX - gestureRef.current.startX),
          y: gestureRef.current.origY + (e.clientY - gestureRef.current.startY),
        });
      }}
      onMouseUp={() => {
        gestureRef.current.mode = 'none';
      }}
      onMouseLeave={() => {
        gestureRef.current.mode = 'none';
      }}
      onTouchStart={(e) => {
        if (e.touches.length === 2) {
          gestureRef.current.mode = 'pinch';
          gestureRef.current.startDist = getTouchDist(e.touches[0], e.touches[1]);
          gestureRef.current.origScale = scale;
        } else if (e.touches.length === 1) {
          const now = Date.now();
          if (now - gestureRef.current.lastTapAt < 280) {
            gestureRef.current.lastTapAt = 0;
            if (scale > 1.05) {
              applyScale(1);
            } else {
              setOffset({ x: 0, y: 0 });
              setScale(2.5);
            }
            return;
          }
          gestureRef.current.lastTapAt = now;
          if (scale > 1) {
            gestureRef.current.mode = 'pan';
            gestureRef.current.startX = e.touches[0].clientX;
            gestureRef.current.startY = e.touches[0].clientY;
            gestureRef.current.origX = offset.x;
            gestureRef.current.origY = offset.y;
          }
        }
      }}
      onTouchMove={(e) => {
        if (e.touches.length === 2 && gestureRef.current.mode === 'pinch') {
          const dist = getTouchDist(e.touches[0], e.touches[1]);
          if (gestureRef.current.startDist > 0) {
            const ratio = dist / gestureRef.current.startDist;
            applyScale(gestureRef.current.origScale * ratio);
          }
        } else if (e.touches.length === 1 && gestureRef.current.mode === 'pan' && scale > 1) {
          setOffset({
            x: gestureRef.current.origX + (e.touches[0].clientX - gestureRef.current.startX),
            y: gestureRef.current.origY + (e.touches[0].clientY - gestureRef.current.startY),
          });
        }
      }}
      onTouchEnd={(e) => {
        if (e.touches.length === 1 && scale > 1) {
          gestureRef.current.mode = 'pan';
          gestureRef.current.startX = e.touches[0].clientX;
          gestureRef.current.startY = e.touches[0].clientY;
          gestureRef.current.origX = offset.x;
          gestureRef.current.origY = offset.y;
        } else if (e.touches.length === 0) {
          gestureRef.current.mode = 'none';
        }
      }}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={{
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          transition: gestureRef.current.mode === 'none' ? 'transform 140ms ease-out' : 'none',
        }}
        className="max-h-full max-w-full object-contain pointer-events-none select-none"
      />

      <div
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/80 border border-white/20 text-white shadow-xl backdrop-blur-sm z-10"
      >
        <button
          type="button"
          onClick={() => applyScale(scale - 0.5)}
          disabled={scale <= 1}
          aria-label="Zoom out"
          className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35 flex items-center justify-center transition"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="min-w-[44px] text-center font-mono-num text-xs font-bold">
          {scale.toFixed(1)}x
        </span>
        <button
          type="button"
          onClick={() => applyScale(scale + 0.5)}
          disabled={scale >= 4}
          aria-label="Zoom in"
          className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35 flex items-center justify-center transition"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        {scale > 1 && (
          <button
            type="button"
            onClick={() => applyScale(1)}
            className="px-2.5 h-8 rounded-lg bg-indigo-500/80 hover:bg-indigo-500 text-[11px] font-bold transition"
          >
            Reset
          </button>
        )}
      </div>
    </div>
  );
};

const CloudVideoThumbnail: React.FC<{
  mediaUrl?: string;
  durationSec?: number;
}> = ({ mediaUrl, durationSec }) => {
  const { src, loading, error } = useResolvedMediaSrc(mediaUrl, 'video');
  const [poster, setPoster] = useState<string | null>(() =>
    src ? videoPosterCache.get(src) || null : null
  );

  useEffect(() => {
    if (!src) {
      setPoster(null);
      return;
    }
    const cached = videoPosterCache.get(src);
    if (cached) {
      setPoster(cached);
      return;
    }
    let cancelled = false;
    void extractVideoPosterOnce(src).then((thumb) => {
      if (!cancelled && thumb) setPoster(thumb);
    });
    return () => {
      cancelled = true;
    };
  }, [src]);

  return (
    <div className="relative h-44 w-56 sm:w-64 bg-gradient-to-br from-zinc-900 via-[#151828] to-black flex items-center justify-center overflow-hidden">
      {poster ? (
        <img
          src={poster}
          alt="Video thumbnail"
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="flex flex-col items-center gap-1.5 text-slate-400">
          {loading ? (
            <Loader2 className="w-6 h-6 text-indigo-300 animate-spin" />
          ) : (
            <Video className="w-7 h-7 text-rose-400/80" />
          )}
        </div>
      )}

      <div className="absolute inset-0 bg-black/35 flex items-center justify-center">
        <div className="w-12 h-12 rounded-full bg-black/75 border border-white/25 flex items-center justify-center shadow-xl">
          {error ? (
            <Video className="w-5 h-5 text-slate-300" />
          ) : (
            <Play className="w-5 h-5 text-white fill-white ml-0.5" />
          )}
        </div>
      </div>

      <div className="absolute bottom-2 left-2 px-2.5 py-0.5 rounded-full bg-black/75 border border-white/15 text-[11px] font-semibold text-white flex items-center gap-1">
        <Video className="w-3 h-3 text-rose-400" />
        <span>
          {error
            ? 'Tap to open'
            : durationSec
            ? `Video · ${durationSec}s`
            : 'Tap to watch'}
        </span>
      </div>
    </div>
  );
};

function isNativeExoOnlyVideo(mimeType?: string, mediaUrl?: string): boolean {
  const m = (mimeType || '').toLowerCase();
  if (
    m.includes('matroska') ||
    m.includes('msvideo') ||
    m.includes('avi') ||
    m.includes('3gpp') ||
    m.includes('x-flv') ||
    m.includes('ms-wmv') ||
    m.includes('mp2t') ||
    m.includes('video/mpeg')
  ) {
    return true;
  }
  const u = (mediaUrl || '').toLowerCase();
  return /\.(mkv|avi|3gp|flv|wmv|ts|mts|m2ts|mpeg|mpg)(\?|#|$)/.test(u);
}

const CloudVideo: React.FC<{
  mediaUrl?: string;
  mimeType?: string;
  title?: string;
  className: string;
  autoPlay?: boolean;
  controls?: boolean;
  muted?: boolean;
  preload?: 'none' | 'metadata' | 'auto';
}> = ({ mediaUrl, mimeType, title, className, autoPlay, controls, muted, preload = 'auto' }) => {
  const { src: resolvedSrc, loading, error: resolveError } = useResolvedMediaSrc(mediaUrl, 'video');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [effectiveSrc, setEffectiveSrc] = useState<string | undefined>(resolvedSrc);
  const [nativePreparedUrl, setNativePreparedUrl] = useState<string | null>(null);
  const [detectedMime, setDetectedMime] = useState<string>(mimeType || 'video/mp4');
  const [preparingPlayer, setPreparingPlayer] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(Boolean(muted));
  const triedNativeHttpInlineRef = useRef(false);
  const autoLaunchedNativeRef = useRef(false);

  useEffect(() => {
    setEffectiveSrc(resolvedSrc);
    setNativePreparedUrl(null);
    setDetectedMime(mimeType || 'video/mp4');
    setPreparingPlayer(false);
    setPlaybackError(false);
    setIsPlaying(false);
    setIsMuted(Boolean(muted));
    triedNativeHttpInlineRef.current = false;
    autoLaunchedNativeRef.current = false;
  }, [resolvedSrc, mediaUrl, mimeType, muted]);

  const ensureNativeHttpUrl = useCallback(async (): Promise<{
    url: string | null;
    mime: string;
  }> => {
    if (nativePreparedUrl) {
      return { url: nativePreparedUrl, mime: detectedMime };
    }
    const { blob, mimeType: blobMime } = await resolveCloudMediaBlob(
      mediaUrl,
      effectiveSrc || resolvedSrc,
      'video'
    );
    const finalMime = blobMime || mimeType || 'video/mp4';
    setDetectedMime(finalMime);
    const ext = mimeToFileExt(finalMime, 'video');
    const url = await prepareNativeMediaPlayback(
      blob,
      `chat_video_${Date.now()}.${ext}`,
      finalMime,
      mediaUrl || resolvedSrc
    );
    if (url) {
      setNativePreparedUrl(url);
    }
    return { url, mime: finalMime };
  }, [nativePreparedUrl, detectedMime, mediaUrl, effectiveSrc, resolvedSrc, mimeType]);

  // On Android APK, pre-cache video onto native storage in background so HD Player & Save respond instantly
  useEffect(() => {
    if (!isNativeAndroid() || !resolvedSrc) return;
    if (resolvedSrc.startsWith('http://127.0.0.1:') || resolvedSrc.startsWith('http://localhost:')) {
      setNativePreparedUrl(resolvedSrc);
      return;
    }

    let cancelled = false;
    const exoOnly = isNativeExoOnlyVideo(mimeType, mediaUrl || resolvedSrc);
    if (exoOnly) {
      setPlaybackError(true);
      setPreparingPlayer(true);
    }

    void ensureNativeHttpUrl()
      .then(({ url, mime }) => {
        if (cancelled) return;
        if (exoOnly && url && !autoLaunchedNativeRef.current) {
          autoLaunchedNativeRef.current = true;
          openNativeVideoPlayer(url, title || 'Video', mime);
        }
      })
      .catch(() => {
        // Ignore background pre-cache failure; inline blob or retry handles it
      })
      .finally(() => {
        if (!cancelled && exoOnly) {
          setPreparingPlayer(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedSrc, mimeType, mediaUrl, title, ensureNativeHttpUrl]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
    }
  }, [isMuted, effectiveSrc]);

  const tryStartPlayback = useCallback(async () => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      await vid.play();
      setIsPlaying(true);
    } catch {
      // Android WebView / mobile browsers often block unmuted autoplay outside direct user click
      if (!vid.muted) {
        vid.muted = true;
        setIsMuted(true);
        try {
          await vid.play();
          setIsPlaying(true);
          return;
        } catch {
          // user tap overlay handles explicit gesture
        }
      }
      setIsPlaying(false);
    }
  }, []);

  const launchNativePlayerFallback = useCallback(async () => {
    setPreparingPlayer(true);
    try {
      const { url, mime } = await ensureNativeHttpUrl();
      const target =
        url ||
        (effectiveSrc && /^https?:\/\//i.test(effectiveSrc) ? effectiveSrc : null) ||
        (resolvedSrc && /^https?:\/\//i.test(resolvedSrc) ? resolvedSrc : null);
      if (target) {
        openNativeVideoPlayer(target, title || 'Video', mime);
      }
    } catch {
      // ignore; user can still Retry or Save
    } finally {
      setPreparingPlayer(false);
    }
  }, [ensureNativeHttpUrl, effectiveSrc, resolvedSrc, title]);

  const handleVideoFailure = useCallback(async () => {
    if (isNativeAndroid()) {
      const alreadyUsingLocalHttp = Boolean(
        effectiveSrc &&
          (effectiveSrc.startsWith('http://127.0.0.1:') || effectiveSrc.startsWith('http://localhost:'))
      );

      if (!alreadyUsingLocalHttp && !triedNativeHttpInlineRef.current) {
        triedNativeHttpInlineRef.current = true;
        setPreparingPlayer(true);
        try {
          const { url } = await ensureNativeHttpUrl();
          if (url) {
            setEffectiveSrc(url);
            setPlaybackError(false);
            return;
          }
        } catch {
          // fall through to native ExoPlayer / error UI
        } finally {
          setPreparingPlayer(false);
        }
      }

      // WebView cannot decode this codec/container: open built-in Media3 ExoPlayer automatically
      setPlaybackError(true);
      if (!autoLaunchedNativeRef.current) {
        autoLaunchedNativeRef.current = true;
        void launchNativePlayerFallback();
      }
      return;
    }

    setPlaybackError(true);
  }, [effectiveSrc, ensureNativeHttpUrl, launchNativePlayerFallback]);

  if (loading) {
    return (
      <div className="min-h-[200px] min-w-[220px] rounded-2xl bg-zinc-900 flex flex-col items-center justify-center gap-2 p-6">
        <Loader2 className="w-6 h-6 text-indigo-300 animate-spin" />
        <span className="text-xs text-slate-300">Loading video...</span>
      </div>
    );
  }

  if (resolveError || !effectiveSrc || playbackError) {
    return (
      <div className="min-h-[190px] min-w-[240px] max-w-xs rounded-2xl bg-zinc-900 border border-white/10 flex flex-col items-center justify-center gap-3 p-5 text-center">
        {preparingPlayer ? (
          <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
        ) : (
          <Video className="w-8 h-8 text-rose-400" />
        )}
        <div className="text-xs text-slate-300">
          {resolveError
            ? 'Video unavailable or expired.'
            : preparingPlayer
            ? 'Opening HD Player...'
            : isNativeAndroid()
            ? 'Tap below to play this video in the built-in HD Player.'
            : 'Browser cannot decode this video format inline. You can Retry or Save to play locally.'}
        </div>
        {!resolveError && effectiveSrc && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isNativeAndroid() && (
              <button
                type="button"
                disabled={preparingPlayer}
                onClick={() => void launchNativePlayerFallback()}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-xs font-bold text-slate-950 flex items-center gap-1.5 shadow-md"
              >
                <Play className="w-3.5 h-3.5 fill-slate-950" />
                <span>{preparingPlayer ? 'Opening...' : 'Play Video (HD Player)'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setPlaybackError(false);
                if (isNativeAndroid()) {
                  autoLaunchedNativeRef.current = false;
                }
                if (videoRef.current) {
                  videoRef.current.load();
                  void tryStartPlayback();
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    const { blob, mimeType: bMime } = await resolveCloudMediaBlob(
                      mediaUrl,
                      effectiveSrc,
                      'video'
                    );
                    const finalMime = bMime || mimeType || 'video/mp4';
                    const ext = mimeToFileExt(finalMime, 'video');
                    const fileName = `LudoStar_video_${Date.now()}.${ext}`;
                    if (isNativeAndroid()) {
                      const prepared = await prepareNativeMediaPlayback(
                        blob,
                        fileName,
                        finalMime,
                        mediaUrl || resolvedSrc
                      );
                      const payload = prepared || (await blobToDataUrl(blob));
                      saveNativeMediaToDownloads(payload, fileName, finalMime);
                    } else {
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = fileName;
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
                    }
                  } catch {
                    // ignore
                  }
                })();
              }}
              className="px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-xs font-semibold text-white flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative w-full h-full flex items-center justify-center">
      <video
        ref={videoRef}
        key={effectiveSrc}
        src={effectiveSrc}
        autoPlay={autoPlay}
        controls={controls}
        playsInline
        muted={isMuted}
        preload={preload}
        onLoadedData={() => {
          if (autoPlay) {
            void tryStartPlayback();
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onError={() => {
          void handleVideoFailure();
        }}
        className={className}
      />

      {controls && !isPlaying && (
        <button
          type="button"
          onClick={() => {
            const vid = videoRef.current;
            if (!vid) return;
            vid.muted = isMuted;
            void vid
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => {
                vid.muted = true;
                setIsMuted(true);
                void vid.play().then(() => setIsPlaying(true)).catch(() => {});
              });
          }}
          aria-label="Play video"
          className="absolute inset-0 m-auto w-16 h-16 rounded-full bg-black/75 hover:bg-black/90 border border-white/30 text-white flex items-center justify-center shadow-2xl transition active:scale-95"
        >
          <Play className="w-7 h-7 fill-white ml-1" />
        </button>
      )}

      {controls && isNativeAndroid() && (
        <button
          type="button"
          disabled={preparingPlayer}
          onClick={() => void launchNativePlayerFallback()}
          aria-label="Open in HD Player"
          className="absolute top-3 left-3 px-3 py-1.5 rounded-full bg-black/75 hover:bg-black/90 disabled:opacity-60 border border-white/25 text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg"
        >
          {preparingPlayer ? (
            <Loader2 className="w-3.5 h-3.5 text-emerald-300 animate-spin" />
          ) : (
            <Video className="w-3.5 h-3.5 text-emerald-300" />
          )}
          <span>{preparingPlayer ? 'Opening...' : 'HD Player'}</span>
        </button>
      )}

      {controls && (
        <button
          type="button"
          onClick={() => {
            const nextMuted = !isMuted;
            setIsMuted(nextMuted);
            if (videoRef.current) {
              videoRef.current.muted = nextMuted;
              if (!nextMuted) {
                void videoRef.current.play().catch(() => {});
              }
            }
          }}
          aria-label={isMuted ? 'Unmute video' : 'Mute video'}
          className="absolute top-3 right-3 px-3 py-1.5 rounded-full bg-black/75 border border-white/25 text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg"
        >
          {isMuted ? (
            <>
              <VolumeX className="w-3.5 h-3.5 text-amber-300" />
              <span>Tap for sound</span>
            </>
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
          )}
        </button>
      )}
    </div>
  );
};

const CloudAudio: React.FC<{
  mediaUrl?: string;
  className: string;
  autoPlay?: boolean;
}> = ({ mediaUrl, className, autoPlay }) => {
  const { src, loading, error } = useResolvedMediaSrc(mediaUrl, 'voice');
  const [playErr, setPlayErr] = useState(false);

  useEffect(() => {
    setPlayErr(false);
  }, [src, mediaUrl]);

  if (loading) {
    return (
      <div className="h-8 flex items-center gap-2 text-[11px] text-slate-300">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>Loading audio...</span>
      </div>
    );
  }
  if (error || !src || playErr) {
    return (
      <div className="flex items-center gap-2 text-[11px] text-slate-300">
        <span>Audio unavailable</span>
        {src && playErr && (
          <button
            type="button"
            onClick={() => setPlayErr(false)}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white font-semibold"
          >
            Retry
          </button>
        )}
      </div>
    );
  }
  return (
    <audio
      src={src}
      autoPlay={autoPlay}
      controls
      preload="metadata"
      onError={() => setPlayErr(true)}
      className={className}
    />
  );
};

function buildReplyTarget(msg: ChatMessage): ChatReplyTarget {
  let preview = '';
  if (msg.type === 'text') {
    preview = (msg.text || '').trim().slice(0, 140) || 'Message';
  } else if (msg.type === 'photo') {
    preview = msg.caption?.trim() ? `📷 ${msg.caption.trim().slice(0, 120)}` : '📷 Photo';
  } else if (msg.type === 'video') {
    preview = msg.caption?.trim() ? `🎥 ${msg.caption.trim().slice(0, 120)}` : '🎥 Video';
  } else {
    preview = msg.durationSec ? `🎤 Voice (${msg.durationSec}s)` : '🎤 Voice message';
  }
  return {
    id: msg.id,
    senderId: msg.senderId,
    senderName: msg.senderName.trim().slice(0, 30) || 'Guest',
    type: msg.type,
    preview: preview.slice(0, 200),
  };
}

const SWIPE_REPLY_THRESHOLD = 46;
const SWIPE_REPLY_MAX_X = 76;

const SwipeableMessageRow: React.FC<{
  isMe: boolean;
  highlighted?: boolean;
  onReply: () => void;
  rowRef?: (el: HTMLDivElement | null) => void;
  children: React.ReactNode;
}> = ({ isMe, highlighted, onReply, rowRef, children }) => {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gestureRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    mode: 'pending' | 'horizontal' | 'vertical';
    hapticFired: boolean;
    lastDragX: number;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    mode: 'pending',
    hapticFired: false,
    lastDragX: 0,
  });
  const suppressClickRef = useRef(false);

  const resetGesture = () => {
    gestureRef.current.active = false;
    gestureRef.current.pointerId = null;
    gestureRef.current.mode = 'pending';
    gestureRef.current.hapticFired = false;
    gestureRef.current.lastDragX = 0;
    setDragging(false);
    setDragX(0);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('audio, input, textarea, [data-no-swipe="true"]')) return;

    gestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      mode: 'pending',
      hapticFired: false,
      lastDragX: 0,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId || g.mode === 'vertical') return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;

    if (g.mode === 'pending') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx) * 0.9 || dx < 4) {
        g.mode = 'vertical';
        return;
      }
      g.mode = 'horizontal';
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture is unavailable
      }
    }

    if (g.mode === 'horizontal') {
      const clamped = Math.max(0, Math.min(SWIPE_REPLY_MAX_X, dx * 0.85));
      g.lastDragX = clamped;
      setDragX(clamped);

      if (clamped >= SWIPE_REPLY_THRESHOLD && !g.hapticFired) {
        g.hapticFired = true;
        try {
          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            navigator.vibrate(18);
          }
        } catch {
          // ignore
        }
      }
    }
  };

  const finishGesture = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;

    const wasHorizontal = g.mode === 'horizontal';
    const triggered = wasHorizontal && g.lastDragX >= SWIPE_REPLY_THRESHOLD;

    if (wasHorizontal) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 120);
    }

    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }

    resetGesture();
    if (triggered) {
      onReply();
    }
  };

  const iconOpacity = Math.min(1, dragX / SWIPE_REPLY_THRESHOLD);
  const iconScale = 0.6 + Math.min(0.5, (dragX / SWIPE_REPLY_THRESHOLD) * 0.45);
  const readyToReply = dragX >= SWIPE_REPLY_THRESHOLD;

  return (
    <div
      ref={rowRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishGesture}
      onPointerCancel={finishGesture}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      className={`relative group touch-pan-y select-none transition-colors duration-300 rounded-2xl ${
        highlighted ? 'bg-indigo-500/20 ring-2 ring-indigo-400/75 px-1.5 py-1 -mx-1.5' : ''
      }`}
    >
      {dragX > 2 && (
        <div
          style={{
            opacity: iconOpacity,
            transform: `translateY(-50%) scale(${iconScale})`,
          }}
          className={`absolute left-1 top-1/2 pointer-events-none w-8 h-8 rounded-full flex items-center justify-center shadow-lg transition-colors ${
            readyToReply ? 'bg-indigo-500 text-white' : 'bg-white/15 text-slate-200'
          }`}
        >
          <Reply className="w-4 h-4" />
        </div>
      )}

      <div
        style={{
          transform: dragX > 0 ? `translate3d(${dragX}px, 0, 0)` : undefined,
          transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
      >
        {children}
      </div>
    </div>
  );
};

interface PrivateChatRoomProps {
  guestId: string;
  onExitToLudo: () => void;
}

function formatVanishTimer(sec: number): string {
  if (sec <= 0) return 'On Exit';
  if (sec >= 3600) return `${Math.round(sec / 3600)}hr`;
  if (sec >= 60) return `${Math.round(sec / 60)}m`;
  return `${sec}s`;
}

function formatTime(ts: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export const PrivateChatRoom: React.FC<PrivateChatRoomProps> = ({
  guestId,
  onExitToLudo,
}) => {
  const effectiveGuestId = sanitizeDeviceGuestId(guestId);

  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(CHAT_PROFILE_KEY) || '{}');
    } catch {
      return {};
    }
  })();

  const initialChannels: string[] = (() => {
    const list: string[] = Array.isArray(saved.savedChannels)
      ? saved.savedChannels
          .map((c: unknown) => normalizeChannelCode(String(c || '')))
          .filter((c: string) => c.length >= 2)
      : [];
    if (saved.roomCode) {
      const active = normalizeChannelCode(String(saved.roomCode));
      if (active.length >= 2 && !list.includes(active)) {
        list.unshift(active);
      }
    }
    return Array.from(new Set(list));
  })();

  const initialSavedName =
    typeof saved.guestName === 'string' ? saved.guestName.trim().slice(0, 24) : '';

  const [guestName, setGuestName] = useState<string>(initialSavedName);
  const [joinNickname, setJoinNickname] = useState<string>(initialSavedName);
  const [roomCode, setRoomCode] = useState<string>('');
  const [roomCodeInput, setRoomCodeInput] = useState<string>(
    saved.roomCode ? normalizeChannelCode(String(saved.roomCode)) : ''
  );
  const [savedChannels, setSavedChannels] = useState<string[]>(initialChannels);
  const [channelCounts, setChannelCounts] = useState<
    Record<string, { memberCount: number; maxMembers: number; isFull: boolean }>
  >({});
  const [joinedRoom, setJoinedRoom] = useState<boolean>(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joiningChannel, setJoiningChannel] = useState<boolean>(false);
  const [restoringChannel, setRestoringChannel] = useState<boolean>(() =>
    Boolean(saved.roomCode && normalizeChannelCode(String(saved.roomCode)).length >= 2)
  );

  // Real-time cloud room state
  const [connected, setConnected] = useState(false);
  const [vanishMode, setVanishMode] = useState(false);
  const [vanishTimerSec, setVanishTimerSec] = useState<number>(saved.vanishTimerSec ?? 10);
  const [members, setMembers] = useState<ChatMember[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [textInput, setTextInput] = useState('');
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const replyingToRef = useRef<ChatMessage | null>(null);
  useEffect(() => {
    replyingToRef.current = replyingTo;
  }, [replyingTo]);
  const messageRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const highlightTimerRef = useRef<number | null>(null);

  const startReplyToMessage = useCallback((target: ChatMessage) => {
    setReplyingTo(target);
    textInputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      textInputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const scrollToMessage = useCallback((targetId: string) => {
    const el = messageRowRefs.current[targetId];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(targetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === targetId ? null : cur));
    }, 1600);
  }, []);

  // Camera & Snap viewer
  const [showCamera, setShowCamera] = useState(false);
  const [activeSnap, setActiveSnap] = useState<ChatMessage | null>(null);

  // Modals & Notification controls
  const [showVanishModal, setShowVanishModal] = useState(false);
  const [showNotifModal, setShowNotifModal] = useState(false);
  const [showClearModal, setShowClearModal] = useState(false);
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [kickTarget, setKickTarget] = useState<ChatMember | null>(null);
  const [kickingMemberId, setKickingMemberId] = useState<string | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [nicknameInput, setNicknameInput] = useState(initialSavedName);
  const [nicknameSavedMsg, setNicknameSavedMsg] = useState<string | null>(null);
  const [showPinSettingsModal, setShowPinSettingsModal] = useState(false);
  const [pinActionMode, setPinActionMode] = useState<'create' | 'change' | null>(null);
  const [pinRequired, setPinRequired] = useState<boolean>(() => isChatPinRequired());
  const [pinNotice, setPinNotice] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const skipPresenceOfflineRoomRef = useRef<string | null>(null);

  const guestNameRef = useRef(guestName);
  useEffect(() => {
    guestNameRef.current = guestName;
  }, [guestName]);

  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const vanishModeRef = useRef(vanishMode);
  useEffect(() => {
    vanishModeRef.current = vanishMode;
  }, [vanishMode]);

  const [usingServerFallback, setUsingServerFallback] = useState(false);
  const usingServerFallbackRef = useRef(false);
  usingServerFallbackRef.current = usingServerFallback;

  const [notifEnabled, setNotifEnabled] = useState<boolean>(() =>
    saved.notifEnabled !== undefined ? Boolean(saved.notifEnabled) : isNativeAndroid()
  );
  const [panelNotification, setPanelNotification] = useState<boolean>(
    saved.panelNotification !== false
  );
  const [vibrationEnabled, setVibrationEnabled] = useState<boolean>(
    saved.vibration !== false
  );
  const [discreetMode, setDiscreetMode] = useState<boolean>(Boolean(saved.discreetMode));
  const [chatPreview, setChatPreview] = useState<boolean>(saved.chatPreview !== false);
  const [notifyOnline, setNotifyOnline] = useState<boolean>(saved.notifyOnline !== false);
  // Strictly OFF by default & APK-only — user manually turns ON inside APK app
  const [stayInChat, setStayInChat] = useState<boolean>(
    () => isNativeAndroid() && Boolean(saved.stayInChat)
  );
  const [openChatOnLaunch, setOpenChatOnLaunch] = useState<boolean>(
    () => isNativeAndroid() && Boolean(saved.openChatOnLaunch)
  );
  // Strictly OFF by default & Web-only — combines Stay in Chat & Direct Open + Direct Open Chat on App Launch
  const [versityMode, setVersityMode] = useState<boolean>(
    () => !isNativeAndroid() && Boolean(saved.versityMode)
  );
  const [notifStatusMsg, setNotifStatusMsg] = useState<string | null>(null);
  const [nativeStatus, setNativeStatus] = useState(() => getNativeBackgroundStatus());
  const [inAppAlert, setInAppAlert] = useState<InAppAlertPayload | null>(null);
  const inAppAlertTimerRef = useRef<number | null>(null);
  const [downloadingMediaId, setDownloadingMediaId] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<{ text: string; isError?: boolean } | null>(
    null
  );
  const downloadNoticeTimerRef = useRef<number | null>(null);

  const showDownloadNotice = useCallback((text: string, isError = false) => {
    setDownloadNotice({ text, isError });
    if (downloadNoticeTimerRef.current !== null) {
      window.clearTimeout(downloadNoticeTimerRef.current);
    }
    downloadNoticeTimerRef.current = window.setTimeout(() => {
      setDownloadNotice(null);
    }, 3000);
  }, []);

  const showChatAlert = useCallback((payload: InAppAlertPayload) => {
    setInAppAlert(payload);
    if (inAppAlertTimerRef.current !== null) {
      window.clearTimeout(inAppAlertTimerRef.current);
    }
    inAppAlertTimerRef.current = window.setTimeout(() => {
      setInAppAlert((cur) => (cur?.id === payload.id ? null : cur));
    }, 3600);
  }, []);

  useEffect(() => {
    const refreshNative = () => {
      const updated = getNativeBackgroundStatus();
      setNativeStatus(updated);
      if (updated.isAndroid && updated.permission === 'granted' && notifPrefsRef.current.notifEnabled) {
        syncNativeNotificationConfig({
          enabled: true,
          guestId: effectiveGuestId,
          guestName: guestNameRef.current || 'Guest',
          roomCode,
          savedChannels,
          stayInChat: notifPrefsRef.current.stayInChat,
          openChatOnLaunch: notifPrefsRef.current.openChatOnLaunch,
        });
      }
    };
    window.addEventListener('ludostar:native-resume', refreshNative);
    window.addEventListener('ludostar:native-permission', refreshNative);
    window.addEventListener('focus', refreshNative);
    return () => {
      window.removeEventListener('ludostar:native-resume', refreshNative);
      window.removeEventListener('ludostar:native-permission', refreshNative);
      window.removeEventListener('focus', refreshNative);
    };
  }, [effectiveGuestId, roomCode, savedChannels]);

  const notifPrefsRef = useRef({
    notifEnabled,
    panelNotification,
    vibrationEnabled,
    discreetMode,
    chatPreview,
    notifyOnline,
    stayInChat,
    openChatOnLaunch,
  });
  useEffect(() => {
    notifPrefsRef.current = {
      notifEnabled,
      panelNotification,
      vibrationEnabled,
      discreetMode,
      chatPreview,
      notifyOnline,
      stayInChat,
      openChatOnLaunch,
    };
  }, [
    notifEnabled,
    panelNotification,
    vibrationEnabled,
    discreetMode,
    chatPreview,
    notifyOnline,
    stayInChat,
    openChatOnLaunch,
  ]);

  const wsRef = useRef<WebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const lastCloudTypingSentRef = useRef<number>(0);
  const partnerTypingTimersRef = useRef<Record<string, number>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Gallery upload & Voice recording state
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const voiceDiscardedRef = useRef(false);
  const voiceSecondsRef = useRef(0);
  const copiedCodeTimerRef = useRef<number | null>(null);
  const nicknameTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (inAppAlertTimerRef.current !== null) window.clearTimeout(inAppAlertTimerRef.current);
      if (downloadNoticeTimerRef.current !== null) window.clearTimeout(downloadNoticeTimerRef.current);
      if (typingTimeoutRef.current !== null) window.clearTimeout(typingTimeoutRef.current);
      if (copiedCodeTimerRef.current !== null) window.clearTimeout(copiedCodeTimerRef.current);
      if (nicknameTimerRef.current !== null) window.clearTimeout(nicknameTimerRef.current);
    };
  }, []);

  // Persist nickname, joined channel & preferences locally across app closes and sync 24/7 native service
  useEffect(() => {
    if (restoringChannel) return;
    localStorage.setItem(
      CHAT_PROFILE_KEY,
      JSON.stringify({
        guestName,
        roomCode,
        savedChannels,
        vanishTimerSec,
        notifEnabled,
        panelNotification,
        vibration: vibrationEnabled,
        discreetMode,
        chatPreview,
        notifyOnline,
        stayInChat: isNativeAndroid() ? stayInChat : false,
        openChatOnLaunch: isNativeAndroid() ? openChatOnLaunch : false,
        versityMode: !isNativeAndroid() ? versityMode : false,
      })
    );
    window.dispatchEvent(new Event('ludostar:prefs-updated'));
    syncNativeNotificationConfig({
      enabled: notifEnabled,
      guestId: effectiveGuestId,
      guestName: guestName || 'Guest',
      roomCode,
      savedChannels,
      discreetMode,
      chatPreview,
      notifyOnline,
      panelNotification,
      vibration: vibrationEnabled,
      stayInChat: isNativeAndroid() ? stayInChat : false,
      openChatOnLaunch: isNativeAndroid() ? openChatOnLaunch : false,
    });
  }, [
    restoringChannel,
    effectiveGuestId,
    guestName,
    roomCode,
    savedChannels,
    vanishTimerSec,
    notifEnabled,
    panelNotification,
    vibrationEnabled,
    discreetMode,
    chatPreview,
    notifyOnline,
    stayInChat,
    openChatOnLaunch,
    versityMode,
  ]);

  const canUseExpressFallback = !isNativeAndroid() || Boolean(getServerBaseUrl());

  const joinViaExpressFallback = useCallback(
    async (targetCode: string, displayName: string, timerSec: number) => {
      const res = await fetch(getApiUrl('/api/chat/channel/join'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId: effectiveGuestId,
          displayName,
          roomCode: targetCode,
          vanishTimerSec: timerSec,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        roomCode?: string;
        memberCount?: number;
        vanishMode?: boolean;
        vanishTimerSec?: number;
        messages?: ChatMessage[];
      };
      if (!res.ok || !json.ok || !json.roomCode) {
        throw new Error(json.error || 'Could not join channel.');
      }
      setUsingServerFallback(true);
      usingServerFallbackRef.current = true;
      setGuestName(displayName);
      setJoinNickname(displayName);
      guestNameRef.current = displayName;
      setRoomCode(json.roomCode);
      setRoomCodeInput(json.roomCode);
      setVanishMode(Boolean(json.vanishMode));
      setVanishTimerSec(
        typeof json.vanishTimerSec === 'number' ? json.vanishTimerSec : timerSec
      );
      if (Array.isArray(json.messages)) {
        setMessages(json.messages);
      }
      setChannelCounts((prev) => ({
        ...prev,
        [json.roomCode!]: {
          memberCount: typeof json.memberCount === 'number' ? json.memberCount : 1,
          maxMembers: MAX_CHANNEL_MEMBERS,
          isFull: false,
        },
      }));
      setSavedChannels((prev) =>
        [json.roomCode!, ...prev.filter((c) => c !== json.roomCode!)].slice(0, 12)
      );
      setJoinedRoom(true);
    },
    [effectiveGuestId]
  );

  // Auto-restore last joined channel on app reopen (no login required)
  useEffect(() => {
    const savedCode = saved.roomCode ? normalizeChannelCode(String(saved.roomCode)) : '';
    if (savedCode.length < 2) {
      setRestoringChannel(false);
      return;
    }

    let cancelled = false;
    const restoreName =
      initialSavedName || `Guest ${effectiveGuestId.slice(-3).toUpperCase()}`;
    const savedTimer = Number(saved.vanishTimerSec ?? 10);

    const boot = async () => {
      try {
        if (isFirestoreQuotaCooldownActive() && canUseExpressFallback) {
          await joinViaExpressFallback(savedCode, restoreName, savedTimer);
          return;
        }
        const joined = await joinCloudChannel({
          guestId: effectiveGuestId,
          displayName: restoreName,
          channelCode: savedCode,
          vanishTimerSec: savedTimer,
        });
        if (cancelled) return;
        setUsingServerFallback(false);
        usingServerFallbackRef.current = false;
        setGuestName(restoreName);
        setJoinNickname(restoreName);
        guestNameRef.current = restoreName;
        setRoomCode(joined.channelCode);
        setRoomCodeInput(joined.channelCode);
        setVanishMode(joined.vanishMode);
        setVanishTimerSec(joined.vanishTimerSec);
        setSavedChannels((prev) =>
          prev.includes(joined.channelCode) ? prev : [joined.channelCode, ...prev]
        );
        setJoinedRoom(true);
      } catch (err) {
        if (cancelled) return;
        if (isFirestoreQuotaError(err)) {
          markFirestoreQuotaCooldown();
          if (canUseExpressFallback) {
            try {
              await joinViaExpressFallback(savedCode, restoreName, savedTimer);
              return;
            } catch (fallbackErr) {
              if (cancelled) return;
              setRoomCode('');
              setJoinedRoom(false);
              setJoinError(
                fallbackErr instanceof Error
                  ? fallbackErr.message
                  : getFriendlyFirestoreErrorMessage(err)
              );
              return;
            }
          }
        }
        setRoomCode('');
        setJoinedRoom(false);
        if (isFirestoreQuotaError(err)) {
          setJoinError(getFriendlyFirestoreErrorMessage(err));
        } else if (err instanceof Error && err.message.includes('is full')) {
          setJoinError(err.message);
        } else {
          setJoinError('Could not reconnect automatically. Tap Open on your saved channel.');
        }
      } finally {
        if (!cancelled) {
          setRestoringChannel(false);
        }
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-scroll to bottom when messages, typing, or mobile soft-keyboard viewport change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typingUsers]);

  useEffect(() => {
    if (!joinedRoom || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const handleViewportChange = () => {
      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (document.activeElement === textInputRef.current) {
        messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
      }
    };
    vv.addEventListener('resize', handleViewportChange);
    vv.addEventListener('scroll', handleViewportChange);
    return () => {
      vv.removeEventListener('resize', handleViewportChange);
      vv.removeEventListener('scroll', handleViewportChange);
    };
  }, [joinedRoom]);

  // Authoritative Cloud Firestore Real-time Sync + Best-Effort Typing/Push WS
  useEffect(() => {
    if (!joinedRoom || !roomCode) return;

    let initialMessagesLoaded = false;
    const knownMessageIds = new Set<string>();
    const prevOnlineByMember = new Map<string, boolean>();
    const prevTypingByMember = new Map<string, boolean>();
    let initialMembersLoaded = false;
    let selfConfirmedInRoom = false;

    setConnected(typeof navigator === 'undefined' ? true : navigator.onLine);
    const handleOnlineStatus = () => setConnected(navigator.onLine);
    window.addEventListener('online', handleOnlineStatus);
    window.addEventListener('offline', handleOnlineStatus);

    const evictSelfFromRoom = () => {
      skipPresenceOfflineRoomRef.current = roomCode;
      try {
        const raw = JSON.parse(localStorage.getItem(CHAT_PROFILE_KEY) || '{}') as Record<
          string,
          unknown
        >;
        raw.roomCode = '';
        localStorage.setItem(CHAT_PROFILE_KEY, JSON.stringify(raw));
      } catch {
        // ignore storage failure
      }
      syncNativeNotificationConfig({ roomCode: '' });
      setJoinedRoom(false);
      setRoomCode('');
      setRoomCodeInput('');
      setMembers([]);
      setMessages([]);
      setReplyingTo(null);
      setTypingUsers({});
      setActiveSnap(null);
      setShowSettingsModal(false);
      setShowLeaveModal(false);
      setKickTarget(null);
      setJoinError(`You were removed from group ${roomCode}.`);
    };

    let unsubFirestore: (() => void) | null = null;
    if (!usingServerFallback) {
      const activeName = guestNameRef.current.trim() || 'Guest';
      void updateCloudMemberPresence({
        channelCode: roomCode,
        guestId: effectiveGuestId,
        guestName: activeName,
        online: document.visibilityState === 'visible',
      });

      unsubFirestore = subscribeToChannelRealtime(
        roomCode,
        {
          onChannelConfig: (cfg) => {
            setConnected(true);
            setVanishMode(cfg.vanishMode);
            setVanishTimerSec(cfg.vanishTimerSec);

            if (cfg.memberIds.includes(effectiveGuestId)) {
              selfConfirmedInRoom = true;
              return;
            }
            if (selfConfirmedInRoom) {
              evictSelfFromRoom();
            }
          },
          onMembers: (list) => {
            setConnected(true);
            const now = Date.now();
            const prefs = notifPrefsRef.current;

            for (const m of list) {
              if (m.guestId === effectiveGuestId) continue;
              const wasOnline = prevOnlineByMember.get(m.guestId);
              const wasTyping = prevTypingByMember.get(m.guestId) ?? false;
              const isTypingNow = Boolean(m.typingUntilMs && m.typingUntilMs > now);

              if (partnerTypingTimersRef.current[m.guestId]) {
                clearTimeout(partnerTypingTimersRef.current[m.guestId]);
                delete partnerTypingTimersRef.current[m.guestId];
              }

              if (isTypingNow) {
                setTypingUsers((prev) => ({ ...prev, [m.guestId]: m.guestName }));
                const remaining = Math.max(800, (m.typingUntilMs || now) - now);
                partnerTypingTimersRef.current[m.guestId] = window.setTimeout(() => {
                  setTypingUsers((prev) => {
                    if (!prev[m.guestId]) return prev;
                    const next = { ...prev };
                    delete next[m.guestId];
                    return next;
                  });
                }, remaining);
              } else {
                setTypingUsers((prev) => {
                  if (!prev[m.guestId]) return prev;
                  const next = { ...prev };
                  delete next[m.guestId];
                  return next;
                });
              }

              if (initialMembersLoaded && prefs.notifEnabled) {
                if (wasOnline === false && m.online && prefs.notifyOnline) {
                  if (prefs.panelNotification && document.visibilityState === 'hidden') {
                    void showLocalBackgroundNotification(
                      prefs.discreetMode ? 'Ludo Star' : m.guestName,
                      prefs.discreetMode ? 'Your match room is ready!' : 'Joined the chat online',
                      prefs.vibrationEnabled
                    );
                  } else if (document.visibilityState === 'visible') {
                    showChatAlert({
                      id: `online-${m.guestId}-${now}`,
                      kind: 'online',
                      title: prefs.discreetMode ? 'Ludo Star' : m.guestName,
                      body: prefs.discreetMode ? 'Friend joined match table!' : 'Came online now',
                    });
                  }
                } else if (!wasTyping && isTypingNow && document.visibilityState === 'visible') {
                  showChatAlert({
                    id: `typing-${m.guestId}-${now}`,
                    kind: 'typing',
                    title: prefs.discreetMode ? 'Ludo Star' : m.guestName,
                    body: prefs.discreetMode ? 'Table update...' : 'Is typing a message...',
                  });
                }
              }
            }

            prevOnlineByMember.clear();
            prevTypingByMember.clear();
            for (const m of list) {
              prevOnlineByMember.set(m.guestId, m.online);
              prevTypingByMember.set(m.guestId, Boolean(m.typingUntilMs && m.typingUntilMs > now));
            }
            initialMembersLoaded = true;
            setMembers(list);
          },
          onMessages: (list) => {
            setConnected(true);
            if (!initialMessagesLoaded) {
              for (const m of list) knownMessageIds.add(m.id);
              initialMessagesLoaded = true;
              setMessages(list);
              return;
            }

            const prefs = notifPrefsRef.current;
            for (const incoming of list) {
              if (knownMessageIds.has(incoming.id)) continue;
              knownMessageIds.add(incoming.id);

              if (incoming.senderId !== effectiveGuestId) {
                setTypingUsers((prev) => {
                  if (!prev[incoming.senderId]) return prev;
                  const next = { ...prev };
                  delete next[incoming.senderId];
                  return next;
                });

                if (prefs.notifEnabled) {
                  soundFX.playMessageChime();
                  if (prefs.vibrationEnabled && typeof navigator !== 'undefined' && navigator.vibrate) {
                    navigator.vibrate([120, 60, 120]);
                  }
                  if (prefs.panelNotification && document.visibilityState === 'hidden') {
                    void showLocalBackgroundNotification(
                      prefs.discreetMode ? 'Ludo Star' : incoming.senderName,
                      prefs.discreetMode
                        ? 'Your bonus turn is ready!'
                        : !prefs.chatPreview
                        ? incoming.type === 'text'
                          ? 'New message (preview hidden)'
                          : incoming.type === 'voice'
                          ? 'Sent a voice message'
                          : `Sent a ${incoming.type}`
                        : incoming.type === 'text'
                        ? incoming.text || 'New message'
                        : incoming.type === 'voice'
                        ? 'Sent a voice message'
                        : `Sent a ${incoming.type} snap`,
                      prefs.vibrationEnabled
                    );
                  }
                }
              }
            }
            setMessages(list);
          },
          onError: (err) => {
            if (isFirestoreQuotaError(err)) {
              markFirestoreQuotaCooldown();
              unsubFirestore?.();
              unsubFirestore = null;
              if (canUseExpressFallback) {
                setUsingServerFallback(true);
                usingServerFallbackRef.current = true;
              } else {
                setConnected(false);
                setMediaError(getFriendlyFirestoreErrorMessage(err));
              }
            }
          },
        },
        { messageLimit: 50 }
      );
    }

    // Best-effort WebSocket for live typing + full Express fallback sync when Firestore quota is exhausted
    let closedByUnmount = false;
    let wsOpenedOnce = false;
    let reconnectTimer: number | null = null;

    const handleFallbackIncomingNotification = (incoming: ChatMessage) => {
      if (incoming.senderId === effectiveGuestId) return;
      const prefs = notifPrefsRef.current;
      if (!prefs.notifEnabled) return;
      soundFX.playMessageChime();
      if (prefs.vibrationEnabled && typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([120, 60, 120]);
      }
      if (prefs.panelNotification && document.visibilityState === 'hidden') {
        void showLocalBackgroundNotification(
          prefs.discreetMode ? 'Ludo Star' : incoming.senderName,
          prefs.discreetMode
            ? 'Your bonus turn is ready!'
            : !prefs.chatPreview
            ? incoming.type === 'text'
              ? 'New message (preview hidden)'
              : incoming.type === 'voice'
              ? 'Sent a voice message'
              : `Sent a ${incoming.type}`
            : incoming.type === 'text'
            ? incoming.text || 'New message'
            : incoming.type === 'voice'
            ? 'Sent a voice message'
            : `Sent a ${incoming.type} snap`,
          prefs.vibrationEnabled
        );
      }
    };

    const connectOptionalWs = () => {
      try {
        const ws = new WebSocket(getWsUrl('/ws'));
        wsRef.current = ws;

        ws.onopen = () => {
          wsOpenedOnce = true;
          if (usingServerFallbackRef.current) {
            setConnected(true);
          }
          ws.send(
            JSON.stringify({
              type: 'chat:join',
              roomCode,
              guestId: effectiveGuestId,
              guestName: guestNameRef.current.trim() || 'Guest',
              tabVisible: document.visibilityState === 'visible',
              inChat: true,
            })
          );
        };

        ws.onmessage = (ev) => {
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(ev.data);
          } catch {
            return;
          }
          const evtType = String(data.type || '');

          if (evtType === 'chat:kicked' && String(data.targetGuestId || '') === effectiveGuestId) {
            evictSelfFromRoom();
            return;
          }

          if (evtType === 'chat:typing') {
            const typerId = String(data.guestId || '');
            if (typerId && typerId !== effectiveGuestId) {
              const typerName = String(data.guestName || 'Member');
              const isTypingNow = Boolean(data.isTyping);
              if (partnerTypingTimersRef.current[typerId]) {
                clearTimeout(partnerTypingTimersRef.current[typerId]);
                delete partnerTypingTimersRef.current[typerId];
              }
              if (isTypingNow) {
                setTypingUsers((prev) => ({ ...prev, [typerId]: typerName }));
                partnerTypingTimersRef.current[typerId] = window.setTimeout(() => {
                  setTypingUsers((prev) => {
                    if (!prev[typerId]) return prev;
                    const next = { ...prev };
                    delete next[typerId];
                    return next;
                  });
                }, 4000);
              } else {
                setTypingUsers((prev) => {
                  if (!prev[typerId]) return prev;
                  const next = { ...prev };
                  delete next[typerId];
                  return next;
                });
              }
            }
            return;
          }

          if (!usingServerFallbackRef.current) return;

          if (evtType === 'chat:sync') {
            setConnected(true);
            setVanishMode(Boolean(data.vanishMode));
            if (typeof data.vanishTimerSec === 'number') {
              setVanishTimerSec(data.vanishTimerSec);
            }
            if (Array.isArray(data.members)) {
              setMembers(data.members as ChatMember[]);
            }
            if (Array.isArray(data.messages)) {
              const synced = data.messages as ChatMessage[];
              for (const m of synced) knownMessageIds.add(m.id);
              initialMessagesLoaded = true;
              setMessages(synced);
            }
          } else if (evtType === 'chat:presence' && Array.isArray(data.members)) {
            setMembers(data.members as ChatMember[]);
          } else if (evtType === 'chat:message' && data.message && typeof data.message === 'object') {
            const incoming = data.message as ChatMessage;
            if (!knownMessageIds.has(incoming.id)) {
              knownMessageIds.add(incoming.id);
              handleFallbackIncomingNotification(incoming);
            }
            setTypingUsers((prev) => {
              if (!prev[incoming.senderId]) return prev;
              const next = { ...prev };
              delete next[incoming.senderId];
              return next;
            });
            setMessages((prev) =>
              prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
            );
          } else if (evtType === 'chat:seen_update' && Array.isArray(data.messageIds)) {
            const ids = data.messageIds.map(String);
            const viewerId = String(data.viewerId || '');
            if (viewerId) {
              setMessages((prev) =>
                prev.map((m) =>
                  ids.includes(m.id) && !m.seenBy.includes(viewerId)
                    ? { ...m, seenBy: [...m.seenBy, viewerId] }
                    : m
                )
              );
            }
          } else if (evtType === 'chat:vanished' && Array.isArray(data.messageIds)) {
            const vanishedIds = new Set(data.messageIds.map(String));
            setMessages((prev) => prev.filter((m) => !vanishedIds.has(m.id)));
          } else if (evtType === 'chat:vanish_mode') {
            setVanishMode(Boolean(data.enabled));
            if (typeof data.vanishTimerSec === 'number') {
              setVanishTimerSec(data.vanishTimerSec);
            }
            if (Array.isArray(data.vanishedIds) && data.vanishedIds.length > 0) {
              const vanishedIds = new Set(data.vanishedIds.map(String));
              setMessages((prev) => prev.filter((m) => !vanishedIds.has(m.id)));
            }
          } else if (evtType === 'chat:cleared') {
            setMessages([]);
            setReplyingTo(null);
            setActiveSnap(null);
          }
        };

        ws.onclose = () => {
          if (!closedByUnmount && wsOpenedOnce) {
            reconnectTimer = window.setTimeout(connectOptionalWs, 2500);
          }
        };
      } catch {
        // Static hosting or offline APK without WS server
      }
    };

    if (canUseExpressFallback) {
      connectOptionalWs();
    }

    const handleVisibility = () => {
      const visible = document.visibilityState === 'visible';
      if (!usingServerFallbackRef.current) {
        void updateCloudMemberPresence({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          guestName: guestNameRef.current.trim() || 'Guest',
          online: visible,
        });
      }
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'chat:visibility',
            tabVisible: visible,
            inChat: true,
          })
        );
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      closedByUnmount = true;
      window.removeEventListener('online', handleOnlineStatus);
      window.removeEventListener('offline', handleOnlineStatus);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      Object.values(partnerTypingTimersRef.current).forEach((timerId) => clearTimeout(timerId));
      partnerTypingTimersRef.current = {};

      unsubFirestore?.();
      unsubFirestore = null;
      if (skipPresenceOfflineRoomRef.current === roomCode) {
        skipPresenceOfflineRoomRef.current = null;
      } else if (!usingServerFallbackRef.current) {
        void updateCloudMemberPresence({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          guestName: guestNameRef.current.trim() || 'Guest',
          online: false,
        });
      }

      if (vanishModeRef.current && !usingServerFallbackRef.current) {
        const seenVanished = messagesRef.current.filter((m) => m.vanish && m.seenBy.length > 1);
        deleteVanishedMessagesAndMedia(roomCode, seenVanished);
      }

      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [joinedRoom, roomCode, effectiveGuestId, usingServerFallback, canUseExpressFallback]);

  // Mark incoming messages as seen & auto-vanish seen vanish-mode texts after configured timer
  useEffect(() => {
    if (!joinedRoom || !roomCode || document.visibilityState !== 'visible') return;
    const unseen = messages.filter(
      (m) => m.senderId !== effectiveGuestId && !m.seenBy.includes(effectiveGuestId)
    );
    if (unseen.length > 0) {
      if (usingServerFallbackRef.current) {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'chat:seen',
              messageIds: unseen.map((m) => m.id),
            })
          );
        }
      } else {
        void markCloudMessagesSeen(roomCode, unseen, effectiveGuestId);
      }
    }

    const seenVanishTexts = messages.filter(
      (m) => m.vanish && m.type === 'text' && m.seenBy.length > 1
    );
    if (seenVanishTexts.length > 0 && vanishTimerSec > 0) {
      const t = window.setTimeout(() => {
        if (usingServerFallbackRef.current) {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'chat:sweep_vanish' }));
          }
        } else {
          deleteVanishedMessagesAndMedia(roomCode, seenVanishTexts);
        }
      }, vanishTimerSec * 1000);
      return () => clearTimeout(t);
    }
  }, [messages, joinedRoom, roomCode, effectiveGuestId, vanishTimerSec]);

  const sendTextMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || !roomCode) return;

    const msgId = generateUuid();
    const replyTarget = replyingTo ? buildReplyTarget(replyingTo) : undefined;
    setTextInput('');
    setReplyingTo(null);
    // Keep soft keyboard open on both Web and Android APK after sending
    const inputEl = textInputRef.current;
    if (inputEl) {
      inputEl.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        textInputRef.current?.focus({ preventScroll: true });
      });
    }
    if (typingTimeoutRef.current !== null) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
    lastCloudTypingSentRef.current = 0;
    if (!usingServerFallbackRef.current) {
      void updateCloudMemberTyping({
        channelCode: roomCode,
        guestId: effectiveGuestId,
        isTyping: false,
      });
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: false }));
    }

    const msg: ChatMessage = {
      id: msgId,
      roomCode,
      senderId: effectiveGuestId,
      senderName: guestNameRef.current.trim() || 'Guest',
      type: 'text',
      text: trimmed,
      ...(replyTarget ? { replyTo: replyTarget } : {}),
      vanish: vanishMode,
      createdAt: Date.now(),
      seenBy: [effectiveGuestId],
    };

    setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));

    if (!usingServerFallbackRef.current) {
      try {
        await saveCloudMessage({ channelCode: roomCode, message: msg });
      } catch (err) {
        if (isFirestoreQuotaError(err) && canUseExpressFallback) {
          markFirestoreQuotaCooldown();
          setUsingServerFallback(true);
          usingServerFallbackRef.current = true;
        } else {
          setMediaError(getFriendlyFirestoreErrorMessage(err, 'Could not save message to cloud.'));
        }
      }
    }

    // Best-effort server delivery & push trigger (authoritative in fallback mode)
    if (canUseExpressFallback) {
      void fetch(getApiUrl('/api/chat/message'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomCode,
          senderId: effectiveGuestId,
          senderName: msg.senderName,
          id: msgId,
          kind: 'text',
          text: trimmed,
          ...(replyTarget ? { replyTo: replyTarget } : {}),
          vanish: vanishMode,
        }),
      }).catch(() => {});
    }
  };

  const handleTyping = (val: string) => {
    setTextInput(val);
    const active = val.length > 0;

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: active }));
    }

    if (typingTimeoutRef.current !== null) {
      clearTimeout(typingTimeoutRef.current);
    }

    const now = Date.now();
    if (roomCode && !usingServerFallbackRef.current) {
      if (!active) {
        lastCloudTypingSentRef.current = 0;
        void updateCloudMemberTyping({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          isTyping: false,
        });
      } else if (now - lastCloudTypingSentRef.current >= 4500) {
        lastCloudTypingSentRef.current = now;
        void updateCloudMemberTyping({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          isTyping: true,
        });
      }
    }

    typingTimeoutRef.current = window.setTimeout(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: false }));
      }
      if (roomCode && !usingServerFallbackRef.current) {
        lastCloudTypingSentRef.current = 0;
        void updateCloudMemberTyping({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          isTyping: false,
        });
      }
    }, 2400);
  };

  const handleSendCameraMedia = useCallback(
    async (payload: {
      kind: 'photo' | 'video' | 'voice';
      blob?: Blob;
      dataUrl?: string;
      mimeType: string;
      caption: string;
      vanish: boolean;
      durationSec?: number;
    }) => {
      if (!roomCode) throw new Error('Join a channel first.');
      const cleanMime = (payload.mimeType || 'application/octet-stream').split(';')[0].trim();

      let uploadBlob = payload.blob;
      if (!uploadBlob && payload.dataUrl) {
        const fetched = await fetch(payload.dataUrl);
        uploadBlob = await fetched.blob();
      }
      if (!uploadBlob || uploadBlob.size === 0) {
        throw new Error('Captured media was empty.');
      }

      let uploaded: { mediaId: string; mediaUrl: string; mimeType: string } | null = null;

      // Prefer Cloud Firestore first for <= 14.5MB media unless already in server fallback mode
      if (!usingServerFallbackRef.current && uploadBlob.size <= MAX_FIRESTORE_MEDIA_BYTES) {
        try {
          uploaded = await uploadMediaToCloud({
            channelCode: roomCode,
            senderId: effectiveGuestId,
            blob: uploadBlob,
            mimeType: cleanMime,
          });
        } catch (cloudErr) {
          if (isFirestoreQuotaError(cloudErr)) {
            markFirestoreQuotaCooldown();
            if (canUseExpressFallback) {
              setUsingServerFallback(true);
              usingServerFallbackRef.current = true;
            }
          }
          // Fall back to Express server upload only when backend server is available
          if (!canUseExpressFallback) {
            throw cloudErr;
          }
        }
      }

      // Express binary upload for >14.5MB files or when in server fallback mode
      if (!uploaded && canUseExpressFallback) {
        try {
          const res = await fetch(
            getApiUrl(
              `/api/chat/media-bin?roomCode=${encodeURIComponent(
                roomCode
              )}&mimeType=${encodeURIComponent(cleanMime)}`
            ),
            {
              method: 'POST',
              headers: {
                'Content-Type': cleanMime,
                'X-Room-Code': roomCode,
                'X-Mime-Type': cleanMime,
              },
              body: uploadBlob,
            }
          );
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const json = (await res.json()) as {
              mediaId?: string;
              mediaUrl?: string;
              mimeType?: string;
            };
            if (json.mediaId && json.mediaUrl) {
              let resolvedRemoteUrl = json.mediaUrl;
              if (!/^https?:\/\//i.test(resolvedRemoteUrl)) {
                const originBase =
                  getServerBaseUrl() ||
                  (window.location.origin.startsWith('http') &&
                  !/^https?:\/\/localhost(?::|$)/i.test(window.location.origin)
                    ? window.location.origin
                    : '');
                if (originBase) {
                  resolvedRemoteUrl = new URL(resolvedRemoteUrl, originBase).toString();
                }
              }
              uploaded = {
                mediaId: json.mediaId,
                mediaUrl: resolvedRemoteUrl,
                mimeType: json.mimeType || cleanMime,
              };
            }
          }
        } catch {
          // Fall through to error handling below
        }
      }

      if (!uploaded) {
        uploaded = await uploadMediaToCloud({
          channelCode: roomCode,
          senderId: effectiveGuestId,
          blob: uploadBlob,
          mimeType: cleanMime,
        });
      }

      const msgId = generateUuid();
      const replyTarget = replyingToRef.current ? buildReplyTarget(replyingToRef.current) : undefined;
      setReplyingTo(null);
      const chatMsg: ChatMessage = {
        id: msgId,
        roomCode,
        senderId: effectiveGuestId,
        senderName: guestNameRef.current.trim() || 'Guest',
        type: payload.kind,
        mediaId: uploaded.mediaId,
        mediaUrl: uploaded.mediaUrl,
        mimeType: uploaded.mimeType,
        caption: payload.caption || undefined,
        durationSec: payload.durationSec,
        ...(replyTarget ? { replyTo: replyTarget } : {}),
        vanish: payload.vanish,
        createdAt: Date.now(),
        seenBy: [effectiveGuestId],
      };

      setMessages((prev) => (prev.some((m) => m.id === chatMsg.id) ? prev : [...prev, chatMsg]));
      if (!usingServerFallbackRef.current) {
        await saveCloudMessage({ channelCode: roomCode, message: chatMsg }).catch((err) => {
          if (isFirestoreQuotaError(err) && canUseExpressFallback) {
            markFirestoreQuotaCooldown();
            setUsingServerFallback(true);
            usingServerFallbackRef.current = true;
            return;
          }
          throw err;
        });
      }

      // Best-effort delivery & push notification trigger (authoritative in fallback mode)
      if (canUseExpressFallback) {
        void fetch(getApiUrl('/api/chat/message'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            roomCode,
            senderId: effectiveGuestId,
            senderName: chatMsg.senderName,
            id: msgId,
            kind: payload.kind,
            mediaId: uploaded.mediaId,
            mediaUrl: uploaded.mediaUrl,
            mimeType: uploaded.mimeType,
            caption: payload.caption,
            durationSec: payload.durationSec,
            ...(replyTarget ? { replyTo: replyTarget } : {}),
            vanish: payload.vanish,
          }),
        }).catch(() => {});
      }
    },
    [roomCode, effectiveGuestId, canUseExpressFallback]
  );

  const openGalleryPicker = () => {
    setMediaError(null);
    const win = window as Window & { __ludostarPickingMedia?: boolean };
    win.__ludostarPickingMedia = true;
    let safetyTimer: number | null = null;
    const cleanupGuard = () => {
      window.removeEventListener('focus', scheduleClear);
      window.removeEventListener('ludostar:native-resume', scheduleClear);
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
    };
    const scheduleClear = () => {
      cleanupGuard();
      window.setTimeout(() => {
        win.__ludostarPickingMedia = false;
      }, 600);
    };
    safetyTimer = window.setTimeout(() => {
      win.__ludostarPickingMedia = false;
      cleanupGuard();
    }, 60000);
    window.addEventListener('focus', scheduleClear);
    window.addEventListener('ludostar:native-resume', scheduleClear);
    fileInputRef.current?.click();
  };

  const handleGalleryFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const win = window as Window & { __ludostarPickingMedia?: boolean };
    win.__ludostarPickingMedia = false;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const isImage =
      file.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|heic|heif)$/i.test(lowerName);
    const isVideo =
      file.type.startsWith('video/') ||
      /\.(mp4|mov|webm|m4v|3gp|mkv|avi|flv|ts|mts|m2ts|wmv|ogv|mpg|mpeg)$/i.test(lowerName);
    if (!isImage && !isVideo) {
      setMediaError('Please select a photo or video file.');
      return;
    }
    if (file.size > 44 * 1024 * 1024) {
      setMediaError('File is too large (max 44 MB).');
      return;
    }

    const rawMime =
      file.type && file.type !== 'application/octet-stream'
        ? file.type
        : isVideo
        ? inferVideoMimeFromFilename(lowerName)
        : 'image/jpeg';
    const normalizedMime = normalizePlayableMimeType(
      rawMime,
      isVideo ? 'video' : 'photo'
    );
    setMediaError(null);
    setUploadingMedia(true);
    try {
      await handleSendCameraMedia({
        kind: isVideo ? 'video' : 'photo',
        blob: file,
        mimeType: normalizedMime,
        caption: '',
        vanish: vanishMode,
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Failed to send media.');
    } finally {
      setUploadingMedia(false);
    }
  };

  const cleanupVoiceStream = () => {
    if (voiceTimerRef.current !== null) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      voiceDiscardedRef.current = true;
      if (voiceRecorderRef.current && voiceRecorderRef.current.state !== 'inactive') {
        try {
          voiceRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupVoiceStream();
    };
  }, []);

  const startVoiceRecording = async () => {
    setMediaError(null);
    const win = window as Window & { __ludostarPickingMedia?: boolean };
    win.__ludostarPickingMedia = true;
    const micSafetyTimer = window.setTimeout(() => {
      win.__ludostarPickingMedia = false;
    }, 30000);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      window.clearTimeout(micSafetyTimer);
      window.setTimeout(() => {
        win.__ludostarPickingMedia = false;
      }, 600);
      setMediaError('Microphone access denied or unavailable.');
      return;
    }
    window.clearTimeout(micSafetyTimer);
    window.setTimeout(() => {
      win.__ludostarPickingMedia = false;
    }, 600);

    try {
      voiceStreamRef.current = stream;

      const candidates = [
        'audio/mp4',
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
      ];
      const mimeType = candidates.find((c) => MediaRecorder.isTypeSupported(c)) || '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      voiceChunksRef.current = [];
      voiceDiscardedRef.current = false;
      voiceSecondsRef.current = 0;
      setVoiceSeconds(0);
      setIsRecordingVoice(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          voiceChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        cleanupVoiceStream();
        const discarded = voiceDiscardedRef.current;
        const duration = Math.max(1, voiceSecondsRef.current);
        const recMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0].trim();
        const chunks = voiceChunksRef.current;
        voiceChunksRef.current = [];
        setIsRecordingVoice(false);

        if (discarded || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: recMime });
        setUploadingMedia(true);
        try {
          await handleSendCameraMedia({
            kind: 'voice',
            blob,
            mimeType: recMime,
            caption: '',
            vanish: vanishMode,
            durationSec: duration,
          });
        } catch (err) {
          setMediaError(err instanceof Error ? err.message : 'Failed to send voice.');
        } finally {
          setUploadingMedia(false);
        }
      };

      voiceRecorderRef.current = recorder;
      recorder.start(250);
      voiceTimerRef.current = window.setInterval(() => {
        voiceSecondsRef.current += 1;
        setVoiceSeconds(voiceSecondsRef.current);
      }, 1000);
    } catch {
      setMediaError('Microphone access denied or unavailable.');
    }
  };

  const stopVoiceRecording = (send: boolean) => {
    voiceDiscardedRef.current = !send;
    if (voiceRecorderRef.current && voiceRecorderRef.current.state !== 'inactive') {
      voiceRecorderRef.current.stop();
    } else {
      cleanupVoiceStream();
      setIsRecordingVoice(false);
    }
  };

  const handleDownloadMedia = useCallback(
    async (msg: ChatMessage, e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (!msg.mediaUrl || (msg.type !== 'photo' && msg.type !== 'video' && msg.type !== 'voice')) {
        return;
      }
      if (downloadingMediaId === msg.id) return;

      setDownloadingMediaId(msg.id);
      try {
        const kindHint: MediaKindHint = msg.type === 'video' ? 'video' : msg.type === 'voice' ? 'voice' : 'photo';
        const { blob, mimeType } = await resolveCloudMediaBlob(msg.mediaUrl, undefined, kindHint);
        const finalMime = msg.mimeType || mimeType || (kindHint === 'video' ? 'video/mp4' : 'image/jpeg');
        const ext = mimeToFileExt(finalMime, kindHint);
        const stamp = new Date(msg.createdAt || Date.now())
          .toISOString()
          .replace(/[:.]/g, '-')
          .slice(0, 19);
        const fileName = `LudoStar_${msg.type}_${stamp}.${ext}`;

        if (isNativeAndroid()) {
          const prepared =
            msg.type === 'video'
              ? await prepareNativeMediaPlayback(blob, fileName, finalMime, msg.mediaUrl)
              : null;
          const payload = prepared || (await blobToDataUrl(blob));
          const ok = saveNativeMediaToDownloads(payload, fileName, finalMime);
          if (ok) {
            showDownloadNotice('Saved to Gallery / Downloads!');
          } else {
            showDownloadNotice('Could not save file on device.', true);
          }
        } else {
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = fileName;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
          showDownloadNotice('Download started!');
        }
      } catch {
        showDownloadNotice('Download failed. Please try again.', true);
      } finally {
        setDownloadingMediaId((cur) => (cur === msg.id ? null : cur));
      }
    },
    [downloadingMediaId, showDownloadNotice]
  );

  const handleOpenSnap = (msg: ChatMessage) => {
    setActiveSnap(msg);
  };

  const handleCloseSnap = () => {
    const closing = activeSnap;
    setActiveSnap(null);
    if (closing && closing.vanish && closing.senderId !== effectiveGuestId && roomCode) {
      setMessages((prev) => prev.filter((m) => m.id !== closing.id));
      if (usingServerFallbackRef.current) {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'chat:snap_viewed', messageId: closing.id }));
        }
      } else {
        void deleteCloudMessages(roomCode, [closing.id]);
        if (closing.mediaId && isFirestoreMediaUrl(closing.mediaUrl)) {
          void deleteSingleCloudMedia(roomCode, closing.mediaId);
        }
      }
    }
  };

  const applyVanishSettings = (enabled: boolean, timerSec: number) => {
    setVanishMode(enabled);
    setVanishTimerSec(timerSec);
    if (!roomCode) return;
    if (usingServerFallbackRef.current) {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'chat:vanish_mode',
            enabled,
            vanishTimerSec: timerSec,
          })
        );
      }
      return;
    }
    void updateCloudVanishConfig({
      channelCode: roomCode,
      vanishMode: enabled,
      vanishTimerSec: timerSec,
    });
    if (!enabled) {
      const seenVanish = messages.filter((m) => m.vanish && m.seenBy.length > 1);
      deleteVanishedMessagesAndMedia(roomCode, seenVanish);
    }
  };

  const handleDeleteAllChat = async () => {
    setShowClearModal(false);
    const snapshotMsgs = messagesRef.current;
    setMessages([]);
    setReplyingTo(null);
    setActiveSnap(null);
    if (!roomCode) return;

    if (usingServerFallbackRef.current) {
      await fetch(getApiUrl('/api/chat/clear'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode, guestId: effectiveGuestId }),
      }).catch(() => {});
      return;
    }

    // Clean up any Firestore-hosted media chunks associated with deleted messages
    await Promise.all(
      snapshotMsgs
        .filter((m) => m.mediaId && isFirestoreMediaUrl(m.mediaUrl))
        .map((m) => deleteSingleCloudMedia(roomCode, m.mediaId!))
    );
    await clearCloudMessages(roomCode).catch(() => {});
  };

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nicknameInput.trim().slice(0, 24);
    if (!cleaned) return;
    setGuestName(cleaned);
    setJoinNickname(cleaned);
    guestNameRef.current = cleaned;
    if (roomCode) {
      if (usingServerFallbackRef.current) {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'chat:rename', guestName: cleaned }));
        }
      } else {
        await updateCloudMemberPresence({
          channelCode: roomCode,
          guestId: effectiveGuestId,
          guestName: cleaned,
          online: true,
        });
      }
    }
    setNicknameSavedMsg('Nickname updated!');
    if (nicknameTimerRef.current !== null) {
      window.clearTimeout(nicknameTimerRef.current);
    }
    nicknameTimerRef.current = window.setTimeout(() => {
      setNicknameSavedMsg(null);
      nicknameTimerRef.current = null;
    }, 2000);
  };

  const handleToggleNotifications = async () => {
    if (notifEnabled) {
      await unsubscribeFromBackgroundPush(effectiveGuestId);
      setNotifEnabled(false);
      setNativeStatus(getNativeBackgroundStatus());
      setNotifStatusMsg('Notifications turned off.');
      return;
    }

    const res = await subscribeToBackgroundPush({
      guestId: effectiveGuestId,
      guestName: guestName || 'Guest',
      roomCode: roomCode || 'GLOBAL',
      savedChannels,
      discreetMode,
      chatPreview,
      notifyOnline,
      panelNotification,
      vibration: vibrationEnabled,
    });
    const updatedNative = getNativeBackgroundStatus();
    setNativeStatus(updatedNative);

    if (res.ok) {
      setNotifEnabled(true);
      if (res.inAppOnly) {
        setNotifStatusMsg(
          isInsideIframe()
            ? 'In-app alerts, sound & vibration ON! To also receive system panel alerts, open this app directly in a browser tab or install it.'
            : 'In-app alerts, sound & vibration ON! Allow Notifications in browser site settings if you also want lock-screen panel alerts.'
        );
      } else {
        setNotifStatusMsg(
          updatedNative.isAndroid
            ? 'Enabled! 24/7 background alerts are active even when app is closed.'
            : res.pushSupported
            ? 'Enabled! Push alerts will arrive even when the app is closed or in background.'
            : 'Browser notifications enabled! Keep app installed/open in background for alerts.'
        );
      }
    } else {
      const perm = await getNotificationPermission();
      if (updatedNative.isAndroid) {
        setNotifEnabled(true);
        syncNativeNotificationConfig({
          enabled: true,
          guestId: effectiveGuestId,
          guestName: guestName || 'Guest',
          roomCode: roomCode || 'GLOBAL',
          savedChannels,
          discreetMode,
          chatPreview,
          notifyOnline,
          panelNotification,
          vibration: vibrationEnabled,
          stayInChat: isNativeAndroid() ? stayInChat : false,
          openChatOnLaunch: isNativeAndroid() ? openChatOnLaunch : false,
        });
        setNotifStatusMsg(
          'In-app alerts ON! Tap "App Notifications" below and allow Notifications for 24/7 phone panel alerts.'
        );
      } else {
        setNotifStatusMsg(
          perm === 'denied'
            ? 'Blocked in browser settings. Please allow Notifications for this site.'
            : res.error || 'Could not enable notifications.'
        );
      }
    }
  };

  const handleJoinChannel = async (rawCode: string, overrideNickname?: string) => {
    const code = normalizeChannelCode(rawCode);
    const chosenName = (overrideNickname ?? joinNickname ?? guestName).trim().slice(0, 24);
    if (code.length < 2) {
      setJoinError('Enter a channel code (at least 2 letters/numbers).');
      return;
    }
    if (!chosenName) {
      setJoinError('Please enter your nickname first.');
      return;
    }

    setJoinError(null);
    setJoiningChannel(true);
    try {
      if (isFirestoreQuotaCooldownActive() && canUseExpressFallback) {
        await joinViaExpressFallback(code, chosenName, vanishTimerSec);
        return;
      }

      const joined = await joinCloudChannel({
        guestId: effectiveGuestId,
        displayName: chosenName,
        channelCode: code,
        vanishTimerSec,
      });

      setUsingServerFallback(false);
      usingServerFallbackRef.current = false;
      setChannelCounts((prev) => ({
        ...prev,
        [joined.channelCode]: {
          memberCount: joined.memberIds.length,
          maxMembers: MAX_CHANNEL_MEMBERS,
          isFull: false,
        },
      }));
      setGuestName(chosenName);
      setJoinNickname(chosenName);
      guestNameRef.current = chosenName;
      setSavedChannels((prev) =>
        [joined.channelCode, ...prev.filter((c) => c !== joined.channelCode)].slice(0, 12)
      );
      setRoomCode(joined.channelCode);
      setRoomCodeInput(joined.channelCode);
      setVanishMode(joined.vanishMode);
      setVanishTimerSec(joined.vanishTimerSec);
      setJoinedRoom(true);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreQuotaCooldown();
        if (canUseExpressFallback) {
          try {
            await joinViaExpressFallback(code, chosenName, vanishTimerSec);
            return;
          } catch (fallbackErr) {
            setJoinError(
              fallbackErr instanceof Error
                ? fallbackErr.message
                : getFriendlyFirestoreErrorMessage(err, 'Could not join channel.')
            );
            return;
          }
        }
      }
      setJoinError(getFriendlyFirestoreErrorMessage(err, 'Could not join channel.'));
    } finally {
      setJoiningChannel(false);
    }
  };

  const handleLeaveChannel = async (targetCode?: string) => {
    const codeToLeave = normalizeChannelCode(targetCode || roomCode);
    const isLeavingActive = !targetCode || codeToLeave === roomCode;
    const wasFallback = usingServerFallbackRef.current;
    setShowLeaveModal(false);
    setShowSettingsModal(false);
    setKickTarget(null);

    if (isLeavingActive) {
      if (codeToLeave) {
        skipPresenceOfflineRoomRef.current = codeToLeave;
      }
      setUsingServerFallback(false);
      usingServerFallbackRef.current = false;
      setJoinedRoom(false);
      setRoomCode('');
      setRoomCodeInput('');
      setMembers([]);
      setMessages([]);
      setReplyingTo(null);
      setTypingUsers({});
      setActiveSnap(null);
      setJoinError(null);
    }

    if (codeToLeave) {
      if (wasFallback && canUseExpressFallback) {
        await fetch(getApiUrl('/api/chat/leave'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode: codeToLeave, guestId: effectiveGuestId }),
        }).catch(() => {});
      } else {
        await leaveCloudChannel({ guestId: effectiveGuestId, channelCode: codeToLeave }).catch(() => {});
      }
      setSavedChannels((prev) => prev.filter((c) => c !== codeToLeave));
      setChannelCounts((prev) => {
        if (!prev[codeToLeave]) return prev;
        const next = { ...prev };
        delete next[codeToLeave];
        return next;
      });
    }
  };

  const handleKickMember = async (target: ChatMember) => {
    if (!roomCode || target.guestId === effectiveGuestId || kickingMemberId) return;
    setKickingMemberId(target.guestId);
    setKickTarget(null);
    try {
      if (usingServerFallbackRef.current && canUseExpressFallback) {
        const res = await fetch(getApiUrl('/api/chat/kick'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode, targetGuestId: target.guestId }),
        });
        if (!res.ok) {
          throw new Error('Could not kick member. Try again.');
        }
      } else {
        await kickCloudMember({
          channelCode: roomCode,
          targetGuestId: target.guestId,
        });
      }
      setMembers((prev) => prev.filter((m) => m.guestId !== target.guestId));
      setTypingUsers((prev) => {
        if (!prev[target.guestId]) return prev;
        const next = { ...prev };
        delete next[target.guestId];
        return next;
      });
      showDownloadNotice(`${target.guestName} kicked from ${roomCode}.`);
    } catch (err) {
      showDownloadNotice(getFriendlyFirestoreErrorMessage(err, 'Could not kick member. Try again.'), true);
    } finally {
      setKickingMemberId(null);
    }
  };

  const partners = members.filter((m) => m.guestId !== effectiveGuestId);
  const primaryPartner = partners[0] || null;
  const onlineCount = members.filter((m) => m.online).length;
  const typingNames = Object.values(typingUsers);

  if (restoringChannel) {
    return (
      <div className="h-full min-h-0 bg-black text-white flex flex-col items-center justify-center p-6 space-y-3">
        <Loader2 className="w-7 h-7 text-indigo-400 animate-spin" />
        <p className="text-xs text-slate-400">Opening your saved group chat...</p>
      </div>
    );
  }

  // Nickname-Only Group Chat Join Screen (No Login / Password Required)
  if (!joinedRoom) {
    const normalizedInput = normalizeChannelCode(roomCodeInput);
    const canJoin = joinNickname.trim().length >= 1 && normalizedInput.length >= 2 && !joiningChannel;

    return (
      <div className="h-full min-h-0 bg-black text-white flex flex-col items-center justify-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] relative overflow-y-auto">
        <button
          onClick={onExitToLudo}
          className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 px-3.5 h-9 rounded-xl bg-white/10 hover:bg-white/15 flex items-center gap-2 text-xs font-semibold"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Ludo</span>
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleJoinChannel(roomCodeInput);
          }}
          className="w-full max-w-sm rounded-3xl bg-[#0d0d0d] border border-white/15 p-5 shadow-2xl space-y-4 mt-10"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display font-bold text-lg truncate">Join Group Chat</h1>
              <p className="text-xs text-slate-400 truncate">
                Nickname only · Saved in cloud (max {MAX_CHANNEL_MEMBERS} people)
              </p>
            </div>
          </div>

          {joinError && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-start justify-between gap-2">
              <span>{joinError}</span>
              <button
                type="button"
                onClick={() => setJoinError(null)}
                className="text-rose-300 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Your Nickname</label>
              <input
                value={joinNickname}
                onChange={(e) => {
                  setJoinError(null);
                  setJoinNickname(e.target.value);
                }}
                maxLength={24}
                placeholder="Enter your nickname"
                className="w-full h-11 px-3.5 rounded-xl bg-black/50 border border-white/15 text-sm text-white focus:outline-none focus:border-indigo-400"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs text-slate-400">Channel Code</label>
                <button
                  type="button"
                  onClick={() => {
                    setJoinError(null);
                    setRoomCodeInput(Math.random().toString(36).substring(2, 8).toUpperCase());
                  }}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 font-semibold"
                >
                  Create New Code
                </button>
              </div>
              <input
                value={roomCodeInput}
                onChange={(e) => {
                  setJoinError(null);
                  setRoomCodeInput(normalizeChannelCode(e.target.value));
                }}
                maxLength={20}
                placeholder="e.g. STAR24"
                className="w-full h-11 px-4 rounded-xl bg-black/50 border border-white/15 font-mono-num text-center text-lg tracking-widest uppercase text-white focus:outline-none focus:border-indigo-400"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={!canJoin}
            className="w-full h-11 rounded-xl bg-indigo-500 hover:bg-indigo-600 disabled:opacity-45 font-display font-bold text-sm shadow-lg transition flex items-center justify-center gap-2"
          >
            {joiningChannel ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Users className="w-4 h-4" />
            )}
            <span>{joiningChannel ? 'Joining...' : 'Join Channel'}</span>
          </button>

          {savedChannels.length > 0 && (
            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-semibold">
                <span>Saved Channels</span>
                <span>Max {MAX_CHANNEL_MEMBERS} people</span>
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto no-scrollbar">
                {savedChannels.map((code) => {
                  const info = channelCounts[code];
                  return (
                    <div
                      key={code}
                      className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/10"
                    >
                      <div className="min-w-0">
                        <div className="font-mono-num text-xs font-bold text-white truncate">
                          {code}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {info
                            ? `${info.memberCount}/${info.maxMembers} members${
                                info.isFull ? ' · Full' : ''
                              }`
                            : `Max ${MAX_CHANNEL_MEMBERS} members`}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(info?.isFull) || joiningChannel}
                          onClick={() => {
                            const fallback =
                              joinNickname.trim() ||
                              guestName.trim() ||
                              `Guest ${effectiveGuestId.slice(-3).toUpperCase()}`;
                            void handleJoinChannel(code, fallback);
                          }}
                          className="px-3 h-8 rounded-lg bg-indigo-500/25 hover:bg-indigo-500/40 disabled:opacity-40 text-xs font-semibold text-indigo-200 transition"
                        >
                          {info?.isFull ? 'Full' : 'Open'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLeaveChannel(code)}
                          title="Leave Channel"
                          aria-label={`Leave channel ${code}`}
                          className="w-8 h-8 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 flex items-center justify-center transition"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </form>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-hidden flex flex-col bg-black text-white pt-[env(safe-area-inset-top)] transition-colors duration-300">
      {/* Sticky/Fixed Top Chrome: Channel Header, Members Strip & Vanish Banner */}
      <div className="shrink-0 sticky top-0 z-20 bg-black">
        {/* Clean Single-Row Chat Header */}
        <header
          className={`h-14 flex items-center justify-between gap-2 px-3 border-b ${
            vanishMode ? 'bg-black border-violet-500/35' : 'bg-black border-white/10'
          }`}
        >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            onClick={onExitToLudo}
            aria-label="Back to Ludo"
            className="w-9 h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] flex items-center justify-center shrink-0 transition"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="relative shrink-0">
            <div className="w-9 h-9 rounded-full bg-indigo-500/20 border border-indigo-400/35 flex items-center justify-center font-display font-bold text-xs text-indigo-200">
              {partners.length >= 2 ? (
                <Users className="w-4 h-4" />
              ) : primaryPartner ? (
                primaryPartner.guestName.slice(0, 2).toUpperCase()
              ) : (
                roomCode.slice(0, 2)
              )}
            </div>
            <span
              className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-black ${
                partners.length >= 2
                  ? partners.some((p) => p.online)
                    ? 'bg-emerald-400'
                    : 'bg-zinc-500'
                  : primaryPartner
                  ? primaryPartner.online
                    ? 'bg-emerald-400'
                    : 'bg-zinc-500'
                  : connected
                  ? 'bg-emerald-400'
                  : 'bg-zinc-500'
              }`}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="font-display font-bold text-sm text-white truncate leading-tight">
              {partners.length >= 2
                ? partners.map((p) => p.guestName).join(', ')
                : primaryPartner
                ? primaryPartner.guestName
                : `Channel ${roomCode}`}
            </div>
            <div className="text-[11px] text-slate-400 truncate flex items-center gap-1.5 leading-tight mt-0.5">
              <span
                className={
                  partners.length >= 2
                    ? onlineCount > 1
                      ? 'text-emerald-400'
                      : 'text-slate-400'
                    : primaryPartner
                    ? primaryPartner.online
                      ? 'text-emerald-400'
                      : 'text-slate-400'
                    : connected
                    ? 'text-emerald-400'
                    : 'text-slate-400'
                }
              >
                {partners.length >= 2
                  ? `${onlineCount}/${MAX_CHANNEL_MEMBERS} online`
                  : primaryPartner
                  ? primaryPartner.online
                    ? 'Online'
                    : `Last seen ${formatTime(
                        primaryPartner.lastOfflineAt || primaryPartner.lastOnlineAt
                      )}`
                  : connected
                  ? 'Online'
                  : 'Offline'}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => {
                  setJoinError(null);
                  setReplyingTo(null);
                  setRoomCode('');
                  setJoinedRoom(false);
                }}
                className="font-mono-num text-slate-300 hover:text-indigo-300 transition truncate"
                title="Switch or Join Channel"
              >
                {roomCode}
              </button>
            </div>
          </div>
        </div>

        {/* Clean 3-Button Action Cluster */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setShowVanishModal(true)}
            title="Vanish Mode & Timer"
            className={`h-9 rounded-xl flex items-center justify-center gap-1 text-xs font-bold transition ${
              vanishMode
                ? 'px-2.5 bg-violet-600 text-white'
                : 'w-9 bg-white/[0.08] text-slate-300 hover:bg-white/[0.14]'
            }`}
          >
            <Ghost className="w-4 h-4" />
            {vanishMode && (
              <span className="font-mono-num text-[11px]">
                {formatVanishTimer(vanishTimerSec)}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              setNativeStatus(getNativeBackgroundStatus());
              setShowNotifModal(true);
            }}
            aria-label="Notifications"
            title="Notifications"
            className={`w-9 h-9 rounded-xl flex items-center justify-center transition ${
              notifEnabled
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-white/[0.08] text-slate-300 hover:bg-white/[0.14]'
            }`}
          >
            {notifEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
          </button>

          <button
            onClick={() => {
              setNicknameInput(guestName);
              setNicknameSavedMsg(null);
              setShowSettingsModal(true);
            }}
            aria-label="Chat Settings"
            title="Settings, PIN, Delete & Channel"
            className="w-9 h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 flex items-center justify-center transition"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Clean Unboxed Group Members & Leave Strip */}
      <div
        className={`shrink-0 px-3 py-2 border-b flex items-center justify-between gap-2 ${
          vanishMode ? 'bg-[#060606] border-violet-500/25' : 'bg-[#060606] border-white/10'
        }`}
      >
        <div className="flex-1 min-w-0 flex items-center gap-3 overflow-x-auto no-scrollbar">
          {[...members]
            .sort((a, b) => Number(b.online) - Number(a.online))
            .map((m) => {
              const isSelf = m.guestId === effectiveGuestId;
              const seenTs = m.online
                ? m.lastOnlineAt || m.lastOfflineAt
                : m.lastOfflineAt || m.lastOnlineAt;
              return (
                <div
                  key={m.guestId}
                  className="shrink-0 flex items-center gap-1.5 text-[11px] whitespace-nowrap"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      m.online ? 'bg-emerald-400' : 'bg-zinc-500'
                    }`}
                  />
                  <span className="font-semibold text-white">
                    {isSelf ? `${guestName || 'You'} (You)` : m.guestName}
                  </span>
                  <span className={m.online ? 'text-emerald-400' : 'text-slate-400'}>
                    {m.online ? 'Online' : seenTs ? formatTime(seenTs) : 'Offline'}
                  </span>
                  {!isSelf && (
                    <button
                      type="button"
                      disabled={kickingMemberId === m.guestId}
                      onClick={() => setKickTarget(m)}
                      aria-label={`Kick ${m.guestName}`}
                      title={`Kick ${m.guestName} from group`}
                      className="ml-0.5 px-1.5 py-0.5 rounded-md bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 flex items-center gap-0.5 text-[10px] font-semibold transition disabled:opacity-50"
                    >
                      <UserX className="w-2.5 h-2.5" />
                      <span>Kick</span>
                    </button>
                  )}
                </div>
              );
            })}
        </div>

        <div className="shrink-0 flex items-center gap-2 pl-2 border-l border-white/10">
          <span className="text-[11px] font-mono-num text-slate-400">
            {members.length}/{MAX_CHANNEL_MEMBERS}
          </span>
          <button
            type="button"
            onClick={() => setShowLeaveModal(true)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-semibold text-rose-300 whitespace-nowrap shrink-0 transition"
          >
            <LogOut className="w-3 h-3" />
            <span>Leave</span>
          </button>
        </div>
      </div>

      {/* Vanish Mode Active Banner */}
      {vanishMode && (
        <button
          type="button"
          onClick={() => setShowVanishModal(true)}
          className="w-full bg-violet-950/70 border-b border-violet-500/30 px-4 py-1.5 flex items-center justify-center gap-2 text-xs text-violet-200 hover:bg-violet-950/90 transition"
        >
          <EyeOff className="w-3.5 h-3.5 text-violet-300 shrink-0" />
          <span>
            Vanish Mode ON ·{' '}
            {vanishTimerSec === 0
              ? 'Disappears on exit'
              : `Auto-vanish in ${formatVanishTimer(vanishTimerSec)}`}
          </span>
        </button>
      )}
      </div>

      {/* Messages Feed */}
      <main className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3.5 py-4 space-y-3 max-w-3xl w-full mx-auto">
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center py-12 space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center">
              <Lock className="w-6 h-6 text-indigo-300" />
            </div>
            <div>
              <p className="font-display font-bold text-base">
                {vanishMode ? 'Vanish Chat Ready' : 'Cloud Room Ready'}
              </p>
              <p className="text-xs text-slate-400 mt-1 max-w-xs">
                Share channel code <strong className="text-white font-mono-num">{roomCode}</strong>{' '}
                (up to {MAX_CHANNEL_MEMBERS} people). Messages stay saved in cloud.
              </p>
            </div>
            <button
              onClick={() => {
                if (!navigator.clipboard?.writeText) return;
                void navigator.clipboard
                  .writeText(roomCode)
                  .then(() => {
                    setCopiedCode(true);
                    if (copiedCodeTimerRef.current !== null) {
                      window.clearTimeout(copiedCodeTimerRef.current);
                    }
                    copiedCodeTimerRef.current = window.setTimeout(() => {
                      setCopiedCode(false);
                      copiedCodeTimerRef.current = null;
                    }, 1800);
                  })
                  .catch(() => {});
              }}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold flex items-center gap-2"
            >
              {copiedCode ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedCode ? 'Code Copied' : `Copy Code: ${roomCode}`}</span>
            </button>
          </div>
        )}

        {messages.map((m) => {
          const isMe = m.senderId === effectiveGuestId;
          const seenByOthersCount = m.seenBy.filter((id) => id !== m.senderId).length;
          const isSeenByOther = seenByOthersCount > 0;
          const accent = getSenderAccent(m.senderId);

          const renderQuotedReply = (onDarkCard = false) => {
            if (!m.replyTo) return null;
            return (
              <button
                type="button"
                data-no-swipe="true"
                onClick={(e) => {
                  e.stopPropagation();
                  scrollToMessage(m.replyTo!.id);
                }}
                className={`w-full text-left mb-1.5 px-2.5 py-1.5 rounded-xl border-l-2 transition flex flex-col gap-0.5 ${
                  onDarkCard
                    ? 'bg-black/55 border-indigo-400 hover:bg-black/70'
                    : isMe
                    ? 'bg-black/25 border-white/75 hover:bg-black/35'
                    : 'bg-white/[0.07] border-indigo-400 hover:bg-white/[0.12]'
                }`}
              >
                <span className="text-[10px] font-bold text-indigo-200 truncate">
                  {m.replyTo.senderId === effectiveGuestId ? 'You' : m.replyTo.senderName}
                </span>
                <span className="text-[11px] text-white/80 line-clamp-2 break-words">
                  {m.replyTo.preview}
                </span>
              </button>
            );
          };

          return (
            <SwipeableMessageRow
              key={m.id}
              isMe={isMe}
              highlighted={highlightedMsgId === m.id}
              onReply={() => startReplyToMessage(m)}
              rowRef={(el) => {
                if (el) {
                  messageRowRefs.current[m.id] = el;
                } else {
                  delete messageRowRefs.current[m.id];
                }
              }}
            >
              <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mb-1 px-1">
                <span className={isMe ? 'text-slate-300 font-semibold' : `${accent.name} font-semibold`}>
                  {isMe ? 'You' : m.senderName}
                </span>
                <span>·</span>
                <span className="font-mono-num">{formatTime(m.createdAt)}</span>
                {m.vanish && (
                  <>
                    <span>·</span>
                    <span className="text-violet-300 flex items-center gap-0.5">
                      <Ghost className="w-2.5 h-2.5" /> Vanish
                    </span>
                  </>
                )}
                <button
                  type="button"
                  data-no-swipe="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    startReplyToMessage(m);
                  }}
                  aria-label="Reply to message"
                  title="Reply"
                  className="hidden sm:inline-flex opacity-0 group-hover:opacity-100 items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-slate-200 transition"
                >
                  <Reply className="w-2.5 h-2.5" />
                  <span>Reply</span>
                </button>
              </div>

              {m.type === 'text' ? (
                <div
                  className={`max-w-[80%] px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed break-words ${
                    m.vanish
                      ? isMe
                        ? 'bg-violet-600/80 border border-violet-400/50 border-dashed text-white'
                        : 'bg-violet-950/90 border border-violet-500/40 border-dashed text-violet-100'
                      : isMe
                      ? 'bg-indigo-600 text-white'
                      : `bg-[#141414] border ${accent.border} text-slate-100`
                  }`}
                >
                  {renderQuotedReply()}
                  <div>{m.text}</div>
                </div>
              ) : m.vanish && !isMe ? (
                /* Tap-to-view Vanish Snap Card */
                <div className="max-w-[82%] flex flex-col">
                  {m.replyTo && renderQuotedReply(true)}
                  <button
                    onClick={() => handleOpenSnap(m)}
                    className="px-4 py-3 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 border border-violet-300/40 text-white flex items-center gap-2.5 shadow-lg active:scale-95 transition"
                  >
                    {m.type === 'video' ? (
                      <Video className="w-5 h-5" />
                    ) : m.type === 'voice' ? (
                      <Mic className="w-5 h-5" />
                    ) : (
                      <Camera className="w-5 h-5" />
                    )}
                    <div className="text-left">
                      <div className="text-xs font-bold">
                        {m.type === 'video'
                          ? 'Tap to view Video Snap'
                          : m.type === 'voice'
                          ? `Tap to listen Voice (${m.durationSec || 0}s)`
                          : 'Tap to view Photo Snap'}
                      </div>
                      <div className="text-[10px] text-white/80">
                        {m.type === 'voice' ? 'Disappears after listening' : 'Disappears after viewing'}
                      </div>
                    </div>
                  </button>
                </div>
              ) : m.type === 'voice' ? (
                /* Voice Message Bubble */
                <div
                  className={`px-3 py-2.5 rounded-2xl border shadow-md flex flex-col gap-1.5 max-w-[85%] ${
                    m.vanish
                      ? 'bg-violet-950/90 border-violet-400/50 border-dashed'
                      : isMe
                      ? 'bg-indigo-600/90 border-indigo-400/40'
                      : 'bg-[#141414] border-white/15'
                  }`}
                >
                  {renderQuotedReply()}
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center shrink-0">
                      <Mic className="w-4 h-4 text-emerald-300" />
                    </div>
                    <div className="min-w-0 flex flex-col gap-1">
                      <CloudAudio mediaUrl={m.mediaUrl} className="h-8 w-44 sm:w-52" />
                      {typeof m.durationSec === 'number' && (
                        <span className="text-[10px] font-mono-num text-white/75">
                          Voice · {Math.floor(m.durationSec / 60)}:
                          {String(m.durationSec % 60).padStart(2, '0')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                /* Standard Photo / Video Bubble */
                <div
                  onClick={() => handleOpenSnap(m)}
                  className="relative max-w-[72%] rounded-2xl overflow-hidden bg-black/50 border border-white/15 cursor-pointer shadow-lg"
                >
                  {m.replyTo && (
                    <div className="px-2 pt-2 bg-black/60">{renderQuotedReply(true)}</div>
                  )}
                  <div className="relative">
                    {m.type === 'photo' ? (
                      <CloudPhoto
                        mediaUrl={m.mediaUrl}
                        alt={m.caption || 'Photo snap'}
                        className="max-h-72 w-full object-cover"
                      />
                    ) : (
                      <CloudVideoThumbnail
                        mediaUrl={m.mediaUrl}
                        durationSec={m.durationSec}
                      />
                    )}
                    <button
                      type="button"
                      data-no-swipe="true"
                      onClick={(e) => void handleDownloadMedia(m, e)}
                      disabled={downloadingMediaId === m.id}
                      aria-label={m.type === 'video' ? 'Download video' : 'Download photo'}
                      title={m.type === 'video' ? 'Download video' : 'Download photo'}
                      className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-black/75 hover:bg-black border border-white/25 text-white flex items-center justify-center shadow-lg transition active:scale-95 disabled:opacity-60 z-10"
                    >
                      {downloadingMediaId === m.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  {m.caption && (
                    <div className="px-3 py-2 pr-12 text-xs text-white/90 bg-black/40">{m.caption}</div>
                  )}
                </div>
              )}

              {isMe && (
                <div className="text-[10px] text-slate-400 mt-0.5 px-1 flex items-center gap-1">
                  <Eye className="w-2.5 h-2.5" />
                  <span>
                    {isSeenByOther
                      ? partners.length > 1
                        ? `Seen by ${seenByOthersCount}`
                        : 'Seen'
                      : 'Sent'}
                  </span>
                </div>
              )}
            </SwipeableMessageRow>
          );
        })}

        {typingNames.length > 0 && (
          <div className="text-xs text-indigo-300 italic px-1">
            {typingNames.length === 1
              ? `${typingNames[0]} is typing...`
              : `${typingNames.join(' & ')} are typing...`}
          </div>
        )}
        <div ref={messagesEndRef} />
      </main>

      {/* Media Upload / Voice Error Banner */}
      {mediaError && (
        <div className="shrink-0 px-3 py-2 bg-rose-600/90 text-white text-xs flex items-center justify-between gap-2">
          <span>{mediaError}</span>
          <button type="button" onClick={() => setMediaError(null)} className="shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Hidden Gallery Input for Picture & Video */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/*"
        onChange={(e) => void handleGalleryFileSelected(e)}
        className="hidden"
      />

      {/* Active Swipe-to-Reply Preview Bar */}
      {replyingTo && !isRecordingVoice && (
        <div
          className={`shrink-0 px-3 pt-2 pb-1.5 border-t max-w-3xl w-full mx-auto flex items-center justify-between gap-2 ${
            vanishMode ? 'bg-[#090414] border-violet-500/35' : 'bg-[#0a0a0a] border-white/10'
          }`}
        >
          <div className="min-w-0 flex-1 pl-2.5 border-l-2 border-indigo-400">
            <div className="text-[11px] font-bold text-indigo-300 flex items-center gap-1 truncate">
              <Reply className="w-3 h-3 shrink-0" />
              <span>
                Replying to{' '}
                {replyingTo.senderId === effectiveGuestId ? 'Yourself' : replyingTo.senderName}
              </span>
            </div>
            <div className="text-xs text-slate-300 truncate mt-0.5">
              {buildReplyTarget(replyingTo).preview}
            </div>
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setReplyingTo(null)}
            aria-label="Cancel reply"
            className="w-7 h-7 rounded-full bg-white/10 hover:bg-white/20 text-slate-300 flex items-center justify-center shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Bottom Chat Composer: Camera, Gallery Pic/Video, Text, Voice Mic */}
      {isRecordingVoice ? (
        <div
          className={`shrink-0 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t flex items-center justify-between gap-2 max-w-3xl w-full mx-auto ${
            vanishMode ? 'bg-black border-violet-500/35' : 'bg-black border-white/10'
          }`}
        >
          <button
            type="button"
            onClick={() => stopVoiceRecording(false)}
            aria-label="Cancel voice recording"
            className="w-10 h-10 rounded-full bg-white/10 hover:bg-rose-500/30 text-rose-300 flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex-1 flex items-center justify-center gap-2.5 px-3 py-2 rounded-2xl bg-rose-500/15 border border-rose-500/35">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
            <span className="text-xs font-semibold text-rose-200">Recording voice</span>
            <span className="font-mono-num text-xs font-bold text-white">
              {Math.floor(voiceSeconds / 60)}:{String(voiceSeconds % 60).padStart(2, '0')}
            </span>
          </div>

          <button
            type="button"
            onClick={() => stopVoiceRecording(true)}
            aria-label="Send voice message"
            className="w-10 h-10 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center justify-center shrink-0 shadow-md active:scale-95 transition"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => void sendTextMessage(e)}
          className={`shrink-0 p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] border-t flex items-center gap-1.5 max-w-3xl w-full mx-auto ${
            vanishMode ? 'bg-black border-violet-500/35' : 'bg-black border-white/10'
          }`}
        >
          <button
            type="button"
            disabled={uploadingMedia}
            onClick={() => setShowCamera(true)}
            aria-label="Open Camera for Photo or Video"
            title="Camera (Photo / Video)"
            className="w-10 h-10 rounded-full bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-black flex items-center justify-center shrink-0 shadow-md active:scale-95 transition"
          >
            <Camera className="w-4 h-4" />
          </button>

          <button
            type="button"
            disabled={uploadingMedia}
            onClick={openGalleryPicker}
            aria-label="Send Picture or Video from Gallery"
            title="Send Pic / Video"
            className="w-10 h-10 rounded-full bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/35 disabled:opacity-50 text-sky-300 flex items-center justify-center shrink-0 active:scale-95 transition"
          >
            {uploadingMedia ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <ImageIcon className="w-4 h-4" />
            )}
          </button>

          <input
            ref={textInputRef}
            value={textInput}
            onChange={(e) => handleTyping(e.target.value)}
            enterKeyHint="send"
            placeholder={
              replyingTo
                ? `Reply to ${
                    replyingTo.senderId === effectiveGuestId ? 'yourself' : replyingTo.senderName
                  }...`
                : vanishMode
                ? 'Vanishing message...'
                : 'Message...'
            }
            className="flex-1 min-w-0 h-10 px-3.5 rounded-2xl bg-black/35 border border-white/10 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400"
          />

          <button
            type="button"
            tabIndex={-1}
            disabled={!textInput.trim() && uploadingMedia}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (textInput.trim()) e.preventDefault();
            }}
            onClick={() => {
              if (textInput.trim()) {
                void sendTextMessage();
              } else {
                void startVoiceRecording();
              }
            }}
            aria-label={textInput.trim() ? 'Send Message' : 'Record Voice Message'}
            title={textInput.trim() ? 'Send Message' : 'Voice Message'}
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition active:scale-95 disabled:opacity-50 ${
              textInput.trim()
                ? 'bg-indigo-500 hover:bg-indigo-600 text-white'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md'
            }`}
          >
            {textInput.trim() ? <Send className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
        </form>
      )}

      {/* Snapchat-style Camera Overlay */}
      {showCamera && (
        <SnapchatCamera
          vanishDefault={vanishMode}
          onClose={() => setShowCamera(false)}
          onSendMedia={handleSendCameraMedia}
        />
      )}

      {/* Fullscreen Snap Viewer */}
      {activeSnap && (
        <div className="fixed inset-0 z-50 bg-black flex flex-col justify-between">
          <div className="p-4 pt-[max(1rem,env(safe-area-inset-top))] flex items-center justify-between bg-gradient-to-b from-black/80 to-transparent z-10">
            <div>
              <div className="font-display font-bold text-sm">{activeSnap.senderName}</div>
              <div className="text-[11px] text-slate-300">
                {activeSnap.vanish ? 'Vanishes after closing' : formatTime(activeSnap.createdAt)}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(activeSnap.type === 'photo' || activeSnap.type === 'video') && (
                <button
                  type="button"
                  onClick={() => void handleDownloadMedia(activeSnap)}
                  disabled={downloadingMediaId === activeSnap.id}
                  aria-label="Download media"
                  title="Save to device"
                  className="h-10 px-3.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-semibold flex items-center gap-1.5 transition active:scale-95 disabled:opacity-60"
                >
                  {downloadingMediaId === activeSnap.id ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>Save</span>
                </button>
              )}
              <button
                onClick={handleCloseSnap}
                aria-label="Close viewer"
                className="w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="relative flex-1 flex items-center justify-center overflow-hidden p-2 sm:p-4 min-h-0">
            {activeSnap.type === 'photo' ? (
              <ZoomableCloudPhoto
                mediaUrl={activeSnap.mediaUrl}
                alt={activeSnap.caption || 'Snap'}
              />
            ) : activeSnap.type === 'voice' ? (
              <div className="w-full max-w-xs rounded-3xl bg-[#161b2c] border border-violet-400/40 p-6 flex flex-col items-center gap-4 text-center">
                <div className="w-16 h-16 rounded-full bg-violet-600/30 border border-violet-400/50 flex items-center justify-center">
                  <Mic className="w-8 h-8 text-violet-300" />
                </div>
                <div className="text-sm font-bold text-white">Voice Message</div>
                <CloudAudio mediaUrl={activeSnap.mediaUrl} autoPlay className="w-full" />
              </div>
            ) : (
              <CloudVideo
                mediaUrl={activeSnap.mediaUrl}
                mimeType={activeSnap.mimeType}
                title={activeSnap.senderName}
                autoPlay
                controls
                preload="auto"
                className="w-full h-full max-h-full max-w-full object-contain rounded-xl bg-black"
              />
            )}
          </div>

          {activeSnap.caption && (
            <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center bg-black/75 text-sm text-white">
              {activeSnap.caption}
            </div>
          )}
        </div>
      )}

      {/* Vanish Mode & Timer Modal */}
      {showVanishModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#161124] border border-violet-500/35 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Ghost className="w-5 h-5 text-violet-400" />
                <h3 className="font-display font-bold text-lg">Vanish Mode &amp; Timer</h3>
              </div>
              <button
                onClick={() => setShowVanishModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-2xl bg-black/35 border border-white/10">
              <div>
                <div className="text-sm font-semibold">Vanish Mode</div>
                <div className="text-[11px] text-slate-400">
                  Auto-delete seen messages &amp; snaps
                </div>
              </div>
              <button
                onClick={() => applyVanishSettings(!vanishMode, vanishTimerSec)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
                  vanishMode
                    ? 'bg-violet-600 text-white shadow'
                    : 'bg-white/10 text-slate-300'
                }`}
              >
                {vanishMode ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Timer className="w-3.5 h-3.5 text-violet-400" />
                <span>Disappear After Seen</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  { label: '10s', val: 10 },
                  { label: '30s', val: 30 },
                  { label: '1m', val: 60 },
                  { label: '5m', val: 300 },
                  { label: '10m', val: 600 },
                  { label: '1hr', val: 3600 },
                  { label: '24hr', val: 86400 },
                ].map((opt) => {
                  const selected = vanishTimerSec === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => applyVanishSettings(true, opt.val)}
                      className={`h-10 flex-1 min-w-[68px] rounded-xl font-mono-num text-xs font-bold border transition ${
                        selected
                          ? 'bg-violet-600 border-violet-300 text-white'
                          : 'bg-black/30 border-white/10 text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              onClick={() => setShowVanishModal(false)}
              className="w-full h-11 rounded-xl bg-white/10 hover:bg-white/15 font-display font-bold text-xs"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* In-App Floating Pop-up Alert (Online & Typing) */}
      <InAppAlertBanner alert={inAppAlert} onDismiss={() => setInAppAlert(null)} />

      {/* Notification, Panel Bar & 24/7 Background Permissions Modal */}
      {showNotifModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#161b2c] border border-white/15 p-5 space-y-3.5 max-h-[88vh] overflow-y-auto no-scrollbar">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-emerald-400" />
                <h3 className="font-display font-bold text-lg">Notifications &amp; Alerts</h3>
              </div>
              <button
                onClick={() => setShowNotifModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              {/* Master Notifications ON/OFF */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div className="flex items-center gap-2">
                  {notifEnabled ? (
                    <Bell className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <BellOff className="w-4 h-4 text-slate-400" />
                  )}
                  <div>
                    <div className="text-xs font-semibold">Notifications (24/7)</div>
                    <div className="text-[10px] text-slate-400">
                      Turn all chat alerts on or off
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => void handleToggleNotifications()}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    notifEnabled ? 'bg-emerald-500 text-slate-950' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {notifEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Show on Notification Panel Bar ON/OFF */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-sky-400" />
                  <div>
                    <div className="text-xs font-semibold">Show on Notification Panel</div>
                    <div className="text-[10px] text-slate-400">
                      Pop up alerts in phone notification panel
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    const next = !panelNotification;
                    setPanelNotification(next);
                    void updatePushPreferences({ guestId: effectiveGuestId, panelNotification: next });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    panelNotification
                      ? 'bg-sky-400 text-slate-950'
                      : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {panelNotification ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Vibration ON/OFF */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div className="flex items-center gap-2">
                  <Vibrate className="w-4 h-4 text-indigo-300" />
                  <div>
                    <div className="text-xs font-semibold">Vibration</div>
                    <div className="text-[10px] text-slate-400">
                      Vibrate when new message arrives
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    const next = !vibrationEnabled;
                    setVibrationEnabled(next);
                    if (next && typeof navigator !== 'undefined' && navigator.vibrate) {
                      navigator.vibrate(80);
                    }
                    void updatePushPreferences({ guestId: effectiveGuestId, vibration: next });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    vibrationEnabled
                      ? 'bg-indigo-400 text-slate-950'
                      : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {vibrationEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Notification Chat Preview ON/OFF */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div className="flex items-center gap-2">
                  {chatPreview ? (
                    <Eye className="w-4 h-4 text-violet-300" />
                  ) : (
                    <EyeOff className="w-4 h-4 text-slate-400" />
                  )}
                  <div>
                    <div className="text-xs font-semibold">Chat Preview</div>
                    <div className="text-[10px] text-slate-400">
                      Show message text inside notifications
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    const next = !chatPreview;
                    setChatPreview(next);
                    if (next && discreetMode) {
                      setDiscreetMode(false);
                      void updatePushPreferences({
                        guestId: effectiveGuestId,
                        chatPreview: next,
                        discreetMode: false,
                      });
                    } else {
                      void updatePushPreferences({ guestId: effectiveGuestId, chatPreview: next });
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    chatPreview ? 'bg-violet-500 text-white' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {chatPreview ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Discreet Lock-Screen Text */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-amber-300" />
                  <div>
                    <div className="text-xs font-semibold">Discreet Lock-Screen Text</div>
                    <div className="text-[10px] text-slate-400">
                      Hide chat text &amp; show Ludo text instead
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    const next = !discreetMode;
                    setDiscreetMode(next);
                    void updatePushPreferences({ guestId: effectiveGuestId, discreetMode: next });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    discreetMode ? 'bg-amber-400 text-black' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {discreetMode ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Partner Online Alerts */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                <div>
                  <div className="text-xs font-semibold">Partner Online &amp; Typing Alerts</div>
                  <div className="text-[10px] text-slate-400">
                    Pop up inside app &amp; when partner comes online
                  </div>
                </div>
                <button
                  onClick={() => {
                    const next = !notifyOnline;
                    setNotifyOnline(next);
                    void updatePushPreferences({ guestId: effectiveGuestId, notifyOnline: next });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    notifyOnline ? 'bg-emerald-500 text-slate-950' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {notifyOnline ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Web-Only Versity Mode (Combines Stay in Chat & Direct Open + Direct Open Chat on App Launch) */}
              {!nativeStatus.isAndroid && (
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                  <div className="flex items-center gap-2 pr-2">
                    <GraduationCap className="w-4 h-4 text-cyan-300 shrink-0" />
                    <div>
                      <div className="text-xs font-semibold">Versity Mode</div>
                      <div className="text-[10px] text-slate-400">
                        Keep chat open, skip Home on reopen &amp; open directly from notifications
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !versityMode;
                      setVersityMode(next);
                      void updatePushPreferences({ guestId: effectiveGuestId, versityMode: next });
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                      versityMode ? 'bg-cyan-400 text-slate-950' : 'bg-white/10 text-slate-300'
                    }`}
                  >
                    {versityMode ? 'ON' : 'OFF'}
                  </button>
                </div>
              )}

              {/* APK-Only Direct Chat Controls (Strictly OFF by default; hidden on Web) */}
              {nativeStatus.isAndroid && (
                <>
                  <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                    <div className="flex items-center gap-2 pr-2">
                      <MessageSquare className="w-4 h-4 text-cyan-300 shrink-0" />
                      <div>
                        <div className="text-xs font-semibold">Stay in Chat &amp; Direct Open</div>
                        <div className="text-[10px] text-slate-400">
                          Stay in chat on app switch &amp; open chat directly from notifications
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        const next = !stayInChat;
                        setStayInChat(next);
                        void updatePushPreferences({ guestId: effectiveGuestId, stayInChat: next });
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                        stayInChat ? 'bg-cyan-400 text-slate-950' : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {stayInChat ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/10">
                    <div className="flex items-center gap-2 pr-2">
                      <Smartphone className="w-4 h-4 text-amber-300 shrink-0" />
                      <div>
                        <div className="text-xs font-semibold">Direct Open Chat on App Launch</div>
                        <div className="text-[10px] text-slate-400">
                          Skip Home screen &amp; open chat directly when launching or reopening app
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        const next = !openChatOnLaunch;
                        setOpenChatOnLaunch(next);
                        void updatePushPreferences({
                          guestId: effectiveGuestId,
                          openChatOnLaunch: next,
                        });
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                        openChatOnLaunch
                          ? 'bg-amber-400 text-slate-950'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {openChatOnLaunch ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </>
              )}

              {/* Android Background App & Battery Permissions (for APK 24/7 delivery when closed) */}
              {nativeStatus.isAndroid && (
                <div className="p-3 rounded-xl bg-black/45 border border-emerald-500/25 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <BatteryCharging className="w-4 h-4 text-emerald-400" />
                      <span>24/7 Background Permissions</span>
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        nativeStatus.serviceRunning
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {nativeStatus.serviceRunning ? 'Active 24/7' : 'Standby'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => openNativeNotificationSettings()}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold border text-left transition ${
                        nativeStatus.permission === 'granted'
                          ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                          : 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                      }`}
                    >
                      <div>App Notifications</div>
                      <div className="text-[10px] opacity-80">
                        {nativeStatus.permission === 'granted' ? 'Allowed ✓' : 'Tap to Allow'}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => requestNativeBatteryUnrestricted()}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold border text-left transition ${
                        nativeStatus.batteryUnrestricted
                          ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                          : 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                      }`}
                    >
                      <div>Background Battery</div>
                      <div className="text-[10px] opacity-80">
                        {nativeStatus.batteryUnrestricted ? 'Unrestricted ✓' : 'Tap for 24/7'}
                      </div>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => openNativeNotificationChannelSettings()}
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[10px] font-semibold text-slate-200"
                    >
                      Pop-up &amp; Sound Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => openNativeAppDetailsSettings()}
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[10px] font-semibold text-slate-200"
                    >
                      Autostart / App Info
                    </button>
                  </div>
                </div>
              )}

              {notifEnabled && (
                <button
                  onClick={async () => {
                    soundFX.playMessageChime();
                    if (vibrationEnabled && typeof navigator !== 'undefined' && navigator.vibrate) {
                      navigator.vibrate([140, 60, 140]);
                    }
                    showChatAlert({
                      id: `test-${Date.now()}`,
                      kind: 'message',
                      title: discreetMode ? 'Ludo Star' : 'Alex (Test)',
                      body: discreetMode
                        ? 'Your bonus turn is ready!'
                        : chatPreview
                        ? 'Test notification alert is working!'
                        : 'New message (preview hidden)',
                    });
                    const sent = panelNotification
                      ? await triggerTestPush(
                          effectiveGuestId,
                          discreetMode,
                          vibrationEnabled,
                          chatPreview
                        )
                      : false;
                    setNotifStatusMsg(
                      sent
                        ? 'Test alert sent! Check the banner and your device notification panel.'
                        : 'In-app test alert sent! (System panel alerts require browser/OS notification permission.)'
                    );
                  }}
                  className="w-full h-10 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold"
                >
                  Send Test Notification
                </button>
              )}
            </div>

            {notifStatusMsg && (
              <div className="p-2.5 rounded-xl bg-black/40 border border-white/10 text-xs text-emerald-300">
                {notifStatusMsg}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete All Chat Confirmation Modal */}
      {showClearModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#161b2c] border border-rose-500/35 p-5 space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/20 border border-rose-500/35 text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-display font-bold text-lg text-white">Delete All Chat?</h3>
              <p className="text-xs text-slate-300 mt-1">
                All messages, photos, and videos in this room will be permanently deleted for everyone.
              </p>
            </div>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setShowClearModal(false)}
                className="flex-1 h-11 rounded-xl bg-white/10 hover:bg-white/15 font-display font-bold text-xs text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteAllChat()}
                className="flex-1 h-11 rounded-xl bg-rose-600 hover:bg-rose-500 font-display font-bold text-xs text-white shadow-lg"
              >
                Delete All
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chat Password (This Device Only) Modal */}
      {showPinSettingsModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#0d0d0d] border border-white/15 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm text-slate-200">
                Chat Password (This Device Only)
              </h3>
              <button
                onClick={() => setShowPinSettingsModal(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Require PIN to Open Chat Status Card */}
            <div className="flex items-center justify-between px-4 py-3.5 rounded-2xl bg-[#161616] border border-white/15">
              <div className="flex items-center gap-2.5">
                <KeyRound
                  className={`w-5 h-5 shrink-0 ${
                    pinRequired ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <span className="text-sm font-medium text-white">
                  Require PIN to Open Chat
                </span>
              </div>
              <span
                className={`text-sm font-bold ${
                  pinRequired ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {pinRequired ? 'On' : 'Off'}
              </span>
            </div>

            {/* Side-by-side Change PIN & Turn PIN Off/On buttons */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setPinNotice(null);
                  setPinActionMode(
                    localStorage.getItem(PIN_HASH_KEY) ? 'change' : 'create'
                  );
                }}
                className="h-11 rounded-2xl bg-[#161616] hover:bg-[#1f1f1f] border border-white/15 font-display font-semibold text-xs text-white transition"
              >
                Change PIN
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pinRequired) {
                    setChatPinRequired(false);
                    setPinRequired(false);
                    setPinNotice('PIN lock turned off on this device.');
                  } else if (localStorage.getItem(PIN_HASH_KEY)) {
                    setChatPinRequired(true);
                    setPinRequired(true);
                    setPinNotice('PIN lock turned on.');
                  } else {
                    setPinActionMode('create');
                  }
                }}
                className="h-11 rounded-2xl bg-[#161616] hover:bg-[#1f1f1f] border border-white/15 font-display font-semibold text-xs text-white transition"
              >
                {pinRequired ? 'Turn PIN Off' : 'Turn PIN On'}
              </button>
            </div>

            {pinNotice && (
              <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 text-center">
                {pinNotice}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Chat Settings Modal (Nickname, PIN, Delete Chat & Channel Controls) */}
      {showSettingsModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#0d0d0d] border border-white/15 p-5 space-y-4 shadow-2xl max-h-[88vh] overflow-y-auto no-scrollbar">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Settings className="w-5 h-5 text-indigo-400" />
                <h3 className="font-display font-bold text-lg text-white">Chat Settings</h3>
              </div>
              <button
                onClick={() => setShowSettingsModal(false)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveNickname(e)} className="space-y-2">
              <label className="block text-xs font-semibold text-slate-300">
                Your Nickname
              </label>
              <div className="flex gap-2">
                <input
                  value={nicknameInput}
                  onChange={(e) => setNicknameInput(e.target.value)}
                  maxLength={24}
                  placeholder="Enter nickname"
                  className="flex-1 h-11 px-3.5 rounded-xl bg-black border border-white/15 text-sm text-white focus:outline-none focus:border-indigo-400"
                />
                <button
                  type="submit"
                  disabled={!nicknameInput.trim()}
                  className="px-4 h-11 rounded-xl bg-indigo-500 hover:bg-indigo-600 disabled:opacity-45 font-display font-bold text-xs text-white shrink-0 transition"
                >
                  Save
                </button>
              </div>
              {nicknameSavedMsg && (
                <div className="text-xs text-emerald-400 font-medium">{nicknameSavedMsg}</div>
              )}
            </form>

            <div className="pt-2 border-t border-white/10 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setPinNotice(null);
                  setShowPinSettingsModal(true);
                }}
                className="w-full h-11 px-3.5 rounded-xl bg-[#161616] hover:bg-[#1f1f1f] border border-white/10 flex items-center justify-between text-xs font-semibold text-white"
              >
                <span className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-emerald-400" />
                  <span>Chat Password (PIN)</span>
                </span>
                <span className={pinRequired ? 'text-emerald-400' : 'text-slate-400'}>
                  {pinRequired ? 'On' : 'Off'}
                </span>
              </button>

              {!nativeStatus.isAndroid && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#161616] border border-white/10 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <GraduationCap className="w-4 h-4 text-cyan-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white">Versity Mode</div>
                      <div className="text-[10px] text-slate-400 leading-tight">
                        Keep chat open, skip Home on launch &amp; open directly on notification tap
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !versityMode;
                      setVersityMode(next);
                      void updatePushPreferences({ guestId: effectiveGuestId, versityMode: next });
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                      versityMode ? 'bg-cyan-400 text-slate-950' : 'bg-white/10 text-slate-300'
                    }`}
                  >
                    {versityMode ? 'ON' : 'OFF'}
                  </button>
                </div>
              )}

              {nativeStatus.isAndroid && (
                <>
                  <div className="px-3.5 py-2.5 rounded-xl bg-[#161616] border border-white/10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquare className="w-4 h-4 text-cyan-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Stay in Chat &amp; Direct Open
                        </div>
                        <div className="text-[10px] text-slate-400 leading-tight">
                          Keep chat open &amp; open directly on notification tap
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !stayInChat;
                        setStayInChat(next);
                        void updatePushPreferences({ guestId: effectiveGuestId, stayInChat: next });
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                        stayInChat ? 'bg-cyan-400 text-slate-950' : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {stayInChat ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div className="px-3.5 py-2.5 rounded-xl bg-[#161616] border border-white/10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Smartphone className="w-4 h-4 text-amber-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Direct Open Chat on App Launch
                        </div>
                        <div className="text-[10px] text-slate-400 leading-tight">
                          Skip Home screen &amp; open chat directly when reopening app
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !openChatOnLaunch;
                        setOpenChatOnLaunch(next);
                        void updatePushPreferences({
                          guestId: effectiveGuestId,
                          openChatOnLaunch: next,
                        });
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                        openChatOnLaunch
                          ? 'bg-amber-400 text-slate-950'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {openChatOnLaunch ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </>
              )}

              {/* Group Members & Kick Controls */}
              <div className="p-3 rounded-xl bg-[#161616] border border-white/10 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white flex items-center gap-2">
                    <Users className="w-4 h-4 text-emerald-400" />
                    <span>Group Members</span>
                  </span>
                  <span className="text-[11px] font-mono-num text-slate-400">
                    {members.length}/{MAX_CHANNEL_MEMBERS}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {members.map((m) => {
                    const isSelf = m.guestId === effectiveGuestId;
                    return (
                      <div
                        key={m.guestId}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-black/40 border border-white/5"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              m.online ? 'bg-emerald-400' : 'bg-zinc-500'
                            }`}
                          />
                          <span className="text-xs font-medium text-white truncate">
                            {isSelf ? `${guestName || 'You'} (You)` : m.guestName}
                          </span>
                        </div>
                        {!isSelf && (
                          <button
                            type="button"
                            disabled={kickingMemberId === m.guestId}
                            onClick={() => {
                              setShowSettingsModal(false);
                              setKickTarget(m);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/35 text-[11px] font-bold text-rose-200 flex items-center gap-1 shrink-0 disabled:opacity-50"
                          >
                            <UserX className="w-3 h-3" />
                            <span>Kick</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setJoinError(null);
                  setRoomCode('');
                  setJoinedRoom(false);
                }}
                className="w-full h-11 px-3.5 rounded-xl bg-[#161616] hover:bg-[#1f1f1f] border border-white/10 flex items-center justify-between text-xs font-semibold text-white"
              >
                <span className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-sky-400" />
                  <span>Join / Switch Channel</span>
                </span>
                <span className="font-mono-num text-slate-400">
                  {roomCode} ({members.length}/{MAX_CHANNEL_MEMBERS})
                </span>
              </button>

              <button
                type="button"
                disabled={messages.length === 0}
                onClick={() => {
                  setShowSettingsModal(false);
                  setShowClearModal(true);
                }}
                className="w-full h-11 px-3.5 rounded-xl bg-[#161616] hover:bg-rose-500/15 border border-white/10 disabled:opacity-40 flex items-center justify-between text-xs font-semibold text-rose-300"
              >
                <span className="flex items-center gap-2">
                  <Trash2 className="w-4 h-4" />
                  <span>Delete All Chat</span>
                </span>
                <span className="text-[11px] text-slate-400">{messages.length} msgs</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setShowLeaveModal(true);
                }}
                className="w-full h-11 px-3.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 flex items-center justify-between text-xs font-semibold text-rose-300"
              >
                <span className="flex items-center gap-2">
                  <LogOut className="w-4 h-4" />
                  <span>Leave This Channel</span>
                </span>
                <span className="font-mono-num text-rose-300/80">{roomCode}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kick Member Confirmation Modal */}
      {kickTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#0d0d0d] border border-rose-500/35 p-5 space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/20 border border-rose-500/35 text-rose-400 flex items-center justify-center mx-auto">
              <UserX className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-display font-bold text-lg text-white">
                Kick {kickTarget.guestName}?
              </h3>
              <p className="text-xs text-slate-300 mt-1">
                Remove {kickTarget.guestName} from channel{' '}
                <strong className="text-white font-mono-num">{roomCode}</strong> and free their slot.
              </p>
            </div>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setKickTarget(null)}
                className="flex-1 h-11 rounded-xl bg-white/10 hover:bg-white/15 font-display font-bold text-xs text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleKickMember(kickTarget)}
                className="flex-1 h-11 rounded-xl bg-rose-600 hover:bg-rose-500 font-display font-bold text-xs text-white shadow-lg"
              >
                Kick
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Leave Channel Confirmation Modal */}
      {showLeaveModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-3xl bg-[#0d0d0d] border border-rose-500/35 p-5 space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/20 border border-rose-500/35 text-rose-400 flex items-center justify-center mx-auto">
              <LogOut className="w-6 h-6" />
            </div>
            <div>
              <h3 className="font-display font-bold text-lg text-white">
                Leave Channel {roomCode}?
              </h3>
              <p className="text-xs text-slate-300 mt-1">
                You will leave this group ({members.length}/{MAX_CHANNEL_MEMBERS}) and free your slot for someone else.
              </p>
            </div>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setShowLeaveModal(false)}
                className="flex-1 h-11 rounded-xl bg-white/10 hover:bg-white/15 font-display font-bold text-xs text-white"
              >
                Stay
              </button>
              <button
                type="button"
                onClick={() => void handleLeaveChannel()}
                className="flex-1 h-11 rounded-xl bg-rose-600 hover:bg-rose-500 font-display font-bold text-xs text-white shadow-lg"
              >
                Leave Channel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Embedded PIN Create / Change Modal */}
      {pinActionMode && (
        <PinLockModal
          initialMode={pinActionMode}
          onCancel={() => setPinActionMode(null)}
          onSuccess={() => {
            setPinActionMode(null);
            setPinRequired(true);
            setPinNotice('4-digit PIN saved and turned On.');
          }}
        />
      )}

      {/* Download Toast Feedback */}
      {downloadNotice && (
        <div
          className={`fixed bottom-20 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-xl text-xs font-semibold shadow-xl border backdrop-blur-md ${
            downloadNotice.isError
              ? 'bg-rose-950/90 border-rose-400/40 text-rose-200'
              : 'bg-emerald-950/90 border-emerald-400/40 text-emerald-200'
          }`}
        >
          {downloadNotice.text}
        </div>
      )}
    </div>
  );
};
