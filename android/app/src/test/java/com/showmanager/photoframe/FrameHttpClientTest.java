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
                    if (path.equals("/stall")) { stalled.release(); release.tryAcquire(2, TimeUnit.SECONDS); }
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
        assertThrows(IOException.class, () -> client.fetch(origin + "/redirect"));
        assertEquals(0, privateRequests.get());
    }

    @Test public void rejectsOversizedAndErrorResponses() {
        assertThrows(IOException.class, () -> client.fetch(origin + "/large"));
        assertThrows(IOException.class, () -> client.fetch(origin + "/error"));
    }

    @Test public void absoluteDeadlineCancelsTricklingResponseHeaders() {
        FrameHttpClient bounded = new FrameHttpClient(250);
        long started = System.nanoTime();
        try {
            assertThrows(IOException.class, () -> bounded.fetch(origin + "/slow-headers"));
            long elapsedMs = (System.nanoTime() - started) / 1000000L;
            assertTrue("Slow headers retained request for " + elapsedMs + "ms", elapsedMs < 2000);
        } finally {
            bounded.close();
        }
    }

    @Test public void rejectsTruncatedResponsesInsteadOfDisplayingPartialHtml() {
        assertThrows(IOException.class, () -> client.fetch(origin + "/truncated"));
    }

    @Test public void cancelsAnInFlightReadWhenItsWebViewOwnerCloses() throws Exception {
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try {
            // Exercise the disconnect/header-parsing race: JDK implementations can
            // throw an unchecked exception here instead of the usual socket IOException.
            for (int attempt = 0; attempt < 20; attempt++) {
                FrameHttpClient pending = new FrameHttpClient();
                try {
                    Future<?> request = caller.submit(() -> assertThrows(IOException.class, () -> pending.fetch(origin + "/stall")));
                    assertTrue(stalled.tryAcquire(5, TimeUnit.SECONDS));
                    pending.close();
                    request.get(5, TimeUnit.SECONDS);
                } finally {
                    pending.close();
                    release.release();
                }
            }
        } finally {
            client.close();
            release.release();
            caller.shutdownNow();
            assertTrue(caller.awaitTermination(5, TimeUnit.SECONDS));
        }
    }
}
