package com.ludostar2.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public class LudoStarNotificationService extends Service {
    public static final String PREFS_NAME = "LudoStarPrefs";
    public static final String KEY_CONFIG_JSON = "config_json";
    public static final String CHANNEL_BG_SYNC = "ludo_bg_sync";
    public static final String CHANNEL_ALERTS = "ludo_chat_alerts";
    private static final int FG_NOTIFICATION_ID = 7001;
    private static final long POLL_INTERVAL_MS = 25000L;
    private static final String KEY_QUOTA_BACKOFF_UNTIL = "quota_backoff_until_ms";
    private static final long QUOTA_BACKOFF_MS = 30L * 60L * 1000L;

    public static volatile boolean isRunning = false;

    private static class QuotaExceededException extends Exception {}

    private final AtomicBoolean keepPolling = new AtomicBoolean(false);
    private Thread pollThread;
    private static final Map<String, Boolean> memberOnlineCache = new HashMap<>();
    private static final Set<String> notifiedMessageIds = new HashSet<>();

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannels(this);
        startAsForeground();
        isRunning = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createNotificationChannels(this);
        startAsForeground();
        isRunning = true;

        JSONObject cfg = loadConfig(this);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        startPollLoop();
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        JSONObject cfg = loadConfig(this);
        if (cfg != null && cfg.optBoolean("enabled", false)) {
            scheduleServiceRestart(getApplicationContext(), 1500L);
            LudoStarSyncJobService.scheduleJob(getApplicationContext());
        }
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        LudoStarSyncJobService.scheduleJob(getApplicationContext());
        scheduleServiceRestart(getApplicationContext(), 3000L);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        keepPolling.set(false);
        if (pollThread != null) {
            pollThread.interrupt();
            pollThread = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startAsForeground() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        JSONObject cfg = loadConfig(this);
        if (cfg != null && cfg.optBoolean("stayInChat", false)) {
            launchIntent.putExtra("open_chat", true);
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_BG_SYNC)
                .setSmallIcon(R.drawable.ic_stat_ludo)
                .setContentTitle("Ludo Star 2")
                .setContentText("Live alerts active")
                .setOngoing(true)
                .setSilent(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pendingIntent)
                .build();

        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                    FG_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            );
        } else {
            startForeground(FG_NOTIFICATION_ID, notification);
        }
    }

    private synchronized void startPollLoop() {
        if (keepPolling.get() && pollThread != null && pollThread.isAlive()) {
            return;
        }
        keepPolling.set(true);
        pollThread = new Thread(() -> {
            int tick = 0;
            while (keepPolling.get()) {
                try {
                    boolean checkMembers = (tick % 4 == 0);
                    boolean shouldContinue = pollOnce(getApplicationContext(), checkMembers);
                    if (!shouldContinue) {
                        stopSelf();
                        break;
                    }
                } catch (Throwable ignored) {
                    // Keep running gracefully across transient offline periods
                }
                tick++;
                try {
                    Thread.sleep(POLL_INTERVAL_MS);
                } catch (InterruptedException ignored) {
                    if (!keepPolling.get()) break;
                }
            }
        }, "LudoStarNotifPoll");
        pollThread.setDaemon(true);
        pollThread.start();
    }

    public static void scheduleServiceRestart(Context ctx, long delayMs) {
        try {
            Intent intent = new Intent(ctx, BootReceiver.class);
            intent.setAction(BootReceiver.ACTION_RESTART_SERVICE);
            PendingIntent pi = PendingIntent.getBroadcast(
                    ctx,
                    7002,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.set(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        SystemClock.elapsedRealtime() + delayMs,
                        pi
                );
            }
        } catch (Throwable ignored) {
        }
    }

    public static void createNotificationChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel bgChannel = new NotificationChannel(
                CHANNEL_BG_SYNC,
                "Background Sync",
                NotificationManager.IMPORTANCE_MIN
        );
        bgChannel.setDescription("Keeps live message alerts connected 24/7.");
        bgChannel.setShowBadge(false);
        bgChannel.enableVibration(false);
        bgChannel.setSound(null, null);
        bgChannel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        nm.createNotificationChannel(bgChannel);

        NotificationChannel alertChannel = new NotificationChannel(
                CHANNEL_ALERTS,
                "Chat & Match Alerts",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertChannel.setDescription("Pop-up alerts for incoming chat messages and online status.");
        alertChannel.setShowBadge(true);
        alertChannel.enableLights(true);
        alertChannel.setLightColor(Color.rgb(251, 191, 36));
        alertChannel.enableVibration(true);
        alertChannel.setVibrationPattern(new long[]{0L, 180L, 80L, 180L});
        alertChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(alertChannel);
    }

    public static void postHeadsUpNotification(
            Context ctx,
            int notifId,
            String title,
            String body,
            boolean vibrate
    ) {
        createNotificationChannels(ctx);
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return;

        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launchIntent.putExtra("open_chat", true);
        PendingIntent pi = PendingIntent.getActivity(
                ctx,
                notifId,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_ludo)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setColor(Color.rgb(251, 191, 36))
                .setContentIntent(pi);

        if (vibrate) {
            builder.setDefaults(NotificationCompat.DEFAULT_ALL);
            builder.setVibrate(new long[]{0L, 180L, 80L, 180L});
        } else {
            builder.setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_LIGHTS);
        }

        try {
            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());
        } catch (SecurityException ignored) {
        }
    }

    public static JSONObject loadConfig(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_CONFIG_JSON, null);
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    public static void seedChannelTimestampIfMissing(Context ctx, String channelCode) {
        if (channelCode == null || channelCode.isEmpty()) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String key = "last_msg_ts_" + channelCode;
        if (!prefs.contains(key)) {
            prefs.edit().putLong(key, System.currentTimeMillis()).apply();
        }
    }

    public static boolean pollOnce(Context ctx, boolean checkMembers) {
        JSONObject cfg = loadConfig(ctx);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            return false;
        }

        String projectId = cfg.optString("firebaseProjectId", "");
        String databaseId = cfg.optString("firestoreDatabaseId", "(default)");
        String apiKey = cfg.optString("firebaseApiKey", "");
        String guestId = cfg.optString("guestId", "");
        if (projectId.isEmpty() || apiKey.isEmpty() || guestId.isEmpty()) {
            return true;
        }

        boolean panelNotif = cfg.optBoolean("panelNotification", true);
        boolean chatPreview = cfg.optBoolean("chatPreview", true);
        boolean discreetMode = cfg.optBoolean("discreetMode", false);
        boolean vibration = cfg.optBoolean("vibration", true);
        boolean notifyOnline = cfg.optBoolean("notifyOnline", true);

        if (MainActivity.isAppInForeground) {
            return true;
        }

        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long backoffUntil = prefs.getLong(KEY_QUOTA_BACKOFF_UNTIL, 0L);
        if (System.currentTimeMillis() < backoffUntil) {
            return true;
        }

        String targetChannel = cfg.optString("channelCode", "").trim();
        if (targetChannel.isEmpty()) {
            JSONArray savedArr = cfg.optJSONArray("savedChannels");
            if (savedArr != null && savedArr.length() > 0) {
                targetChannel = savedArr.optString(0, "").trim();
            }
        }
        if (targetChannel.isEmpty()) {
            return true;
        }

        seedChannelTimestampIfMissing(ctx, targetChannel);
        long lastSeenTs = prefs.getLong("last_msg_ts_" + targetChannel, System.currentTimeMillis());

        try {
            pollChannelMessages(
                    ctx,
                    prefs,
                    projectId,
                    databaseId,
                    apiKey,
                    targetChannel,
                    guestId,
                    lastSeenTs,
                    panelNotif,
                    chatPreview,
                    discreetMode,
                    vibration
            );

            if (checkMembers && notifyOnline) {
                pollChannelMembers(
                        ctx,
                        projectId,
                        databaseId,
                        apiKey,
                        targetChannel,
                        guestId,
                        panelNotif,
                        discreetMode,
                        vibration
                );
            }
        } catch (QuotaExceededException qex) {
            prefs.edit()
                    .putLong(KEY_QUOTA_BACKOFF_UNTIL, System.currentTimeMillis() + QUOTA_BACKOFF_MS)
                    .apply();
        } catch (Throwable ignored) {
        }

        return true;
    }

    private static void pollChannelMessages(
            Context ctx,
            SharedPreferences prefs,
            String projectId,
            String databaseId,
            String apiKey,
            String channelCode,
            String selfGuestId,
            long lastSeenTs,
            boolean allowSystemPopup,
            boolean chatPreview,
            boolean discreetMode,
            boolean vibration
    ) throws Exception {
        String encodedDb = URLEncoder.encode(databaseId, "UTF-8");
        String encodedCode = URLEncoder.encode(channelCode, "UTF-8");
        String encodedKey = URLEncoder.encode(apiKey, "UTF-8");
        String endpoint = "https://firestore.googleapis.com/v1/projects/"
                + projectId + "/databases/" + encodedDb
                + "/documents/channels/" + encodedCode + ":runQuery?key=" + encodedKey;

        String initKey = "init_" + channelCode;
        boolean initialized = prefs.getBoolean(initKey, false);

        JSONObject queryRoot = new JSONObject();
        JSONObject structuredQuery = new JSONObject();
        JSONArray fromArr = new JSONArray();
        fromArr.put(new JSONObject().put("collectionId", "messages"));
        structuredQuery.put("from", fromArr);
        if (initialized) {
            long querySinceTs = Math.max(0L, lastSeenTs - 120_000L);
            JSONObject fieldFilter = new JSONObject()
                    .put("field", new JSONObject().put("fieldPath", "createdAtMs"))
                    .put("op", "GREATER_THAN")
                    .put("value", new JSONObject().put("integerValue", String.valueOf(querySinceTs)));
            structuredQuery.put("where", new JSONObject().put("fieldFilter", fieldFilter));
        }
        JSONArray orderArr = new JSONArray();
        orderArr.put(new JSONObject()
                .put("field", new JSONObject().put("fieldPath", "createdAtMs"))
                .put("direction", "DESCENDING"));
        structuredQuery.put("orderBy", orderArr);
        structuredQuery.put("limit", 5);
        queryRoot.put("structuredQuery", structuredQuery);
        String bodyJson = queryRoot.toString();

        String resp = httpRequest("POST", endpoint, bodyJson);
        if (resp == null || resp.isEmpty()) return;

        JSONArray rows = new JSONArray(resp);
        long maxTs = lastSeenTs;
        List<JSONObject> newIncoming = new ArrayList<>();

        String seenKey = "seen_ids_" + channelCode;

        List<String> persistedSeenList = new ArrayList<>();
        Set<String> persistedSeenSet = new HashSet<>();
        String seenRaw = prefs.getString(seenKey, "");
        if (!seenRaw.isEmpty()) {
            for (String token : seenRaw.split(",")) {
                if (!token.isEmpty() && persistedSeenSet.add(token)) {
                    persistedSeenList.add(token);
                }
            }
        }

        boolean seenUpdated = false;
        long skewWindowCutoff = Math.max(0L, lastSeenTs - 300_000L);

        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            JSONObject doc = row.optJSONObject("document");
            if (doc == null) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (fields == null) continue;

            long createdAtMs = getIntField(fields, "createdAtMs", 0L);
            String msgId = getStringField(fields, "id", "");
            String senderId = getStringField(fields, "senderId", "");
            String dedupKey = !msgId.isEmpty() ? msgId : (createdAtMs + ":" + senderId);

            if (!initialized && createdAtMs <= lastSeenTs) {
                if (!dedupKey.isEmpty() && persistedSeenSet.add(dedupKey)) {
                    persistedSeenList.add(dedupKey);
                    seenUpdated = true;
                }
                continue;
            }

            if (createdAtMs <= skewWindowCutoff) continue;
            if (!dedupKey.isEmpty() && (persistedSeenSet.contains(dedupKey) || notifiedMessageIds.contains(dedupKey))) {
                continue;
            }

            if (createdAtMs > maxTs) maxTs = createdAtMs;

            if (!dedupKey.isEmpty()) {
                if (notifiedMessageIds.size() > 150) {
                    notifiedMessageIds.clear();
                }
                notifiedMessageIds.add(dedupKey);
                if (persistedSeenSet.add(dedupKey)) {
                    persistedSeenList.add(dedupKey);
                    seenUpdated = true;
                }
            }

            if (senderId.isEmpty() || senderId.equals(selfGuestId)) continue;
            newIncoming.add(fields);
        }

        SharedPreferences.Editor editor = prefs.edit();
        boolean commitPrefs = false;
        if (!initialized) {
            editor.putBoolean(initKey, true);
            commitPrefs = true;
        }
        if (maxTs > lastSeenTs) {
            editor.putLong("last_msg_ts_" + channelCode, maxTs);
            commitPrefs = true;
        }
        if (seenUpdated) {
            if (persistedSeenList.size() > 60) {
                persistedSeenList = new ArrayList<>(
                        persistedSeenList.subList(persistedSeenList.size() - 60, persistedSeenList.size())
                );
            }
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < persistedSeenList.size(); i++) {
                if (i > 0) sb.append(",");
                sb.append(persistedSeenList.get(i));
            }
            editor.putString(seenKey, sb.toString());
            commitPrefs = true;
        }
        if (commitPrefs) {
            editor.apply();
        }

        if (!allowSystemPopup || newIncoming.isEmpty()) {
            return;
        }

        // Notify in chronological order (oldest unseen first)
        for (int i = newIncoming.size() - 1; i >= 0; i--) {
            JSONObject fields = newIncoming.get(i);
            String senderName = getStringField(fields, "senderName", "New Message");
            String msgType = getStringField(fields, "type", "text");
            String msgText = getStringField(fields, "text", "");
            String caption = getStringField(fields, "caption", "");
            String msgId = getStringField(fields, "id", String.valueOf(i));

            String title;
            String body;
            if (discreetMode) {
                title = "Ludo Star 2";
                body = "Your bonus turn is ready! Tap to roll the dice.";
            } else if (!chatPreview) {
                title = senderName;
                if ("photo".equals(msgType)) body = "Sent a photo";
                else if ("video".equals(msgType)) body = "Sent a video";
                else if ("voice".equals(msgType)) body = "Sent a voice message";
                else body = "Sent a new message";
            } else {
                if ("photo".equals(msgType)) {
                    title = senderName + " sent a photo";
                    body = caption.isEmpty() ? "Tap to view photo" : caption;
                } else if ("video".equals(msgType)) {
                    title = senderName + " sent a video";
                    body = caption.isEmpty() ? "Tap to watch video" : caption;
                } else if ("voice".equals(msgType)) {
                    title = senderName + " sent a voice message";
                    body = "Tap to listen";
                } else {
                    title = senderName;
                    body = msgText.isEmpty() ? "Sent a new message" : msgText;
                }
            }

            int notifId = 8000 + Math.abs((channelCode + ":" + msgId).hashCode() % 10000);
            postHeadsUpNotification(ctx, notifId, title, body, vibration);
        }
    }

    private static void pollChannelMembers(
            Context ctx,
            String projectId,
            String databaseId,
            String apiKey,
            String channelCode,
            String selfGuestId,
            boolean allowSystemPopup,
            boolean discreetMode,
            boolean vibration
    ) throws Exception {
        String encodedDb = URLEncoder.encode(databaseId, "UTF-8");
        String encodedCode = URLEncoder.encode(channelCode, "UTF-8");
        String encodedKey = URLEncoder.encode(apiKey, "UTF-8");
        String endpoint = "https://firestore.googleapis.com/v1/projects/"
                + projectId + "/databases/" + encodedDb
                + "/documents/channels/" + encodedCode + "/members?pageSize=3&key=" + encodedKey;

        String resp = httpRequest("GET", endpoint, null);
        if (resp == null || resp.isEmpty()) return;

        JSONObject root = new JSONObject(resp);
        JSONArray docs = root.optJSONArray("documents");
        if (docs == null) return;

        for (int i = 0; i < docs.length(); i++) {
            JSONObject doc = docs.optJSONObject(i);
            if (doc == null) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (fields == null) continue;

            String memberId = getStringField(fields, "id", "");
            if (memberId.isEmpty() || memberId.equals(selfGuestId)) continue;

            String memberName = getStringField(fields, "guestName", "Partner");
            boolean online = getBoolField(fields, "online", false);
            String cacheKey = channelCode + ":" + memberId;

            Boolean prev = memberOnlineCache.get(cacheKey);
            memberOnlineCache.put(cacheKey, online);

            if (prev != null && !prev && online && allowSystemPopup) {
                String title = discreetMode ? "Ludo Star 2" : memberName + " is online";
                String body = discreetMode
                        ? "A friend joined the match table!"
                        : "Came online in chat";
                int notifId = 19000 + Math.abs(cacheKey.hashCode() % 1000);
                postHeadsUpNotification(ctx, notifId, title, body, vibration);
            }
        }
    }

    private static String httpRequest(String method, String endpoint, String jsonBody) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/json");
            if (jsonBody != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(jsonBody.getBytes(StandardCharsets.UTF_8));
                }
            }

            int status = conn.getResponseCode();
            if (status == 429 || status == 403) {
                String errText = "";
                try (InputStream es = conn.getErrorStream()) {
                    if (es != null) {
                        byte[] buf = new byte[512];
                        int n = es.read(buf);
                        if (n > 0) errText = new String(buf, 0, n, StandardCharsets.UTF_8);
                    }
                } catch (Throwable ignored) {
                }
                if (status == 429 || errText.contains("RESOURCE_EXHAUSTED") || errText.contains("Quota")) {
                    throw new QuotaExceededException();
                }
                return null;
            }
            if (status < 200 || status >= 300) {
                return null;
            }

            InputStream is = conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
            return sb.toString();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String getStringField(JSONObject fields, String key, String fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        return obj.optString("stringValue", fallback);
    }

    private static long getIntField(JSONObject fields, String key, long fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        String val = obj.optString("integerValue", "");
        if (!val.isEmpty()) {
            try {
                return Long.parseLong(val);
            } catch (NumberFormatException ignored) {
            }
        }
        return obj.optLong("integerValue", fallback);
    }

    private static boolean getBoolField(JSONObject fields, String key, boolean fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        return obj.optBoolean("booleanValue", fallback);
    }
}
