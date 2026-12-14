package com.ludostar2.app;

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
