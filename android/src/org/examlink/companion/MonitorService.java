package org.examlink.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Intent;
import android.os.IBinder;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class MonitorService extends Service {
    static final String CHANNEL = "exam-monitoring";
    private static final String STOP = "org.examlink.companion.STOP";
    private static final String CHATGPT_PACKAGE = "com.openai.chatgpt";
    private static final int NOTICE_ID = 7;
    private static final long MAX_DISCONNECT_MS = 90_000;
    private static final long EVENT_SETTLE_MS = 1500;
    static volatile boolean running;
    static volatile String message = "Monitoring is off.";
    static volatile String profile = "";
    static volatile boolean locationReady;
    static volatile boolean locationShared;
    private ScheduledExecutorService worker;
    private ExamApi api;
    private Pairing pairing;
    private NotificationManager notices;
    private volatile boolean stopped;
    private volatile boolean registered;
    private volatile String permissionRevocation;
    private long cursor;
    private long lastContact;
    private Long clockOffset;
    private boolean chatgptForeground;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (intent == null || STOP.equals(intent.getAction())) {
            message = "Monitoring stopped.";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        String link = intent.getStringExtra("link");
        pairing = Pairing.parse(link == null ? "" : link);
        if (pairing == null || !MainActivity.hasUsageAccess(this) || !MainActivity.notificationEnabled(this)) {
            message = "Pairing link, Usage Access and a visible notification are required.";
            stopSelf();
            return START_NOT_STICKY;
        }

        notices = getSystemService(NotificationManager.class);
        notices.createNotificationChannel(new NotificationChannel(CHANNEL, "Exam monitoring", NotificationManager.IMPORTANCE_LOW));
        message = "Connecting to " + pairing.origin + "…";
        profile = "";
        locationReady = false;
        locationShared = false;
        startForeground(NOTICE_ID, notification(message));
        running = true;
        cursor = System.currentTimeMillis();
        lastContact = SystemClock.elapsedRealtime();
        api = new ExamApi(pairing, pairing.credential(this, link));
        worker = Executors.newSingleThreadScheduledExecutor();
        worker.scheduleWithFixedDelay(this::sync, 0, 4, TimeUnit.SECONDS);
        return START_NOT_STICKY;
    }

    private Notification notification(String detail) {
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), flags);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, MonitorService.class).setAction(STOP), flags);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_examlink).setColor(0xff006253)
                .setContentTitle("ExamLink monitoring").setContentText(detail)
                .setStyle(new Notification.BigTextStyle().bigText(detail))
                .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(open).addAction(new Notification.Action.Builder(null, "Stop", stop).build()).build();
    }

    private void sync() {
        if (stopped) return;
        final boolean usageEnabled = MainActivity.hasUsageAccess(this);
        final boolean notificationsEnabled = MainActivity.notificationEnabled(this);
        if (!usageEnabled || !notificationsEnabled) {
            permissionRevocation = usageEnabled ? "notification_permission_revoked" : "usage_access_revoked";
            if (registered) reportStopped();
            end("Monitoring stopped because permission or notifications were turned off.");
            return;
        }

        try {
            long sent = System.currentTimeMillis();
            JSONObject status;
            try {
                status = api.post("status", new JSONObject().put("ready", true).put("protocol", 2));
            } catch (ExamApi.Rejected rejection) {
                if (registered || rejection.status != 401) throw rejection;
                api.post("pair", new JSONObject().put("ticket", pairing.ticket));
                registered = true;
                sent = System.currentTimeMillis();
                status = api.post("status", new JSONObject().put("ready", true).put("protocol", 2));
            }
            registered = true;
            lastContact = SystemClock.elapsedRealtime();
            long now = System.currentTimeMillis();
            if (clockOffset == null) clockOffset = status.getLong("serverTime") - (sent + (now - sent) / 2);
            if (stopped) return;
            String seat = status.getString("seat");
            String phase = status.getString("phase");
            locationShared = status.optBoolean("locationShared", false);
            locationReady = "waiting".equals(phase) || "active".equals(phase);
            String candidate = status.optString("candidateName", "");
            String exam = status.optString("examLabel", "");
            profile = candidate.isEmpty() || exam.isEmpty() ? "" : candidate + " · " + exam;
            if ("waiting".equals(phase)) {
                update("Seat " + seat + " connected. Waiting for the exam to start.");
                return;
            }
            if ("ended".equals(phase)) {
                endSession("This exam session has ended. Monitoring is off.");
                return;
            }
            if (!"active".equals(phase) && !"finishing".equals(phase)) throw new IllegalStateException("Unknown exam state");
            boolean finishing = "finishing".equals(phase);
            update(finishing ? "Exam finished. Sending final events." : "Seat " + seat + " connected. Monitoring ChatGPT app opens.");
            long start = Math.max(cursor, status.getLong("startedAt") - clockOffset);
            long cutoff = status.getLong("cutoff") - clockOffset;
            long settled = now - EVENT_SETTLE_MS;
            boolean reported = reportOpens(start, Math.min(settled, cutoff));
            if (finishing && reported && settled >= cutoff) endSession("Exam finished. Monitoring is off.");
        } catch (ExamApi.Rejected rejection) {
            if (rejection.status == 401 || rejection.status == 403 || rejection.status == 409) end(rejection.getMessage());
            else disconnected();
        } catch (Exception exception) {
            disconnected();
        }
    }

    private boolean reportOpens(long start, long end) throws Exception {
        if (stopped || end <= start) return true;
        UsageStatsManager usage = getSystemService(UsageStatsManager.class);
        UsageEvents events = usage.queryEvents(start, end);
        if (events == null) return false;
        UsageEvents.Event event = new UsageEvents.Event();
        Set<Long> openedAt = new LinkedHashSet<>();
        boolean foreground = chatgptForeground;
        while (events.hasNextEvent()) {
            events.getNextEvent(event);
            if (event.getEventType() == UsageEvents.Event.ACTIVITY_RESUMED) {
                boolean isChatGPT = CHATGPT_PACKAGE.equals(event.getPackageName());
                if (isChatGPT && !foreground) openedAt.add(event.getTimeStamp() + clockOffset);
                foreground = isChatGPT;
            } else if (event.getEventType() == UsageEvents.Event.SCREEN_NON_INTERACTIVE) {
                foreground = false;
            }
        }
        JSONArray batch = new JSONArray();
        for (long timestamp : openedAt) {
            batch.put(timestamp);
            if (batch.length() == 50) {
                sendEvents(batch);
                batch = new JSONArray();
            }
        }
        if (batch.length() > 0) sendEvents(batch);
        chatgptForeground = foreground;
        cursor = end;
        return true;
    }

    private void sendEvents(JSONArray batch) throws Exception {
        if (!stopped && MainActivity.hasUsageAccess(this) && MainActivity.notificationEnabled(this)) {
            api.post("events", new JSONObject().put("openedAt", batch));
        }
    }

    private void disconnected() {
        locationReady = false;
        if (SystemClock.elapsedRealtime() - lastContact > MAX_DISCONNECT_MS) {
            end("ExamLink has been unreachable. Reopen the app to reconnect.");
        } else update("Reconnecting to ExamLink. Check the network connection.");
    }

    private void update(String text) {
        if (!stopped && !text.equals(message)) {
            message = text;
            notices.notify(NOTICE_ID, notification(text));
        }
    }

    private void end(String reason) {
        if (stopped) return;
        message = reason;
        stopSelf();
    }

    private void endSession(String reason) {
        Pairing.preferences(this).edit().remove("link").remove("credential").apply();
        end(reason);
    }

    private void reportStopped() {
        try {
            JSONObject status = new JSONObject().put("ready", false).put("protocol", 2);
            if (permissionRevocation != null) status.put("reason", permissionRevocation);
            api.post("status", status);
        } catch (Exception ignored) { }
    }

    @Override public void onDestroy() {
        stopped = true;
        running = false;
        profile = "";
        locationReady = false;
        locationShared = false;
        if (worker != null) worker.shutdownNow();
        if (registered) {
            new Thread(this::reportStopped, "report-monitor-stopped").start();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (message.startsWith("Seat ") || message.startsWith("Connecting") || message.startsWith("Reconnecting")) {
            message = "Monitoring is off.";
        }
        super.onDestroy();
    }
}
