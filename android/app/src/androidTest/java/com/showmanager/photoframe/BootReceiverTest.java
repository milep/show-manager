package com.showmanager.photoframe;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.test.InstrumentationTestCase;
import java.util.Arrays;
import java.util.List;

/** Capture-only checks: no Activity launch, network or preference writes. */
@SuppressWarnings("deprecation")
public final class BootReceiverTest extends InstrumentationTestCase {
    public void testBootStartsMainActivityOnceInNewTask() {
        CapturingContext context = new CapturingContext();
        new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        assertEquals(1, context.launches);
        assertEquals(new ComponentName(context, MainActivity.class), context.launch.getComponent());
        assertEquals(Intent.FLAG_ACTIVITY_NEW_TASK, context.launch.getFlags());
        assertNull(context.launch.getAction());
        assertNull(context.launch.getData());
        assertNull(context.launch.getExtras());
    }

    public void testUnrelatedOrNullInputDoesNotLaunch() {
        CapturingContext context = new CapturingContext();
        BootReceiver receiver = new BootReceiver();
        receiver.onReceive(context, null);
        receiver.onReceive(context, new Intent());
        receiver.onReceive(context, new Intent(Intent.ACTION_MY_PACKAGE_REPLACED));
        receiver.onReceive(context, new Intent(Intent.ACTION_USER_PRESENT));
        assertEquals(0, context.launches);
        assertNull(context.launch);
    }

    public void testMissingActivityDoesNotRetryOrCrash() {
        CapturingContext context = new CapturingContext();
        context.rejection = new ActivityNotFoundException();
        new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        assertEquals(1, context.launches);
    }

    public void testSecurityRejectionDoesNotRetryOrCrash() {
        CapturingContext context = new CapturingContext();
        context.rejection = new SecurityException();
        new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        assertEquals(1, context.launches);
    }

    public void testProgrammingFailureIsNotHidden() {
        CapturingContext context = new CapturingContext();
        context.rejection = new IllegalStateException();
        try {
            new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
            fail("Unexpected programming failure was swallowed");
        } catch (IllegalStateException expected) {
            assertSame(context.rejection, expected);
        }
        assertEquals(1, context.launches);
    }

    public void testManifestRegistersOnlyNonExportedBootReceiverWithPermission() throws Exception {
        Context context = getInstrumentation().getTargetContext();
        PackageManager manager = context.getPackageManager();
        PackageInfo info = manager.getPackageInfo(context.getPackageName(), PackageManager.GET_PERMISSIONS);
        assertNotNull(info.requestedPermissions);
        assertTrue(Arrays.asList(info.requestedPermissions).contains(Manifest.permission.RECEIVE_BOOT_COMPLETED));
        ComponentName component = new ComponentName(context, BootReceiver.class);
        ActivityInfo receiver = manager.getReceiverInfo(component, 0);
        assertTrue(receiver.enabled);
        assertFalse(receiver.exported);
        Intent boot = new Intent(Intent.ACTION_BOOT_COMPLETED).setPackage(context.getPackageName());
        List<ResolveInfo> matches = manager.queryBroadcastReceivers(boot, PackageManager.GET_RESOLVED_FILTER);
        assertEquals(1, matches.size());
        ResolveInfo match = matches.get(0);
        assertEquals(component.getClassName(), match.activityInfo.name);
        assertNotNull(match.filter);
        assertEquals(1, match.filter.countActions());
        assertEquals(Intent.ACTION_BOOT_COMPLETED, match.filter.getAction(0));
    }

    private final class CapturingContext extends ContextWrapper {
        int launches;
        Intent launch;
        RuntimeException rejection;

        CapturingContext() { super(getInstrumentation().getTargetContext()); }

        @Override public void startActivity(Intent intent) {
            launches++;
            launch = intent;
            if (rejection != null) throw rejection;
        }
    }
}
