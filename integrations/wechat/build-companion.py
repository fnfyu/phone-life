"""Reproduce the companion from the audited installed 0.9.6 source; never reads user data."""
from pathlib import Path
import os, shutil, json, hashlib
ROOT = Path(__file__).resolve().parent
UP = Path(os.environ.get('DSH_WECHAT_UPSTREAM') or (Path.home() / '.dsh' / 'profiles' / 'desktop' / 'node_modules' / 'dsh-wechat'))
OUT = ROOT / 'companion'
OUT.mkdir(exist_ok=True)
for name in ['dist', 'resources']:
    shutil.copytree(UP/name, OUT/name, dirs_exist_ok=True)
for name in ['LICENSE', 'README.md', 'package.json', 'cordis.patch.yml']:
    shutil.copy2(UP/name, OUT/name)
# Keep a verbatim source snapshot and its license separately from the modified distribution.
shutil.copytree(UP/'dist', ROOT/'vendor'/'dsh-wechat-0.9.6'/'dist', dirs_exist_ok=True)
for name in ['LICENSE','README.md','package.json','cordis.patch.yml']:
    shutil.copy2(UP/name, ROOT/'vendor'/'dsh-wechat-0.9.6'/name)
manifest = {str(p.relative_to(UP)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest() for p in (UP/'dist').rglob('*') if p.is_file()}
(ROOT/'vendor'/'dsh-wechat-0.9.6'/'SHA256.json').write_text(json.dumps(manifest,indent=2)+'\n', encoding='utf8')
def patch(name, old, new):
    p=OUT/name
    text=p.read_text(encoding='utf8')
    assert old in text, (name,old)
    p.write_text(text.replace(old,new),encoding='utf8')
pkg=json.loads((OUT/'package.json').read_text())
pkg.update(name='dsh-wechat',version='0.9.6-phone-life.1',description='Strict session-bound Phone Life replacement derived from dsh-wechat 0.9.6')
pkg['scripts']={}
pkg['files'].append('PHONE-LIFE.md')
pkg['peerDependencies']={'@deepseek-ai/cordis':'~4.0.4'}
pkg['devDependencies']={'@deepseek-ai/cordis':'~4.0.4'}
(OUT/'package.json').write_text(json.dumps(pkg,indent=2)+'\n',encoding='utf8')
# Same package/bundle name: explicit user replacement, never co-install a second poller.
patch('dist/index.js','import { WeChatDSHBridge }', 'import { Service } from "@deepseek-ai/cordis";\nimport { WeChatDSHBridge }')
patch('dist/index.js','const bridge = new WeChatDSHBridge(context, config, undefined, configStore);', '''const bridge = new WeChatDSHBridge(context, config, undefined, configStore);
    const strictRecipients = new Service(context, "wechatStrictRecipients");
    Object.assign(strictRecipients, {
        version: 1,
        toolName: "send_wechat",
        bindings(agentId) {
            if (typeof agentId !== "string" || !agentId) return [];
            return bridge.state.all()
                .filter(user => user.sessionId === agentId)
                .map(user => ({ recipientId: user.userId, sessionId: user.sessionId }));
        },
    });''')
patch('dist/index.js','otherwise it goes to the first known WeChat user (single-user deployments are the norm). ', 'unbound sessions are refused. expected_recipient_id and strict_bound=true are mandatory. ')
patch('dist/index.js','properties: {\n                        text:', 'required: ["expected_recipient_id", "strict_bound"],\n                    properties: {\n                        expected_recipient_id: { type: "string", minLength: 1 },\n                        strict_bound: { type: "boolean", const: true },\n                        text:')
patch('dist/bridge/bridge.js','import fs from "node:fs";', 'import { captureRecipient, verifyRecipient, isRecipientError } from "../strict-recipient.js";\nimport fs from "node:fs";')
patch('dist/bridge/bridge.js','const user = this.resolveUserForAgent(agentId);\n        if (!user)', '''let recipientGuard;
        try { recipientGuard = captureRecipient(this, agentId, args); }
        catch (err) { return { ok: false, message: err.message }; }
        const user = this.userForAgent(agentId);
        if (!user)''')
patch('dist/bridge/bridge.js','{ kind: "file", filePath, fileName });','{ kind: "file", filePath, fileName, recipientGuard });')
patch('dist/bridge/bridge.js','{ kind: "text", text: segment });','{ kind: "text", text: segment, recipientGuard });') # only tool occurrence
# Above also matches sendReply park branch: fix accidental guard there.
patch('dist/bridge/bridge.js','this.parkOutbound(userId, { kind: "text", text: segment, recipientGuard });','this.parkOutbound(userId, { kind: "text", text: segment });')
patch('dist/bridge/bridge.js','const parkOnError = opts?.parkOnError !== false;\n        const token = this.token;', '''const parkOnError = opts?.parkOnError !== false;
        try { verifyRecipient(this, userId, item.recipientGuard); }
        catch { return "failed"; }
        const token = this.token;''')
patch('dist/bridge/bridge.js','const count = this.wechatMsgCount;', '''try { verifyRecipient(this, userId, item.recipientGuard); }
        catch { return "failed"; }
        const beforeFetch = () => verifyRecipient(this, userId, item.recipientGuard);
        const count = this.wechatMsgCount;''')
patch('dist/bridge/bridge.js','                    contextToken,\n', '                    contextToken,\n                    beforeFetch,\n')
patch('dist/bridge/bridge.js','this.log(`outbound send error (${item.kind}): ${String(err)}`);', 'if (isRecipientError(err)) return "failed";\n            this.log(`outbound send error (${item.kind}): ${String(err)}`);')
patch('dist/bridge/bridge.js','const msg = cache[index];', '''const msg = cache[index];
            try { verifyRecipient(this, userId, msg.recipientGuard); }
            catch { dropped++; this.outboundCache.shift(); this.persistOutboundState(userId); continue; }
            const beforeFetch = () => verifyRecipient(this, userId, msg.recipientGuard);''')
patch('dist/bridge/bridge.js','contextToken: this.wireContextToken ?? undefined,','contextToken: this.wireContextToken ?? undefined,\n                        beforeFetch,')
patch('dist/bridge/bridge.js','this.log(`flush send error: ${String(err)}`);', '''if (isRecipientError(err)) {
                    dropped++; this.outboundCache.shift(); this.persistOutboundState(userId); continue;
                }
                this.log(`flush send error: ${String(err)}`);''')
# Preserve guards durably; malformed guard fails closed rather than becoming an unguarded item.
patch('dist/state.js','text: candidate.text }','text: candidate.text, ...(Object.hasOwn(candidate, "recipientGuard") ? { recipientGuard: candidate.recipientGuard } : {}) }')
patch('dist/state.js','fileName: candidate.fileName }','fileName: candidate.fileName, ...(Object.hasOwn(candidate, "recipientGuard") ? { recipientGuard: candidate.recipientGuard } : {}) }')
# Final validation is synchronous immediately before each HTTP fetch, including retries.
patch('dist/weixin/api.js','const res = await fetch(url, {\n                method:', 'options?.beforeFetch?.();\n            const res = await fetch(url, {\n                method:')
patch('dist/weixin/api.js','{ retries: params.retries ?? 2 }','{ retries: params.retries ?? 2, beforeFetch: params.beforeFetch }')
patch('dist/weixin/send.js','retries: opts.retries ?? 2,','retries: opts.retries ?? 2,\n        beforeFetch: opts.beforeFetch,')
patch('dist/weixin/api.js','"ilink/bot/getuploadurl", params.body, params.token);','"ilink/bot/getuploadurl", params.body, params.token, undefined, { beforeFetch: params.beforeFetch });')
patch('dist/weixin/send.js','const uploadResp = await getUploadUrl({','opts.beforeFetch?.();\n    const uploadResp = await getUploadUrl({\n        beforeFetch: opts.beforeFetch,')
patch('dist/weixin/send.js','const encryptQueryParam = await uploadToCdn({','opts.beforeFetch?.();\n    const encryptQueryParam = await uploadToCdn({')
patch('dist/index.js','bridge.handleSendWeChat(exec.agent?.id ?? "", args);','bridge.handleSendWeChat(exec.agent?.id ?? "", args, exec.signal);')
patch('dist/bridge/bridge.js','async handleSendWeChat(agentId, args) {','async handleSendWeChat(agentId, args, signal) {\n        if (signal?.aborted) return { ok: false, message: "send_wechat cancelled before dispatch" };')
patch('dist/bridge/bridge.js','fileName, recipientGuard });','fileName, recipientGuard }, { signal });')
patch('dist/bridge/bridge.js','text: segment, recipientGuard });','text: segment, recipientGuard }, { signal });')
patch('dist/bridge/bridge.js','verifyRecipient(this, userId, item.recipientGuard);','verifyRecipient(this, userId, item.recipientGuard); if (opts?.signal?.aborted) throw Object.assign(new Error("send_wechat cancelled"), { code: "STRICT_RECIPIENT_REJECTED" });')
patch('dist/bridge/bridge.js','const beforeFetch = () => verifyRecipient(this, userId, item.recipientGuard);','const beforeFetch = () => { verifyRecipient(this, userId, item.recipientGuard); if (opts?.signal?.aborted) throw Object.assign(new Error("send_wechat cancelled"), { code: "STRICT_RECIPIENT_REJECTED" }); };')
patch('dist/bridge/bridge.js','                    beforeFetch,\n', '                    beforeFetch,\n                    abortSignal: opts?.signal,\n')
patch('dist/weixin/send.js','beforeFetch: opts.beforeFetch,','beforeFetch: opts.beforeFetch,\n        abortSignal: opts.abortSignal,')
patch('dist/weixin/api.js','beforeFetch: params.beforeFetch }','beforeFetch: params.beforeFetch, abortSignal: params.abortSignal }')
patch('dist/weixin/api.js','if (err.name === "AbortError") {','if (err.name === "AbortError") {\n                if (endpoint !== "ilink/bot/getupdates") throw Object.assign(err, { code: "STRICT_RECIPIENT_REJECTED" });')
shutil.copy2(ROOT/'strict-recipient.js',OUT/'dist'/'strict-recipient.js')
shutil.copy2(ROOT/'README.md',OUT/'PHONE-LIFE.md')
print('Built companion from dsh-wechat 0.9.6; installed host unchanged.')
