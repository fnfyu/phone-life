/**
 * Editable WeChat configuration, persisted to `~/.dsh-wechat/config.json`.
 *
 * Merge order (later wins): built-in defaults ← composition `config:` block
 * ← config.json (edited from the Settings page).
 */
import fs from "node:fs";
import path from "node:path";
export const EDITABLE_KEYS = [
    "baseUrl",
    "cdnBaseUrl",
    "botType",
    "cwd",
    "textChunkLimit",
    "cardTimeoutMs",
    "crossSessionNotify",
    "notifyTaskEvents",
    "silent",
    "surfacePromptEnabled",
    "surfacePrompt",
];
export class ConfigStore {
    filePath;
    overrides = {};
    constructor(storageDir) {
        this.filePath = path.join(storageDir, "config.json");
        this.overrides = this.load();
    }
    load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
                if (parsed && typeof parsed === "object")
                    return parsed;
            }
        }
        catch {
            // fall through to defaults
        }
        return {};
    }
    save() {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.writeFileSync(this.filePath, JSON.stringify(this.overrides, null, 2), "utf-8");
    }
    /** Resolve the effective config: composition defaults overridden by stored values. */
    resolve(base) {
        const out = { ...base };
        for (const key of EDITABLE_KEYS) {
            const value = this.overrides[key];
            if (value !== undefined) {
                out[key] = value;
            }
        }
        return out;
    }
    /** Apply a patch and persist it. Returns the new effective overrides. */
    update(patch) {
        for (const [key, value] of Object.entries(patch)) {
            if (value === undefined)
                continue;
            if (!EDITABLE_KEYS.includes(key))
                continue;
            if ((key === "surfacePromptEnabled" || key === "silent" || key === "crossSessionNotify" || key === "notifyTaskEvents") && typeof value !== "boolean")
                continue;
            if (key === "surfacePrompt" && typeof value !== "string")
                continue;
            this.overrides[key] = value;
        }
        this.save();
        return { ...this.overrides };
    }
    /** The raw stored overrides (for display in the settings page). */
    stored() {
        return { ...this.overrides };
    }
}
//# sourceMappingURL=config-store.js.map