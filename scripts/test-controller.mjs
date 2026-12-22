import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const win = process.platform === 'win32';
const candidates = [
  process.env.PHONE_LIFE_TEST_PYTHON,
  process.env.PHONE_LIFE_PYTHON,
  resolve(root, '.venv-reading', win ? 'Scripts/python.exe' : 'bin/python'),
  resolve(root, 'runtime/python', win ? 'python.exe' : 'bin/python3'),
  win ? 'python' : 'python3',
].filter((p) => Boolean(p && p.trim()));

const python = candidates.find((p) => !p.includes('/') && !p.includes('\\') ? true : existsSync(p)) ?? 'python';
const args = ['-m', 'unittest', 'discover', '-s', 'controller/tests', ...process.argv.slice(2)];
console.log(`Running controller tests with: ${python}`);
const result = spawnSync(python, args, { cwd: root, stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
