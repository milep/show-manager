package com.showmanager.photoframe;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.SystemClock;
import android.test.ActivityInstrumentationTestCase2;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Device-only synthetic regressions. Restore the wrapper URL; never change brightness. */
@SuppressWarnings("deprecation")
public final class PageFailureTest extends ActivityInstrumentationTestCase2<MainActivity> {
    private SharedPreferences preferences;
    private boolean hadUrl;
    private String originalUrl;
    private ServerSocket server;
    private String fixtureUrl;
    private ExecutorService worker;
    private Future<?> serving;
    private MainActivity activity;
    private final AtomicInteger failuresRemaining = new AtomicInteger();

    public PageFailureTest() { super(MainActivity.class); }

    @Override protected void setUp() throws Exception {
        super.setUp();
        preferences = getInstrumentation().getTargetContext().getSharedPreferences("frame", 0);
        hadUrl = preferences.contains("page_url");
        originalUrl = preferences.getString("page_url", null);
        server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        fixtureUrl = "http://127.0.0.1:" + server.getLocalPort() + "/photoframe/";
        worker = Executors.newSingleThreadExecutor();
        serving = worker.submit(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout(2000);
                    BufferedReader input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                    String request = input.readLine();
                    String line;
                    while ((line = input.readLine()) != null && !line.isEmpty()) { }
                    boolean script = request.contains("/assets/fixture.js");
                    boolean fail = !script && failuresRemaining.get() > 0 && failuresRemaining.getAndDecrement() > 0;
                    byte[] body = (script ? "setInterval(function(){window.fixtureTicks=(window.fixtureTicks||0)+1},50);" :
                            "<!doctype html><title>Lifecycle fixture</title><script src='/assets/fixture.js'></script><h1>Fixture</h1>")
                            .getBytes(StandardCharsets.UTF_8);
                    if (fail) body = new byte[0];
                    String header = "HTTP/1.1 " + (fail ? "503 Unavailable" : "200 OK") + "\r\nContent-Type: " +
                            (script ? "text/javascript" : "text/html") + "; charset=utf-8\r\nContent-Length: " + body.length +
                            "\r\nConnection: close\r\n\r\n";
                    socket.getOutputStream().write(header.getBytes(StandardCharsets.US_ASCII));
                    socket.getOutputStream().write(body);
                } catch (IOException error) {
                    if (!server.isClosed()) throw new RuntimeException(error);
                }
            }
        });
        assertTrue(preferences.edit().putString("page_url", fixtureUrl).commit());
    }

    @Override protected void tearDown() throws Exception {
        try {
            if (activity != null) {
                onMain(activity::finish);
                getInstrumentation().waitForIdleSync();
            }
        } finally {
            try {
                SharedPreferences.Editor restore = preferences.edit();
                if (hadUrl) restore.putString("page_url", originalUrl); else restore.remove("page_url");
                assertTrue(restore.commit());
            } finally {
                try {
                    server.close();
                    worker.shutdownNow();
                    assertTrue(worker.awaitTermination(5, TimeUnit.SECONDS));
                    serving.get(5, TimeUnit.SECONDS);
                } finally { super.tearDown(); }
            }
        }
    }

    public void testFailureInvalidatesWebViewAndIgnoresLateCallbacks() throws Exception {
        startReady();
        AtomicReference<FrameHttpClient> oldReader = new AtomicReference<>();
        onMain(() -> {
            WebView old = (WebView) field("web");
            WebViewClient callbacks = callbacks(old);
            oldReader.set((FrameHttpClient) field("http"));
            failPage(false);
            assertNull(field("web"));
            assertNull(field("http"));
            assertNull(field("loadTimeout"));
            assertNull(field("retryTask"));
            assertEquals(-1, ((FrameLayout) field("root")).indexOfChild(old));
            callbacks.onPageStarted(old, fixtureUrl, null);
            callbacks.onPageFinished(old, fixtureUrl);
            assertNull(field("web"));
            assertEquals(false, field("pageAdmitted"));
            assertEquals(View.VISIBLE, ((View) field("recovery")).getVisibility());
        });
        try {
            oldReader.get().fetch(fixtureUrl);
            fail("Failed page retained an active HTTP owner");
        } catch (FrameHttpClient.Cancelled expected) { }
    }

    public void testTransientStartupFailureRecoversAndManualRetryResetsBackoff() {
        failuresRemaining.set(1);
        activity = getActivity();
        await("Initial failure did not schedule retry", () -> field("retryTask") != null, 15000);
        onMain(() -> assertEquals(5000, retryState().delayMs()));
        awaitReady();
        onMain(() -> {
            assertFalse(retryState().pending());
            assertNull(field("retryTask"));
            failPage(true);
            assertEquals(5000, retryState().delayMs());
            Runnable stale = (Runnable) field("retryTask");
            failuresRemaining.set(1);
            ((Button) field("retry")).performClick();
            assertFalse(retryState().pending());
            assertNull(field("retryTask"));
            Object newOwner = field("web");
            stale.run();
            assertSame(newOwner, field("web"));
        });
        await("Failed manual retry did not schedule retry", () -> field("retryTask") != null, 15000);
        onMain(() -> assertEquals(5000, retryState().delayMs()));
        awaitReady();
    }

    public void testSettingsPauseAndDestroyOwnExactlyOneRetryTimer() {
        startReady();
        AtomicReference<Runnable> afterDestroy = new AtomicReference<>();
        onMain(() -> {
            failPage(true);
            Runnable beforeSettings = (Runnable) field("retryTask");
            invoke("showSettings", new Class<?>[0]);
            assertNull(field("retryTask"));
            beforeSettings.run();
            assertNull(field("web"));
            ((AlertDialog) field("settingsDialog")).dismiss();
        });
        // Dialog dismissal queues OnDismissListener, which owns retry resumption.
        getInstrumentation().waitForIdleSync();
        onMain(() -> {
            Runnable beforePause = (Runnable) field("retryTask");
            assertNotNull(beforePause);
            assertEquals(5000, retryState().delayMs());
            getInstrumentation().callActivityOnPause(activity);
            assertNull(field("retryTask"));
            beforePause.run();
            assertNull(field("web"));
            getInstrumentation().callActivityOnResume(activity);
            Runnable beforeDestroy = (Runnable) field("retryTask");
            assertNotNull(beforeDestroy);
            afterDestroy.set(beforeDestroy);
            activity.finish();
        });
        getInstrumentation().waitForIdleSync();
        onMain(() -> {
            assertEquals(true, field("destroyed"));
            assertNull(field("retryTask"));
            afterDestroy.get().run();
            assertNull(field("web"));
        });
    }

    public void testHealthyHomeDeliveryKeepsDocumentAndHasHomeIntentFilter() throws Exception {
        startReady();
        AtomicReference<String> marker = new AtomicReference<>();
        onMain(() -> ((WebView) field("web")).evaluateJavascript(
                "window.fixtureDocumentMarker = 'retained-home-document'; window.fixtureDocumentMarker", marker::set));
        await("Could not mark the healthy document", () -> marker.get() != null, 5000);
        assertEquals("\"retained-home-document\"", marker.get());
        marker.set(null);
        Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                .addCategory(Intent.CATEGORY_DEFAULT).setPackage(activity.getPackageName());
        ActivityInfo info = activity.getPackageManager().resolveActivity(home, 0).activityInfo;
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, info.launchMode);
        onMain(() -> {
            Object owner = field("web");
            Object reader = field("http");
            getInstrumentation().callActivityOnPause(activity);
            assertSame(owner, field("web"));
            getInstrumentation().callActivityOnNewIntent(activity, home);
            getInstrumentation().callActivityOnResume(activity);
            assertSame(owner, field("web"));
            assertSame(reader, field("http"));
            assertNull(field("retryTask"));
        });
        getInstrumentation().waitForIdleSync();
        onMain(() -> ((WebView) field("web")).evaluateJavascript("window.fixtureDocumentMarker", marker::set));
        await("Retained document did not answer after HOME", () -> marker.get() != null, 5000);
        // WebView identity alone would allow reloading a fresh document in the same view.
        assertEquals("\"retained-home-document\"", marker.get());
    }

    public void testSyntheticHttpErrorCannotRetryPolicyRejection() {
        startReady();
        onMain(() -> {
            WebView old = (WebView) field("web");
            WebViewClient callbacks = callbacks(old);
            FrameHttpClient reader = (FrameHttpClient) field("http");
            reader.recordFailure(new FrameHttpClient.Failure("Offline", true));
            WebResourceRequest mainRequest = new WebResourceRequest() {
                @Override public Uri getUrl() { return Uri.parse(fixtureUrl); }
                @Override public boolean isForMainFrame() { return true; }
                @Override public boolean isRedirect() { return false; }
                @Override public boolean hasGesture() { return false; }
                @Override public String getMethod() { return "POST"; }
                @Override public Map<String, String> getRequestHeaders() { return Collections.emptyMap(); }
            };
            assertEquals(403, callbacks.shouldInterceptRequest(old, mainRequest).getStatusCode());
            callbacks.onReceivedHttpError(old, mainRequest, new WebResourceResponse("text/plain", "UTF-8", 502,
                    "Blocked", Collections.emptyMap(), new ByteArrayInputStream(new byte[0])));
            assertNull(field("web"));
            assertNull(field("retryTask"));
            assertFalse(retryState().pending());
            callbacks.onPageFinished(old, fixtureUrl);
            assertNull(field("web"));
        });
    }

    private void startReady() { activity = getActivity(); awaitReady(); }
    private void awaitReady() {
        await("Fixture page did not load", () -> field("web") != null && ((View) field("web")).getVisibility() == View.VISIBLE, 20000);
    }
    private interface Condition { boolean ready(); }
    private void await(String message, Condition condition, long timeoutMs) {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        AtomicBoolean ready = new AtomicBoolean();
        while (!ready.get() && SystemClock.elapsedRealtime() < deadline) {
            onMain(() -> ready.set(condition.ready()));
            if (!ready.get()) SystemClock.sleep(25);
        }
        assertTrue(message, ready.get());
    }
    private void onMain(Runnable work) { getInstrumentation().runOnMainSync(work); }
    private PageRetry retryState() { return (PageRetry) field("pageRetry"); }
    private void failPage(boolean retryable) { invoke("showFailure", new Class<?>[] {String.class, boolean.class}, "Synthetic failure", retryable); }
    private WebViewClient callbacks(WebView owner) {
        assertTrue("Requires WebView client introspection", WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_CLIENT));
        return WebViewCompat.getWebViewClient(owner);
    }
    private void invoke(String name, Class<?>[] types, Object... arguments) {
        try {
            Method method = MainActivity.class.getDeclaredMethod(name, types);
            method.setAccessible(true);
            method.invoke(activity, arguments);
        } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
    }
    private Object field(String name) {
        try {
            Field field = MainActivity.class.getDeclaredField(name);
            field.setAccessible(true);
            return field.get(activity);
        } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
    }
}
