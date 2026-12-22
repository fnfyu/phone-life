package com.dsh.phonelife.voice;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Validated source selection, independent of Android extras, permissions and journal storage. */
final class NotificationSourcePolicy {
    private static final Set<String> EXCLUDED = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "android", "com.dsh.phonelife.voice", "com.android.systemui", "com.android.settings",
        "com.android.permissioncontroller", "com.google.android.permissioncontroller",
        "com.android.packageinstaller", "com.google.android.packageinstaller", "com.vivo.permissionmanager",
        "com.google.android.apps.authenticator2", "com.azure.authenticator")));
    final boolean all;
    final List<String> packages;
    NotificationSourcePolicy(boolean all, Collection<String> selected) {
        if (selected == null || selected.size() > 64 || (all && !selected.isEmpty())) throw new IllegalArgumentException("invalid source count");
        ArrayList<String> valid = new ArrayList<>();
        for (String value : selected) {
            if (!validPackage(value) || EXCLUDED.contains(value) || valid.contains(value)) throw new IllegalArgumentException("invalid notification source");
            valid.add(value);
        }
        this.all = all; packages = Collections.unmodifiableList(valid);
    }
    static NotificationSourcePolicy defaults() { return new NotificationSourcePolicy(false, Arrays.asList("com.tencent.mobileqq", "com.tencent.mm")); }
    static boolean validPackage(String value) { return value != null && value.length() <= 255 && value.matches("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+"); }
    boolean accepts(String value, String ownPackage) {
        return validPackage(value) && !value.equals(ownPackage) && !EXCLUDED.contains(value) && (all || packages.contains(value));
    }
}
