package com.showmanager.photoframe;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import javax.net.ssl.SSLException;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** One WebView owns this bounded, no-redirect reader and cancels it on teardown. */
final class FrameHttpClient implements AutoCloseable {
    private static final int MAX_BYTES = 5 * 1024 * 1024;
    private final int timeoutMs;
    private final Map<HttpURLConnection, AtomicBoolean> active = new HashMap<>();
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "FrameHTTP-deadline");
        thread.setDaemon(true);
        return thread;
    });
    private volatile boolean closed;
    private volatile boolean paused;
    private volatile int generation;
    private Failure failure;

    static final class Cancelled extends IOException { }

    static final class Failure extends IOException {
        final boolean retryable;
        Failure(String message, boolean retryable) { super(message); this.retryable = retryable; }
        Failure(IOException cause, boolean retryable) { super(cause.getMessage(), cause); this.retryable = retryable; }
    }

    // Published before a blocked WebView response: its synthetic 502 must never
    // disguise a redirect/content/TLS rejection as a transient server failure.
    synchronized Failure recordFailure(Failure next) {
        if (failure == null || !next.retryable) failure = next;
        return failure;
    }

    synchronized Failure failure() { return failure; }

    boolean hasActiveRead() { synchronized (active) { return !active.isEmpty(); } }

    static Failure classify(IOException error) {
        if (error instanceof Failure) return (Failure) error;
        if (isTlsFailure(error)) return new Failure(error, false);
        boolean transientNetwork = error instanceof SocketTimeoutException || error instanceof ConnectException ||
                error instanceof UnknownHostException || error instanceof NoRouteToHostException || error instanceof SocketException;
        return new Failure(error, transientNetwork);
    }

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
        final int ownerGeneration;
        AtomicBoolean disconnected = new AtomicBoolean();
        synchronized (active) {
            if (closed || paused) throw new Cancelled();
            ownerGeneration = generation;
            active.put(connection, disconnected);
        }
        long deadline = System.nanoTime() + timeoutMs * 1000000L;
        AtomicBoolean expired = new AtomicBoolean();
        ScheduledFuture<?> timeout = null;
        try {
            // Socket read timeouts reset on every byte; cancel the whole exchange
            // independently, including status/header parsing (not just body reads).
            timeout = watchdog.schedule(() -> {
                expired.set(true);
                cancelRead(connection, disconnected);
            }, timeoutMs, TimeUnit.MILLISECONDS);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            connection.setRequestProperty("Accept-Encoding", "identity");
            connection.setRequestProperty("User-Agent", "ShowManagerPhotoframe/0.1");
            checkCancelled(expired, ownerGeneration);
            int status = connection.getResponseCode();
            if (status != 200) throw new Failure("Unexpected HTTP status " + status,
                    status == 500 || status == 502 || status == 503 || status == 504);
            checkCancelled(expired, ownerGeneration);
            int expectedLength = connection.getContentLength();
            if (expectedLength > MAX_BYTES) throw new Failure("Response too large", false);
            String contentType = connection.getContentType();
            if (contentType == null) throw new Failure("Missing content type", false);
            String encoding = connection.getHeaderField("Content-Encoding");
            if (encoding != null && !"identity".equalsIgnoreCase(encoding)) throw new Failure("Unexpected content encoding", false);
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                while (true) {
                    if (cancelled(ownerGeneration)) throw new Cancelled();
                    long remaining = (deadline - System.nanoTime()) / 1000000L;
                    if (remaining <= 0) throw new Failure("Request deadline exceeded", true);
                    connection.setReadTimeout((int) Math.max(1, remaining));
                    int count = input.read(buffer);
                    checkCancelled(expired, ownerGeneration);
                    if (System.nanoTime() >= deadline) throw new Failure("Request deadline exceeded", true);
                    if (count < 0) {
                        if (expectedLength >= 0 && expectedLength != bytes.size()) throw new Failure("Truncated response", false);
                        return new Response(contentType, bytes.toByteArray());
                    }
                    if (bytes.size() + count > MAX_BYTES) throw new Failure("Response too large", false);
                    bytes.write(buffer, 0, count);
                }
            }
        } catch (IOException error) {
            if (cancelled(ownerGeneration) || error instanceof Cancelled) throw new Cancelled();
            if (expired.get() && !(error instanceof Failure) && !isTlsFailure(error) &&
                    (error instanceof SocketException || error.getClass() == IOException.class)) {
                throw new Failure("Request deadline exceeded", true);
            }
            throw classify(error);
        } catch (RuntimeException error) {
            // Disconnect can race Android/JDK header parsing with unchecked errors.
            if (cancelled(ownerGeneration)) throw new Cancelled();
            if (expired.get()) {
                Failure timeoutFailure = new Failure("Request deadline exceeded", true);
                timeoutFailure.initCause(error);
                throw timeoutFailure;
            }
            throw error;
        } finally {
            if (timeout != null) timeout.cancel(false);
            synchronized (active) { active.remove(connection); }
            // A cancellation can land just before getResponseCode opens the
            // socket. Always finish closing after the read exits, but never in
            // parallel with the cancellation's disconnect (not provider-safe).
            synchronized (disconnected) {
                disconnected.set(true);
                connection.disconnect();
            }
        }
    }

    private static void cancelRead(HttpURLConnection connection, AtomicBoolean disconnected) {
        synchronized (disconnected) {
            if (disconnected.compareAndSet(false, true)) connection.disconnect();
        }
    }

    private static boolean isTlsFailure(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof SSLException || cause instanceof java.security.cert.CertificateException) return true;
        }
        return false;
    }

    private boolean cancelled(int ownerGeneration) { return closed || paused || ownerGeneration != generation; }

    private void checkCancelled(AtomicBoolean expired, int ownerGeneration) throws IOException {
        if (cancelled(ownerGeneration)) throw new Cancelled();
        if (expired.get()) throw new Failure("Request deadline exceeded", true);
    }

    void pause() {
        Map<HttpURLConnection, AtomicBoolean> connections;
        synchronized (active) {
            paused = true;
            generation++;
            connections = new HashMap<>(active);
        }
        for (Map.Entry<HttpURLConnection, AtomicBoolean> entry : connections.entrySet()) {
            cancelRead(entry.getKey(), entry.getValue());
        }
    }

    void resume() { paused = false; }

    @Override public void close() {
        Map<HttpURLConnection, AtomicBoolean> connections;
        synchronized (active) {
            closed = true;
            connections = new HashMap<>(active);
        }
        watchdog.shutdownNow();
        for (Map.Entry<HttpURLConnection, AtomicBoolean> entry : connections.entrySet()) {
            cancelRead(entry.getKey(), entry.getValue());
        }
    }
}
