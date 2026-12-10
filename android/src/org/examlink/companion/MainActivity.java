package org.examlink.companion;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.AppOpsManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.Settings;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int INK = 0xff142238;
    private static final int MUTED = 0xff4b596c;
    private static final int TEAL = 0xff006756;
    private static final int CANVAS = 0xfff2f6f8;
    private static final int STROKE = 0xffdbe4e9;
    private static final int TEAL_BG = 0xffdaf4ed;
    private static final int AMBER = 0xff765114;
    private static final int AMBER_BG = 0xffffefcf;
    private static final int GREY_BG = 0xffe8eef2;
    private static final int WHITE = Color.WHITE;
    private static final int LOCATION_REQUEST = 2;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private LinearLayout content, manualPairing;
    private EditText linkInput;
    private TextView profile, statusBadge, status, pairingNote, accessState, notificationsState;
    private Button editLink, access, notifications, start, stop;
    private LinearLayout locationCard;
    private Button shareLocation;
    private TextView locationStatus;
    private LocationListener locationListener;
    private CancellationSignal locationCancellation;
    private boolean locationBusy;
    private boolean gettingLocation;
    private final Runnable locationTimeout = () -> finishLocation(null);

    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            updateControls();
            handler.postDelayed(this, 1000);
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        setUpScreen();
        showHeader();
        showConnectionCard();
        showPairingCard();
        showPermissionsCard();
        showDisclosure();
        showLocationCard();

        start = button(content, "Pair and start monitoring", this::startMonitoring, true);
        stop = button(content, "Stop monitoring", this::confirmStop, false);
        String initial = saved == null ? Pairing.preferences(this).getString("link", "") : saved.getString("link", "");
        linkInput.setText(initial);
        manualPairing.setVisibility(initial.isEmpty() || (saved != null && saved.getBoolean("editing")) ? View.VISIBLE : View.GONE);
        receiveIntent(getIntent());
        content.requestFocus();
        updatePairingNote();
        updateControls();
    }

    private void setUpScreen() {
        getWindow().setStatusBarColor(CANVAS);
        getWindow().setNavigationBarColor(CANVAS);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(CANVAS);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            }
            return insets;
        });
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setFocusableInTouchMode(true);
        int margin = dp(Math.max(20, (getResources().getConfiguration().screenWidthDp - 540) / 2));
        content.setPadding(margin, dp(20), margin, dp(28));
        scroll.addView(content);
        setContentView(scroll);
    }

    private void showHeader() {
        LinearLayout brand = new LinearLayout(this);
        brand.setGravity(Gravity.CENTER_VERTICAL);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ic_examlink);
        mark.setBackground(shape(TEAL, Color.TRANSPARENT, 11));
        mark.setPadding(dp(8), dp(8), dp(8), dp(8));
        brand.addView(mark, new LinearLayout.LayoutParams(dp(38), dp(38)));
        TextView name = styledText("ExamLink", 19, INK, true);
        LinearLayout.LayoutParams nameParams = new LinearLayout.LayoutParams(-2, -2);
        nameParams.leftMargin = dp(10);
        brand.addView(name, nameParams);
        content.addView(brand, row(20));

        heading(content, "Phone check-in", 29, 4);
        addText(content, "Pair this phone with the exam on your computer.", 15, MUTED, false, 16);
    }

    private void showConnectionCard() {
        LinearLayout card = card();
        heading(card, "Connection", 17, 8);
        profile = addText(card, "", 15, INK, true, 8);
        profile.setVisibility(View.GONE);
        statusBadge = styledText("", 13, MUTED, true);
        statusBadge.setPadding(dp(10), dp(5), dp(10), dp(5));
        LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(-2, -2);
        badgeParams.bottomMargin = dp(8);
        card.addView(statusBadge, badgeParams);
        status = addText(card, "", 15, MUTED, false, 0);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    }

    private void showPairingCard() {
        LinearLayout card = card();
        heading(card, "Pairing link", 17, 4);
        pairingNote = addText(card, "", 15, MUTED, false, 9);
        manualPairing = new LinearLayout(this);
        manualPairing.setOrientation(LinearLayout.VERTICAL);
        card.addView(manualPairing, row(0));
        linkInput = new EditText(this);
        linkInput.setSingleLine(true);
        linkInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        linkInput.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        linkInput.setHint("Paste the exam pairing link");
        linkInput.setContentDescription("Exam pairing link");
        linkInput.setTextSize(15);
        linkInput.setTextColor(INK);
        linkInput.setHintTextColor(MUTED);
        linkInput.setMinHeight(dp(52));
        linkInput.setPadding(dp(12), dp(10), dp(12), dp(10));
        linkInput.setBackground(shape(CANVAS, STROKE, 10));
        linkInput.setOnFocusChangeListener((view, focused) -> view.setBackground(shape(CANVAS, focused ? TEAL : STROKE, 10)));
        linkInput.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { updatePairingNote(); }
            @Override public void afterTextChanged(Editable value) {}
        });
        manualPairing.addView(linkInput, row(0));
        editLink = button(card, "Use a different link", () -> {
            manualPairing.setVisibility(View.VISIBLE);
            editLink.setVisibility(View.GONE);
            linkInput.requestFocus();
        }, false);
    }

    private void showPermissionsCard() {
        LinearLayout card = card();
        heading(card, "Required permissions", 17, 11);
        accessState = addText(card, "", 15, INK, true, 3);
        addText(card, "Lets ExamLink tell when the official ChatGPT app is opened.", 14, MUTED, false, 5);
        access = button(card, "Open Usage Access settings", () -> startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)), false);
        View separator = new View(this);
        separator.setBackgroundColor(STROKE);
        LinearLayout.LayoutParams divider = new LinearLayout.LayoutParams(-1, dp(1));
        divider.topMargin = dp(8);
        divider.bottomMargin = dp(11);
        card.addView(separator, divider);
        notificationsState = addText(card, "", 15, INK, true, 3);
        addText(card, "Shows when monitoring is running and gives you a Stop button.", 14, MUTED, false, 5);
        notifications = button(card, "Enable monitoring notification", this::requestNotifications, false);
    }

    private void showDisclosure() {
        LinearLayout disclosure = new LinearLayout(this);
        disclosure.setOrientation(LinearLayout.VERTICAL);
        disclosure.setPadding(dp(16), dp(13), dp(16), dp(13));
        disclosure.setBackground(shape(TEAL_BG, Color.TRANSPARENT, 13));
        heading(disclosure, "Before you pair", 16, 5);
        addText(disclosure, "During the exam, ExamLink reports when the official ChatGPT Android app opens and the time it opened. Monitoring stops after submission or when you stop it.", 14, INK, false, 8);
        addText(disclosure, "If ExamLink confirms that a required permission was switched off mid-exam, it may ask the exam website to submit. If the connection drops, the proctor may review it.", 14, INK, false, 0);
        content.addView(disclosure, row(13));
    }

    private void showLocationCard() {
        locationCard = card();
        heading(locationCard, "Approximate phone location", 17, 8);
        addText(locationCard, "Optional. Share one approximate reading with exam staff. ExamLink does not track location in the background.", 14, MUTED, false, 4);
        locationStatus = addText(locationCard, "", 14, MUTED, false, 4);
        shareLocation = button(locationCard, "Share approximate location", this::requestLocation, false);
    }

    private void requestLocation() {
        if (!MonitorService.locationReady || MonitorService.locationShared || locationBusy) return;
        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION}, LOCATION_REQUEST);
        } else readLocation();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request != LOCATION_REQUEST) return;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) readLocation();
        else locationStatus.setText("Location permission declined. You can continue the exam.");
    }

    private void readLocation() {
        if (!MonitorService.locationReady || MonitorService.locationShared || locationBusy) return;
        locationBusy = true;
        gettingLocation = true;
        locationStatus.setText("Getting one location reading…");
        updateControls();
        LocationManager manager = getSystemService(LocationManager.class);
        try {
            handler.postDelayed(locationTimeout, 9000);
            if (Build.VERSION.SDK_INT >= 30) {
                locationCancellation = new CancellationSignal();
                manager.getCurrentLocation(LocationManager.NETWORK_PROVIDER, locationCancellation, getMainExecutor(), this::finishLocation);
            } else {
                locationListener = new LocationListener() {
                    @Override public void onLocationChanged(Location point) { finishLocation(point); }
                    @Override public void onProviderEnabled(String provider) { }
                    @Override public void onProviderDisabled(String provider) { finishLocation(null); }
                    @Override public void onStatusChanged(String provider, int state, Bundle extras) { }
                };
                manager.requestSingleUpdate(LocationManager.NETWORK_PROVIDER, locationListener, Looper.getMainLooper());
            }
        } catch (IllegalArgumentException | SecurityException error) {
            finishLocation(null);
        }
    }

    private void stopLocationRequest() {
        handler.removeCallbacks(locationTimeout);
        CancellationSignal signal = locationCancellation;
        locationCancellation = null;
        if (signal != null) signal.cancel();
        if (locationListener != null) {
            getSystemService(LocationManager.class).removeUpdates(locationListener);
            locationListener = null;
        }
    }

    private void finishLocation(Location point) {
        if (!gettingLocation) return;
        gettingLocation = false;
        stopLocationRequest();
        if (point == null || !MonitorService.locationReady) {
            locationBusy = false;
            locationStatus.setText("Location unavailable. You can continue the exam.");
            updateControls();
            return;
        }
        android.content.SharedPreferences prefs = Pairing.preferences(this);
        Pairing pairing = Pairing.parse(prefs.getString("link", ""));
        String credential = prefs.getString("credential", "");
        if (pairing == null || credential.isEmpty()) {
            locationBusy = false;
            locationStatus.setText("Reconnect the companion before sharing location.");
            updateControls();
            return;
        }
        new Thread(() -> {
            boolean shared = false;
            try {
                JSONObject reading = new JSONObject()
                    .put("latitude", Math.round(point.getLatitude() * 100) / 100.0)
                    .put("longitude", Math.round(point.getLongitude() * 100) / 100.0)
                    .put("accuracy", point.hasAccuracy() ? point.getAccuracy() : 1000);
                shared = new ExamApi(pairing, credential).post("location", reading).optBoolean("shared", false);
            } catch (Exception ignored) { }
            final boolean saved = shared;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                locationBusy = false;
                locationStatus.setText(saved ? "Approximate location shared." : "Could not share location. You can retry or continue.");
                if (saved && MonitorService.running) MonitorService.locationShared = true;
                updateControls();
            });
        }, "examlink-one-location").start();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receiveIntent(intent);
        updateControls();
    }

    private void receiveIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || MonitorService.running) return;
        Uri link = intent.getData();
        if (link != null && Pairing.parse(link.toString()) != null) {
            linkInput.setText(link.toString());
            manualPairing.setVisibility(View.GONE);
        }
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        out.putString("link", linkInput.getText().toString());
        out.putBoolean("editing", manualPairing.getVisibility() == View.VISIBLE);
        super.onSaveInstanceState(out);
    }

    @Override protected void onResume() {
        super.onResume();
        handler.post(refresh);
    }

    @Override protected void onPause() {
        handler.removeCallbacks(refresh);
        super.onPause();
    }

    @Override protected void onStop() {
        if (gettingLocation) {
            gettingLocation = false;
            stopLocationRequest();
            locationBusy = false;
            locationStatus.setText("Location not shared.");
        }
        super.onStop();
    }

    static boolean hasUsageAccess(Context context) {
        AppOpsManager appOps = context.getSystemService(AppOpsManager.class);
        int mode = appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    static boolean notificationEnabled(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        android.app.NotificationChannel channel = manager.getNotificationChannel(MonitorService.CHANNEL);
        return manager.areNotificationsEnabled() && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
    }

    private void requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            return;
        }
        startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
    }

    private void startMonitoring() {
        if (!hasUsageAccess(this) || !notificationEnabled(this)) {
            MonitorService.message = "Enable Usage Access and the monitoring notification first.";
            updateControls();
            return;
        }
        String link = linkInput.getText().toString().trim();
        Pairing pairing = Pairing.parse(link);
        if (pairing == null) {
            MonitorService.message = "Paste a valid pairing link from your phone check-in page.";
            manualPairing.setVisibility(View.VISIBLE);
            linkInput.requestFocus();
            updateControls();
            return;
        }
        MonitorService.message = "Connecting to " + pairing.origin + "…";
        updateControls();
        startForegroundService(new Intent(this, MonitorService.class).putExtra("link", link));
    }

    private void confirmStop() {
        new AlertDialog.Builder(this)
                .setTitle("Stop monitoring?")
                .setMessage("The exam website can see that this phone disconnected.")
                .setNegativeButton("Keep running", null)
                .setPositiveButton("Stop monitoring", (dialog, option) -> stopService(new Intent(this, MonitorService.class)))
                .show();
    }

    private void updatePairingNote() {
        Pairing pairing = Pairing.parse(linkInput.getText().toString().trim());
        String note = pairing == null ? "Open the pairing link from your exam check-in or paste it below."
                : "Pairing with " + Uri.parse(pairing.origin).getAuthority();
        if (!note.contentEquals(pairingNote.getText())) pairingNote.setText(note);
    }

    private void updateControls() {
        boolean running = MonitorService.running;
        locationCard.setVisibility(running && MonitorService.locationReady ? View.VISIBLE : View.GONE);
        shareLocation.setVisibility(MonitorService.locationShared ? View.GONE : View.VISIBLE);
        shareLocation.setEnabled(!locationBusy);
        if (MonitorService.locationShared && !"Approximate location shared.".contentEquals(locationStatus.getText())) {
            locationStatus.setText("Approximate location shared.");
        }
        boolean hasAccess = hasUsageAccess(this);
        boolean hasNotifications = notificationEnabled(this);
        access.setVisibility(!running && !hasAccess ? View.VISIBLE : View.GONE);
        notifications.setVisibility(!running && !hasNotifications ? View.VISIBLE : View.GONE);
        permissionIndicator(accessState, "Usage Access", hasAccess);
        permissionIndicator(notificationsState, "Monitoring notification", hasNotifications);
        start.setVisibility(running ? View.GONE : View.VISIBLE);
        stop.setVisibility(running ? View.VISIBLE : View.GONE);
        if (running) manualPairing.setVisibility(View.GONE);
        editLink.setVisibility(!running && manualPairing.getVisibility() == View.GONE ? View.VISIBLE : View.GONE);
        linkInput.setEnabled(!running);
        String candidate = running ? MonitorService.profile : "";
        if (!candidate.contentEquals(profile.getText())) profile.setText(candidate);
        profile.setVisibility(candidate.isEmpty() ? View.GONE : View.VISIBLE);

        String detail = MonitorService.message;
        String label = "Disconnected";
        int foreground = MUTED;
        int background = GREY_BG;
        if (detail.startsWith("Reconnecting") || detail.startsWith("Connecting")) {
            label = detail.startsWith("Reconnecting") ? "Reconnecting" : "Connecting";
            foreground = AMBER;
            background = AMBER_BG;
        } else if (running) {
            label = detail.contains("Waiting for the exam") ? "Ready for exam"
                    : detail.contains("final events") ? "Finishing" : "Monitoring active";
            foreground = TEAL;
            background = TEAL_BG;
        }
        if (!label.contentEquals(statusBadge.getText())) {
            statusBadge.setText(label);
            statusBadge.setTextColor(foreground);
            statusBadge.setBackground(shape(background, Color.TRANSPARENT, 20));
        }
        if (!detail.contentEquals(status.getText())) status.setText(detail);
    }

    private void permissionIndicator(TextView indicator, String permission, boolean enabled) {
        String text = permission + (enabled ? " · On" : " · Needs permission");
        if (!text.contentEquals(indicator.getText())) {
            indicator.setText(text);
            indicator.setTextColor(enabled ? TEAL : AMBER);
        }
    }

    private LinearLayout card() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(13), dp(16), dp(13));
        card.setBackground(shape(WHITE, STROKE, 13));
        content.addView(card, row(11));
        return card;
    }

    private GradientDrawable shape(int color, int border, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radius));
        if (border != Color.TRANSPARENT) drawable.setStroke(dp(1), border);
        return drawable;
    }

    private int dp(int amount) {
        return Math.round(getResources().getDisplayMetrics().density * amount);
    }

    private LinearLayout.LayoutParams row(int bottomMargin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(bottomMargin);
        return params;
    }

    private TextView styledText(String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private TextView addText(LinearLayout parent, String text, int size, int color, boolean bold, int spacing) {
        TextView view = styledText(text, size, color, bold);
        parent.addView(view, row(spacing));
        return view;
    }

    private void heading(LinearLayout parent, String text, int size, int spacing) {
        addText(parent, text, size, INK, true, spacing).setAccessibilityHeading(true);
    }

    private Button button(LinearLayout parent, String label, Runnable action, boolean primary) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setTextSize(15);
        button.setTextColor(primary ? WHITE : TEAL);
        button.setPadding(dp(12), dp(10), dp(12), dp(10));
        button.setStateListAnimator(null);
        button.setBackgroundTintList(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(primary ? 0x38ffffff : 0x19006756),
                shape(primary ? TEAL : WHITE, primary ? Color.TRANSPARENT : STROKE, 10), null));
        button.setOnClickListener(view -> action.run());
        parent.addView(button, row(4));
        return button;
    }
}
