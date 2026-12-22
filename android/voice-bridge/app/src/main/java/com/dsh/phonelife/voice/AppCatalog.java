package com.dsh.phonelife.voice;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import org.json.JSONArray;
import org.json.JSONObject;

/** Application metadata only, reached after the existing provider shell-UID check. */
final class AppCatalog {
    private AppCatalog() { }
    static JSONObject labels(Context context, JSONObject input) throws Exception {
        JSONArray packages = input.getJSONArray("packages");
        if (packages.length() > 200) throw new IllegalArgumentException();
        PackageManager manager = context.getPackageManager();
        JSONArray items = new JSONArray();
        for (int i = 0; i < packages.length(); i++) {
            String name = packages.getString(i);
            if (!name.matches("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)+")) throw new IllegalArgumentException();
            JSONObject item = new JSONObject().put("package", name);
            try {
                ApplicationInfo info = manager.getApplicationInfo(name, 0);
                CharSequence label = manager.getApplicationLabel(info);
                item.put("label", label.toString()).put("labelStatus", "available");
            } catch (PackageManager.NameNotFoundException exception) {
                item.put("label", name).put("labelStatus", "unavailable");
            }
            items.put(item);
        }
        return new JSONObject().put("status", "completed").put("items", items);
    }
}
