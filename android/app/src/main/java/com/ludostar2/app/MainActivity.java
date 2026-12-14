package com.ludostar2.app;

import android.Manifest;
import android.app.Dialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int NOTIFICATION_PERMISSION_REQUEST_CODE = 1001;
    private static final int MEDIA_PERMISSION_REQUEST_CODE = 1002;
    private static final String KEY_ASKED_NOTIF_PERM = "asked_notif_perm";
    private static final String KEY_ASKED_BATTERY_OPT = "asked_battery_opt";
    private static final long MAX_MEDIA_CACHE_BYTES = 80L * 1024L * 1024L;
    private static final int MAX_MEDIA_CACHE_FILES = 20;

    private static final class NativeMediaWriteSession {
        final File file;
        final OutputStream os;

        NativeMediaWriteSession(File file, OutputStream os) {
            this.file = file;
            this.os = os;
        }
    }

    private PermissionRequest pendingWebPermissionRequest;
    private boolean startupPromptTriggered = false;
    private volatile boolean pendingOpenChat = false;

    private final String mediaServerToken = UUID.randomUUID().toString().replace("-", "");
    private final Object mediaServerLock = new Object();
    private volatile int mediaServerPort = -1;
    private ServerSocket mediaServerSocket;
    private Thread mediaServerThread;
    private final ExecutorService mediaServerExecutor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, NativeMediaWriteSession> activeMediaWrites = new ConcurrentHashMap<>();

    private Dialog activeVideoDialog;
    private ExoPlayer activeExoPlayer;

    public static volatile boolean isAppInForeground = false;
    public static volatile boolean isChatScreenVisible = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        LudoStarNotificationService.createNotificationChannels(this);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            configureWebViewSettings(webView);
            webView.addJavascriptInterface(new LudoNativeBridge(), "LudoNative");
            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    handleWebPermissionRequest(request);
                }

                @Override
                public Bitmap getDefaultVideoPoster() {
                    return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                }
            });
            webView.postDelayed(this::promptStartupPermissionsIfNeeded, 750);
        }

        try {
            ensureMediaServerRunning();
        } catch (Throwable ignored) {
        }

        handleIncomingIntent(getIntent());
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("open_chat", false)) {
            return;
        }
        intent.removeExtra("open_chat");
        JSONObject cfg = LudoStarNotificationService.loadConfig(this);
        if (cfg != null && cfg.optBoolean("stayInChat", false)) {
            pendingOpenChat = true;
            if (this.bridge != null && this.bridge.getWebView() != null) {
                final WebView webView = this.bridge.getWebView();
                runOnUiThread(() -> webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('ludostar:open-chat-from-notification'));",
                        null
                ));
            }
        }
    }

    private void setWebVisibilityGuard(boolean active) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final WebView webView = this.bridge.getWebView();
        runOnUiThread(() -> webView.evaluateJavascript(
                "window.__ludostarPickingMedia = " + (active ? "true" : "false") + ";",
                null
        ));
    }

    private void promptStartupPermissionsIfNeeded() {
        if (startupPromptTriggered || isFinishing() || isDestroyed()) return;
        startupPromptTriggered = true;

        SharedPreferences prefs = getSharedPreferences(
                LudoStarNotificationService.PREFS_NAME,
                Context.MODE_PRIVATE
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean notifGranted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;

            if (!notifGranted) {
                boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                );
                if (!askedBefore || canShowRationale) {
                    prefs.edit().putBoolean(KEY_ASKED_NOTIF_PERM, true).apply();
                    setWebVisibilityGuard(true);
                    ActivityCompat.requestPermissions(
                            this,
                            new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            NOTIFICATION_PERMISSION_REQUEST_CODE
                    );
                    return;
                }
            }
        }

        promptBatteryOptimizationIfNeeded();
    }

    private void promptBatteryOptimizationIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isFinishing() || isDestroyed()) return;
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) return;

        SharedPreferences prefs = getSharedPreferences(
                LudoStarNotificationService.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        if (prefs.getBoolean(KEY_ASKED_BATTERY_OPT, false)) return;
        prefs.edit().putBoolean(KEY_ASKED_BATTERY_OPT, true).apply();

        try {
            setWebVisibilityGuard(true);
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Throwable ignored) {
            setWebVisibilityGuard(false);
        }
    }

    private void configureWebViewSettings(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
    }

    private String resolveNotificationPermissionState() {
        boolean systemEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean granted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
            if (granted && systemEnabled) {
                return "granted";
            }
            if (!granted) {
                SharedPreferences prefs = getSharedPreferences(
                        LudoStarNotificationService.PREFS_NAME,
                        Context.MODE_PRIVATE
                );
                boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                );
                return (askedBefore && !canShowRationale) ? "denied" : "default";
            }
            return "denied";
        }
        return systemEnabled ? "granted" : "denied";
    }

    private void notifyWebPermissionResult(final String state) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final WebView webView = this.bridge.getWebView();
        runOnUiThread(() -> webView.evaluateJavascript(
                "window.__onLudoNativePermissionResult && window.__onLudoNativePermissionResult('"
                        + state + "'); window.dispatchEvent(new CustomEvent('ludostar:native-permission', { detail: '"
                        + state + "' }));",
                null
        ));
    }

    private void startNotifServiceIfEnabled() {
        JSONObject cfg = LudoStarNotificationService.loadConfig(this);
        if (cfg != null
                && cfg.optBoolean("enabled", false)
                && "granted".equals(resolveNotificationPermissionState())) {
            LudoStarSyncJobService.scheduleJob(this);
            try {
                ContextCompat.startForegroundService(
                        this,
                        new Intent(this, LudoStarNotificationService.class)
                );
            } catch (Throwable ignored) {
            }
        }
    }

    private File getMediaCacheDir() {
        File cacheDir = new File(getCacheDir(), "chat_media");
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }
        return cacheDir;
    }

    private void pruneMediaCache(@Nullable File preserveFile) {
        File cacheDir = getMediaCacheDir();
        File[] files = cacheDir.listFiles();
        if (files == null || files.length == 0) return;

        Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        long totalBytes = 0L;
        for (File f : files) {
            totalBytes += f.length();
        }

        int remaining = files.length;
        for (File f : files) {
            if (preserveFile != null && f.equals(preserveFile)) continue;
            if (remaining <= MAX_MEDIA_CACHE_FILES && totalBytes <= MAX_MEDIA_CACHE_BYTES) {
                break;
            }
            long len = f.length();
            if (f.delete()) {
                remaining--;
                totalBytes -= len;
            }
        }
    }

    private String sanitizeVideoFilename(@Nullable String fileName, @Nullable String mimeType) {
        String raw = (fileName == null || fileName.trim().isEmpty())
                ? ("snap_" + System.currentTimeMillis())
                : fileName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (raw.startsWith(".")) {
            raw = raw.substring(1);
        }
        if (raw.isEmpty()) {
            raw = "snap_" + System.currentTimeMillis();
        }
        String lower = raw.toLowerCase(Locale.US);
        boolean hasKnownExt = lower.endsWith(".mp4")
                || lower.endsWith(".webm")
                || lower.endsWith(".mov")
                || lower.endsWith(".m4v")
                || lower.endsWith(".3gp")
                || lower.endsWith(".mkv")
                || lower.endsWith(".avi")
                || lower.endsWith(".flv")
                || lower.endsWith(".ts")
                || lower.endsWith(".mts")
                || lower.endsWith(".m2ts")
                || lower.endsWith(".wmv")
                || lower.endsWith(".ogv")
                || lower.endsWith(".mpg")
                || lower.endsWith(".mpeg");
        if (!hasKnownExt) {
            raw = raw + "." + inferExtFromMime(mimeType);
        }
        return raw;
    }

    private String inferExtFromMime(@Nullable String mimeType) {
        if (mimeType == null) return "mp4";
        String m = mimeType.split(";")[0].trim().toLowerCase(Locale.US);
        if (m.contains("webm")) return "webm";
        if (m.contains("quicktime")) return "mov";
        if (m.contains("matroska")) return "mkv";
        if (m.contains("3gpp")) return "3gp";
        if (m.contains("msvideo") || m.contains("avi")) return "avi";
        if (m.contains("x-flv")) return "flv";
        if (m.contains("mp2t")) return "ts";
        if (m.contains("ms-wmv")) return "wmv";
        if (m.contains("ogg")) return "ogv";
        if (m.contains("mpeg")) return "mpeg";
        return "mp4";
    }

    private String inferMimeFromFilename(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".3gp")) return "video/3gpp";
        if (lower.endsWith(".avi")) return "video/x-msvideo";
        if (lower.endsWith(".flv")) return "video/x-flv";
        if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".m2ts")) return "video/mp2t";
        if (lower.endsWith(".wmv")) return "video/x-ms-wmv";
        if (lower.endsWith(".ogv")) return "video/ogg";
        if (lower.endsWith(".mpg") || lower.endsWith(".mpeg")) return "video/mpeg";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        return "video/mp4";
    }

    private String ensureMediaServerRunning() throws IOException {
        synchronized (mediaServerLock) {
            if (mediaServerSocket != null && !mediaServerSocket.isClosed() && mediaServerPort > 0) {
                return "http://127.0.0.1:" + mediaServerPort;
            }
            mediaServerSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
            mediaServerPort = mediaServerSocket.getLocalPort();
            final ServerSocket serverRef = mediaServerSocket;
            mediaServerThread = new Thread(() -> {
                while (!serverRef.isClosed()) {
                    try {
                        final Socket client = serverRef.accept();
                        mediaServerExecutor.execute(() -> handleMediaHttpClient(client));
                    } catch (IOException e) {
                        if (serverRef.isClosed()) break;
                    }
                }
            }, "LudoStarMediaHttp");
            mediaServerThread.setDaemon(true);
            mediaServerThread.start();
            return "http://127.0.0.1:" + mediaServerPort;
        }
    }

    private void stopMediaServer() {
        synchronized (mediaServerLock) {
            mediaServerPort = -1;
            if (mediaServerSocket != null) {
                try {
                    mediaServerSocket.close();
                } catch (IOException ignored) {
                }
                mediaServerSocket = null;
            }
            if (mediaServerThread != null) {
                mediaServerThread.interrupt();
                mediaServerThread = null;
            }
        }
    }

    @Nullable
    private String readHttpHeaders(BufferedInputStream bis) throws IOException {
        ByteArrayOutputStream headerBytes = new ByteArrayOutputStream(1024);
        int state = 0;
        while (headerBytes.size() < 32768) {
            int b = bis.read();
            if (b == -1) {
                return headerBytes.size() == 0 ? null : headerBytes.toString(StandardCharsets.ISO_8859_1.name());
            }
            headerBytes.write(b);
            if (state == 0 && b == '\r') state = 1;
            else if (state == 1 && b == '\n') state = 2;
            else if (state == 2 && b == '\r') state = 3;
            else if (state == 3 && b == '\n') break;
            else state = (b == '\r') ? 1 : 0;
        }
        return headerBytes.toString(StandardCharsets.ISO_8859_1.name());
    }

    private void writeSimpleHttpResponse(
            OutputStream out,
            int statusCode,
            String statusText,
            String contentType,
            byte[] body
    ) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Private-Network: true\r\n");
        sb.append("Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Content-Type, Range, X-Token, X-File-Name, X-Mime-Type\r\n");
        sb.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private Map<String, String> parseQueryParams(@Nullable String query) {
        Map<String, String> params = new HashMap<>();
        if (query == null || query.isEmpty()) return params;
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            try {
                if (eq >= 0) {
                    String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                    String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                    params.put(k, v);
                } else if (!pair.isEmpty()) {
                    params.put(URLDecoder.decode(pair, "UTF-8"), "");
                }
            } catch (Exception ignored) {
            }
        }
        return params;
    }

    private void handleMediaHttpClient(Socket socket) {
        try {
            socket.setSoTimeout(30000);
            BufferedInputStream bis = new BufferedInputStream(socket.getInputStream(), 65536);
            OutputStream out = socket.getOutputStream();

            String rawHeaders = readHttpHeaders(bis);
            if (rawHeaders == null || rawHeaders.isEmpty()) {
                return;
            }

            String[] lines = rawHeaders.split("\r\n");
            if (lines.length == 0) return;
            String[] requestParts = lines[0].split(" ");
            if (requestParts.length < 2) {
                writeSimpleHttpResponse(out, 400, "Bad Request", "text/plain", new byte[0]);
                return;
            }

            String method = requestParts[0].toUpperCase(Locale.US);
            String fullTarget = requestParts[1];
            String path = fullTarget;
            String query = "";
            int qIdx = fullTarget.indexOf('?');
            if (qIdx >= 0) {
                path = fullTarget.substring(0, qIdx);
                query = fullTarget.substring(qIdx + 1);
            }

            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(
                            lines[i].substring(0, colon).trim().toLowerCase(Locale.US),
                            lines[i].substring(colon + 1).trim()
                    );
                }
            }

            if ("OPTIONS".equals(method)) {
                StringBuilder opt = new StringBuilder();
                opt.append("HTTP/1.1 204 No Content\r\n");
                opt.append("Access-Control-Allow-Origin: *\r\n");
                opt.append("Access-Control-Allow-Private-Network: true\r\n");
                opt.append("Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\r\n");
                opt.append("Access-Control-Allow-Headers: Content-Type, Range, X-Token, X-File-Name, X-Mime-Type\r\n");
                opt.append("Access-Control-Max-Age: 86400\r\n");
                opt.append("Connection: close\r\n\r\n");
                out.write(opt.toString().getBytes(StandardCharsets.ISO_8859_1));
                out.flush();
                return;
            }

            Map<String, String> queryParams = parseQueryParams(query);
            String providedToken = queryParams.get("token");
            if (providedToken == null || providedToken.isEmpty()) {
                providedToken = headers.get("x-token");
            }
            if (!mediaServerToken.equals(providedToken)) {
                writeSimpleHttpResponse(
                        out,
                        403,
                        "Forbidden",
                        "text/plain",
                        "Invalid token".getBytes(StandardCharsets.UTF_8)
                );
                return;
            }

            if ("POST".equals(method) && "/upload".equals(path)) {
                long contentLength = -1L;
                String lenHeader = headers.get("content-length");
                if (lenHeader != null) {
                    try {
                        contentLength = Long.parseLong(lenHeader);
                    } catch (NumberFormatException ignored) {
                    }
                }
                if (contentLength <= 0L || contentLength > 85L * 1024L * 1024L) {
                    writeSimpleHttpResponse(
                            out,
                            400,
                            "Bad Request",
                            "text/plain",
                            "Invalid Content-Length".getBytes(StandardCharsets.UTF_8)
                    );
                    return;
                }

                String reqName = queryParams.get("name");
                if (reqName == null || reqName.isEmpty()) {
                    reqName = headers.get("x-file-name");
                }
                String reqMime = queryParams.get("mime");
                if (reqMime == null || reqMime.isEmpty()) {
                    reqMime = headers.get("x-mime-type");
                }
                if (reqMime == null || reqMime.isEmpty()) {
                    reqMime = headers.get("content-type");
                }

                String safeName = sanitizeVideoFilename(reqName, reqMime);
                File cacheDir = getMediaCacheDir();
                File outFile = new File(cacheDir, safeName);

                byte[] buf = new byte[65536];
                long remaining = contentLength;
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    while (remaining > 0L) {
                        int toRead = (int) Math.min(buf.length, remaining);
                        int read = bis.read(buf, 0, toRead);
                        if (read == -1) break;
                        fos.write(buf, 0, read);
                        remaining -= read;
                    }
                    fos.flush();
                }

                if (remaining > 0L) {
                    outFile.delete();
                    writeSimpleHttpResponse(
                            out,
                            400,
                            "Bad Request",
                            "text/plain",
                            "Incomplete body".getBytes(StandardCharsets.UTF_8)
                    );
                    return;
                }

                pruneMediaCache(outFile);
                String mediaUrl = "http://127.0.0.1:" + mediaServerPort + "/media/"
                        + URLEncoder.encode(outFile.getName(), "UTF-8")
                        + "?token=" + mediaServerToken;
                JSONObject json = new JSONObject();
                try {
                    json.put("id", outFile.getName());
                    json.put("url", mediaUrl);
                } catch (Exception ignored) {
                }
                writeSimpleHttpResponse(
                        out,
                        200,
                        "OK",
                        "application/json",
                        json.toString().getBytes(StandardCharsets.UTF_8)
                );
                return;
            }

            if (("GET".equals(method) || "HEAD".equals(method)) && path.startsWith("/media/")) {
                String rawId = path.substring("/media/".length());
                String decodedId = URLDecoder.decode(rawId, "UTF-8");
                if (decodedId.isEmpty() || decodedId.contains("/") || decodedId.contains("\\") || decodedId.contains("..")) {
                    writeSimpleHttpResponse(out, 400, "Bad Request", "text/plain", new byte[0]);
                    return;
                }

                File cacheDir = getMediaCacheDir();
                File mediaFile = new File(cacheDir, decodedId);
                String canonicalDir = cacheDir.getCanonicalPath();
                String canonicalFile = mediaFile.getCanonicalPath();
                if (!canonicalFile.startsWith(canonicalDir + File.separator) || !mediaFile.isFile()) {
                    writeSimpleHttpResponse(out, 404, "Not Found", "text/plain", new byte[0]);
                    return;
                }

                long totalLen = mediaFile.length();
                String mime = inferMimeFromFilename(mediaFile.getName());
                String rangeHeader = headers.get("range");

                long start = 0L;
                long end = totalLen - 1L;
                boolean isPartial = false;

                if (rangeHeader != null && rangeHeader.toLowerCase(Locale.US).startsWith("bytes=")) {
                    isPartial = true;
                    String spec = rangeHeader.substring(6).trim();
                    int comma = spec.indexOf(',');
                    if (comma >= 0) spec = spec.substring(0, comma).trim();
                    int dash = spec.indexOf('-');
                    if (dash < 0) {
                        isPartial = false;
                    } else {
                        String startStr = spec.substring(0, dash).trim();
                        String endStr = spec.substring(dash + 1).trim();
                        try {
                            if (startStr.isEmpty()) {
                                long suffix = Long.parseLong(endStr);
                                start = Math.max(0L, totalLen - suffix);
                                end = totalLen - 1L;
                            } else {
                                start = Long.parseLong(startStr);
                                end = endStr.isEmpty() ? (totalLen - 1L) : Long.parseLong(endStr);
                            }
                        } catch (NumberFormatException nfe) {
                            start = -1L;
                        }
                    }

                    if (isPartial && (start < 0L || start >= totalLen || end < start)) {
                        StringBuilder rngErr = new StringBuilder();
                        rngErr.append("HTTP/1.1 416 Range Not Satisfiable\r\n");
                        rngErr.append("Content-Range: bytes */").append(totalLen).append("\r\n");
                        rngErr.append("Access-Control-Allow-Origin: *\r\n");
                        rngErr.append("Access-Control-Allow-Private-Network: true\r\n");
                        rngErr.append("Content-Length: 0\r\n");
                        rngErr.append("Connection: close\r\n\r\n");
                        out.write(rngErr.toString().getBytes(StandardCharsets.ISO_8859_1));
                        out.flush();
                        return;
                    }
                    if (end >= totalLen) {
                        end = totalLen - 1L;
                    }
                }

                long contentLength = Math.max(0L, end - start + 1L);
                StringBuilder hdr = new StringBuilder();
                if (isPartial) {
                    hdr.append("HTTP/1.1 206 Partial Content\r\n");
                    hdr.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(totalLen).append("\r\n");
                } else {
                    hdr.append("HTTP/1.1 200 OK\r\n");
                }
                hdr.append("Content-Type: ").append(mime).append("\r\n");
                hdr.append("Accept-Ranges: bytes\r\n");
                hdr.append("Content-Length: ").append(contentLength).append("\r\n");
                hdr.append("Access-Control-Allow-Origin: *\r\n");
                hdr.append("Access-Control-Allow-Private-Network: true\r\n");
                hdr.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n");
                hdr.append("Cache-Control: no-store\r\n");
                hdr.append("Connection: close\r\n\r\n");
                out.write(hdr.toString().getBytes(StandardCharsets.ISO_8859_1));

                if (!"HEAD".equals(method) && contentLength > 0L) {
                    byte[] buf = new byte[65536];
                    try (RandomAccessFile raf = new RandomAccessFile(mediaFile, "r")) {
                        raf.seek(start);
                        long left = contentLength;
                        while (left > 0L) {
                            int toRead = (int) Math.min(buf.length, left);
                            int read = raf.read(buf, 0, toRead);
                            if (read == -1) break;
                            out.write(buf, 0, read);
                            left -= read;
                        }
                    }
                }
                out.flush();
                return;
            }

            writeSimpleHttpResponse(out, 404, "Not Found", "text/plain", new byte[0]);
        } catch (Throwable ignored) {
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    @Nullable
    private File resolveCachedMediaFile(@Nullable String mediaIdOrUrl) {
        if (mediaIdOrUrl == null || mediaIdOrUrl.trim().isEmpty()) return null;
        try {
            File cacheDir = getMediaCacheDir();
            String canonicalCache = cacheDir.getCanonicalPath();
            String trimmed = mediaIdOrUrl.trim();

            if (trimmed.startsWith("/_capacitor_file_")) {
                String rawPath = trimmed.substring("/_capacitor_file_".length());
                File candidate = new File(rawPath);
                if (candidate.exists()
                        && candidate.isFile()
                        && candidate.getCanonicalPath().startsWith(getCacheDir().getCanonicalPath())) {
                    return candidate;
                }
            }

            String idPart = trimmed;
            if (trimmed.startsWith("http://127.0.0.1:") || trimmed.startsWith("http://localhost:")) {
                Uri uri = Uri.parse(trimmed);
                String path = uri.getPath();
                if (path != null && path.startsWith("/media/")) {
                    idPart = path.substring("/media/".length());
                }
            } else if (trimmed.startsWith("/media/")) {
                int q = trimmed.indexOf('?');
                idPart = trimmed.substring("/media/".length(), q >= 0 ? q : trimmed.length());
            }

            String decoded = URLDecoder.decode(idPart, "UTF-8");
            if (decoded.isEmpty() || decoded.contains("/") || decoded.contains("\\") || decoded.contains("..")) {
                return null;
            }
            File target = new File(cacheDir, decoded);
            if (target.exists()
                    && target.isFile()
                    && target.getCanonicalPath().startsWith(canonicalCache + File.separator)) {
                return target;
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private boolean writeMediaToDownloads(
            @Nullable byte[] bytes,
            @Nullable File sourceFile,
            String fileName,
            String mimeType
    ) {
        try {
            if ((bytes == null || bytes.length == 0) && (sourceFile == null || !sourceFile.exists())) {
                return false;
            }

            String safeName = (fileName == null || fileName.trim().isEmpty())
                    ? ("LudoStar_" + System.currentTimeMillis() + ".mp4")
                    : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
            String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                    ? inferMimeFromFilename(safeName)
                    : mimeType.split(";")[0].trim();

            boolean isImage = safeMime.startsWith("image/");
            boolean isVideo = safeMime.startsWith("video/");
            boolean isAudio = safeMime.startsWith("audio/");

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                String relDir = isImage
                        ? (Environment.DIRECTORY_PICTURES + "/LudoStar")
                        : isVideo
                        ? (Environment.DIRECTORY_MOVIES + "/LudoStar")
                        : isAudio
                        ? (Environment.DIRECTORY_MUSIC + "/LudoStar")
                        : (Environment.DIRECTORY_DOWNLOADS + "/LudoStar");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, relDir);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                Uri collection = isImage
                        ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                        : isVideo
                        ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                        : isAudio
                        ? MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                        : MediaStore.Downloads.EXTERNAL_CONTENT_URI;

                Uri itemUri = resolver.insert(collection, values);
                if (itemUri == null) return false;

                try (OutputStream os = resolver.openOutputStream(itemUri)) {
                    if (os == null) {
                        resolver.delete(itemUri, null, null);
                        return false;
                    }
                    if (bytes != null) {
                        os.write(bytes);
                    } else if (sourceFile != null) {
                        byte[] buf = new byte[65536];
                        try (InputStream is = new FileInputStream(sourceFile)) {
                            int n;
                            while ((n = is.read(buf)) != -1) {
                                os.write(buf, 0, n);
                            }
                        }
                    }
                    os.flush();
                } catch (Throwable writeErr) {
                    resolver.delete(itemUri, null, null);
                    return false;
                }

                ContentValues completed = new ContentValues();
                completed.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(itemUri, completed, null, null);
                return true;
            }

            String dirType = isImage
                    ? Environment.DIRECTORY_PICTURES
                    : isVideo
                    ? Environment.DIRECTORY_MOVIES
                    : Environment.DIRECTORY_DOWNLOADS;
            boolean hasLegacyWritePerm = ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED;

            File baseDir = hasLegacyWritePerm
                    ? Environment.getExternalStoragePublicDirectory(dirType)
                    : getExternalFilesDir(dirType);
            if (baseDir == null) return false;

            File targetDir = new File(baseDir, "LudoStar");
            if (!targetDir.exists() && !targetDir.mkdirs()) {
                return false;
            }

            File outFile = new File(targetDir, safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                if (bytes != null) {
                    fos.write(bytes);
                } else if (sourceFile != null) {
                    byte[] buf = new byte[65536];
                    try (InputStream is = new FileInputStream(sourceFile)) {
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                    }
                }
                fos.flush();
            }

            MediaScannerConnection.scanFile(
                    MainActivity.this,
                    new String[]{outFile.getAbsolutePath()},
                    new String[]{safeMime},
                    null
            );
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        ));
    }

    private int getStatusBarInsetPx() {
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        if (resId > 0) {
            return getResources().getDimensionPixelSize(resId);
        }
        return dp(24);
    }

    private Button createPillButton(String text, int bgColor, int textColor) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextColor(textColor);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        btn.setPadding(dp(12), dp(6), dp(12), dp(6));
        btn.setMinHeight(0);
        btn.setMinimumHeight(0);
        btn.setMinWidth(0);
        btn.setMinimumWidth(0);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(999));
        bg.setStroke(dp(1), Color.argb(60, 255, 255, 255));
        btn.setBackground(bg);
        return btn;
    }

    private void openVideoExternally(@Nullable File localFile, @Nullable Uri fallbackUri, @Nullable String mimeType) {
        try {
            Uri targetUri = null;
            if (localFile != null && localFile.exists()) {
                targetUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        localFile
                );
            } else if (fallbackUri != null && ("http".equalsIgnoreCase(fallbackUri.getScheme())
                    || "https".equalsIgnoreCase(fallbackUri.getScheme()))) {
                targetUri = fallbackUri;
            }
            if (targetUri == null) {
                Toast.makeText(MainActivity.this, "Video file unavailable", Toast.LENGTH_SHORT).show();
                return;
            }
            String safeMime = (mimeType != null && mimeType.startsWith("video/"))
                    ? mimeType.split(";")[0].trim()
                    : (localFile != null ? inferMimeFromFilename(localFile.getName()) : "video/*");
            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(targetUri, safeMime);
            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            setWebVisibilityGuard(true);
            startActivity(Intent.createChooser(viewIntent, "Play video with"));
        } catch (Throwable err) {
            setWebVisibilityGuard(false);
            Toast.makeText(MainActivity.this, "No external video player found", Toast.LENGTH_SHORT).show();
        }
    }

    private void dismissActiveVideoPlayer() {
        if (activeExoPlayer != null) {
            try {
                activeExoPlayer.stop();
                activeExoPlayer.release();
            } catch (Throwable ignored) {
            }
            activeExoPlayer = null;
        }
        if (activeVideoDialog != null) {
            try {
                if (activeVideoDialog.isShowing()) {
                    activeVideoDialog.dismiss();
                }
            } catch (Throwable ignored) {
            }
            activeVideoDialog = null;
        }
    }

    private void launchNativeVideoPlayer(
            @Nullable String mediaIdOrUrl,
            @Nullable String title,
            @Nullable String mimeType
    ) {
        if (isFinishing() || isDestroyed()) return;
        dismissActiveVideoPlayer();

        final File localFile = resolveCachedMediaFile(mediaIdOrUrl);
        final Uri playUri;
        if (localFile != null && localFile.exists()) {
            playUri = Uri.fromFile(localFile);
        } else if (mediaIdOrUrl != null && (mediaIdOrUrl.startsWith("http://") || mediaIdOrUrl.startsWith("https://"))) {
            playUri = Uri.parse(mediaIdOrUrl);
        } else {
            Toast.makeText(this, "Could not locate video to play.", Toast.LENGTH_SHORT).show();
            return;
        }

        final String resolvedMime = (mimeType != null && mimeType.startsWith("video/"))
                ? mimeType.split(";")[0].trim()
                : (localFile != null ? inferMimeFromFilename(localFile.getName()) : "video/mp4");
        final String displayTitle = (title == null || title.trim().isEmpty()) ? "Video Player" : title.trim();

        final Dialog dialog = new Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        Window window = dialog.getWindow();
        if (window != null) {
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        PlayerView playerView = new PlayerView(this);
        playerView.setBackgroundColor(Color.BLACK);
        playerView.setUseController(true);
        playerView.setControllerAutoShow(true);
        playerView.setKeepScreenOn(true);
        root.addView(playerView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        final ProgressBar spinner = new ProgressBar(this);
        FrameLayout.LayoutParams spinnerParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
        );
        root.addView(spinner, spinnerParams);

        final LinearLayout errorCard = new LinearLayout(this);
        errorCard.setOrientation(LinearLayout.VERTICAL);
        errorCard.setGravity(Gravity.CENTER_HORIZONTAL);
        errorCard.setPadding(dp(20), dp(20), dp(20), dp(20));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.argb(235, 24, 24, 30));
        cardBg.setCornerRadius(dp(18));
        cardBg.setStroke(dp(1), Color.argb(45, 255, 255, 255));
        errorCard.setBackground(cardBg);
        errorCard.setVisibility(View.GONE);

        TextView errText = new TextView(this);
        errText.setText("This video uses a rare codec. Open it with another player on your phone or save it.");
        errText.setTextColor(Color.WHITE);
        errText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        errText.setGravity(Gravity.CENTER);
        errorCard.addView(errText);

        LinearLayout errBtns = new LinearLayout(this);
        errBtns.setOrientation(LinearLayout.HORIZONTAL);
        errBtns.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams errBtnsParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        errBtnsParams.topMargin = dp(14);
        errorCard.addView(errBtns, errBtnsParams);

        Button openExtFallbackBtn = createPillButton(
                "Open with Phone Player",
                Color.rgb(79, 70, 229),
                Color.WHITE
        );
        openExtFallbackBtn.setOnClickListener(v -> openVideoExternally(localFile, playUri, resolvedMime));
        errBtns.addView(openExtFallbackBtn);

        if (localFile != null) {
            Button saveFallbackBtn = createPillButton(
                    "Save",
                    Color.argb(45, 255, 255, 255),
                    Color.WHITE
            );
            LinearLayout.LayoutParams saveFbLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
            );
            saveFbLp.leftMargin = dp(8);
            saveFallbackBtn.setOnClickListener(v -> {
                saveFallbackBtn.setEnabled(false);
                mediaServerExecutor.execute(() -> {
                    String outName = "LudoStar_video_" + System.currentTimeMillis() + "." + inferExtFromMime(resolvedMime);
                    boolean ok = writeMediaToDownloads(null, localFile, outName, resolvedMime);
                    runOnUiThread(() -> {
                        saveFallbackBtn.setEnabled(true);
                        Toast.makeText(
                                MainActivity.this,
                                ok ? "Saved to Movies/LudoStar" : "Could not save video",
                                Toast.LENGTH_SHORT
                        ).show();
                    });
                });
            });
            errBtns.addView(saveFallbackBtn, saveFbLp);
        }

        FrameLayout.LayoutParams errCardParams = new FrameLayout.LayoutParams(
                dp(300),
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
        );
        root.addView(errorCard, errCardParams);

        // Top floating header bar (title, Open With, Save, Close)
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setPadding(dp(14), getStatusBarInsetPx() + dp(10), dp(14), dp(12));
        topBar.setBackgroundColor(Color.argb(175, 0, 0, 0));

        TextView titleView = new TextView(this);
        titleView.setText(displayTitle);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                1f
        );
        topBar.addView(titleView, titleLp);

        Button extBtn = createPillButton("Open With", Color.argb(45, 255, 255, 255), Color.WHITE);
        extBtn.setOnClickListener(v -> openVideoExternally(localFile, playUri, resolvedMime));
        LinearLayout.LayoutParams extLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        extLp.leftMargin = dp(6);
        topBar.addView(extBtn, extLp);

        if (localFile != null) {
            Button saveBtn = createPillButton("Save", Color.argb(45, 255, 255, 255), Color.WHITE);
            saveBtn.setOnClickListener(v -> {
                saveBtn.setEnabled(false);
                mediaServerExecutor.execute(() -> {
                    String outName = "LudoStar_video_" + System.currentTimeMillis() + "." + inferExtFromMime(resolvedMime);
                    boolean ok = writeMediaToDownloads(null, localFile, outName, resolvedMime);
                    runOnUiThread(() -> {
                        saveBtn.setEnabled(true);
                        Toast.makeText(
                                MainActivity.this,
                                ok ? "Saved to Movies/LudoStar" : "Could not save video",
                                Toast.LENGTH_SHORT
                        ).show();
                    });
                });
            });
            LinearLayout.LayoutParams saveLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
            );
            saveLp.leftMargin = dp(6);
            topBar.addView(saveBtn, saveLp);
        }

        Button closeBtn = createPillButton("Close", Color.argb(70, 244, 63, 94), Color.WHITE);
        closeBtn.setOnClickListener(v -> dialog.dismiss());
        LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        closeLp.leftMargin = dp(6);
        topBar.addView(closeBtn, closeLp);

        root.addView(topBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
        ));

        dialog.setContentView(root);

        final ExoPlayer player = new ExoPlayer.Builder(this).build();
        player.setAudioAttributes(
                new AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA)
                        .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                        .build(),
                true
        );
        playerView.setPlayer(player);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_BUFFERING) {
                    spinner.setVisibility(View.VISIBLE);
                } else {
                    spinner.setVisibility(View.GONE);
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                spinner.setVisibility(View.GONE);
                errorCard.setVisibility(View.VISIBLE);
            }
        });

        dialog.setOnDismissListener(d -> {
            if (activeExoPlayer == player) {
                activeExoPlayer = null;
            }
            if (activeVideoDialog == dialog) {
                activeVideoDialog = null;
            }
            try {
                player.stop();
                player.release();
            } catch (Throwable ignored) {
            }
        });

        activeVideoDialog = dialog;
        activeExoPlayer = player;
        player.setMediaItem(MediaItem.fromUri(playUri));
        player.prepare();
        player.setPlayWhenReady(true);
        dialog.show();
    }

    public class LudoNativeBridge {
        @JavascriptInterface
        public boolean isNativeAndroid() {
            return true;
        }

        @JavascriptInterface
        public String getLocalMediaServerUrl() {
            try {
                return ensureMediaServerRunning();
            } catch (Throwable ignored) {
                return "";
            }
        }

        @JavascriptInterface
        public String getLocalMediaToken() {
            return mediaServerToken;
        }

        @JavascriptInterface
        public String getNotificationPermissionState() {
            return resolveNotificationPermissionState();
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                String current = resolveNotificationPermissionState();
                if ("granted".equals(current)) {
                    startNotifServiceIfEnabled();
                    notifyWebPermissionResult("granted");
                    return;
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        && ContextCompat.checkSelfPermission(
                                MainActivity.this,
                                Manifest.permission.POST_NOTIFICATIONS
                        ) != PackageManager.PERMISSION_GRANTED) {
                    SharedPreferences prefs = getSharedPreferences(
                            LudoStarNotificationService.PREFS_NAME,
                            Context.MODE_PRIVATE
                    );
                    boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                    boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                            MainActivity.this,
                            Manifest.permission.POST_NOTIFICATIONS
                    );
                    if (!askedBefore || canShowRationale) {
                        prefs.edit().putBoolean(KEY_ASKED_NOTIF_PERM, true).apply();
                        setWebVisibilityGuard(true);
                        ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                                NOTIFICATION_PERMISSION_REQUEST_CODE
                        );
                        return;
                    }
                }

                openNotificationSettings();
            });
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(() -> {
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    } else {
                        intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                    }
                    startActivity(intent);
                } catch (Throwable t) {
                    openAppDetailsSettings();
                }
            });
        }

        @JavascriptInterface
        public void openNotificationChannelSettings() {
            runOnUiThread(() -> {
                LudoStarNotificationService.createNotificationChannels(MainActivity.this);
                setWebVisibilityGuard(true);
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        Intent intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
                        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        intent.putExtra(
                                Settings.EXTRA_CHANNEL_ID,
                                LudoStarNotificationService.CHANNEL_ALERTS
                        );
                        startActivity(intent);
                        return;
                    }
                } catch (Throwable ignored) {
                }
                openNotificationSettings();
            });
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        }

        @JavascriptInterface
        public void requestIgnoreBatteryOptimizations() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Throwable t) {
                    try {
                        startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Throwable ignored) {
                        openAppDetailsSettings();
                    }
                }
            });
        }

        @JavascriptInterface
        public void openAppDetailsSettings() {
            runOnUiThread(() -> {
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Throwable ignored) {
                    setWebVisibilityGuard(false);
                }
            });
        }

        @JavascriptInterface
        public boolean isBackgroundServiceRunning() {
            return LudoStarNotificationService.isRunning;
        }

        @JavascriptInterface
        public void setChatScreenActive(boolean active) {
            isChatScreenVisible = active;
        }

        @JavascriptInterface
        public boolean consumePendingOpenChat() {
            boolean current = pendingOpenChat;
            pendingOpenChat = false;
            return current;
        }

        @JavascriptInterface
        public void updateNotificationConfig(String jsonConfig) {
            if (jsonConfig == null || jsonConfig.isEmpty()) return;
            SharedPreferences prefs = getSharedPreferences(
                    LudoStarNotificationService.PREFS_NAME,
                    Context.MODE_PRIVATE
            );
            prefs.edit().putString(LudoStarNotificationService.KEY_CONFIG_JSON, jsonConfig).apply();

            try {
                JSONObject cfg = new JSONObject(jsonConfig);
                String activeCode = cfg.optString("channelCode", "").trim();
                if (!activeCode.isEmpty()) {
                    LudoStarNotificationService.seedChannelTimestampIfMissing(
                            MainActivity.this,
                            activeCode
                    );
                }
                JSONArray savedArr = cfg.optJSONArray("savedChannels");
                if (savedArr != null) {
                    for (int i = 0; i < savedArr.length(); i++) {
                        String c = savedArr.optString(i, "").trim();
                        if (!c.isEmpty()) {
                            LudoStarNotificationService.seedChannelTimestampIfMissing(
                                    MainActivity.this,
                                    c
                            );
                        }
                    }
                }

                boolean enabled = cfg.optBoolean("enabled", false);
                runOnUiThread(() -> {
                    if (enabled && "granted".equals(resolveNotificationPermissionState())) {
                        startNotifServiceIfEnabled();
                    } else if (!enabled) {
                        LudoStarSyncJobService.cancelJob(MainActivity.this);
                        stopService(new Intent(MainActivity.this, LudoStarNotificationService.class));
                    }
                });
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public void sendTestNotification(String title, String body, boolean vibrate) {
            LudoStarNotificationService.postHeadsUpNotification(
                    MainActivity.this,
                    9001,
                    (title == null || title.isEmpty()) ? "Ludo Star 2" : title,
                    (body == null || body.isEmpty()) ? "Chat notifications active 24/7" : body,
                    vibrate
            );
        }

        @JavascriptInterface
        public boolean saveMediaToDownloads(String dataUrl, String fileName, String mimeType) {
            if (dataUrl == null || dataUrl.isEmpty()) return false;
            try {
                File cached = resolveCachedMediaFile(dataUrl);
                if (cached != null) {
                    return writeMediaToDownloads(null, cached, fileName, mimeType);
                }
                String base64Part = dataUrl;
                int commaIdx = dataUrl.indexOf(',');
                if (commaIdx >= 0) {
                    base64Part = dataUrl.substring(commaIdx + 1);
                }
                byte[] bytes = Base64.decode(base64Part, Base64.DEFAULT);
                return writeMediaToDownloads(bytes, null, fileName, mimeType);
            } catch (Throwable ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public String cacheVideoFile(String dataUrl, String fileName) {
            if (dataUrl == null || dataUrl.isEmpty()) return null;
            try {
                String base64Part = dataUrl;
                int commaIdx = dataUrl.indexOf(',');
                if (commaIdx >= 0) {
                    base64Part = dataUrl.substring(commaIdx + 1);
                }
                byte[] bytes = Base64.decode(base64Part, Base64.DEFAULT);
                if (bytes == null || bytes.length == 0) return null;

                File cacheDir = getMediaCacheDir();
                String rawName = sanitizeVideoFilename(fileName, null);
                File outFile = new File(cacheDir, rawName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                pruneMediaCache(outFile);

                try {
                    String baseUrl = ensureMediaServerRunning();
                    return baseUrl + "/media/" + URLEncoder.encode(outFile.getName(), "UTF-8")
                            + "?token=" + mediaServerToken;
                } catch (Throwable ignored) {
                    return "/_capacitor_file_" + outFile.getAbsolutePath();
                }
            } catch (Throwable ignored) {
                return null;
            }
        }

        @JavascriptInterface
        public String beginNativeMediaWrite(String fileName, String mimeType) {
            try {
                File cacheDir = getMediaCacheDir();
                String safeName = sanitizeVideoFilename(fileName, mimeType);
                File outFile = new File(cacheDir, safeName);
                OutputStream os = new BufferedOutputStream(new FileOutputStream(outFile), 65536);
                String sessionId = UUID.randomUUID().toString();
                activeMediaWrites.put(sessionId, new NativeMediaWriteSession(outFile, os));
                return sessionId;
            } catch (Throwable ignored) {
                return null;
            }
        }

        @JavascriptInterface
        public boolean appendNativeMediaChunk(String sessionId, String base64Chunk) {
            if (sessionId == null || base64Chunk == null) return false;
            NativeMediaWriteSession session = activeMediaWrites.get(sessionId);
            if (session == null) return false;
            try {
                byte[] bytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                if (bytes != null && bytes.length > 0) {
                    session.os.write(bytes);
                }
                return true;
            } catch (Throwable ignored) {
                activeMediaWrites.remove(sessionId);
                try {
                    session.os.close();
                } catch (Throwable ignored2) {
                }
                session.file.delete();
                return false;
            }
        }

        @JavascriptInterface
        public String finishNativeMediaWrite(String sessionId) {
            if (sessionId == null) return null;
            NativeMediaWriteSession session = activeMediaWrites.remove(sessionId);
            if (session == null) return null;
            try {
                session.os.flush();
                session.os.close();
                if (!session.file.exists() || session.file.length() <= 0L) {
                    session.file.delete();
                    return null;
                }
                pruneMediaCache(session.file);
                try {
                    String baseUrl = ensureMediaServerRunning();
                    return baseUrl + "/media/" + URLEncoder.encode(session.file.getName(), "UTF-8")
                            + "?token=" + mediaServerToken;
                } catch (Throwable ignored) {
                    return "/_capacitor_file_" + session.file.getAbsolutePath();
                }
            } catch (Throwable ignored) {
                session.file.delete();
                return null;
            }
        }

        @JavascriptInterface
        public void cancelNativeMediaWrite(String sessionId) {
            if (sessionId == null) return;
            NativeMediaWriteSession session = activeMediaWrites.remove(sessionId);
            if (session != null) {
                try {
                    session.os.close();
                } catch (Throwable ignored) {
                }
                session.file.delete();
            }
        }

        @JavascriptInterface
        public void playNativeVideo(final String mediaIdOrUrl, final String title, final String mimeType) {
            runOnUiThread(() -> launchNativeVideoPlayer(mediaIdOrUrl, title, mimeType));
        }
    }

    private void handleWebPermissionRequest(final PermissionRequest request) {
        List<String> requestedResources = Arrays.asList(request.getResources());
        boolean wantsVideo = requestedResources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        boolean wantsAudio = requestedResources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);

        List<String> missingAndroidPermissions = new ArrayList<>();
        if (wantsVideo && ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            missingAndroidPermissions.add(Manifest.permission.CAMERA);
        }
        if (wantsAudio && ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            missingAndroidPermissions.add(Manifest.permission.RECORD_AUDIO);
        }

        if (missingAndroidPermissions.isEmpty()) {
            runOnUiThread(() -> request.grant(request.getResources()));
            return;
        }

        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            pendingWebPermissionRequest = null;
        }

        pendingWebPermissionRequest = request;
        setWebVisibilityGuard(true);
        ActivityCompat.requestPermissions(
                this,
                missingAndroidPermissions.toArray(new String[0]),
                MEDIA_PERMISSION_REQUEST_CODE
        );
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST_CODE) {
            String state = resolveNotificationPermissionState();
            if ("granted".equals(state)) {
                startNotifServiceIfEnabled();
                if (this.bridge != null && this.bridge.getWebView() != null) {
                    this.bridge.getWebView().postDelayed(this::promptBatteryOptimizationIfNeeded, 350);
                }
            }
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().postDelayed(() -> setWebVisibilityGuard(false), 600);
            } else {
                setWebVisibilityGuard(false);
            }
            notifyWebPermissionResult(state);
            return;
        }

        if (requestCode == MEDIA_PERMISSION_REQUEST_CODE) {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().postDelayed(() -> setWebVisibilityGuard(false), 600);
            } else {
                setWebVisibilityGuard(false);
            }
            if (pendingWebPermissionRequest == null) {
                return;
            }
            PermissionRequest request = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;

            List<String> requested = Arrays.asList(request.getResources());
            List<String> grantedResources = new ArrayList<>();

            for (String res : requested) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else {
                    grantedResources.add(res);
                }
            }

            if (!grantedResources.isEmpty()) {
                runOnUiThread(() -> request.grant(grantedResources.toArray(new String[0])));
            } else {
                runOnUiThread(request::deny);
            }
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.bridge != null && this.bridge.getWebView() != null) {
            configureWebViewSettings(this.bridge.getWebView());
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        isAppInForeground = true;
        startNotifServiceIfEnabled();
        if (this.bridge != null && this.bridge.getWebView() != null) {
            final WebView webView = this.bridge.getWebView();
            webView.postDelayed(() -> setWebVisibilityGuard(false), 600);
            webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('ludostar:native-resume'));",
                    null
            );
        }
    }

    @Override
    public void onPause() {
        isAppInForeground = false;
        super.onPause();
    }

    @Override
    public void onDestroy() {
        isAppInForeground = false;
        isChatScreenVisible = false;
        for (NativeMediaWriteSession session : activeMediaWrites.values()) {
            try {
                session.os.close();
            } catch (Throwable ignored) {
            }
            session.file.delete();
        }
        activeMediaWrites.clear();
        dismissActiveVideoPlayer();
        stopMediaServer();
        mediaServerExecutor.shutdownNow();
        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            pendingWebPermissionRequest = null;
        }
        super.onDestroy();
    }
}
