import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

const rawArgs = process.argv.slice(2);
const forceWeb = rawArgs.includes('--web');
const passthroughArgs = rawArgs.filter((arg) => arg !== '--web');

if (!existsSync('lib/cli.js') || !existsSync('lib/server.js') || !existsSync('web/app.js')) {
  const built = spawnSync(process.execPath, ['scripts/build.mjs'], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

let electronBinary = null;
if (!forceWeb) {
  try {
    const require = createRequire(import.meta.url);
    const resolved = require('electron');
    if (typeof resolved === 'string' && existsSync(resolved)) {
      electronBinary = resolved;
    }
  } catch {
    electronBinary = null;
  }
}

const env = { ...process.env, PHONE_LIFE_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;

const child = electronBinary
  ? spawn(electronBinary, ['electron/main.mjs', ...passthroughArgs], {
      stdio: 'inherit',
      env,
    })
  : spawn(process.execPath, ['lib/cli.js', '--open', ...passthroughArgs], {
      stdio: 'inherit',
      windowsHide: true,
    });

child.on('error', (e) => {
  console.error(e.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 0;
});
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
