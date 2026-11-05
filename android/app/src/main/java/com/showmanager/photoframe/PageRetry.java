package com.showmanager.photoframe;

/** Main-thread Activity state; Handler scheduling stays with the Activity. */
final class PageRetry {
    private long nextDelayMs = 5000;
    private long delayMs;

    void failed(boolean retryable) {
        delayMs = retryable ? nextDelayMs : 0;
        if (retryable) nextDelayMs = Math.min(60000, nextDelayMs * 2);
    }

    boolean pending() { return delayMs != 0; }
    long delayMs() { return delayMs; }
    void loading() { delayMs = 0; }
    void reset() { nextDelayMs = 5000; delayMs = 0; }
}
