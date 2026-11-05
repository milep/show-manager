package com.showmanager.photoframe;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.Intent;
import android.content.ActivityNotFoundException;
import android.provider.Settings;
import android.graphics.Color;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String DEFAULT_URL = "http://192.168.68.126:8080/photoframe/";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private SharedPreferences preferences;
    private FrameLayout root;
    private LinearLayout recovery;
    private TextView status;
    private Button retry;
    private Button settings;
    private WebView web;
    private FrameHttpClient http;
    private Runnable loadTimeout;
    private boolean pageAdmitted;
    private boolean loadFailed;
    private boolean paused = true;
    private boolean settingsOpen;
    private boolean destroyed;
    private boolean needsLoad;
    private final PageRetry pageRetry = new PageRetry();
    private Runnable retryTask;
    private AlertDialog settingsDialog;
    private ModernBack modernBack;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        preferences = getSharedPreferences("frame", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyWindowBrightness(savedBrightness());
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(17, 27, 37));
        recovery = new LinearLayout(this);
        recovery.setOrientation(LinearLayout.VERTICAL);
        recovery.setGravity(Gravity.CENTER);
        recovery.setPadding(dp(40), dp(40), dp(40), dp(40));
        status = text("Configure the photoframe URL in Settings.", 24);
        recovery.addView(status);
        retry = new Button(this);
        retry.setText(R.string.retry_page);
        retry.setOnClickListener(view -> loadPage());
        retry.setVisibility(View.GONE);
        recovery.addView(retry);
        root.addView(recovery, new FrameLayout.LayoutParams(-1, -1));
        settings = new Button(this);
        settings.setText(R.string.settings);
        settings.setMinHeight(dp(48));
        settings.setOnClickListener(view -> showSettings());
        FrameLayout.LayoutParams position = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.END);
        position.setMargins(dp(16), dp(12), dp(16), dp(12));
        root.addView(settings, position);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) modernBack = new ModernBack(this);
        fullscreen();
        if (preferences.contains("page_url")) loadPage();
        else showSettings();
    }

    private int savedBrightness() {
        int percent = preferences.getInt("brightness", 70);
        return BrightnessRequest.validPercent(percent) ? percent : 70;
    }

    private void applyWindowBrightness(int percent) {
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.screenBrightness = percent / 100f;
        getWindow().setAttributes(attributes);
    }

    private boolean saveBrightness(int percent) {
        if (!BrightnessRequest.validPercent(percent) || !preferences.edit().putInt("brightness", percent).commit()) return false;
        applyWindowBrightness(percent);
        return true;
    }

    private void showSettings() {
        if (settingsOpen || destroyed) return;
        settingsOpen = true;
        suspendPage();
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(24), dp(12), dp(24), 0);
        panel.addView(text("Page URL: /photoframe/ for image, #demo for clock. HTTP trusts everyone on the LAN; use HTTPS with a valid certificate where available.", 18));
        EditText url = new EditText(this);
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setSingleLine(true);
        url.setText(preferences.getString("page_url", DEFAULT_URL));
        url.setContentDescription("Photoframe page URL");
        panel.addView(url);
        TextView brightness = text(getString(R.string.window_brightness, savedBrightness()), 18);
        panel.addView(brightness);
        SeekBar slider = new SeekBar(this);
        slider.setMax(90);
        slider.setProgress(savedBrightness() - 10);
        slider.setContentDescription("Window brightness, 10 to 100 percent");
        slider.setMinimumHeight(dp(48));
        slider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                brightness.setText(getString(R.string.window_brightness, progress + 10));
                if (fromUser && !saveBrightness(progress + 10)) {
                    bar.setProgress(savedBrightness() - 10);
                    Toast.makeText(MainActivity.this, "Brightness could not be saved.", Toast.LENGTH_LONG).show();
                }
            }
            @Override public void onStartTrackingTouch(SeekBar bar) { }
            @Override public void onStopTrackingTouch(SeekBar bar) { }
        });
        panel.addView(slider);
        Button chooseHome = new Button(this);
        chooseHome.setText(R.string.choose_home);
        chooseHome.setOnClickListener(view -> openAndroidSettings(Settings.ACTION_HOME_SETTINGS));
        panel.addView(chooseHome);
        Button androidSettings = new Button(this);
        androidSettings.setText(R.string.android_settings);
        androidSettings.setOnClickListener(view -> openAndroidSettings(Settings.ACTION_SETTINGS));
        panel.addView(androidSettings);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Photoframe settings")
                .setView(scroll).setPositiveButton("Open page", null)
                .setNegativeButton("Close", null).setNeutralButton("Exit app", (target, which) -> finish()).create();
        settingsDialog = dialog;
        dialog.setOnDismissListener(ignored -> {
            settingsDialog = null;
            settingsOpen = false;
            continuePage();
        });
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            try {
                PagePolicy policy = new PagePolicy(url.getText().toString());
                if (!preferences.edit().putString("page_url", policy.pageUrl).commit()) {
                    url.setError("The URL could not be saved.");
                    return;
                }
                pageRetry.reset();
                needsLoad = true;
                dialog.dismiss();
            } catch (IllegalArgumentException error) {
                url.setError(error.getMessage());
            }
        }));
        dialog.show();
    }

    private void openAndroidSettings(String action) {
        try {
            startActivity(new Intent(action));
        } catch (ActivityNotFoundException | SecurityException error) {
            Toast.makeText(this, "This Android settings screen is unavailable on this device.", Toast.LENGTH_LONG).show();
        }
    }

    private void loadPage() {
        pageRetry.reset();
        cancelRetry();
        needsLoad = true;
        continuePage();
    }

    private void continuePage() {
        if (paused || settingsOpen || destroyed || isFinishing()) return;
        if (needsLoad) startLoad();
        else scheduleRetry();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void startLoad() {
        if (paused || settingsOpen || destroyed || isFinishing()) return;
        needsLoad = false;
        cancelRetry();
        pageRetry.loading();
        destroyWeb();
        final PagePolicy policy;
        try {
            policy = new PagePolicy(preferences.getString("page_url", DEFAULT_URL));
        } catch (IllegalArgumentException error) {
            showFailure("Invalid saved page URL. Open Settings to correct it.");
            return;
        }
        status.setText(R.string.connecting);
        recovery.setVisibility(View.VISIBLE);
        retry.setVisibility(View.GONE);
        loadFailed = false;
        pageAdmitted = false;
        try {
            final WebView owner = new WebView(this);
            final FrameHttpClient reader = new FrameHttpClient();
            http = reader;
            web = owner;
            owner.setVisibility(View.GONE);
            root.addView(owner, 0, new FrameLayout.LayoutParams(-1, -1));
            WebSettings config = owner.getSettings();
            config.setJavaScriptEnabled(true);
            config.setAllowFileAccess(false);
            config.setAllowContentAccess(false);
            config.setAllowFileAccessFromFileURLs(false);
            config.setAllowUniversalAccessFromFileURLs(false);
            config.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            config.setJavaScriptCanOpenWindowsAutomatically(false);
            config.setSupportMultipleWindows(false);
            CookieManager.getInstance().setAcceptCookie(false);
            CookieManager.getInstance().setAcceptThirdPartyCookies(owner, false);
            owner.setWebChromeClient(new WebChromeClient());

            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(owner, "ShowManagerFrame", Collections.singleton(policy.origin),
                        (view, message, sourceOrigin, isMainFrame, reply) -> {
                            if (view != web || paused || !pageAdmitted || !isMainFrame ||
                                    !policy.sameOrigin(sourceOrigin.toString()) || !policy.isPage(view.getUrl()) ||
                                    message.getType() != WebMessageCompat.TYPE_STRING) return;
                            String data = message.getData();
                            if (data == null || data.length() > 512) return;
                            // AndroidX dispatches on the UI thread. Keep that ownership explicit.
                            runOnUiThread(() -> {
                                if (view != web || paused || !pageAdmitted || !policy.isPage(view.getUrl())) return;
                                Map<String, Object> fields;
                                long id;
                                try {
                                    fields = BrightnessRequest.decodeFields(data);
                                    id = BrightnessRequest.requestId(fields.get("id"));
                                } catch (IllegalArgumentException error) {
                                    return;
                                }
                                try {
                                    BrightnessRequest request = BrightnessRequest.from(fields);
                                    if (request.percent != null && !saveBrightness(request.percent)) {
                                        reply.postMessage(BrightnessRequest.error(id));
                                        return;
                                    }
                                    reply.postMessage(BrightnessRequest.reply(id, savedBrightness()));
                                } catch (IllegalArgumentException error) {
                                    reply.postMessage(BrightnessRequest.error(id));
                                }
                            });
                        });
            }
            owner.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    if (view != web) return true;
                    if (policy.isPage(url)) return false;
                    showFailure("Navigation outside the configured photoframe page was blocked.");
                    return true;
                }
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    if (view != web) return true;
                    if (request.isForMainFrame() && policy.isPage(request.getUrl().toString())) return false;
                    showFailure("Navigation outside the configured photoframe page was blocked.");
                    return true;
                }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    String url = request.getUrl().toString();
                    if (!"GET".equals(request.getMethod()) || !policy.allowsResource(url) ||
                            request.isForMainFrame() != policy.isPage(url)) {
                        if (request.isForMainFrame()) {
                            reader.recordFailure(new FrameHttpClient.Failure("Untrusted page request", false));
                            handler.post(() -> { if (web == owner) showReadFailure(reader); });
                        }
                        return blockedResponse(403);
                    }
                    try {
                        // Interception alone does not observe redirect destinations. Own
                        // every allowed read and never follow redirects, including assets.
                        FrameHttpClient.Response response = reader.fetch(url);
                        String mime = response.contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
                        if ((request.isForMainFrame() && !"text/html".equals(mime)) ||
                                (!request.isForMainFrame() && "text/html".equals(mime))) {
                            throw new FrameHttpClient.Failure("Unexpected response type", false);
                        }
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Cache-Control", "no-store");
                        headers.put("X-Content-Type-Options", "nosniff");
                        headers.put("Content-Security-Policy", PagePolicy.CONTENT_SECURITY_POLICY);
                        return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers,
                                new ByteArrayInputStream(response.body));
                    } catch (IOException error) {
                        if (!(error instanceof FrameHttpClient.Cancelled) &&
                                (request.isForMainFrame() || !url.endsWith("/api/photoframe/time"))) {
                            reader.recordFailure(FrameHttpClient.classify(error));
                            handler.post(() -> {
                                if (web == owner) showReadFailure(reader);
                            });
                        }
                        return blockedResponse(502);
                    }
                }
                @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                    if (view != web) return;
                    pageAdmitted = policy.isPage(url);
                    if (!pageAdmitted) {
                        view.stopLoading();
                        showFailure("The page redirected outside the configured photoframe URL.");
                    }
                }
                @Override public void onPageFinished(WebView view, String url) {
                    if (view != web || loadFailed || paused || settingsOpen) return;
                    if (reader.failure() != null) { showReadFailure(reader); return; }
                    if (!policy.isPage(url)) {
                        showFailure("Unexpected photoframe page URL.");
                        return;
                    }
                    cancelLoadTimeout();
                    cancelRetry();
                    pageRetry.reset();
                    recovery.setVisibility(View.GONE);
                    owner.setVisibility(View.VISIBLE);
                    settings.bringToFront();
                }
                @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    if (view == web && !paused && !settingsOpen && request.isForMainFrame()) {
                        if (reader.failure() != null) showReadFailure(reader);
                        else showFailure("The WebView could not display the photoframe page. Retry or check the WebView provider.");
                    }
                }
                @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                    // All allowed HTTP reads are intercepted. In particular, the
                    // synthetic 502 is not evidence of a retryable server status.
                    if (view == web && !paused && !settingsOpen && request.isForMainFrame()) {
                        if (reader.failure() != null) showReadFailure(reader);
                        else showFailure("The photoframe response was blocked. Check the URL and content.");
                    }
                }
                @Override public void onReceivedSslError(WebView view, SslErrorHandler target, SslError error) {
                    target.cancel();
                    if (view == web) showFailure("TLS certificate validation failed. The connection was not allowed.");
                }
            });
            loadTimeout = () -> {
                if (web != owner) return;
                if (reader.failure() != null) showReadFailure(reader);
                else if (reader.hasActiveRead()) showFailure("The network read took too long.", true);
                else showFailure("The WebView took too long to display the page. Retry or check the WebView provider.");
            };
            handler.postDelayed(loadTimeout, 15000);
            owner.loadUrl(policy.pageUrl);
            owner.resumeTimers();
            owner.onResume();
        } catch (RuntimeException error) {
            destroyWeb();
            showFailure("The Android WebView could not start. Check the installed WebView provider.");
        }
    }

    private void showReadFailure(FrameHttpClient reader) {
        FrameHttpClient.Failure failure = reader.failure();
        boolean retryable = failure != null && failure.retryable;
        showFailure(retryable ? "Network or server temporarily unavailable." :
                "The trusted page or its assets were rejected. Check the URL, redirects, content and TLS certificate.", retryable);
    }

    private void showFailure(String message) { showFailure(message, false); }

    private void showFailure(String message, boolean retryable) {
        cancelRetry();
        needsLoad = false;
        pageRetry.failed(retryable);
        // Invalidate the owner before callbacks can run again, and stop its JS,
        // connections and deadline rather than leaving a hidden active page.
        destroyWeb();
        loadFailed = true;
        status.setText(retryable ? getString(R.string.retry_transient_message, message, pageRetry.delayMs() / 1000) :
                getString(R.string.retry_permanent_message, message));
        retry.setVisibility(View.VISIBLE);
        recovery.setVisibility(View.VISIBLE);
        settings.bringToFront();
        scheduleRetry();
    }

    private void scheduleRetry() {
        if (retryTask != null || !pageRetry.pending() || paused || settingsOpen || destroyed || isFinishing()) return;
        retryTask = new Runnable() {
            @Override public void run() {
                if (retryTask != this) return;
                retryTask = null;
                if (!paused && !settingsOpen && !destroyed && pageRetry.pending()) startLoad();
            }
        };
        handler.postDelayed(retryTask, pageRetry.delayMs());
    }

    private void cancelRetry() {
        if (retryTask != null) handler.removeCallbacks(retryTask);
        retryTask = null;
    }

    private void suspendPage() {
        cancelRetry();
        if (web != null) needsLoad = true;
        destroyWeb();
    }

    private void cancelLoadTimeout() {
        if (loadTimeout != null) handler.removeCallbacks(loadTimeout);
        loadTimeout = null;
    }

    private void destroyWeb() {
        cancelLoadTimeout();
        pageAdmitted = false;
        if (http != null) { http.close(); http = null; }
        if (web == null) return;
        WebView old = web;
        web = null;
        old.stopLoading();
        old.getSettings().setJavaScriptEnabled(false);
        root.removeView(old);
        old.destroy();
    }

    @Override protected void onPause() {
        paused = true;
        cancelRetry();
        if (web != null && web.getVisibility() == View.VISIBLE) {
            // Keep the healthy document across HOME/onNewIntent. Stop reads and
            // JS while away, without reloading it on a foreground HOME press.
            http.pause();
            web.onPause();
            web.pauseTimers();
        } else suspendPage();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        paused = false;
        applyWindowBrightness(savedBrightness());
        if (web != null) { http.resume(); web.resumeTimers(); web.onResume(); }
        continuePage();
    }

    @Override protected void onDestroy() {
        destroyed = true;
        cancelRetry();
        if (settingsDialog != null) settingsDialog.dismiss();
        if (Build.VERSION.SDK_INT >= 33 && modernBack != null) modernBack.close(this);
        destroyWeb();
        super.onDestroy();
    }

    // The P200 uses the legacy API23 Back path; API33+ registers its own callback.
    @SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() { showSettings(); }

    @androidx.annotation.RequiresApi(33)
    private static final class ModernBack {
        private final android.window.OnBackInvokedCallback callback;
        ModernBack(MainActivity activity) {
            callback = activity::showSettings;
            activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
        }
        void close(MainActivity activity) {
            activity.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(callback);
        }
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) fullscreen();
    }

    private void fullscreen() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN |
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    private static WebResourceResponse blockedResponse(int status) {
        return new WebResourceResponse("text/plain", "UTF-8", status, "Blocked",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private TextView text(String message, int size) {
        TextView label = new TextView(this);
        label.setText(message);
        label.setTextSize(size);
        label.setTextColor(Color.WHITE);
        return label;
    }
}
