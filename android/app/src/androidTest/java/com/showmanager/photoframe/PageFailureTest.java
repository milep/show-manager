package com.showmanager.photoframe;

import android.content.SharedPreferences;
import android.os.SystemClock;
import android.test.ActivityInstrumentationTestCase2;
import android.view.View;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Device-only synthetic regression. Temporarily changes and restores the wrapper URL. */
@SuppressWarnings("deprecation")
public final class PageFailureTest extends ActivityInstrumentationTestCase2<MainActivity> {
    public PageFailureTest() { super(MainActivity.class); }

    public void testFailureInvalidatesWebViewAndIgnoresLateCallbacks() throws Exception {
        SharedPreferences preferences = getInstrumentation().getTargetContext().getSharedPreferences("frame", 0);
        boolean hadUrl = preferences.contains("page_url");
        String originalUrl = preferences.getString("page_url", null);
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        String fixtureUrl = "http://127.0.0.1:" + server.getLocalPort() + "/photoframe/";
        ExecutorService worker = Executors.newSingleThreadExecutor();
        Future<?> serving = worker.submit(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout(2000);
                    BufferedReader input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                    String request = input.readLine();
                    String line;
                    while ((line = input.readLine()) != null && !line.isEmpty()) { }
                    boolean script = request.contains("/assets/fixture.js");
                    byte[] body = (script ? "setInterval(function(){window.fixtureTicks=(window.fixtureTicks||0)+1},50);" :
                            "<!doctype html><title>Lifecycle fixture</title><script src='/assets/fixture.js'></script><h1>Fixture</h1>")
                            .getBytes(StandardCharsets.UTF_8);
                    String header = "HTTP/1.1 200 OK\r\nContent-Type: " + (script ? "text/javascript" : "text/html") +
                            "; charset=utf-8\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
                    socket.getOutputStream().write(header.getBytes(StandardCharsets.US_ASCII));
                    socket.getOutputStream().write(body);
                } catch (IOException error) {
                    if (!server.isClosed()) throw new RuntimeException(error);
                }
            }
        });
        MainActivity activity = null;
        try {
            assertTrue(preferences.edit().putString("page_url", fixtureUrl).commit());
            activity = getActivity();
            MainActivity target = activity;
            long deadline = SystemClock.elapsedRealtime() + 15000;
            AtomicBoolean ready = new AtomicBoolean();
            while (!ready.get() && SystemClock.elapsedRealtime() < deadline) {
                getInstrumentation().runOnMainSync(() -> {
                    WebView owner = (WebView) field(target, "web");
                    ready.set(owner != null && owner.getVisibility() == View.VISIBLE);
                });
                if (!ready.get()) SystemClock.sleep(25);
            }
            assertTrue("Fixture page did not load", ready.get());
            AtomicReference<FrameHttpClient> oldReader = new AtomicReference<>();
            getInstrumentation().runOnMainSync(() -> {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_CLIENT)) {
                    throw new AssertionError("Lifecycle test requires WebView client introspection");
                }
                WebView old = (WebView) field(target, "web");
                WebViewClient callbacks = WebViewCompat.getWebViewClient(old);
                oldReader.set((FrameHttpClient) field(target, "http"));
                try {
                    Method failure = MainActivity.class.getDeclaredMethod("showFailure", String.class);
                    failure.setAccessible(true);
                    failure.invoke(target, "Synthetic connection failure");
                } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
                assertNull(field(target, "web"));
                assertNull(field(target, "http"));
                assertNull(field(target, "loadTimeout"));
                assertEquals(-1, ((FrameLayout) field(target, "root")).indexOfChild(old));
                assertEquals(View.VISIBLE, ((View) field(target, "recovery")).getVisibility());
                assertEquals(false, field(target, "pageAdmitted"));
                callbacks.onPageStarted(old, fixtureUrl, null);
                callbacks.onPageFinished(old, fixtureUrl);
                assertNull(field(target, "web"));
                assertEquals(false, field(target, "pageAdmitted"));
                assertEquals(View.VISIBLE, ((View) field(target, "recovery")).getVisibility());
            });
            try {
                oldReader.get().fetch(fixtureUrl);
                fail("Failed page retained an active HTTP owner");
            } catch (IOException expected) { }
        } finally {
            try {
                if (activity != null) {
                    MainActivity target = activity;
                    getInstrumentation().runOnMainSync(target::finish);
                    getInstrumentation().waitForIdleSync();
                }
            } finally {
                try {
                    SharedPreferences.Editor restore = preferences.edit();
                    if (hadUrl) restore.putString("page_url", originalUrl); else restore.remove("page_url");
                    assertTrue(restore.commit());
                } finally {
                    try { server.close(); }
                    finally {
                        worker.shutdownNow();
                        assertTrue(worker.awaitTermination(5, TimeUnit.SECONDS));
                        serving.get(5, TimeUnit.SECONDS);
                    }
                }
            }
        }
    }

    private static Object field(MainActivity activity, String name) {
        try {
            Field field = MainActivity.class.getDeclaredField(name);
            field.setAccessible(true);
            return field.get(activity);
        } catch (ReflectiveOperationException error) { throw new AssertionError(error); }
    }
}
