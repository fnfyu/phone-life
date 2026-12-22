import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

if (!existsSync('lib/server.js') || !existsSync('web/app.js')) {
  const built = spawnSync(process.execPath, ['scripts/build.mjs'], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

const require = createRequire(import.meta.url);
let electronBinary;
try {
  electronBinary = require('electron');
} catch {
  console.error('Electron 尚未安装，请先运行 pnpm install。');
  process.exit(1);
}

if (typeof electronBinary !== 'string' || !existsSync(electronBinary)) {
  console.error('找不到 Electron 可执行文件，可使用 pnpm start -- --web 以浏览器模式启动。');
  process.exit(1);
}

const env = { ...process.env, PHONE_LIFE_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, ['electron/main.mjs', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 0;
});
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
