/**
 * Configuration types and defaults for dsh-wechat.
 */
export interface WeChatDSHConfig {
    /** WeChat iLink gateway base URL. */
    baseUrl: string;
    /** WeChat CDN base URL (media upload/download). */
    cdnBaseUrl: string;
    /** iLink bot type. */
    botType: string;
    /** Storage directory (token, sync-buf, session mapping). */
    storageDir: string;
    /** Working directory for newly created DSH sessions. */
    cwd: string;
    /** WeChat single-message length limit (chars). */
    textChunkLimit: number;
    /** Soft timeout for question/permission cards (ms). */
    cardTimeoutMs: number;
    /** Cross-session decision push (full permission/question cards of non-current sessions). Default off. */
    crossSessionNotify: boolean;
    /**
     * Background-task completion/error notices for non-current sessions.
     * Independent of `crossSessionNotify` (which now only gates decision
     * cards); default off so only decision cards reach WeChat unless enabled.
     */
    notifyTaskEvents: boolean;
    /**
     * Silent mode: only send the final text of each turn. Global, survives
     * re-scan (which clears per-user `state.json`). Default off.
     */
    silent: boolean;
    /** Inject the WeChat surface prompt while the last user message came from WeChat. Default off. */
    surfacePromptEnabled: boolean;
    /** Runtime-context text injected for WeChat-driven turns (edited from the settings page). */
    surfacePrompt: string;
}
/** Default WeChat surface prompt — injected as a runtime-context snapshot. */
export declare const DEFAULT_SURFACE_PROMPT = "\u4F60\u6B63\u5728\u901A\u8FC7\u5FAE\u4FE1(WeChat)\u4E0E\u7528\u6237\u804A\u5929\u3002\u56DE\u590D\u4F1A\u53D1\u9001\u5230\u5FAE\u4FE1\uFF0C\u8BF7\u4F7F\u7528\u9002\u5408\u5FAE\u4FE1\u9605\u8BFB\u7684\u683C\u5F0F\uFF08\u7EAF\u6587\u672C\u3001\u9002\u5EA6\u4F7F\u7528 emoji\u3001\u907F\u514D\u8FC7\u957F\u7684\u8868\u683C\uFF09\u3002";
export declare function defaultStorageDir(): string;
export declare function defaultConfig(): WeChatDSHConfig;
//# sourceMappingURL=config.d.ts.map