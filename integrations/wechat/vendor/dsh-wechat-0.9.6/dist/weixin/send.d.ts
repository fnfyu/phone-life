/**
 * Send messages via WeChat iLink API.
 * Ported from wechat-opencode (MIT) — https://github.com/pan17/wechat-opencode
 */
export interface WeixinSendOpts {
    baseUrl: string;
    token?: string;
    contextToken?: string;
    /**
     * Number of retries on transient network failures for the underlying
     * `sendMessage` API call. Default: 2 (3 total attempts). Set to 0 to
     * disable retry for paths that are already best-effort.
     */
    retries?: number;
}
export declare function sendTextMessage(to: string, text: string, opts: WeixinSendOpts): Promise<string>;
export interface SendMediaOpts extends WeixinSendOpts {
    cdnBaseUrl: string;
    fileName?: string;
    mimeType?: string;
    thumbBuffer?: Buffer;
}
/**
 * Send a media message (image/file/video/voice) to a WeChat user.
 *
 * Flow:
 * 1. Generate 16-byte AES key
 * 2. Call getUploadUrl with AES key (server encrypts upload_param with it)
 * 3. Encrypt file content with AES-128-ECB
 * 4. Upload encrypted content to CDN using server-returned upload_param
 * 5. Send message with CDN media reference
 */
export declare function sendMediaMessage(to: string, mediaType: 1 | 2 | 3 | 4, // IMAGE=1, VIDEO=2, FILE=3, VOICE=4
buffer: Buffer, opts: SendMediaOpts): Promise<string>;
/**
 * Replace unpaired UTF-16 surrogates. iLink `sendmessage` rejects them with
 * `ret=-1 invalid request`; a truncated emoji in `/status` is the usual source.
 */
export declare function sanitizeWeChatText(text: string): string;
/**
 * Split text into segments of max length, respecting line breaks where possible.
 */
export declare function splitText(text: string, maxLen: number): string[];
//# sourceMappingURL=send.d.ts.map