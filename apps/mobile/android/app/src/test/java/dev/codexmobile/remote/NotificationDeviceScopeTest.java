package dev.codexmobile.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import androidx.core.app.NotificationCompat;
import androidx.test.core.app.ApplicationProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.lang.reflect.Method;
import java.lang.reflect.Field;
import okhttp3.Request;
import okhttp3.WebSocket;
import okio.ByteString;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class NotificationDeviceScopeTest {
    private Context context;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        context.getSharedPreferences("codex_mobile_background_service", Context.MODE_PRIVATE).edit().clear().commit();
        context.getSharedPreferences("codex_mobile_notification_actions", Context.MODE_PRIVATE).edit().clear().commit();
        ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancelAll();
        CodexNotificationChannels.ensureCreated(context);
    }

    @Test
    public void deviceScopeSurvivesIntentAndPendingActionRoundTrip() {
        Intent intent = NotificationActionStore.decorate(new Intent(context, MainActivity.class), "thread", "openThread", "completion");
        intent.putExtra("deviceScope", "device-a");
        JSObject action = NotificationActionStore.fromIntent(intent);
        assertEquals("device-a", action.optString("deviceScope"));
        NotificationActionStore.persist(context, action);
        assertEquals("device-a", NotificationActionStore.consume(context).optString("deviceScope"));
    }

    @Test
    public void pendingIntentsForTheSameThreadOnDifferentDevicesCannotAlias() throws Exception {
        Method scoped = null;
        for (Method method : NotificationActionStore.class.getDeclaredMethods()) {
            if (method.getName().equals("decorate") && method.getParameterCount() == 5) scoped = method;
        }
        assertNotNull("Notifications must capture their immutable source device", scoped);
        Intent first = (Intent) scoped.invoke(null, new Intent(context, MainActivity.class), "thread", "openThread", "completion", "device-a");
        Intent second = (Intent) scoped.invoke(null, new Intent(context, MainActivity.class), "thread", "openThread", "completion", "device-b");
        assertNotEquals(first.getData(), second.getData());
        PendingIntent a = PendingIntent.getActivity(context, 12, first, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent b = PendingIntent.getActivity(context, 12, second, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        assertNotEquals(a, b);
        assertEquals("device-a", NotificationActionStore.fromIntent(first).optString("deviceScope"));
    }

    @Test
    public void stopRemovesOldCompletionAndLegacyThreadNotificationsImmediately() {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        Bundle extras = new Bundle(); extras.putString("deviceScope", "device-a");
        Notification completion = new NotificationCompat.Builder(context, CodexNotificationChannels.COMPLETIONS)
                .setSmallIcon(android.R.drawable.ic_dialog_info).setGroup("codex-thread-thread").addExtras(extras).build();
        Notification legacy = new NotificationCompat.Builder(context, CodexNotificationChannels.COMPLETIONS)
                .setSmallIcon(android.R.drawable.ic_dialog_info).setGroup("codex-thread-legacy").build();
        manager.notify(501, completion); manager.notify(502, legacy);
        assertEquals(2, manager.getActiveNotifications().length);
        CodexBackgroundService.stop(context);
        assertTrue("Stopping a device must remove its delivered completion actions", manager.getActiveNotifications().length == 0);
    }

    @Test
    public void inactiveDeviceCannotPostOrCancelTheActiveDevicesNotification() {
        context.getSharedPreferences("codex_mobile_background_service", Context.MODE_PRIVATE).edit().putString("deviceScope", "device-b").commit();
        CodexBackgroundPlugin plugin = new CodexBackgroundPlugin() {
            @Override public Context getContext() { return context; }
        };
        RecordingCall oldPost = new RecordingCall(new JSObject().put("threadId", "thread").put("deviceScope", "device-a"));
        plugin.notifyCompletion(oldPost);
        assertEquals("DEVICE_SCOPE_MISMATCH", oldPost.rejectionCode);
        RecordingCall activePost = new RecordingCall(new JSObject().put("threadId", "thread").put("deviceScope", "device-b").put("notificationId", 888));
        plugin.notifyCompletion(activePost);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        assertEquals(1, manager.getActiveNotifications().length);
        assertEquals("device-b", manager.getActiveNotifications()[0].getNotification().extras.getString("deviceScope"));
        RecordingCall oldCancel = new RecordingCall(new JSObject().put("notificationId", 888).put("deviceScope", "device-a"));
        plugin.cancelNotification(oldCancel);
        assertEquals("DEVICE_SCOPE_MISMATCH", oldCancel.rejectionCode);
        assertEquals(1, manager.getActiveNotifications().length);
        RecordingCall activeCancel = new RecordingCall(new JSObject().put("notificationId", 888).put("deviceScope", "device-b"));
        plugin.cancelNotification(activeCancel);
        assertEquals(0, manager.getActiveNotifications().length);
    }

    @Test
    public void oldSocketCallbacksAreInvalidAsSoonAsTheConfiguredDeviceChanges() throws Exception {
        context.getSharedPreferences("codex_mobile_background_service", Context.MODE_PRIVATE).edit().putString("deviceScope", "device-a").commit();
        CodexBackgroundSocket socket = new CodexBackgroundSocket(context);
        WebSocket transport = new WebSocket() {
            public Request request() { return new Request.Builder().url("https://example.invalid").build(); }
            public long queueSize() { return 0; }
            public boolean send(String value) { return true; }
            public boolean send(ByteString value) { return true; }
            public boolean close(int code, String reason) { return true; }
            public void cancel() {}
        };
        set(socket, "socket", transport); set(socket, "stopped", false); set(socket, "socketEpoch", 7L);
        Method current = CodexBackgroundSocket.class.getDeclaredMethod("isCurrent", WebSocket.class, long.class);
        current.setAccessible(true);
        assertEquals(true, current.invoke(socket, transport, 7L));
        context.getSharedPreferences("codex_mobile_background_service", Context.MODE_PRIVATE).edit().putString("deviceScope", "device-b").commit();
        assertFalse("Old callbacks must be rejected before the queued service switch runs", (Boolean) current.invoke(socket, transport, 7L));
    }

    private static void set(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name); field.setAccessible(true); field.set(target, value);
    }

    private static final class RecordingCall extends PluginCall {
        String rejectionCode;
        RecordingCall(JSObject data) { super(null, "CodexBackground", "test", "test", data); }
        @Override public void resolve() {}
        @Override public void resolve(JSObject result) {}
        @Override public void reject(String message, String code) { rejectionCode = code; }
    }
}
