import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  EyeOff,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  isNativeAndroid,
  openNativeVideoPlayer,
  prepareNativeMediaPlayback,
} from '../utils/notifications';

interface SnapchatCameraProps {
  vanishDefault: boolean;
  onClose: () => void;
  onSendMedia: (payload: {
    kind: 'photo' | 'video';
    blob?: Blob;
    dataUrl?: string;
    mimeType: string;
    caption: string;
    vanish: boolean;
    durationSec?: number;
  }) => Promise<void>;
}

const MAX_VIDEO_SECONDS = 30;
const MIN_ZOOM = 1.0;
const MAX_ZOOM = 4.0;

function isAppleMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

const PHOTO_WIDTH = 1080;
const PHOTO_HEIGHT = 1350;
const PRINT_DPI = 300;

async function setJpegDpi300(blob: Blob): Promise<Blob> {
  try {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    // Verify JPEG SOI marker (0xFF 0xD8)
    if (bytes.length < 20 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return blob;
    }

    const dpiHi = (PRINT_DPI >> 8) & 0xff;
    const dpiLo = PRINT_DPI & 0xff;

    // Update existing JFIF APP0 header if present right after SOI
    if (
      bytes[2] === 0xff &&
      bytes[3] === 0xe0 &&
      bytes[6] === 0x4a && // 'J'
      bytes[7] === 0x46 && // 'F'
      bytes[8] === 0x49 && // 'I'
      bytes[9] === 0x46 && // 'F'
      bytes[10] === 0x00
    ) {
      bytes[13] = 0x01; // units = pixels per inch (DPI)
      bytes[14] = dpiHi;
      bytes[15] = dpiLo;
      bytes[16] = dpiHi;
      bytes[17] = dpiLo;
      return new Blob([bytes], { type: 'image/jpeg' });
    }

    // Otherwise insert a 18-byte JFIF APP0 segment with 300 DPI immediately after SOI
    const jfifSegment = new Uint8Array([
      0xff, 0xe0, 0x00, 0x10,
      0x4a, 0x46, 0x49, 0x46, 0x00,
      0x01, 0x01,
      0x01,
      dpiHi, dpiLo,
      dpiHi, dpiLo,
      0x00, 0x00,
    ]);
    const out = new Uint8Array(bytes.length + jfifSegment.length);
    out.set(bytes.subarray(0, 2), 0);
    out.set(jfifSegment, 2);
    out.set(bytes.subarray(2), 2 + jfifSegment.length);
    return new Blob([out], { type: 'image/jpeg' });
  } catch {
    return blob;
  }
}

export const SnapchatCamera: React.FC<SnapchatCameraProps> = ({
  vanishDefault,
  onClose,
  onSendMedia,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const recCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recRafRef = useRef<number | null>(null);
  const recCanvasStreamRef = useRef<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const pickingClearTimerRef = useRef<number | null>(null);
  const portraitFixTriedRef = useRef<WeakSet<MediaStreamTrack>>(new WeakSet());

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('environment');
  const [captureMode, setCaptureMode] = useState<'photo' | 'video'>('photo');
  const [flashOn, setFlashOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);

  // Default zoom strictly 1.0x (never apply unwanted digital zoom)
  const [zoom, setZoom] = useState(1.0);
  const zoomRef = useRef(1.0);
  const [streamSize, setStreamSize] = useState<{ width: number; height: number } | null>(null);

  // Recording state (both ref & state so pointerup never reads stale false)
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recordStartRef = useRef<number>(0);
  const holdTimerRef = useRef<number | null>(null);
  const isHoldingRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number; baseZoom: number } | null>(null);

  // Preview captured media (instant blob URL)
  const [captured, setCaptured] = useState<{
    kind: 'photo' | 'video';
    previewUrl: string;
    blob: Blob;
    mimeType: string;
    durationSec?: number;
  } | null>(null);
  const [videoPreviewFailed, setVideoPreviewFailed] = useState(false);
  const [nativePreviewUrl, setNativePreviewUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [vanishSnap, setVanishSnap] = useState(vanishDefault);
  const [previewMuted, setPreviewMuted] = useState(true);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (!captured || captured.kind !== 'video' || !isNativeAndroid()) {
      setNativePreviewUrl(null);
      return;
    }
    let cancelled = false;
    const ext = captured.mimeType.includes('webm') ? 'webm' : 'mp4';
    void prepareNativeMediaPlayback(
      captured.blob,
      `cam_preview_${Date.now()}.${ext}`,
      captured.mimeType,
      captured.previewUrl
    ).then((url) => {
      if (!cancelled && url) {
        setNativePreviewUrl(url);
        setVideoPreviewFailed(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [captured]);

  const cameraSessionRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      if (pickingClearTimerRef.current !== null) {
        window.clearTimeout(pickingClearTimerRef.current);
        pickingClearTimerRef.current = null;
      }
      (window as Window & { __ludostarPickingMedia?: boolean }).__ludostarPickingMedia = false;
    };
  }, []);

  // Attempt Screen Orientation API portrait lock where supported (safe fallback on unsupported browsers)
  useEffect(() => {
    const orientation = screen.orientation as
      | (ScreenOrientation & { lock?: (mode: string) => Promise<void>; unlock?: () => void })
      | undefined;

    let locked = false;
    if (orientation && typeof orientation.lock === 'function') {
      orientation
        .lock('portrait-primary')
        .then(() => {
          locked = true;
        })
        .catch(() => {
          orientation
            .lock?.('portrait')
            .then(() => {
              locked = true;
            })
            .catch(() => {
              // Unsupported outside fullscreen / desktop / iOS Safari — CSS portrait shell handles layout
            });
        });
    }

    return () => {
      if (locked && orientation && typeof orientation.unlock === 'function') {
        try {
          orientation.unlock();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const stopRecordLoop = useCallback(() => {
    if (recRafRef.current !== null) {
      cancelAnimationFrame(recRafRef.current);
      recRafRef.current = null;
    }
    if (recCanvasStreamRef.current) {
      recCanvasStreamRef.current.getTracks().forEach((t) => t.stop());
      recCanvasStreamRef.current = null;
    }
  }, []);

  const stopStream = useCallback(() => {
    stopRecordLoop();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      } catch {
        // ignore
      }
      recorderRef.current = null;
    }
    isRecordingRef.current = false;
    if (mountedRef.current) {
      setIsRecording(false);
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, [stopRecordLoop]);

  const isSecondaryLensLabel = useCallback((label: string) => {
    return /tele|telephoto|macro|depth|bokeh|ultra\s*wide|\buw\b|0\.5x|0\.6x|\b[235]x\b|10x|mono|\bir\b/i.test(
      label
    );
  }, []);

  const ensurePortraitTrack = useCallback(async (vTrack: MediaStreamTrack | undefined) => {
    if (!vTrack || typeof vTrack.applyConstraints !== 'function') return;

    const settings = vTrack.getSettings?.();
    if (settings?.width && settings?.height && settings.width <= settings.height) {
      return;
    }

    // Only adjust if camera opened landscape; use gentle 4:5 / 3:4 portrait constraints so we never force 9:16 horizontal crop
    const portraitTries: MediaTrackConstraints[] = [
      {
        width: { ideal: PHOTO_WIDTH },
        height: { ideal: PHOTO_HEIGHT },
        aspectRatio: { min: 0.65, max: 0.85, ideal: 4 / 5 },
      },
      {
        width: { ideal: 1080 },
        height: { ideal: 1440 },
        aspectRatio: { ideal: 3 / 4 },
      },
      {
        width: { ideal: 720 },
        height: { ideal: 900 },
        aspectRatio: { ideal: 4 / 5 },
      },
    ];

    for (const constraint of portraitTries) {
      try {
        await vTrack.applyConstraints(constraint);
        const updated = vTrack.getSettings?.();
        if (updated?.width && updated?.height && updated.width <= updated.height) {
          if (mountedRef.current) {
            setStreamSize({ width: updated.width, height: updated.height });
          }
          return;
        }
      } catch {
        // try next gentle portrait constraint; object-contain fallback displays full uncropped frame
      }
    }
  }, []);

  const pickMainCameraDeviceId = useCallback(
    async (
      targetFacing: 'user' | 'environment'
    ): Promise<{ deviceId: string | null; isExplicitMain: boolean; hasLabels: boolean }> => {
      if (!navigator.mediaDevices?.enumerateDevices) {
        return { deviceId: null, isExplicitMain: false, hasLabels: false };
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videos = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
        const hasLabels = videos.some((d) => Boolean(d.label && d.label.trim()));
        if (videos.length <= 1) {
          return { deviceId: videos[0]?.deviceId || null, isExplicitMain: false, hasLabels };
        }

        if (targetFacing === 'environment') {
          const backCams = videos.filter((d) => {
            const lbl = (d.label || '').toLowerCase();
            return (
              lbl.includes('back') ||
              lbl.includes('rear') ||
              lbl.includes('environment') ||
              (!lbl.includes('front') && !lbl.includes('user') && !lbl.includes('selfie'))
            );
          });
          const primaryBackCams = backCams.filter((d) => !isSecondaryLensLabel(d.label || ''));
          const pool = primaryBackCams.length > 0 ? primaryBackCams : backCams;
          const exactMain = pool.find((d) => {
            const lbl = (d.label || '').toLowerCase();
            return (
              /\bcamera2?\s*0\b/.test(lbl) ||
              /\b(back|rear)\s*(camera)?\s*0\b/.test(lbl) ||
              lbl === 'back camera' ||
              lbl.includes('main') ||
              lbl.includes('primary') ||
              lbl.includes('1x')
            );
          });
          if (exactMain) {
            return { deviceId: exactMain.deviceId, isExplicitMain: true, hasLabels };
          }
          return { deviceId: pool[0]?.deviceId || null, isExplicitMain: false, hasLabels };
        }

        const frontCams = videos.filter((d) => {
          const lbl = (d.label || '').toLowerCase();
          return lbl.includes('front') || lbl.includes('user') || lbl.includes('selfie');
        });
        const primaryFront = frontCams.filter((d) => !isSecondaryLensLabel(d.label || ''));
        const pool = primaryFront.length > 0 ? primaryFront : frontCams;
        const exactFront = pool.find((d) => {
          const lbl = (d.label || '').toLowerCase();
          return (
            /\bcamera2?\s*1\b/.test(lbl) ||
            lbl === 'front camera' ||
            lbl.includes('main') ||
            lbl.includes('1x')
          );
        });
        if (exactFront) {
          return { deviceId: exactFront.deviceId, isExplicitMain: true, hasLabels };
        }
        return { deviceId: pool[0]?.deviceId || null, isExplicitMain: false, hasLabels };
      } catch {
        return { deviceId: null, isExplicitMain: false, hasLabels: false };
      }
    },
    [isSecondaryLensLabel]
  );

  const attachStreamToVideos = useCallback(async (stream: MediaStream) => {
    const fg = videoRef.current;
    if (fg) {
      fg.srcObject = stream;
      await fg.play().catch(() => {});
    }
  }, []);

  const startCamera = useCallback(async () => {
    const sessionId = ++cameraSessionRef.current;
    stopStream();
    setCameraError(null);
    setIsInitializing(true);
    setTorchSupported(false);
    setFlashOn(false);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setIsInitializing(false);
      setCameraError('Camera API is unavailable on this browser or insecure connection.');
      return;
    }

    if (pickingClearTimerRef.current !== null) {
      window.clearTimeout(pickingClearTimerRef.current);
      pickingClearTimerRef.current = null;
    }

    const win = window as Window & { __ludostarPickingMedia?: boolean };
    win.__ludostarPickingMedia = true;
    zoomRef.current = 1.0;
    setZoom(1.0);
    setStreamSize(null);

    const openWithConstraints = async (deviceId: string | null): Promise<MediaStream> => {
      const baseVideo: MediaTrackConstraints = deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode };

      // Gentle ideal 4:5 / 3:4 portrait constraints — never force strict min/exact aspect ratios that cause Chromium zoom/cropping
      const attempts: MediaStreamConstraints[] = [
        {
          video: {
            ...baseVideo,
            width: { ideal: PHOTO_WIDTH },
            height: { ideal: PHOTO_HEIGHT },
            aspectRatio: { ideal: 4 / 5 },
          },
          audio: true,
        },
        {
          video: {
            ...baseVideo,
            width: { ideal: 1080 },
            height: { ideal: 1440 },
            aspectRatio: { ideal: 3 / 4 },
          },
          audio: true,
        },
        {
          video: {
            ...baseVideo,
            width: { ideal: 720 },
            height: { ideal: 900 },
            aspectRatio: { ideal: 4 / 5 },
          },
          audio: true,
        },
        {
          video: {
            ...baseVideo,
            width: { ideal: PHOTO_WIDTH },
            height: { ideal: PHOTO_HEIGHT },
            aspectRatio: { ideal: 4 / 5 },
          },
          audio: false,
        },
        {
          video: {
            ...baseVideo,
            width: { ideal: 1080 },
            height: { ideal: 1440 },
            aspectRatio: { ideal: 3 / 4 },
          },
          audio: false,
        },
        {
          video: {
            ...baseVideo,
            width: { ideal: 720 },
            height: { ideal: 900 },
            aspectRatio: { ideal: 4 / 5 },
          },
          audio: false,
        },
        { video: baseVideo, audio: true },
        { video: baseVideo, audio: false },
      ];

      let lastErr: unknown;
      for (const constraints of attempts) {
        try {
          return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr;
    };

    try {
      // If camera labels are already available (permission already granted), open the 1x main sensor directly
      const prePick = await pickMainCameraDeviceId(facingMode);
      const preferredDeviceId = prePick.hasLabels && prePick.isExplicitMain ? prePick.deviceId : null;

      let stream = await openWithConstraints(preferredDeviceId);
      if (cameraSessionRef.current !== sessionId || !mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      let vTrack = stream.getVideoTracks()[0];
      const initialSettings = vTrack?.getSettings?.();

      // Re-verify primary 1x sensor once permission is active if labels weren't available beforehand
      if (!preferredDeviceId) {
        const mainPick = await pickMainCameraDeviceId(facingMode);
        if (cameraSessionRef.current !== sessionId || !mountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const currentDeviceId = initialSettings?.deviceId;
        const shouldSwitchToMain = Boolean(
          vTrack &&
            mainPick.deviceId &&
            currentDeviceId &&
            mainPick.deviceId !== currentDeviceId &&
            (mainPick.isExplicitMain || isSecondaryLensLabel(vTrack.label || ''))
        );

        if (shouldSwitchToMain && mainPick.deviceId) {
          try {
            const betterStream = await openWithConstraints(mainPick.deviceId);
            if (cameraSessionRef.current !== sessionId || !mountedRef.current) {
              betterStream.getTracks().forEach((t) => t.stop());
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            stream.getTracks().forEach((t) => t.stop());
            stream = betterStream;
            vTrack = betterStream.getVideoTracks()[0];
          } catch {
            // Keep initial stream if explicit device switch fails
          }
        }
      }

      if (vTrack && typeof vTrack.applyConstraints === 'function') {
        const curSettings = vTrack.getSettings?.() as
          | (MediaTrackSettings & { zoom?: number })
          | undefined;

        const caps = vTrack.getCapabilities?.() as
          | (MediaTrackCapabilities & {
              zoom?: { min: number; max: number };
              torch?: boolean;
            })
          | undefined;

        // Reset hardware zoom strictly to 1.0x main sensor FOV when supported
        if (caps?.zoom && caps.zoom.max >= caps.zoom.min) {
          const oneX = Math.max(caps.zoom.min, Math.min(caps.zoom.max, 1.0));
          if (curSettings?.zoom === undefined || Math.abs(curSettings.zoom - oneX) > 0.05) {
            await vTrack
              .applyConstraints({
                advanced: [{ zoom: oneX } as MediaTrackConstraintSet],
              })
              .catch(() => {});
          }
        }

        portraitFixTriedRef.current.add(vTrack);
        await ensurePortraitTrack(vTrack);

        if (mountedRef.current) {
          setTorchSupported(Boolean(caps?.torch && facingMode === 'environment'));
        }
      }

      if (cameraSessionRef.current !== sessionId || !mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const finalSettings = vTrack?.getSettings?.();
      if (finalSettings?.width && finalSettings?.height && mountedRef.current) {
        setStreamSize({ width: finalSettings.width, height: finalSettings.height });
      }

      streamRef.current = stream;
      await attachStreamToVideos(stream);
    } catch (err) {
      if (cameraSessionRef.current === sessionId && mountedRef.current) {
        const errName = err instanceof Error ? err.name : '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          setCameraError('Camera permission was denied. Please enable camera access and retry.');
        } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          setCameraError('No camera was detected on this device.');
        } else {
          setCameraError('Camera unavailable on this device or browser.');
        }
      }
    } finally {
      if (mountedRef.current) {
        setIsInitializing(false);
      }
      pickingClearTimerRef.current = window.setTimeout(() => {
        win.__ludostarPickingMedia = false;
        pickingClearTimerRef.current = null;
      }, 800);
    }
  }, [
    attachStreamToVideos,
    ensurePortraitTrack,
    facingMode,
    isSecondaryLensLabel,
    pickMainCameraDeviceId,
    stopStream,
  ]);

  useEffect(() => {
    if (!captured) {
      void startCamera();
    }
    return () => {
      cameraSessionRef.current += 1;
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      if (pickingClearTimerRef.current !== null) {
        window.clearTimeout(pickingClearTimerRef.current);
        pickingClearTimerRef.current = null;
      }
      (window as Window & { __ludostarPickingMedia?: boolean }).__ludostarPickingMedia = false;
      stopStream();
    };
  }, [captured, startCamera, stopStream]);

  // Keep preview playing smoothly after browser resize or orientation events without duplicating streams
  useEffect(() => {
    const handleViewportChange = () => {
      if (videoRef.current && streamRef.current && videoRef.current.paused) {
        void videoRef.current.play().catch(() => {});
      }
    };

    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('orientationchange', handleViewportChange);
    return () => {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('orientationchange', handleViewportChange);
    };
  }, []);

  // Apply rear torch flash when supported and toggled
  useEffect(() => {
    if (!streamRef.current || facingMode !== 'environment' || !torchSupported) return;
    const vTrack = streamRef.current.getVideoTracks()[0];
    if (!vTrack || typeof vTrack.applyConstraints !== 'function') return;
    vTrack
      .applyConstraints({
        advanced: [{ torch: flashOn } as MediaTrackConstraintSet],
      })
      .catch(() => {});
  }, [flashOn, facingMode, torchSupported]);

  // Revoke object URL when preview changes or unmounts
  useEffect(() => {
    const url = captured?.previewUrl;
    return () => {
      if (url && url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    };
  }, [captured]);

  const applyZoom = useCallback((nextZoom: number) => {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoom.toFixed(2))));
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  // Draw live frame onto canvas matching the visible preview framing (zero zoom / zero over-crop)
  const renderCoverFrame = useCallback(
    (
      video: HTMLVideoElement,
      canvas: HTMLCanvasElement,
      targetW: number,
      targetH: number,
      applyCssZoom: boolean
    ) => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw === 0 || vh === 0) return false;

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return false;

      const targetAspect = targetW / targetH;
      const videoAspect = vw / vh;

      let sx = 0;
      let sy = 0;
      let sw = vw;
      let sh = vh;

      if (videoAspect > targetAspect) {
        sw = vh * targetAspect;
        sx = (vw - sw) / 2;
      } else {
        sh = vw / targetAspect;
        sy = (vh - sh) / 2;
      }

      const z = applyCssZoom ? zoomRef.current : 1;
      if (z > 1) {
        const zw = sw / z;
        const zh = sh / z;
        sx += (sw - zw) / 2;
        sy += (sh - zh) / 2;
        sw = zw;
        sh = zh;
      }

      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, targetW, targetH);
      if (facingMode === 'user') {
        ctx.translate(targetW, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetW, targetH);
      ctx.restore();
      return true;
    },
    [facingMode]
  );

  // Capture photo at 4:5 HD when source matches 4:5/3:4, or preserve full natural resolution without over-cropping
  const drawFrameToCanvas = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.videoWidth === 0 || video.videoHeight === 0) return false;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const ratio = vw / vh;
    const isNearFourFive = ratio >= 0.68 && ratio <= 0.88;

    let targetW: number;
    let targetH: number;
    if (isNearFourFive) {
      targetW = Math.min(1200, Math.max(720, vw));
      targetH = Math.round((targetW * 5) / 4);
    } else {
      const longEdge = Math.max(vw, vh);
      const scale = longEdge > 1920 ? 1920 / longEdge : 1;
      targetW = Math.max(2, Math.round(vw * scale));
      targetH = Math.max(2, Math.round(vh * scale));
    }

    return renderCoverFrame(video, canvas, targetW, targetH, true);
  }, [renderCoverFrame]);

  const takePhoto = useCallback(() => {
    const drew = drawFrameToCanvas();
    const canvas = canvasRef.current;
    if (!drew || !canvas) {
      setCameraError('Camera is still loading, please try again.');
      return;
    }
    canvas.toBlob(
      (rawBlob) => {
        if (!rawBlob) return;
        void (async () => {
          const dpiBlob = await setJpegDpi300(rawBlob);
          const previewUrl = URL.createObjectURL(dpiBlob);
          setSendError(null);
          setVideoPreviewFailed(false);
          setCaptured({
            kind: 'photo',
            previewUrl,
            blob: dpiBlob,
            mimeType: 'image/jpeg',
          });
        })();
      },
      'image/jpeg',
      0.92
    );
  }, [drawFrameToCanvas]);

  const stopVideoRecording = useCallback(() => {
    isRecordingRef.current = false;
    setIsRecording(false);
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore stop error
      }
    }
  }, []);

  // Recording timer
  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - recordStartRef.current) / 1000);
      setRecordSeconds(elapsed);
      if (elapsed >= MAX_VIDEO_SECONDS) {
        stopVideoRecording();
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [isRecording, stopVideoRecording]);

  const startVideoRecording = useCallback(() => {
    const stream = streamRef.current;
    const video = videoRef.current;
    if (!stream || isRecordingRef.current) return;

    if (typeof MediaRecorder === 'undefined') {
      setCameraError('Video recording is not supported on this browser.');
      return;
    }

    stopRecordLoop();

    let recordingStream: MediaStream = stream;
    const vw = video?.videoWidth || 0;
    const vh = video?.videoHeight || 0;
    const needsCanvasPipeline =
      Boolean(video && vw > 0 && vh > 0) &&
      (zoomRef.current > 1.01 || facingMode === 'user');

    if (video && needsCanvasPipeline) {
      if (!recCanvasRef.current) {
        recCanvasRef.current = document.createElement('canvas');
      }
      const recCanvas = recCanvasRef.current;

      const ratio = vw / vh;
      const isNearFourFive = ratio >= 0.68 && ratio <= 0.88;
      let recW: number;
      let recH: number;
      if (isNearFourFive) {
        recW = Math.min(960, vw);
        recH = Math.round((recW * 5) / 4);
      } else {
        const longEdge = Math.max(vw, vh);
        const scale = longEdge > 1280 ? 1280 / longEdge : 1;
        recW = Math.round(vw * scale);
        recH = Math.round(vh * scale);
      }
      // Ensure even pixel dimensions for H.264 / VP8 encoders
      recW = Math.max(2, recW - (recW % 2));
      recH = Math.max(2, recH - (recH % 2));

      renderCoverFrame(video, recCanvas, recW, recH, true);

      if (typeof recCanvas.captureStream === 'function') {
        const canvasStream = recCanvas.captureStream(24);
        if (canvasStream.getVideoTracks().length > 0) {
          recCanvasStreamRef.current = canvasStream;
          recordingStream = new MediaStream([
            ...canvasStream.getVideoTracks(),
            ...stream.getAudioTracks(),
          ]);

          let lastDraw = 0;
          const drawLoop = (now: number) => {
            if (!isRecordingRef.current) return;
            if (now - lastDraw >= 36) {
              lastDraw = now;
              const liveVideo = videoRef.current;
              const liveCanvas = recCanvasRef.current;
              if (liveVideo && liveCanvas) {
                renderCoverFrame(liveVideo, liveCanvas, recW, recH, true);
              }
            }
            recRafRef.current = requestAnimationFrame(drawLoop);
          };
          recRafRef.current = requestAnimationFrame(drawLoop);
        }
      }
    }

    const apple = isAppleMobileDevice();
    const preferredTypes = apple
      ? [
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4;codecs=h264,aac',
          'video/mp4',
          'video/webm;codecs=vp8,opus',
          'video/webm',
        ]
      : [
          'video/webm;codecs=vp8,opus',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=h264,opus',
          'video/webm',
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4;codecs=avc1,mp4a.40.2',
          'video/mp4',
        ];

    const supportedMime =
      preferredTypes.find(
        (t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)
      ) || '';

    chunksRef.current = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(recordingStream, {
        ...(supportedMime ? { mimeType: supportedMime } : {}),
        videoBitsPerSecond: 3_500_000,
        audioBitsPerSecond: 128_000,
      });
    } catch {
      try {
        recorder = supportedMime
          ? new MediaRecorder(recordingStream, { mimeType: supportedMime })
          : new MediaRecorder(recordingStream);
      } catch {
        try {
          recorder = new MediaRecorder(recordingStream);
        } catch {
          stopRecordLoop();
          try {
            recorder = new MediaRecorder(stream);
          } catch {
            setCameraError('Could not start video recorder on this device.');
            return;
          }
        }
      }
    }

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onerror = () => {
      stopRecordLoop();
      isRecordingRef.current = false;
      setIsRecording(false);
      setCameraError('Video recording error occurred. Please try again.');
    };

    recorder.onstop = () => {
      stopRecordLoop();
      const fallbackMime = apple ? 'video/mp4' : 'video/webm';
      const rawMime = recorder.mimeType || supportedMime || fallbackMime;
      const cleanMime = rawMime.split(';')[0].trim() || fallbackMime;
      const blob = new Blob(chunksRef.current, { type: cleanMime });
      if (blob.size === 0) {
        setCameraError('Video capture was empty. Please record a little longer.');
        return;
      }

      const previewUrl = URL.createObjectURL(blob);
      const duration = Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000));
      setSendError(null);
      setVideoPreviewFailed(false);
      setPreviewMuted(true);
      setCaptured({
        kind: 'video',
        previewUrl,
        blob,
        mimeType: cleanMime,
        durationSec: duration,
      });
    };

    recorderRef.current = recorder;
    recordStartRef.current = Date.now();
    setRecordSeconds(0);
    setCameraError(null);
    isRecordingRef.current = true;
    setIsRecording(true);

    try {
      recorder.start(500);
    } catch {
      try {
        recorder.start();
      } catch {
        stopRecordLoop();
        isRecordingRef.current = false;
        setIsRecording(false);
        setCameraError('Could not start recording. Please use Gallery upload.');
      }
    }
  }, [facingMode, renderCoverFrame, stopRecordLoop]);

  const handleShutterPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();

    if (captureMode === 'video') {
      if (isRecordingRef.current) {
        stopVideoRecording();
      } else {
        startVideoRecording();
      }
      return;
    }

    if (isRecordingRef.current) {
      stopVideoRecording();
      return;
    }

    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
    isHoldingRef.current = true;
    pointerStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      baseZoom: zoomRef.current,
    };

    holdTimerRef.current = window.setTimeout(() => {
      if (isHoldingRef.current) {
        startVideoRecording();
      }
    }, 240);
  };

  const handleShutterPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!isHoldingRef.current || !pointerStartRef.current) return;
    const dx = e.clientX - pointerStartRef.current.x;
    const dy = e.clientY - pointerStartRef.current.y;

    if (Math.abs(dy) >= Math.abs(dx) * 0.7) {
      const deltaZoom = -dy / 110;
      applyZoom(pointerStartRef.current.baseZoom + deltaZoom);
    } else if (Math.abs(dx) > 12) {
      const zoomInDelta = Math.abs(dx) / 110;
      applyZoom(pointerStartRef.current.baseZoom + zoomInDelta);
    }
  };

  const handleShutterPointerUp = () => {
    if (captureMode === 'video') return;
    if (!isHoldingRef.current) return;
    isHoldingRef.current = false;
    pointerStartRef.current = null;

    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    if (isRecordingRef.current) {
      stopVideoRecording();
    } else {
      takePhoto();
    }
  };

  const handleSend = async () => {
    if (!captured || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendMedia({
        kind: captured.kind,
        blob: captured.blob,
        mimeType: captured.mimeType,
        caption: caption.trim(),
        vanish: vanishSnap,
        durationSec: captured.durationSec,
      });
      onClose();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to send snap. Try again.');
    } finally {
      setSending(false);
    }
  };

  const progressRatio = Math.min(1, recordSeconds / MAX_VIDEO_SECONDS);
  const mirrorTransform = facingMode === 'user' ? 'scaleX(-1)' : '';
  const streamRatio =
    streamSize && streamSize.width > 0 && streamSize.height > 0
      ? streamSize.width / streamSize.height
      : null;
  // Cover only when source is already portrait ~3:4 or 4:5 (<=10% trim); otherwise contain so zero zoom & zero over-crop occur
  const isNearFourFive = streamRatio !== null && streamRatio >= 0.68 && streamRatio <= 0.88;

  return (
    <div className="fixed inset-0 h-[100dvh] w-full max-w-full z-50 bg-black flex flex-col select-none overflow-hidden">
      {/* Offscreen active canvas for still photos */}
      <canvas
        ref={canvasRef}
        className="fixed -left-[9999px] top-0 w-[1px] h-[1px] opacity-0 pointer-events-none"
      />

      {!captured ? (
        <div className="flex-1 min-h-0 flex flex-col bg-black overflow-hidden">
          {/* Top Camera Bar (outside frame so controls never clutter preview) */}
          <div className="shrink-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 px-4 flex items-center justify-between z-20">
            <button
              onClick={onClose}
              aria-label="Close Camera"
              className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>

            {isRecording ? (
              <button
                type="button"
                onClick={stopVideoRecording}
                className="px-3 py-1.5 rounded-full bg-rose-600 text-white font-mono-num text-xs font-bold flex items-center gap-2 shadow-lg"
              >
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>00:{String(recordSeconds).padStart(2, '0')} · Tap Stop</span>
              </button>
            ) : (
              <span className="text-[11px] font-mono-num tracking-wider text-white/45">
                4:5
              </span>
            )}

            <div className="flex items-center gap-2">
              {torchSupported && (
                <button
                  onClick={() => setFlashOn((f) => !f)}
                  aria-label="Toggle Flash"
                  className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center"
                >
                  {flashOn ? (
                    <Zap className="w-5 h-5 text-amber-300" />
                  ) : (
                    <ZapOff className="w-5 h-5" />
                  )}
                </button>
              )}
              <button
                onClick={() =>
                  setFacingMode((m) => (m === 'user' ? 'environment' : 'user'))
                }
                aria-label="Flip Camera"
                className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/15 text-white flex items-center justify-center"
              >
                <RefreshCw className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Responsive 4:5 (5:4 portrait) Viewfinder Stage */}
          <div className="flex-1 min-h-0 w-full [container-type:size] flex items-center justify-center px-2 overflow-hidden">
            <div className="relative aspect-[4/5] w-[min(100cqw,calc(100cqh*0.8))] h-[min(100cqh,calc(100cqw*1.25))] max-w-full max-h-full rounded-[24px] overflow-hidden bg-zinc-950 border border-white/10 flex items-center justify-center shadow-2xl">
              {cameraError ? (
                <div className="p-6 text-center max-w-xs space-y-3 z-20">
                  <Camera className="w-12 h-12 text-slate-400 mx-auto" />
                  <p className="text-sm text-slate-300">{cameraError}</p>
                  <button
                    onClick={() => void startCamera()}
                    className="px-4 py-2 rounded-xl bg-amber-400 text-black font-bold text-xs"
                  >
                    Retry Camera
                  </button>
                </div>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    autoPlay
                    onLoadedMetadata={(e) => {
                      const vid = e.currentTarget;
                      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                        setStreamSize({ width: vid.videoWidth, height: vid.videoHeight });
                      }
                      if (
                        window.innerHeight >= window.innerWidth &&
                        vid.videoWidth > vid.videoHeight
                      ) {
                        const vTrack = streamRef.current?.getVideoTracks()?.[0];
                        if (vTrack && !portraitFixTriedRef.current.has(vTrack)) {
                          portraitFixTriedRef.current.add(vTrack);
                          void ensurePortraitTrack(vTrack);
                        }
                      }
                    }}
                    onResize={(e) => {
                      const vid = e.currentTarget;
                      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                        setStreamSize({ width: vid.videoWidth, height: vid.videoHeight });
                      }
                    }}
                    style={{
                      transform: `${mirrorTransform} scale(${zoom})`.trim(),
                    }}
                    className={`w-full h-full transition-transform duration-75 ${
                      isNearFourFive ? 'object-cover' : 'object-contain'
                    }`}
                  />

                  {isInitializing && (
                    <div className="absolute inset-0 flex items-center justify-center z-[15] pointer-events-none">
                      <div className="w-8 h-8 rounded-full border-2 border-white/25 border-t-white animate-spin" />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Sleek Black Bottom Controls & Shutter Dock */}
          <div className="shrink-0 bg-black pt-2.5 pb-[max(0.85rem,env(safe-area-inset-bottom))] px-6 flex flex-col items-center justify-center gap-2 z-20">
            {!cameraError && (
              <div className="flex items-center gap-2">
                <div className="px-3 py-1 rounded-full bg-white/10 border border-white/15 font-mono-num text-xs font-bold text-amber-300 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyZoom(zoom - 0.25)}
                    aria-label="Zoom out"
                    className="px-1 text-white/80 hover:text-white"
                  >
                    -
                  </button>
                  <span>{zoom.toFixed(1)}x</span>
                  <button
                    type="button"
                    onClick={() => applyZoom(zoom + 0.25)}
                    aria-label="Zoom in"
                    className="px-1 text-white/80 hover:text-white"
                  >
                    +
                  </button>
                </div>

                {!isRecording && (
                  <div className="p-0.5 rounded-full bg-white/10 border border-white/15 flex items-center text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setCaptureMode('photo')}
                      className={`px-2.5 py-1 rounded-full transition ${
                        captureMode === 'photo'
                          ? 'bg-white text-black'
                          : 'text-white/75 hover:text-white'
                      }`}
                    >
                      Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => setCaptureMode('video')}
                      className={`px-2.5 py-1 rounded-full transition flex items-center gap-1 ${
                        captureMode === 'video'
                          ? 'bg-rose-500 text-white'
                          : 'text-white/75 hover:text-white'
                      }`}
                    >
                      <Video className="w-3 h-3" />
                      Video
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={Boolean(cameraError)}
              onPointerDown={handleShutterPointerDown}
              onPointerMove={handleShutterPointerMove}
              onPointerUp={handleShutterPointerUp}
              onPointerCancel={handleShutterPointerUp}
              onContextMenu={(e) => e.preventDefault()}
              aria-label={captureMode === 'video' ? 'Start or stop video' : 'Capture photo or hold for video'}
              className="relative w-[74px] h-[74px] flex items-center justify-center touch-none cursor-pointer disabled:opacity-40"
            >
              <svg viewBox="0 0 88 88" className="absolute inset-0 w-full h-full -rotate-90">
                <circle
                  cx="44"
                  cy="44"
                  r="39"
                  fill="none"
                  stroke={captureMode === 'video' && !isRecording ? 'rgba(244,63,94,0.9)' : 'rgba(255,255,255,0.92)'}
                  strokeWidth="5"
                />
                {isRecording && (
                  <circle
                    cx="44"
                    cy="44"
                    r="39"
                    fill="none"
                    stroke="#ef4444"
                    strokeWidth="6"
                    strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 39}
                    strokeDashoffset={2 * Math.PI * 39 * (1 - progressRatio)}
                  />
                )}
              </svg>
              <span
                className={`rounded-full transition-all duration-150 flex items-center justify-center ${
                  isRecording
                    ? 'w-7 h-7 rounded-lg bg-rose-500 scale-95'
                    : captureMode === 'video'
                    ? 'w-[54px] h-[54px] bg-rose-500'
                    : 'w-[54px] h-[54px] bg-white/95'
                }`}
              >
                {isRecording && <Square className="w-3.5 h-3.5 text-white fill-white" />}
              </span>
            </button>
            <span className="text-[11px] text-white/60 text-center">
              {isRecording
                ? 'Recording... Tap Stop when done'
                : captureMode === 'video'
                ? 'Tap button to start/stop video'
                : 'Tap for photo · Hold for video'}
            </span>
          </div>
        </div>
      ) : (
        /* Captured Snap Preview Screen */
        <div className="relative flex-1 min-h-0 overflow-hidden bg-black flex flex-col">
          <div className="relative flex-1 min-h-0 overflow-hidden flex items-center justify-center bg-black">
            {captured.kind === 'photo' ? (
              <img
                src={captured.previewUrl}
                alt="Captured snap"
                className="max-w-full max-h-full w-full h-full object-contain"
              />
            ) : videoPreviewFailed ? (
              <div className="p-6 text-center space-y-3 text-white/80">
                <Video className="w-12 h-12 mx-auto text-amber-300" />
                <p className="text-sm font-semibold">
                  Video ready ({captured.durationSec || 1}s · {(captured.blob.size / (1024 * 1024)).toFixed(1)} MB)
                </p>
                {isNativeAndroid() && (
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        const ext = captured.mimeType.includes('webm') ? 'webm' : 'mp4';
                        const target =
                          nativePreviewUrl ||
                          (await prepareNativeMediaPlayback(
                            captured.blob,
                            `cam_preview_${Date.now()}.${ext}`,
                            captured.mimeType,
                            captured.previewUrl
                          ));
                        if (target) {
                          setNativePreviewUrl(target);
                          openNativeVideoPlayer(target, 'Camera Preview', captured.mimeType);
                        }
                      })();
                    }}
                    className="mx-auto px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5 fill-slate-950" />
                    <span>Preview in HD Player</span>
                  </button>
                )}
                <p className="text-xs text-white/55">Tap Send below to deliver it in chat.</p>
              </div>
            ) : (
              <video
                key={captured.previewUrl}
                src={captured.previewUrl}
                autoPlay
                loop
                muted={previewMuted}
                playsInline
                controls
                onError={() => setVideoPreviewFailed(true)}
                className="max-w-full max-h-full w-full h-full object-contain"
              />
            )}

            <button
              onClick={() => {
                setCaptured(null);
                setNativePreviewUrl(null);
                setCaption('');
                setSendError(null);
                setVideoPreviewFailed(false);
                applyZoom(1.0);
              }}
              aria-label="Discard"
              className="absolute top-[max(0.85rem,env(safe-area-inset-top))] left-4 w-10 h-10 rounded-full bg-black/65 text-white flex items-center justify-center z-20"
            >
              <Trash2 className="w-5 h-5" />
            </button>

            <div className="absolute top-[max(0.85rem,env(safe-area-inset-top))] right-4 flex items-center gap-2 z-20">
              {captured.kind === 'video' && isNativeAndroid() && (
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      const ext = captured.mimeType.includes('webm') ? 'webm' : 'mp4';
                      const target =
                        nativePreviewUrl ||
                        (await prepareNativeMediaPlayback(
                          captured.blob,
                          `cam_preview_${Date.now()}.${ext}`,
                          captured.mimeType,
                          captured.previewUrl
                        ));
                      if (target) {
                        setNativePreviewUrl(target);
                        openNativeVideoPlayer(target, 'Camera Preview', captured.mimeType);
                      }
                    })();
                  }}
                  aria-label="Open preview in HD Player"
                  className="px-3 h-10 rounded-full bg-black/65 border border-white/20 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5 text-emerald-300" />
                  <span>HD</span>
                </button>
              )}
              {captured.kind === 'video' && (
                <button
                  onClick={() => setPreviewMuted((m) => !m)}
                  aria-label={previewMuted ? 'Unmute video' : 'Mute video'}
                  className="w-10 h-10 rounded-full bg-black/65 border border-white/20 text-white flex items-center justify-center"
                >
                  {previewMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
              )}
              <button
                onClick={() => setVanishSnap((v) => !v)}
                className={`px-3.5 h-10 rounded-full text-xs font-bold flex items-center gap-1.5 backdrop-blur-md border transition ${
                  vanishSnap
                    ? 'bg-violet-600/90 border-violet-300 text-white'
                    : 'bg-black/65 border-white/25 text-white/80'
                }`}
              >
                <EyeOff className="w-4 h-4" />
                <span>{vanishSnap ? 'Vanish ON' : 'Keep'}</span>
              </button>
            </div>

            {sendError && (
              <div className="absolute bottom-3 inset-x-4 px-3 py-2 rounded-xl bg-rose-600/95 text-white text-xs text-center font-medium shadow-lg z-20">
                {sendError}
              </div>
            )}
          </div>

          <div className="shrink-0 p-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] bg-zinc-950 border-t border-white/10 flex items-center gap-2 z-20">
            <input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={140}
              placeholder="Add a caption..."
              className="flex-1 min-w-0 h-11 px-3.5 rounded-2xl bg-white/10 border border-white/15 text-sm text-white placeholder:text-white/45 focus:outline-none focus:border-amber-400"
            />
            <button
              disabled={sending}
              onClick={() => void handleSend()}
              className="h-11 px-4 rounded-2xl bg-amber-400 hover:bg-amber-300 text-black font-display font-bold text-sm flex items-center gap-1.5 disabled:opacity-50 shrink-0"
            >
              <span>{sending ? 'Sending...' : 'Send'}</span>
              <Send className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
