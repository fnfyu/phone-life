import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export interface JsonPostResult {
  status: number;
  body: string;
  proxyUsed: boolean;
  contentType?: string;
  firstChunkMs?: number;
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_BYTES = 8 * 1024;
const PRE_TLS_DISCONNECT_RE = /before secure TLS connection was established/i;

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function matchesNoProxy(target: URL, noProxyRaw: string | undefined): boolean {
  if (!noProxyRaw) return false;
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  for (const raw of noProxyRaw.split(',')) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const colon = entry.lastIndexOf(':');
    const hasPort = colon > 0 && !entry.includes(']') && /^\d+$/.test(entry.slice(colon + 1));
    const entryHost = (hasPort ? entry.slice(0, colon) : entry).replace(/^\./, '');
    const entryPort = hasPort ? entry.slice(colon + 1) : undefined;
    if (entryPort && entryPort !== port) continue;
    if (host === entryHost || host.endsWith('.' + entryHost)) return true;
  }
  return false;
}

export function resolveProxyUrl(
  target: URL,
  explicitProxyUrl?: string,
  env: NodeJS.ProcessEnv = process.env,
): URL | undefined {
  if (isLoopbackHost(target.hostname)) return undefined;
  const trimmed = explicitProxyUrl?.trim();
  if (trimmed) return new URL(trimmed);
  if (matchesNoProxy(target, env.NO_PROXY ?? env.no_proxy)) return undefined;
  const candidates =
    target.protocol === 'https:'
      ? [env.HTTPS_PROXY, env.https_proxy, env.ALL_PROXY, env.all_proxy]
      : [env.HTTP_PROXY, env.http_proxy, env.ALL_PROXY, env.all_proxy];
  for (const raw of candidates) {
    const value = raw?.trim();
    if (!value) continue;
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed;
    } catch {
      continue;
    }
  }
  return undefined;
}

function proxyAuthHeader(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const creds = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return 'Basic ' + Buffer.from(creds, 'utf8').toString('base64');
}

function readNodeResponse(
  res: http.IncomingMessage,
  signal: AbortSignal,
  startedAt: number,
  onChunk?: (text: string) => void,
): Promise<{ status: number; body: string; contentType?: string; firstChunkMs?: number }> {
  return new Promise((resolve, reject) => {
    const status = res.statusCode ?? 0;
    const rawCt = res.headers['content-type'];
    const contentType = Array.isArray(rawCt) ? rawCt[0] : rawCt;
    const limit = status >= 200 && status < 300 ? MAX_RESPONSE_BYTES : MAX_ERROR_BYTES;
    const chunks: Buffer[] = [];
    let size = 0;
    let firstChunkMs: number | undefined;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve({ status, body: Buffer.concat(chunks).toString('utf8'), contentType, firstChunkMs });
    };
    const onAbort = () => {
      res.destroy();
      finish(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    res.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (firstChunkMs === undefined && buf.length > 0) firstChunkMs = performance.now() - startedAt;
      size += buf.length;
      if (size > limit) {
        if (status >= 200 && status < 300) {
          res.destroy();
          finish(Object.assign(new Error('模型响应超过2 MiB'), { code: 'RESPONSE_TOO_LARGE' }));
        } else {
          chunks.push(buf.subarray(0, Math.max(0, limit - (size - buf.length))));
          res.destroy();
          finish();
        }
        return;
      }
      chunks.push(buf);
      if (onChunk && status >= 200 && status < 300) onChunk(buf.toString('utf8'));
    });
    res.on('end', () => finish());
    res.on('error', (err) => finish(err));
  });
}

async function postViaProxy(
  target: URL,
  proxy: URL,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  startedAt: number,
  onChunk?: (text: string) => void,
): Promise<JsonPostResult> {
  const payload = Buffer.from(body, 'utf8');
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
  const auth = proxyAuthHeader(proxy);
  const proxyClient = proxy.protocol === 'https:' ? https : http;

  if (target.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err?: unknown, value?: JsonPostResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(value!);
      };
      const req = proxyClient.request(
        {
          hostname: proxy.hostname,
          port: proxyPort,
          method: 'POST',
          path: target.href,
          agent: false,
          headers: {
            ...headers,
            Host: target.host,
            'Content-Length': String(payload.length),
            ...(auth ? { 'Proxy-Authorization': auth } : {}),
          },
        },
        (res) => {
          readNodeResponse(res, signal, startedAt, onChunk).then(
            (r) => done(undefined, { ...r, proxyUsed: true }),
            (err) => done(err),
          );
        },
      );
      req.setTimeout(0);
      const onAbort = () => {
        req.destroy();
        done(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('error', (err) => done(err));
      req.end(payload);
    });
  }

  const targetPort = Number(target.port) || 443;
  const authority = `${target.hostname}:${targetPort}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeSocket: import('node:net').Socket | undefined;
    let activeReq: http.ClientRequest | undefined;
    const done = (err?: unknown, value?: JsonPostResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value!);
    };
    const connectReq = proxyClient.request({
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      agent: false,
      headers: {
        Host: authority,
        ...(auth ? { 'Proxy-Authorization': auth } : {}),
      },
    });
    const onAbort = () => {
      connectReq.destroy();
      activeReq?.destroy();
      activeSocket?.destroy();
      done(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    connectReq.on('error', (err) => done(err));
    connectReq.on('connect', (res, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      activeSocket = socket;
      socket.on('error', (err) => {
        activeReq?.destroy();
        socket.destroy();
        done(err);
      });
      if (res.statusCode !== 200) {
        socket.destroy();
        done(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode ?? 0}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname });
      activeSocket = tlsSocket;
      tlsSocket.on('error', (err) => {
        activeReq?.destroy();
        tlsSocket.destroy();
        done(err);
      });
      const req = https.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: target.pathname,
          method: 'POST',
          agent: false,
          createConnection: () => tlsSocket,
          headers: {
            ...headers,
            Host: target.host,
            'Content-Length': String(payload.length),
          },
        },
        (httpRes) => {
          readNodeResponse(httpRes, signal, startedAt, onChunk).then(
            (r) => done(undefined, { ...r, proxyUsed: true }),
            (err) => done(err),
          );
        },
      );
      activeReq = req;
      req.setTimeout(0);
      req.on('error', (err) => done(err));
      req.end(payload);
    });
    connectReq.end();
  });
}

// 直连使用 Node 原生 http/https，绕开 undici fetch 默认 5 分钟 headersTimeout/bodyTimeout 限制，
// 让模型连接超时完全由上层 AbortSignal.timeout(p.timeoutMs) 精确控制（支持 7–10 分钟慢思考模型）。
function postDirectNode(
  target: URL,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  startedAt: number,
  onChunk?: (text: string) => void,
): Promise<JsonPostResult> {
  const payload = Buffer.from(body, 'utf8');
  const client = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err?: unknown, value?: JsonPostResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value!);
    };
    const req = client.request(
      target,
      {
        method: 'POST',
        agent: false,
        headers: {
          ...headers,
          'Content-Length': String(payload.length),
        },
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          done(new Error(`拒绝重定向响应（HTTP ${res.statusCode}）`));
          return;
        }
        readNodeResponse(res, signal, startedAt, onChunk).then(
          (r) => done(undefined, { ...r, proxyUsed: false }),
          (err) => done(err),
        );
      },
    );
    req.setTimeout(0);
    const onAbort = () => {
      req.destroy();
      done(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => done(err));
    req.end(payload);
  });
}

export async function postJson(
  target: URL,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  explicitProxyUrl?: string,
  onChunk?: (text: string) => void,
): Promise<JsonPostResult> {
  const proxy = resolveProxyUrl(target, explicitProxyUrl);
  const attempt = () => {
    const startedAt = performance.now();
    return proxy
      ? postViaProxy(target, proxy, headers, body, signal, startedAt, onChunk)
      : postDirectNode(target, headers, body, signal, startedAt, onChunk);
  };
  try {
    return await attempt();
  } catch (err) {
    // TLS handshake failure occurs before any HTTP request bytes are sent, so one fresh-socket retry is safe.
    if (signal.aborted || !PRE_TLS_DISCONNECT_RE.test(String((err as Error)?.message ?? err))) {
      throw err;
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 200);
      const onAbort = () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error('aborted'));
      };
      if (signal.aborted) {
        clearTimeout(t);
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return attempt();
  }
}
