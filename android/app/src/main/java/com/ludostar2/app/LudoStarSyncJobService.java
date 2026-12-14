package com.ludostar2.app;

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
