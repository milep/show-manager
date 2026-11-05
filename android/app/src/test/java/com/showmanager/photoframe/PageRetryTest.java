package com.showmanager.photoframe;

import org.junit.Test;
import static org.junit.Assert.*;

public class PageRetryTest {
    @Test public void transientFailuresBackOffAndContinueAtOneMinute() {
        PageRetry retry = new PageRetry();
        assertFalse(retry.pending());
        for (long expected : new long[] {5000, 10000, 20000, 40000, 60000, 60000, 60000}) {
            retry.failed(true);
            assertTrue(retry.pending());
            assertEquals(expected, retry.delayMs());
            retry.loading();
            assertFalse(retry.pending());
        }
    }

    @Test public void successOrManualLoadResetsBackoff() {
        PageRetry retry = new PageRetry();
        retry.failed(true);
        retry.loading();
        retry.failed(true);
        assertEquals(10000, retry.delayMs());
        retry.reset();
        assertFalse(retry.pending());
        retry.failed(true);
        assertEquals(5000, retry.delayMs());
    }

    @Test public void permanentFailureNeverRequestsAutomaticRetry() {
        PageRetry retry = new PageRetry();
        retry.failed(true);
        retry.failed(false);
        assertFalse(retry.pending());
        assertEquals(0, retry.delayMs());
    }
}
