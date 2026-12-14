package com.cettek.peyk;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.Collections;

final class AnswerNotifications {
    static final int REQUEST = 42;
    private final Activity activity;
    private final NotificationManager manager;
    private JavaScriptReplyProxy waiting;

    AnswerNotifications(Activity activity, PeykView view) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
        if (FirebaseApp.getApps(activity).isEmpty()
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        manager.createNotificationChannel(new NotificationChannel("peyk_answers",
                activity.getString(R.string.notification_channel_answers),
                NotificationManager.IMPORTANCE_DEFAULT));
        WebViewCompat.addWebMessageListener(view, "peykNotifications",
            Collections.singleton(PeykView.ORIGIN.toString()), (web, message, origin, mainFrame, reply) -> {
                if (!mainFrame) return;
                String action = message.getData();
                if ("status".equals(action)) {
                    reply.postMessage(enabled() ? "enabled" : "blocked");
                } else if ("enable".equals(action) && Build.VERSION.SDK_INT >= 33
                        && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            != PackageManager.PERMISSION_GRANTED) {
                    if (waiting != null) { reply.postMessage("blocked"); return; }
                    waiting = reply;
                    activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
                } else if ("enable".equals(action) || "token".equals(action)) {
                    token(reply, "enable".equals(action));
                }
            });
    }

    private boolean enabled() {
        return manager.areNotificationsEnabled()
            && manager.getNotificationChannel("peyk_answers").getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    void permissionResult() {
        if (waiting != null) token(waiting, true);
        waiting = null;
    }

    private void token(JavaScriptReplyProxy reply, boolean requirePermission) {
        if (requirePermission && !enabled()) { reply.postMessage("blocked"); return; }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!activity.isDestroyed()) reply.postMessage(task.isSuccessful() ? task.getResult() : "unavailable");
        });
    }
}
