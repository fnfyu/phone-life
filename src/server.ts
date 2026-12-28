import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApplication, type ApplicationOptions } from './index.js';
import { redact } from './store.js';

export async function startServer(options: ApplicationOptions & { port?: number } = {}) {
  const port = options.port ?? 19878;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('端口须为0至65535的整数');
  let app: ReturnType<typeof createApplication> | undefined;
  const requests = new Set<AbortController>();
  const files: Record<string, [string, string]> = {
    '/': ['../web/index.html', 'text/html; charset=utf-8'],
    '/app.js': ['../web/app.js', 'text/javascript; charset=utf-8'],
  };
  let origin = '';
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    const reply = (status: number, value: unknown) => {
      if (!res.destroyed) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(value));
      }
    };
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin)
    ) {
      reply(403, { ok: false, error: { message: '只接受本机应用页面请求' } });
      return;
    }
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, origin);
    const path = parsedUrl.pathname;
    if (req.method === 'GET' && path === '/health') {
      if (!app) {
        reply(503, { ok: false, ready: false });
      } else {
        reply(200, { ok: true, ready: true });
      }
      return;
    }
    if (req.method === 'GET' && path === '/pet') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="zh-CN" style="background:transparent">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Phone Life · 伴侣挂件</title>
<style>html,body,#root{width:100%;height:100%;margin:0;padding:0;background:transparent!important;overflow:hidden}</style>
</head>
<body style="background:transparent">
<div id="root"></div>
<script type="module" src="/app.js"></script>
</body>
</html>`);
      return;
    }
    if (req.method === 'GET' && files[path]) {
      try {
        const [file, type] = files[path];
        const data = await readFile(fileURLToPath(new URL(file, import.meta.url)));
        res.writeHead(200, { 'Content-Type': type });
        res.end(data);
      } catch {
        reply(503, { ok: false, error: { message: 'GUI 尚未构建，请运行 pnpm build' } });
      }
      return;
    }
    const memoryRequest = /^\/memory-api\/[a-z][a-z-]*$/.test(path);
    if (req.method !== 'POST' || (!memoryRequest && !/^\/api\/[a-z][a-z-]*$/.test(path))) {
      reply(404, { ok: false, error: { message: '接口不存在' } });
      return;
    }
    if (
      (!memoryRequest && req.headers['x-phone-life'] !== '1') ||
      req.headers['content-type']?.split(';')[0] !== 'application/json'
    ) {
      reply(403, { ok: false, error: { message: '请求格式无效' } });
      return;
    }
    const abort = new AbortController();
    requests.add(abort);
    const cancel = () => {
      if (!res.writableEnded) abort.abort(new Error('应用请求已取消'));
    };
    req.on('aborted', cancel);
    res.on('close', cancel);
    try {
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 23 * 1024 * 1024) {
          reply(413, { ok: false, error: { message: '请求超过大小上限' } });
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        reply(400, { ok: false, error: { message: '请求不是有效 JSON' } });
        return;
      }
      if (!app) {
        reply(503, { ok: false, error: { message: '服务正在初始化，请稍候' } });
        return;
      }
      if (memoryRequest) {
        const token =
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization.replace(/^Bearer /, '')
            : '';
        try {
          reply(200, await app.memoryRpc(path.slice(12), payload, abort.signal, token));
        } catch (error) {
          reply(403, { ok: false, error: { message: redact(String(error)) } });
        }
      } else reply(200, await app.rpc(path.slice(5), payload, abort.signal));
    } catch (e) {
      reply(500, { ok: false, error: { message: redact(String(e)) } });
    } finally {
      requests.delete(abort);
      req.off('aborted', cancel);
      res.off('close', cancel);
    }
  });
  server.requestTimeout = 360000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法读取本机监听地址');
  origin = `http://127.0.0.1:${address.port}`;
  try {
    app = createApplication(options);
  } catch (e) {
    server.close();
    throw e;
  }
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      const stopped = new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
      for (const request of requests) request.abort(new Error('Phone Life 已关闭'));
      server.closeAllConnections();
      try {
        if (app) await app.dispose();
      } finally {
        await stopped;
      }
    })());
  return { url: origin, app, close };
}
