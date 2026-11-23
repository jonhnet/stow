package net.stowapp.android;

import org.junit.Test;
import static org.junit.Assert.*;

public class RendererRecoveryTest {
    @Test public void isolatedExitsRecoverButRapidExitsStopUntilTheIntervalPasses() {
        RendererRecovery recovery = new RendererRecovery();
        assertTrue(recovery.allow(0));
        assertFalse(recovery.allow(1));
        assertFalse(recovery.allow(59_999));
        assertTrue(recovery.allow(60_000));
        assertFalse(recovery.allow(60_001));
        assertTrue(recovery.allow(600_000));
    }

    @Test public void explicitRetryAllowsRecoveryAgain() {
        RendererRecovery recovery = new RendererRecovery();
        assertTrue(recovery.allow(100));
        assertFalse(recovery.allow(101));
        recovery.manualRetry();
        assertTrue(recovery.allow(102));
        assertFalse(recovery.allow(103));
    }
}
