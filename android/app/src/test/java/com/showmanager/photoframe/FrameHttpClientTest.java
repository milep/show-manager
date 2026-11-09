package com.showmanager.photoframe;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import static org.junit.Assert.*;

public class FrameHttpClientTest {
    private ServerSocket server;
    private ExecutorService worker;
    private FrameHttpClient client;
    private String origin;
    private final AtomicInteger privateRequests = new AtomicInteger();
    private final Semaphore stalled = new Semaphore(0);
    private final Semaphore release = new Semaphore(0);
    private Future<?> serverTask;

    @Before public void setup() throws IOException {
        server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        client = new FrameHttpClient();
        origin = "http://127.0.0.1:" + server.getLocalPort();
        worker = Executors.newSingleThreadExecutor();
        serverTask = worker.submit(() -> {
            while (!server.isClosed()) {
                String path = null;
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout(2000);
                    BufferedReader input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                    String request = input.readLine();
                    String line;
                    while ((line = input.readLine()) != null && !line.isEmpty()) { }
                    path = request.split(" ")[1];
                    String response;
                    switch (path) {
                        case "/slow-headers":
                            response = "200 OK\r\nX-Slow: ";
                            break;
                        case "/redirect":
                            response = "302 Found\r\nLocation: " + origin + "/private\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/large":
                            response = "200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5242881\r\n\r\n";
                            break;
                        case "/truncated":
                            response = "200 OK\r\nContent-Type: text/html\r\nContent-Length: 12\r\n\r\nShow";
                            break;
                        case "/error":
                            response = "500 Error\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/missing-type":
                            response = "200 OK\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/encoded":
                            response = "200 OK\r\nContent-Type: text/html\r\nContent-Encoding: gzip\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/not-found":
                            response = "404 Not Found\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/unavailable":
                            response = "503 Unavailable\r\nContent-Length: 0\r\n\r\n";
                            break;
                        case "/stall":
                            response = "200 OK\r\nContent-Type: text/plain\r\nContent-Length: 1024\r\n\r\n";
                            break;
                        default:
                            if (path.equals("/private")) privateRequests.incrementAndGet();
                            response = "200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 12\r\n\r\nShow manager";
                    }
                    socket.getOutputStream().write(("HTTP/1.1 " + response).getBytes(StandardCharsets.US_ASCII));
                    socket.getOutputStream().flush();
                    if (path.equals("/slow-headers")) {
                        for (int index = 0; index < 100; index++) {
                            socket.getOutputStream().write('a');
                            socket.getOutputStream().flush();
                            Thread.sleep(40);
                        }
                    }
                    if (path.equals("/stall")) { stalled.release(); release.acquire(); }
                } catch (IOException error) {
                    // The slow-header fixture expects the deadline to close its socket.
                    if (!server.isClosed() && !"/slow-headers".equals(path)) throw new RuntimeException(error);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        });
    }

    @After public void cleanup() throws Exception {
        client.close();
        release.release();
        server.close();
        worker.shutdownNow();
        assertTrue(worker.awaitTermination(5, TimeUnit.SECONDS));
        serverTask.get(5, TimeUnit.SECONDS);
    }

    @Test public void readsBoundedSuccessfulResponseAndClosesOnShutdown() throws IOException {
        FrameHttpClient.Response response = client.fetch(origin + "/ok");
        assertEquals("text/html; charset=utf-8", response.contentType);
        assertEquals("Show manager", new String(response.body, StandardCharsets.UTF_8));
        client.close();
        assertThrows(IOException.class, () -> client.fetch(origin + "/ok"));
    }

    @Test public void rejectsRedirectWithoutFollowingIt() {
        assertFalse(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/redirect")).retryable);
        assertEquals(0, privateRequests.get());
    }

    @Test public void rejectsOversizedAndErrorResponses() {
        assertFalse(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/large")).retryable);
        assertTrue(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/error")).retryable);
    }

    @Test public void absoluteDeadlineCancelsTricklingResponseHeaders() {
        FrameHttpClient bounded = new FrameHttpClient(250);
        long started = System.nanoTime();
        try {
            assertTrue(assertThrows(FrameHttpClient.Failure.class, () -> bounded.fetch(origin + "/slow-headers")).retryable);
            long elapsedMs = (System.nanoTime() - started) / 1000000L;
            assertTrue("Slow headers retained request for " + elapsedMs + "ms", elapsedMs < 2000);
        } finally {
            bounded.close();
        }
    }

    @Test public void rejectsTruncatedResponsesInsteadOfDisplayingPartialHtml() {
        assertFalse(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/truncated")).retryable);
    }

    @Test public void separatesTransientServerErrorsFromInvalidContentAndClientErrors() {
        assertTrue(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/unavailable")).retryable);
        for (String path : new String[] {"/not-found", "/missing-type", "/encoded"}) {
            assertFalse(path, assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + path)).retryable);
        }
    }

    @Test public void connectionRefusalIsRetryableWithoutUsingAnExternalEndpoint() throws IOException {
        server.close();
        assertTrue(assertThrows(FrameHttpClient.Failure.class, () -> client.fetch(origin + "/photoframe/")).retryable);
    }

    @Test public void classifiesOnlyKnownTransportFailuresAsTransientAndNeverTls() {
        for (IOException error : new IOException[] {new java.net.ConnectException(), new java.net.UnknownHostException(),
                new java.net.NoRouteToHostException(), new java.net.SocketTimeoutException(), new java.net.SocketException()}) {
            assertTrue(error.getClass().getName(), FrameHttpClient.classify(error).retryable);
        }
        for (IOException error : new IOException[] {new IOException(), new java.io.EOFException(), new java.net.ProtocolException(),
                new java.net.MalformedURLException(), new javax.net.ssl.SSLHandshakeException("certificate"),
                new javax.net.ssl.SSLException("TLS"), new java.net.SocketException("wrapped TLS")}) {
            if ("wrapped TLS".equals(error.getMessage())) error.initCause(new javax.net.ssl.SSLException("certificate"));
            assertFalse(error.getClass().getName(), FrameHttpClient.classify(error).retryable);
        }
    }

    @Test public void policyRejectionCannotBeOverwrittenByCompetingTransientFailure() {
        FrameHttpClient.Failure transientFailure = new FrameHttpClient.Failure("Offline", true);
        FrameHttpClient.Failure rejected = new FrameHttpClient.Failure("Redirect", false);
        client.recordFailure(transientFailure);
        assertTrue(client.failure().retryable);
        client.recordFailure(rejected);
        client.recordFailure(transientFailure);
        assertSame(rejected, client.failure());
    }

    @Test public void pausedReaderRejectsReadsAndCanResumeWithoutNewOwner() throws Exception {
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try {
            Future<?> request = caller.submit(() -> assertThrows(FrameHttpClient.Cancelled.class, () -> client.fetch(origin + "/stall")));
            assertTrue(stalled.tryAcquire(5, TimeUnit.SECONDS));
            assertTrue(client.hasActiveRead());
            client.pause();
            // Old request cancellation remains distinguishable even after resume.
            client.resume();
            request.get(5, TimeUnit.SECONDS);
            assertFalse(client.hasActiveRead());
            release.release();
            client.pause();
            assertThrows(FrameHttpClient.Cancelled.class, () -> client.fetch(origin + "/ok"));
            assertNull(client.failure());
            client.resume();
            assertEquals("text/html; charset=utf-8", client.fetch(origin + "/ok").contentType);
        } finally {
            release.release();
            caller.shutdownNow();
            assertTrue(caller.awaitTermination(5, TimeUnit.SECONDS));
        }
    }

    @Test public void concurrentCloseCancelsExchangeWithoutConcurrentDisconnect() throws Exception {
        ExecutorService callers = Executors.newFixedThreadPool(3);
        java.util.concurrent.CountDownLatch closeTogether = new java.util.concurrent.CountDownLatch(1);
        try {
            Future<?> request = callers.submit(() -> assertThrows(FrameHttpClient.Cancelled.class,
                    () -> client.fetch(origin + "/stall")));
            assertTrue(stalled.tryAcquire(5, TimeUnit.SECONDS));
            Future<?> firstClose = callers.submit(() -> {
                assertTrue(closeTogether.await(5, TimeUnit.SECONDS));
                client.close();
                return null;
            });
            Future<?> secondClose = callers.submit(() -> {
                assertTrue(closeTogether.await(5, TimeUnit.SECONDS));
                client.close();
                return null;
            });
            closeTogether.countDown();
            // JDK disconnect may wait for the reader's 8-second socket deadline.
            firstClose.get(10, TimeUnit.SECONDS);
            secondClose.get(10, TimeUnit.SECONDS);
            request.get(5, TimeUnit.SECONDS);
            assertFalse(client.hasActiveRead());
        } finally {
            closeTogether.countDown();
            release.release();
            client.close();
            callers.shutdownNow();
            assertTrue(callers.awaitTermination(5, TimeUnit.SECONDS));
        }
    }

    @Test public void cancelsAnInFlightReadWhenItsWebViewOwnerCloses() throws Exception {
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try {
            // Exercise the disconnect/header-parsing race: JDK implementations can
            // throw an unchecked exception here instead of the usual socket IOException.
            for (int attempt = 0; attempt < 20; attempt++) {
                FrameHttpClient pending = new FrameHttpClient();
                try {
                    Future<?> request = caller.submit(() -> assertThrows(FrameHttpClient.Cancelled.class,
                            () -> pending.fetch(origin + "/stall")));
                    assertTrue(stalled.tryAcquire(5, TimeUnit.SECONDS));
                    assertTrue(pending.hasActiveRead());
                    pending.close();
                    // The fixture stays open until finally: EOF cannot satisfy cancellation.
                    request.get(5, TimeUnit.SECONDS);
                    assertFalse(pending.hasActiveRead());
                } finally {
                    release.release();
                    pending.close();
                }
            }
        } finally {
            release.release();
            client.close();
            caller.shutdownNow();
            assertTrue(caller.awaitTermination(5, TimeUnit.SECONDS));
        }
    }
}
