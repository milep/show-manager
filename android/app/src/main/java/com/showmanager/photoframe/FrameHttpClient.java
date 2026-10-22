package com.showmanager.photoframe;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** One WebView owns this bounded, no-redirect reader and cancels it on teardown. */
final class FrameHttpClient implements AutoCloseable {
    private static final int MAX_BYTES = 5 * 1024 * 1024;
    private final int timeoutMs;
    private final Set<HttpURLConnection> active = new HashSet<>();
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "FrameHTTP-deadline");
        thread.setDaemon(true);
        return thread;
    });
    private volatile boolean closed;

    FrameHttpClient() { this(8000); }
    FrameHttpClient(int timeoutMs) {
        if (timeoutMs <= 0) throw new IllegalArgumentException("Invalid deadline");
        this.timeoutMs = timeoutMs;
    }

    static final class Response {
        final String contentType;
        final byte[] body;
        Response(String contentType, byte[] body) { this.contentType = contentType; this.body = body; }
    }

    Response fetch(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        synchronized (active) {
            if (closed) { connection.disconnect(); throw new IOException("Reader closed"); }
            active.add(connection);
        }
        long deadline = System.nanoTime() + timeoutMs * 1000000L;
        AtomicBoolean expired = new AtomicBoolean();
        ScheduledFuture<?> timeout = null;
        try {
            // Socket read timeouts reset on every byte; cancel the whole exchange
            // independently, including status/header parsing (not just body reads).
            timeout = watchdog.schedule(() -> {
                expired.set(true);
                connection.disconnect();
            }, timeoutMs, TimeUnit.MILLISECONDS);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            connection.setRequestProperty("Accept-Encoding", "identity");
            connection.setRequestProperty("User-Agent", "ShowManagerPhotoframe/0.1");
            if (closed || expired.get()) throw new IOException("Request cancelled");
            if (connection.getResponseCode() != 200) throw new IOException("Unexpected HTTP status");
            if (closed || expired.get()) throw new IOException("Request cancelled");
            int expectedLength = connection.getContentLength();
            if (expectedLength > MAX_BYTES) throw new IOException("Response too large");
            String contentType = connection.getContentType();
            if (contentType == null) throw new IOException("Missing content type");
            String encoding = connection.getHeaderField("Content-Encoding");
            if (encoding != null && !"identity".equalsIgnoreCase(encoding)) throw new IOException("Unexpected content encoding");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                while (true) {
                    if (closed) throw new IOException("Reader closed");
                    long remaining = (deadline - System.nanoTime()) / 1000000L;
                    if (remaining <= 0) throw new IOException("Request deadline exceeded");
                    connection.setReadTimeout((int) Math.max(1, remaining));
                    int count = input.read(buffer);
                    if (closed || expired.get() || System.nanoTime() >= deadline) throw new IOException("Request cancelled during read");
                    if (count < 0) {
                        if (expectedLength >= 0 && expectedLength != bytes.size()) throw new IOException("Truncated response");
                        return new Response(contentType, bytes.toByteArray());
                    }
                    if (bytes.size() + count > MAX_BYTES) throw new IOException("Response too large");
                    bytes.write(buffer, 0, count);
                }
            }
        } catch (RuntimeException error) {
            // Some HttpURLConnection implementations throw unchecked exceptions
            // when disconnect races header parsing. Only normalize known cancellation.
            if (closed || expired.get()) throw new IOException("Request cancelled", error);
            throw error;
        } finally {
            if (timeout != null) timeout.cancel(false);
            synchronized (active) { active.remove(connection); }
            connection.disconnect();
        }
    }

    @Override public void close() {
        Set<HttpURLConnection> connections;
        synchronized (active) {
            closed = true;
            connections = new HashSet<>(active);
        }
        watchdog.shutdownNow();
        for (HttpURLConnection connection : connections) connection.disconnect();
    }
}
