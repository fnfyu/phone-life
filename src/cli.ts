import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type Server as NetServer } from 'node:net';
import { join, resolve } from 'node:path';
import { startServer } from './server.js';
import { defaultDataDirectory } from './index.js';

interface RuntimeInstanceRecord {
  pid: number;
  port: number;
  url: string;
  dataDirectory: string;
  pipePath: string;
  token: string;
  startedAt: string;
}

function runtimeRecordPath(dataDirectory: string): string {
  return join(dataDirectory, 'runtime-instance.json');
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EPERM');
  }
}

function removeRuntimeRecordIfOwned(filePath: string, ownerPid: number): void {
  try {
    if (!existsSync(filePath)) return;
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<RuntimeInstanceRecord>;
    if (raw.pid === ownerPid) rmSync(filePath, { force: true });
  } catch {
    /* ignore cleanup failure */
  }
}

function constantTimeMatch(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(actual, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

async function startControlPipe(
  dataDirectory: string,
  port: number,
  url: string,
  onShutdown: () => void,
): Promise<() => Promise<void>> {
  const token = randomBytes(24).toString('hex');
  const pipePath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\phone-life-ctl-${process.pid}-${token.slice(0, 8)}`
      : join(dataDirectory, `.phone-life-ctl-${process.pid}.sock`);
  if (process.platform !== 'win32' && existsSync(pipePath)) {
    rmSync(pipePath, { force: true });
  }

  let controlServer: NetServer | undefined;
  try {
    controlServer = createServer((socket) => {
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        buffer += chunk;
        if (buffer.length > 4096) {
          socket.destroy();
          return;
        }
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        const line = buffer.slice(0, newline).trim();
        let accepted = false;
        try {
          const message = JSON.parse(line) as { action?: unknown; token?: unknown };
          if (
            message.action === 'shutdown' &&
            typeof message.token === 'string' &&
            constantTimeMatch(token, message.token)
          ) {
            accepted = true;
          }
        } catch {
          accepted = false;
        }
        socket.end(JSON.stringify({ ok: accepted }) + '\n');
        if (accepted) onShutdown();
      });
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      controlServer!.once('error', rejectListen);
      controlServer!.listen(pipePath, () => {
        controlServer!.off('error', rejectListen);
        resolveListen();
      });
    });
    controlServer.unref();

    mkdirSync(dataDirectory, { recursive: true });
    const recordPath = runtimeRecordPath(dataDirectory);
    const record: RuntimeInstanceRecord = {
      pid: process.pid,
      port,
      url,
      dataDirectory,
      pipePath,
      token,
      startedAt: new Date().toISOString(),
    };
    writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });

    return async () => {
      removeRuntimeRecordIfOwned(recordPath, process.pid);
      if (controlServer) {
        await new Promise<void>((done) => controlServer!.close(() => done()));
        controlServer = undefined;
      }
      if (process.platform !== 'win32' && existsSync(pipePath)) {
        rmSync(pipePath, { force: true });
      }
    };
  } catch {
    if (controlServer) {
      try {
        controlServer.close();
      } catch {
        /* ignore */
      }
    }
    return async () => {};
  }
}

async function stopRunningInstance(dataDirectory: string): Promise<boolean> {
  const recordPath = runtimeRecordPath(dataDirectory);
  if (!existsSync(recordPath)) {
    console.log('未发现正在运行的 Phone Life 后端实例。');
    return false;
  }
  let record: RuntimeInstanceRecord;
  try {
    record = JSON.parse(readFileSync(recordPath, 'utf8')) as RuntimeInstanceRecord;
  } catch {
    rmSync(recordPath, { force: true });
    console.log('运行状态文件已损坏并已清理。');
    return false;
  }
  if (!isProcessAlive(record.pid)) {
    rmSync(recordPath, { force: true });
    console.log('Phone Life 后端已处于停止状态（已清理残留状态文件）。');
    return false;
  }

  const ack = await new Promise<boolean>((resolveAck) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolveAck(ok);
    };
    const socket = createConnection(record.pipePath);
    socket.setTimeout(3000, () => {
      socket.destroy();
      finish(false);
    });
    let reply = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => {
      socket.write(JSON.stringify({ action: 'shutdown', token: record.token }) + '\n');
    });
    socket.on('data', (chunk) => {
      reply += chunk;
      if (reply.includes('\n')) {
        try {
          const parsed = JSON.parse(reply.trim()) as { ok?: boolean };
          finish(parsed.ok === true);
        } catch {
          finish(false);
        }
        socket.end();
      }
    });
    socket.once('error', () => finish(false));
  });

  if (!ack) {
    throw new Error(`无法通过本机控制通道优雅停止 PID ${record.pid}。`);
  }

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (!isProcessAlive(record.pid)) {
      removeRuntimeRecordIfOwned(recordPath, record.pid);
      console.log(`Phone Life 后端已优雅停止（PID ${record.pid}）。`);
      return true;
    }
    await new Promise((done) => setTimeout(done, 120));
  }
  throw new Error(`等待 Phone Life 后端停止超时（PID ${record.pid}）。`);
}

try {
  const { values } = parseArgs({
    options: {
      port: { type: 'string' },
      data: { type: 'string' },
      open: { type: 'boolean' },
      stop: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('Phone Life: node lib/cli.js [--open] [--stop] [--port 19878] [--data DIRECTORY]');
  } else {
    if (existsSync('.env')) process.loadEnvFile('.env');
    const port = Number(values.port ?? process.env.PHONE_LIFE_PORT ?? 19878);
    const dataDirectory = resolve(values.data ?? defaultDataDirectory());

    if (values.stop) {
      await stopRunningInstance(dataDirectory);
    } else {
      let service: Awaited<ReturnType<typeof startServer>> | undefined;
      let url = `http://127.0.0.1:${port}`;
      try {
        service = await startServer({ port, dataDirectory });
        url = service.url;
        console.log(
          `Phone Life: ${url}\n数据目录: ${service.app.store.directory}\n按 Ctrl+C 退出。自主生活需在界面中启动。`,
        );
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && e.code === 'EADDRINUSE')) throw e;
        let running: any;
        try {
          const response = await fetch(url + '/api/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Phone-Life': '1' },
            body: '{}',
            signal: AbortSignal.timeout(3000),
          });
          if (response.ok) running = await response.json();
        } catch {}
        if (
          running?.ok !== true ||
          typeof running.value?.version !== 'string' ||
          typeof running.value?.notebook?.root !== 'string'
        )
          throw new Error(`端口 ${port} 已被其他程序占用或服务未响应，无法打开 Phone Life。`);
        const expected = resolve(dataDirectory, 'notebook'),
          actual = resolve(running.value.notebook.root);
        if (
          process.platform === 'win32'
            ? actual.toLowerCase() !== expected.toLowerCase()
            : actual !== expected
        )
          throw new Error(
            `端口 ${port} 上的 Phone Life 使用其他数据目录；请关闭该实例或选择其他端口。`,
          );
        console.log(`Phone Life 已在运行: ${url}\n数据目录: ${dataDirectory}`);
      }
      if (values.open) {
        const args =
          process.platform === 'win32'
            ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
            : process.platform === 'darwin'
              ? ['open', [url]]
              : ['xdg-open', [url]];
        const child = spawn(args[0] as string, args[1] as string[], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.on('error', () => console.log('请在浏览器打开上方地址。'));
        child.unref();
      }
      if (service) {
        const activeService = service;
        let stopping = false;
        let cleanupControl: (() => Promise<void>) | undefined;
        const stop = () => {
          if (stopping) return;
          stopping = true;
          void (async () => {
            let exitCode = 0;
            try {
              await activeService.close();
            } catch {
              exitCode = 1;
            }
            try {
              await cleanupControl?.();
            } catch {
              /* ignore */
            }
            if (typeof process.send === 'function' && process.connected) {
              try {
                process.send({ type: 'shutdown-complete', exitCode });
              } catch {
                /* ignore */
              }
            }
            process.exit(exitCode);
          })();
        };
        const listeningPort = Number(new URL(url).port) || port;
        cleanupControl = await startControlPipe(
          activeService.app.store.directory,
          listeningPort,
          url,
          stop,
        );
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        if (typeof process.send === 'function') {
          process.on('message', (msg) => {
            if (msg && typeof msg === 'object' && (msg as { type?: unknown }).type === 'shutdown') {
              stop();
            }
          });
          if (process.env.PHONE_LIFE_MANAGED_BY_DESKTOP === '1') {
            process.once('disconnect', stop);
          }
          try {
            process.send({ type: 'ready', url, dataDirectory: activeService.app.store.directory });
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
