package dev.codexmobile.remote;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.service.notification.StatusBarNotification;

/** Source checks share the service monitor with switching, posting and cancellation. */
final class CodexDeviceNotifications {
    private CodexDeviceNotifications() {}

    static boolean accepts(Context context, String deviceScope) {
        return deviceScope != null && !deviceScope.isEmpty()
                && deviceScope.equals(CodexBackgroundService.currentDeviceScope(context));
    }

    static void cancelOwned(Context context, String deviceScope) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        for (StatusBarNotification delivered : manager.getActiveNotifications()) {
            Notification notification = delivered.getNotification();
            String source = notification.extras.getString(NotificationActionStore.EXTRA_DEVICE_SCOPE, "");
            String group = notification.getGroup();
            boolean legacyThread = source.isEmpty() && group != null && group.startsWith("codex-thread-");
            if (legacyThread || (!source.isEmpty() && (deviceScope == null || source.equals(deviceScope)))) {
                manager.cancel(delivered.getTag(), delivered.getId());
            }
        }
    }
}
