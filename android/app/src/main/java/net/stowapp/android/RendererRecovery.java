package net.stowapp.android;

/** One automatic reopen per minute. A page becoming ready does not reset the
 * budget: a crashing page may reach ready on every trip around a restart loop. */
final class RendererRecovery {
    private static final long INTERVAL_MS = 60_000;
    private long lastAttempt = -1;

    boolean allow(long elapsedRealtime) {
        if (lastAttempt >= 0 && elapsedRealtime - lastAttempt < INTERVAL_MS) return false;
        lastAttempt = elapsedRealtime;
        return true;
    }

    void manualRetry() { lastAttempt = -1; }
}
