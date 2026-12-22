package com.dsh.phonelife.voice;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/** No retroactive scraping: only eligible new posted notifications after explicit opt-in. */
public final class PhoneLifeNotificationService extends NotificationListenerService {
    @Override public void onListenerConnected() { BridgeNotifications.connected = true; }
    @Override public void onListenerDisconnected() {
        BridgeNotifications.connected = false;
        try { if (!BridgeNotifications.granted(this)) BridgeNotifications.clear(this); } catch (RuntimeException ignored) { }
    }
    @Override public void onNotificationPosted(StatusBarNotification notification) { try { BridgeNotifications.posted(this, notification); } catch (RuntimeException ignored) { } }
    @Override public void onDestroy() { BridgeNotifications.connected = false; super.onDestroy(); }
}
