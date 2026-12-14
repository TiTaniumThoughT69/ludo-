import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const appDir = path.join(androidDir, 'app');
const mainDir = path.join(appDir, 'src', 'main');
const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
const resDir = path.join(mainDir, 'res');
const javaPkgDir = path.join(mainDir, 'java', 'com', 'ludostar2', 'app');
const legacyJavaDir = path.join(mainDir, 'java', 'com', 'ludostar');

if (!fs.existsSync(manifestPath)) {
  console.error('Android project not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Ensure required Android permissions, services, and receivers exist in AndroidManifest.xml
let manifest = fs.readFileSync(manifestPath, 'utf-8');
const requiredPermissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.VIBRATE',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.WAKE_LOCK',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
];

const missingPerms = requiredPermissions.filter(
  (perm) => !manifest.includes(`android:name="${perm}"`)
);

if (missingPerms.length > 0) {
  const permTags = missingPerms
    .map((p) => `    <uses-permission android:name="${p}" />`)
    .join('\n');
  manifest = manifest.replace(
    /<application\b/,
    `${permTags}\n\n    <application`
  );
}

if (!manifest.includes('android.permission.WRITE_EXTERNAL_STORAGE')) {
  manifest = manifest.replace(
    /<application\b/,
    `    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n\n    <application`
  );
}

// Allow hardware camera/mic to be optional so devices/emulators without camera can still install
if (!manifest.includes('android.hardware.camera')) {
  manifest = manifest.replace(
    /<application\b/,
    `    <uses-feature android:name="android.hardware.camera" android:required="false" />\n    <uses-feature android:name="android.hardware.microphone" android:required="false" />\n\n    <application`
  );
}

// Ensure hardware acceleration and localhost network security config are enabled on <application>
if (!manifest.includes('android:hardwareAccelerated=')) {
  manifest = manifest.replace(
    /<application\b/,
    '<application\n        android:hardwareAccelerated="true"'
  );
}

if (!manifest.includes('android:networkSecurityConfig=')) {
  manifest = manifest.replace(
    /<application\b/,
    '<application\n        android:networkSecurityConfig="@xml/network_security_config"'
  );
}

// Lock MainActivity to portrait orientation for consistent mobile & camera framing
if (!manifest.includes('android:screenOrientation=')) {
  manifest = manifest.replace(
    /android:name="\.MainActivity"/,
    `android:name=".MainActivity"\n            android:screenOrientation="portrait"`
  );
}

// Ensure WebView resizes cleanly instead of dismissing/covering input when keyboard stays open
if (!manifest.includes('android:windowSoftInputMode=')) {
  manifest = manifest.replace(
    /android:name="\.MainActivity"/,
    `android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"`
  );
}

// Add 24/7 Background Notification Service, JobService & BootReceiver inside <application>
const bgServiceDecl = `        <service
            android:name=".LudoStarNotificationService"
            android:enabled="true"
            android:exported="false"
            android:stopWithTask="false"
            android:foregroundServiceType="remoteMessaging" />`;

const jobServiceDecl = `        <service
            android:name=".LudoStarSyncJobService"
            android:enabled="true"
            android:exported="false"
            android:permission="android.permission.BIND_JOB_SERVICE" />`;

const bootReceiverDecl = `        <receiver
            android:name=".BootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="com.ludostar2.app.RESTART_NOTIF_SERVICE" />
            </intent-filter>
        </receiver>`;

manifest = manifest.replace(
  /com\.ludostar\.app\.RESTART_NOTIF_SERVICE/g,
  'com.ludostar2.app.RESTART_NOTIF_SERVICE'
);

if (!manifest.includes('android:name=".LudoStarNotificationService"')) {
  manifest = manifest.replace('    </application>', `${bgServiceDecl}\n\n    </application>`);
}
if (!manifest.includes('android:name=".LudoStarSyncJobService"')) {
  manifest = manifest.replace('    </application>', `${jobServiceDecl}\n\n    </application>`);
}
if (!manifest.includes('android:name=".BootReceiver"')) {
  manifest = manifest.replace('    </application>', `${bootReceiverDecl}\n\n    </application>`);
}

fs.writeFileSync(manifestPath, manifest, 'utf-8');
console.log('Updated AndroidManifest.xml permissions, network security config, 24/7 background services, and portrait orientation.');

// 1b. Write res/xml/network_security_config.xml & res/xml/file_paths.xml
const xmlDir = path.join(resDir, 'xml');
if (!fs.existsSync(xmlDir)) fs.mkdirSync(xmlDir, { recursive: true });
fs.writeFileSync(
  path.join(xmlDir, 'network_security_config.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
        <domain includeSubdomains="false">localhost</domain>
    </domain-config>
</network-security-config>
`,
  'utf-8'
);
fs.writeFileSync(
  path.join(xmlDir, 'file_paths.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
    <cache-path name="chat_media" path="chat_media/" />
</paths>
`,
  'utf-8'
);

// 1c. Ensure Media3 ExoPlayer dependencies and Ludo Star 2 applicationId are configured in android/app/build.gradle
const appBuildGradlePath = path.join(appDir, 'build.gradle');
if (fs.existsSync(appBuildGradlePath)) {
  let appGradle = fs.readFileSync(appBuildGradlePath, 'utf-8');
  let gradleChanged = false;
  if (appGradle.includes('com.ludostar.app')) {
    appGradle = appGradle.replace(/com\.ludostar\.app/g, 'com.ludostar2.app');
    gradleChanged = true;
  }
  const media3Deps = [
    'implementation "androidx.media3:media3-exoplayer:1.5.1"',
    'implementation "androidx.media3:media3-ui:1.5.1"',
  ];
  const missingMedia3 = media3Deps.filter((dep) => !appGradle.includes(dep));
  if (missingMedia3.length > 0) {
    const depAnchor = "    implementation project(':capacitor-android')";
    if (appGradle.includes(depAnchor)) {
      appGradle = appGradle.replace(
        depAnchor,
        `${depAnchor}\n    ${missingMedia3.join('\n    ')}`
      );
      gradleChanged = true;
      console.log('Added Media3 ExoPlayer dependencies to android/app/build.gradle.');
    }
  }
  if (gradleChanged) {
    fs.writeFileSync(appBuildGradlePath, appGradle, 'utf-8');
  }
}

// 1d. Ensure res/values/strings.xml reflects Ludo Star 2 & com.ludostar2.app
const stringsXmlPath = path.join(resDir, 'values', 'strings.xml');
fs.mkdirSync(path.dirname(stringsXmlPath), { recursive: true });
fs.writeFileSync(
  stringsXmlPath,
  `<?xml version='1.0' encoding='utf-8'?>
<resources>
    <string name="app_name">Ludo Star 2</string>
    <string name="title_activity_main">Ludo Star 2</string>
    <string name="package_name">com.ludostar2.app</string>
    <string name="custom_url_scheme">com.ludostar2.app</string>
</resources>
`,
  'utf-8'
);

// 2. Write crisp monochrome white notification status bar icon (ic_stat_ludo.xml)
const drawableDir = path.join(resDir, 'drawable');
if (!fs.existsSync(drawableDir)) fs.mkdirSync(drawableDir, { recursive: true });
fs.writeFileSync(
  path.join(drawableDir, 'ic_stat_ludo.xml'),
  `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,2L14.8,8.1L21.5,9L16.6,13.6L17.9,20.2L12,17L6.1,20.2L7.4,13.6L2.5,9L9.2,8.1L12,2Z" />
</vector>
`,
  'utf-8'
);

if (fs.existsSync(legacyJavaDir)) {
  fs.rmSync(legacyJavaDir, { recursive: true, force: true });
}
if (!fs.existsSync(javaPkgDir)) {
  fs.mkdirSync(javaPkgDir, { recursive: true });
}

// 3. Write LudoStarNotificationService.java (24/7 Sticky Background Firestore Alert Service)
const notifServiceSource = `package com.ludostar2.app;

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
`;
fs.writeFileSync(path.join(javaPkgDir, 'LudoStarNotificationService.java'), notifServiceSource, 'utf-8');

// 4. Write LudoStarSyncJobService.java (Resilient JobScheduler fallback for Android Doze / Boot)
const jobServiceSource = `package com.ludostar2.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

public class LudoStarSyncJobService extends JobService {
    private static final int JOB_ID = 7101;

    public static void scheduleJob(Context ctx) {
        try {
            JobScheduler scheduler = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler == null) return;
            ComponentName component = new ComponentName(ctx, LudoStarSyncJobService.class);
            JobInfo.Builder builder = new JobInfo.Builder(JOB_ID, component)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setPeriodic(15 * 60 * 1000L, 5 * 60 * 1000L);
            } else {
                builder.setPeriodic(15 * 60 * 1000L);
            }
            scheduler.schedule(builder.build());
        } catch (Throwable ignored) {
        }
    }

    public static void cancelJob(Context ctx) {
        try {
            JobScheduler scheduler = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler != null) {
                scheduler.cancel(JOB_ID);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        new Thread(() -> {
            try {
                JSONObject cfg = LudoStarNotificationService.loadConfig(getApplicationContext());
                if (cfg != null && cfg.optBoolean("enabled", false)) {
                    LudoStarNotificationService.pollOnce(getApplicationContext(), true);
                    if (!LudoStarNotificationService.isRunning) {
                        try {
                            ContextCompat.startForegroundService(
                                    getApplicationContext(),
                                    new Intent(getApplicationContext(), LudoStarNotificationService.class)
                            );
                        } catch (Throwable ignored) {
                        }
                    }
                }
            } finally {
                jobFinished(params, false);
            }
        }, "LudoStarSyncJob").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
`;
fs.writeFileSync(path.join(javaPkgDir, 'LudoStarSyncJobService.java'), jobServiceSource, 'utf-8');

// 5. Write BootReceiver.java (Auto-resumes 24/7 alerts on boot, app update, or task swipe restart)
const bootReceiverSource = `package com.ludostar2.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

public class BootReceiver extends BroadcastReceiver {
    public static final String ACTION_RESTART_SERVICE = "com.ludostar2.app.RESTART_NOTIF_SERVICE";

    @Override
    public void onReceive(Context context, Intent intent) {
        JSONObject cfg = LudoStarNotificationService.loadConfig(context);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            return;
        }
        LudoStarSyncJobService.scheduleJob(context);
        try {
            Intent serviceIntent = new Intent(context, LudoStarNotificationService.class);
            ContextCompat.startForegroundService(context, serviceIntent);
        } catch (Throwable ignored) {
            // Android 15 background FGS restriction fallback handled by LudoStarSyncJobService
        }
    }
}
`;
fs.writeFileSync(path.join(javaPkgDir, 'BootReceiver.java'), bootReceiverSource, 'utf-8');

// 6. Configure MainActivity.java for WebView camera/audio, loopback HTTP Range streaming, ExoPlayer, and LudoNative Bridge
const mainActivityPath = path.join(javaPkgDir, 'MainActivity.java');
const mainActivitySource = `package com.ludostar2.app;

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
            if (state == 0 && b == '\\r') state = 1;
            else if (state == 1 && b == '\\n') state = 2;
            else if (state == 2 && b == '\\r') state = 3;
            else if (state == 3 && b == '\\n') break;
            else state = (b == '\\r') ? 1 : 0;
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
        sb.append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\\r\\n");
        sb.append("Content-Type: ").append(contentType).append("\\r\\n");
        sb.append("Content-Length: ").append(body.length).append("\\r\\n");
        sb.append("Access-Control-Allow-Origin: *\\r\\n");
        sb.append("Access-Control-Allow-Private-Network: true\\r\\n");
        sb.append("Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\\r\\n");
        sb.append("Access-Control-Allow-Headers: Content-Type, Range, X-Token, X-File-Name, X-Mime-Type\\r\\n");
        sb.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\\r\\n");
        sb.append("Cache-Control: no-store\\r\\n");
        sb.append("Connection: close\\r\\n\\r\\n");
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

            String[] lines = rawHeaders.split("\\r\\n");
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
                opt.append("HTTP/1.1 204 No Content\\r\\n");
                opt.append("Access-Control-Allow-Origin: *\\r\\n");
                opt.append("Access-Control-Allow-Private-Network: true\\r\\n");
                opt.append("Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\\r\\n");
                opt.append("Access-Control-Allow-Headers: Content-Type, Range, X-Token, X-File-Name, X-Mime-Type\\r\\n");
                opt.append("Access-Control-Max-Age: 86400\\r\\n");
                opt.append("Connection: close\\r\\n\\r\\n");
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
                if (decodedId.isEmpty() || decodedId.contains("/") || decodedId.contains("\\\\") || decodedId.contains("..")) {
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
                        rngErr.append("HTTP/1.1 416 Range Not Satisfiable\\r\\n");
                        rngErr.append("Content-Range: bytes */").append(totalLen).append("\\r\\n");
                        rngErr.append("Access-Control-Allow-Origin: *\\r\\n");
                        rngErr.append("Access-Control-Allow-Private-Network: true\\r\\n");
                        rngErr.append("Content-Length: 0\\r\\n");
                        rngErr.append("Connection: close\\r\\n\\r\\n");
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
                    hdr.append("HTTP/1.1 206 Partial Content\\r\\n");
                    hdr.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(totalLen).append("\\r\\n");
                } else {
                    hdr.append("HTTP/1.1 200 OK\\r\\n");
                }
                hdr.append("Content-Type: ").append(mime).append("\\r\\n");
                hdr.append("Accept-Ranges: bytes\\r\\n");
                hdr.append("Content-Length: ").append(contentLength).append("\\r\\n");
                hdr.append("Access-Control-Allow-Origin: *\\r\\n");
                hdr.append("Access-Control-Allow-Private-Network: true\\r\\n");
                hdr.append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\\r\\n");
                hdr.append("Cache-Control: no-store\\r\\n");
                hdr.append("Connection: close\\r\\n\\r\\n");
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
            if (decoded.isEmpty() || decoded.contains("/") || decoded.contains("\\\\") || decoded.contains("..")) {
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
`;
fs.writeFileSync(mainActivityPath, mainActivitySource, 'utf-8');
console.log('Configured MainActivity, local media server, ExoPlayer, 24/7 NotificationService, SyncJobService, and BootReceiver.');

// 7. Copy/resize Ludo Star app icon into Android mipmap densities
const icon512 = path.join(root, 'public', 'pwa-512x512.png');
const maskable512 = path.join(root, 'public', 'pwa-maskable-512x512.png');

const mipmapSizes = [
  { folder: 'mipmap-mdpi', size: 48, fgSize: 108 },
  { folder: 'mipmap-hdpi', size: 72, fgSize: 162 },
  { folder: 'mipmap-xhdpi', size: 96, fgSize: 216 },
  { folder: 'mipmap-xxhdpi', size: 144, fgSize: 324 },
  { folder: 'mipmap-xxxhdpi', size: 192, fgSize: 432 },
];

let hasConvert = false;
try {
  execSync('command -v convert', { stdio: 'ignore' });
  hasConvert = true;
} catch {
  hasConvert = false;
}

if (fs.existsSync(icon512)) {
  for (const { folder, size, fgSize } of mipmapSizes) {
    const dir = path.join(resDir, folder);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const launcherOut = path.join(dir, 'ic_launcher.png');
    const roundOut = path.join(dir, 'ic_launcher_round.png');
    const fgOut = path.join(dir, 'ic_launcher_foreground.png');
    const fgSource = fs.existsSync(maskable512) ? maskable512 : icon512;

    if (hasConvert) {
      execSync(`convert "${icon512}" -resize ${size}x${size} "${launcherOut}"`);
      execSync(
        `convert "${icon512}" -resize ${size}x${size} \\( -size ${size}x${size} xc:none -fill white -draw "circle ${size / 2},${size / 2} ${size / 2},1" \\) -alpha off -compose CopyOpacity -composite "${roundOut}"`
      );
      execSync(`convert "${fgSource}" -resize ${fgSize}x${fgSize} "${fgOut}"`);
    } else {
      fs.copyFileSync(icon512, launcherOut);
      fs.copyFileSync(icon512, roundOut);
      fs.copyFileSync(fgSource, fgOut);
    }
  }
  console.log('Generated Android mipmap launcher icons from Ludo Star logo.');
}

// 8. Update adaptive icon background and theme colors to match Ludo Star maroon (#230616)
const valuesDir = path.join(resDir, 'values');
if (!fs.existsSync(valuesDir)) fs.mkdirSync(valuesDir, { recursive: true });

const icBgPath = path.join(valuesDir, 'ic_launcher_background.xml');
if (fs.existsSync(icBgPath)) {
  fs.writeFileSync(
    icBgPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#230616</color>\n</resources>\n`,
    'utf-8'
  );
}

const colorsPath = path.join(valuesDir, 'colors.xml');
fs.writeFileSync(
  colorsPath,
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="colorPrimary">#3c0b24</color>\n    <color name="colorPrimaryDark">#12020b</color>\n    <color name="colorAccent">#fbbf24</color>\n</resources>\n`,
  'utf-8'
);
console.log('Updated Android theme colors.');
