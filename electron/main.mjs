import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');
const APP_USER_MODEL_ID = 'com.dsh.phone-life';

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#34f5c5"/>
      <stop offset="55%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a78bfa"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="56" height="56" rx="18" fill="#0b1120"/>
  <rect x="6" y="6" width="52" height="52" rx="16" fill="none" stroke="url(#g)" stroke-width="3"/>
  <circle cx="32" cy="32" r="14" fill="url(#g)" opacity="0.22"/>
  <text x="32" y="42" text-anchor="middle" font-family="Georgia,serif" font-size="30" font-weight="700" fill="url(#g)">p.</text>
</svg>`;

function createAppIcon() {
  const pngPath = join(projectRoot, 'assets', 'phone-life.png');
  if (existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath);
    if (!img.isEmpty()) return img;
  }
  const icoPath = join(projectRoot, 'assets', 'phone-life.ico');
  if (existsSync(icoPath)) {
    const img = nativeImage.createFromPath(icoPath);
    if (!img.isEmpty()) return img;
  }
  const dataUrl =
    'data:image/svg+xml;base64,' + Buffer.from(APP_ICON_SVG, 'utf8').toString('base64');
  const img = nativeImage.createFromDataURL(dataUrl);
  return img.isEmpty() ? undefined : img;
}

function parseDesktopArgs(argv = process.argv) {
  const raw = argv
    .slice(1)
    .filter(
      (arg) =>
        !arg.startsWith('--inspect') &&
        arg !== '.' &&
        !arg.endsWith('main.mjs') &&
        !arg.endsWith('electron.exe'),
    );
  try {
    const { values } = parseArgs({
      args: raw,
      strict: false,
      options: {
        port: { type: 'string' },
        data: { type: 'string' },
        autostart: { type: 'boolean' },
        quit: { type: 'boolean' },
      },
    });
    return {
      port: Number(values.port ?? process.env.PHONE_LIFE_PORT ?? 19878),
      data: typeof values.data === 'string' && values.data ? resolve(values.data) : null,
      autostart: Boolean(values.autostart),
      quit: Boolean(values.quit),
    };
  } catch {
    return {
      port: Number(process.env.PHONE_LIFE_PORT ?? 19878),
      data: null,
      autostart: raw.includes('--autostart'),
      quit: raw.includes('--quit'),
    };
  }
}

function resolveNodeExecutable() {
  if (process.env.PHONE_LIFE_NODE && existsSync(process.env.PHONE_LIFE_NODE)) {
    return process.env.PHONE_LIFE_NODE;
  }
  const bundled = join(projectRoot, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  if (existsSync(bundled)) return bundled;
  return 'node';
}

function getLogDirectory() {
  const dir = join(app.getPath('userData'), 'logs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function getLogFilePath() {
  return join(getLogDirectory(), 'desktop.log');
}

function writeLog(level, message) {
  try {
    const filePath = getLogFilePath();
    if (existsSync(filePath)) {
      const size = statSync(filePath).size;
      if (size > 2 * 1024 * 1024) {
        const backup = filePath + '.1';
        try {
          renameSync(filePath, backup);
        } catch {
          /* ignore rotation race */
        }
      }
    }
    const line = `[${new Date().toISOString()}] [${level}] ${String(message).trimEnd()}\n`;
    appendFileSync(filePath, line, 'utf8');
  } catch {
    /* ignore log write failure */
  }
}

function prefsFilePath() {
  return join(app.getPath('userData'), 'desktop-prefs.json');
}

function normalizeCloseBehavior(value) {
  return value === 'tray' || value === 'quit' || value === 'ask' ? value : 'ask';
}

function loadDesktopPrefs() {
  try {
    const path = prefsFilePath();
    if (!existsSync(path)) return { closeBehavior: 'ask' };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return {
      closeBehavior: normalizeCloseBehavior(parsed?.closeBehavior),
    };
  } catch {
    return { closeBehavior: 'ask' };
  }
}

function saveDesktopPrefs(prefs) {
  try {
    const path = prefsFilePath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({ closeBehavior: normalizeCloseBehavior(prefs.closeBehavior) }, null, 2) + '\n',
      'utf8',
    );
  } catch (error) {
    writeLog('WARN', `Failed to save desktop prefs: ${error}`);
  }
}

function getAutoStartEnabled() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false;
  try {
    const settings = app.getLoginItemSettings({
      path: process.execPath,
      args: [join(projectRoot, 'electron', 'main.mjs'), '--autostart'],
    });
    return Boolean(settings.openAtLogin);
  } catch {
    return false;
  }
}

function setAutoStartEnabled(enabled) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      openAsHidden: true,
      path: process.execPath,
      args: [join(projectRoot, 'electron', 'main.mjs'), '--autostart'],
    });
    return getAutoStartEnabled();
  } catch (error) {
    writeLog('WARN', `Failed to update login item settings: ${error}`);
    return getAutoStartEnabled();
  }
}

async function runShortcutScript(options = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, message: '仅 Windows 支持创建快捷方式。' };
  }
  const scriptPath = join(projectRoot, 'scripts', 'install-shortcuts.ps1');
  if (!existsSync(scriptPath)) {
    return { ok: false, message: '未找到快捷方式脚本 scripts/install-shortcuts.ps1。' };
  }
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
  if (options.desktop) args.push('-Desktop');
  if (options.startMenu) args.push('-StartMenu');
  if (options.remove) args.push('-Remove');
  if (!options.desktop && !options.startMenu && !options.remove) {
    args.push('-Desktop', '-StartMenu');
  }
  return await new Promise((resolveRun) => {
    const child = spawn('powershell.exe', args, {
      cwd: projectRoot,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => (stderr += chunk.toString('utf8')));
    child.once('error', (error) => {
      writeLog('ERROR', `Shortcut script failed: ${error.message}`);
      resolveRun({ ok: false, message: error.message });
    });
    child.once('exit', (code) => {
      if (code === 0) {
        const msg = stdout.trim() || '已创建 Phone Life 快捷方式。';
        writeLog('INFO', msg);
        resolveRun({ ok: true, message: msg });
      } else {
        const msg = stderr.trim() || stdout.trim() || `快捷方式创建失败（退出码 ${code}）`;
        writeLog('ERROR', msg);
        resolveRun({ ok: false, message: msg });
      }
    });
  });
}

function extractFatalStderr(raw) {
  return String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/ExperimentalWarning:/i.test(line) &&
        !/^\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)$/i.test(
          line,
        ),
    )
    .join('\n')
    .trim();
}

async function probeServer(url) {
  try {
    const response = await fetch(url + '/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Phone-Life': '1' },
      body: '{}',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok === true ? body.value : null;
  } catch {
    return null;
  }
}

async function probeHealth(url, timeoutMs = 4000) {
  try {
    const response = await fetch(url + '/health', {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const body = await response.json();
      return body?.ok === true && body?.ready === true;
    }
    if (response.status === 404) {
      return Boolean(await probeServer(url));
    }
    return false;
  } catch {
    return false;
  }
}

let mainWindow = null;
let petWindow = null;
let tray = null;
let rebuildTrayMenu = () => {};
let backendChild = null;
let serverUrl = '';
let isQuitting = false;
let quittingPromise = null;
let alwaysOnTop = false;
let desktopPrefs = { closeBehavior: 'ask' };
const startupArgs = parseDesktopArgs(process.argv);

function ensureBuiltArtifacts(nodeBin) {
  const required = ['lib/cli.js', 'lib/server.js', 'web/app.js'];
  const missing = required.filter((rel) => !existsSync(join(projectRoot, rel)));
  if (missing.length === 0) return;
  writeLog('INFO', `Missing build artifacts (${missing.join(', ')}), running scripts/build.mjs`);
  const built = spawnSync(nodeBin, ['scripts/build.mjs'], {
    cwd: projectRoot,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (built.stdout) writeLog('BUILD', built.stdout);
  if (built.stderr) writeLog('BUILD', built.stderr);
  if (built.status !== 0) {
    throw new Error(
      built.stderr?.trim() || '自动构建失败，请在项目目录执行 pnpm install && pnpm build。',
    );
  }
}

async function ensureBackend() {
  process.chdir(projectRoot);
  const { port, data } = startupArgs;
  const url = `http://127.0.0.1:${port}`;
  serverUrl = url;

  const existing = await probeServer(url);
  if (existing && !data) {
    writeLog('INFO', `Attached to running Phone Life service: ${url}`);
    return url;
  }

  const nodeBin = resolveNodeExecutable();
  ensureBuiltArtifacts(nodeBin);

  const cliArgs = ['lib/cli.js', '--port', String(port)];
  if (data) cliArgs.push('--data', data);

  let earlyExitError = null;
  let ipcReady = false;
  const child = spawn(nodeBin, cliArgs, {
    cwd: projectRoot,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: { ...process.env, PHONE_LIFE_MANAGED_BY_DESKTOP: '1' },
  });
  backendChild = child;
  writeLog('INFO', `Spawned managed backend (PID ${child.pid}) on port ${port}`);

  child.on('message', (msg) => {
    if (msg && typeof msg === 'object' && msg.type === 'ready') {
      ipcReady = true;
    }
  });

  let stderrBuf = '';
  child.stdout?.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    writeLog('BACKEND', text);
    if (process.stdout.writable) process.stdout.write(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    stderrBuf += text;
    writeLog('BACKEND-ERR', text);
    if (process.stderr.writable) process.stderr.write(chunk);
  });
  child.once('error', (error) => {
    earlyExitError = error;
  });
  child.once('exit', (code, signal) => {
    writeLog('INFO', `Backend process exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
    if (backendChild === child) backendChild = null;
    if (code !== 0 && !isQuitting) {
      const fatal = extractFatalStderr(stderrBuf);
      earlyExitError = new Error(
        fatal || `Phone Life 后端服务意外退出（退出码 ${code ?? 'unknown'}）`,
      );
    }
  });

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (earlyExitError) throw earlyExitError;
    if (ipcReady) {
      await probeHealth(url, 4000);
      return url;
    }
    if (await probeHealth(url)) return url;
    await new Promise((done) => setTimeout(done, 250));
  }
  const fatal = extractFatalStderr(stderrBuf);
  throw new Error(
    fatal
      ? `等待 Phone Life 后端服务启动超时（60秒，${url}）：${fatal}`
      : `等待 Phone Life 后端服务启动超时（60秒，${url}）。`,
  );
}

async function stopBackendGracefully(timeoutMs = 8000) {
  const child = backendChild;
  if (!child) return;
  backendChild = null;
  if (child.exitCode !== null || child.signalCode !== null) return;

  writeLog('INFO', `Requesting graceful shutdown for backend PID ${child.pid}`);
  const exited = new Promise((resolveExit) => {
    child.once('exit', () => resolveExit(true));
  });

  let signaled = false;
  if (child.connected && typeof child.send === 'function') {
    try {
      child.send({ type: 'shutdown' });
      signaled = true;
    } catch {
      signaled = false;
    }
  }
  if (!signaled && process.platform !== 'win32') {
    try {
      child.kill('SIGTERM');
      signaled = true;
    } catch {
      /* ignore */
    }
  }

  const finishedInTime = await Promise.race([
    exited,
    new Promise((resolveTimeout) => setTimeout(() => resolveTimeout(false), timeoutMs)),
  ]);

  if (!finishedInTime && child.exitCode === null && child.pid) {
    writeLog('WARN', `Backend PID ${child.pid} did not exit within ${timeoutMs}ms, force terminating process tree`);
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
  }
}

async function gracefulQuit() {
  if (quittingPromise) return quittingPromise;
  quittingPromise = (async () => {
    isQuitting = true;
    writeLog('INFO', 'Graceful quit initiated');
    try {
      if (petWindow && !petWindow.isDestroyed()) {
        petWindow.destroy();
      }
      petWindow = null;
    } catch {
      /* ignore */
    }
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
      }
    } catch {
      /* ignore */
    }
    try {
      if (tray && !tray.isDestroyed()) {
        tray.destroy();
      }
      tray = null;
    } catch {
      /* ignore */
    }
    await stopBackendGracefully();
    writeLog('INFO', 'Phone Life Desktop exited cleanly');
    app.exit(0);
  })();
  return quittingPromise;
}

function sendWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('window:state', {
    maximized: mainWindow.isMaximized(),
    alwaysOnTop,
    closeBehavior: desktopPrefs.closeBehavior,
    autoStart: getAutoStartEnabled(),
  });
}

function createOrTogglePetWindow(forceOpen) {
  const isOpen = Boolean(petWindow && !petWindow.isDestroyed());
  if (isOpen && forceOpen !== true) {
    petWindow.close();
    petWindow = null;
    rebuildTrayMenu();
    return false;
  }
  if (isOpen && forceOpen === true) {
    petWindow.show();
    petWindow.focus();
    return true;
  }
  if (!serverUrl) return false;
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 340;
  const height = 270;
  petWindow = new BrowserWindow({
    width,
    height,
    x: Math.max(0, workArea.x + workArea.width - width - 20),
    y: Math.max(0, workArea.y + workArea.height - height - 20),
    frame: false,
    thickFrame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  petWindow.once('ready-to-show', () => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.showInactive();
    }
  });
  petWindow.on('closed', () => {
    petWindow = null;
    rebuildTrayMenu();
  });
  void petWindow.loadURL(serverUrl + '/pet');
  rebuildTrayMenu();
  return true;
}

function showOrCreateMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.focus();
    sendWindowState();
    return;
  }
  if (serverUrl) {
    createWindow(serverUrl, { showOnReady: true });
  }
}

function requestWindowClose() {
  if (isQuitting) return;
  if (desktopPrefs.closeBehavior === 'quit') {
    void gracefulQuit();
    return;
  }
  if (desktopPrefs.closeBehavior === 'tray' && tray) {
    mainWindow?.hide();
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('window:close-requested', {
      hasTray: Boolean(tray),
      closeBehavior: desktopPrefs.closeBehavior,
    });
  } else {
    void gracefulQuit();
  }
}

function createWindow(url, options = { showOnReady: true }) {
  const icon = createAppIcon();
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    transparent: false,
    backgroundColor: '#080c16',
    title: 'Phone Life · 浮光星屿',
    icon,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (options.showOnReady) {
      mainWindow?.show();
      mainWindow?.focus();
      mainWindow?.webContents.focus();
    }
    sendWindowState();
  });

  mainWindow.on('show', () => {
    mainWindow?.webContents.focus();
  });
  mainWindow.on('restore', () => {
    mainWindow?.webContents.focus();
  });
  mainWindow.on('focus', () => {
    mainWindow?.webContents.focus();
  });

  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    requestWindowClose();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(url);
}

function setupTray() {
  const icon = createAppIcon();
  if (!icon) return;
  try {
    tray = new Tray(icon.resize({ width: 16, height: 16, quality: 'best' }));
    tray.setToolTip('Phone Life · 私人 AI 手机伙伴');

    rebuildTrayMenu = () => {
      if (!tray || tray.isDestroyed()) return;
      const autoStart = getAutoStartEnabled();
      const setClosePref = (behavior) => {
        desktopPrefs = { ...desktopPrefs, closeBehavior: behavior };
        saveDesktopPrefs(desktopPrefs);
        sendWindowState();
        rebuildTrayMenu();
      };
      const menu = Menu.buildFromTemplate([
        {
          label: '显示 Phone Life 窗口',
          click: () => showOrCreateMainWindow(),
        },
        {
          label: petWindow && !petWindow.isDestroyed() ? '✓ 桌面悬浮伴侣' : '桌面悬浮伴侣',
          click: () => {
            createOrTogglePetWindow();
          },
        },
        {
          label: alwaysOnTop ? '✓ 窗口置顶' : '窗口置顶',
          click: () => {
            alwaysOnTop = !alwaysOnTop;
            mainWindow?.setAlwaysOnTop(alwaysOnTop);
            sendWindowState();
            rebuildTrayMenu();
          },
        },
        { type: 'separator' },
        {
          label: '点击关闭按钮时',
          submenu: [
            {
              label: '每次询问',
              type: 'radio',
              checked: desktopPrefs.closeBehavior === 'ask',
              click: () => setClosePref('ask'),
            },
            {
              label: '隐藏到系统托盘',
              type: 'radio',
              checked: desktopPrefs.closeBehavior === 'tray',
              click: () => setClosePref('tray'),
            },
            {
              label: '直接彻底退出',
              type: 'radio',
              checked: desktopPrefs.closeBehavior === 'quit',
              click: () => setClosePref('quit'),
            },
          ],
        },
        {
          label: '开机自动启动（托盘静默运行）',
          type: 'checkbox',
          checked: autoStart,
          visible: process.platform === 'win32' || process.platform === 'darwin',
          click: (item) => {
            setAutoStartEnabled(item.checked);
            sendWindowState();
            rebuildTrayMenu();
          },
        },
        {
          label: '快捷方式与日志',
          submenu: [
            {
              label: '创建桌面快捷方式',
              visible: process.platform === 'win32',
              click: async () => {
                const result = await runShortcutScript({ desktop: true });
                if (!result.ok) {
                  dialog.showErrorBox('创建快捷方式失败', result.message);
                }
              },
            },
            {
              label: '添加到开始菜单',
              visible: process.platform === 'win32',
              click: async () => {
                const result = await runShortcutScript({ startMenu: true });
                if (!result.ok) {
                  dialog.showErrorBox('添加开始菜单失败', result.message);
                }
              },
            },
            { type: 'separator' },
            {
              label: '打开日志目录',
              click: () => {
                void shell.openPath(getLogDirectory());
              },
            },
          ],
        },
        { type: 'separator' },
        {
          label: '紧急停止伙伴活动',
          click: async () => {
            if (!serverUrl) return;
            try {
              await fetch(serverUrl + '/api/control', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Phone-Life': '1' },
                body: JSON.stringify({ mode: 'emergency' }),
              });
            } catch {
              /* ignore */
            }
          },
        },
        {
          label: '重启后端服务',
          click: async () => {
            try {
              await stopBackendGracefully();
              const url = await ensureBackend();
              if (mainWindow && !mainWindow.isDestroyed()) {
                await mainWindow.loadURL(url);
              }
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              writeLog('ERROR', `Restart backend failed: ${msg}`);
              dialog.showErrorBox('重启后端失败', msg);
            }
          },
        },
        {
          label: '在浏览器中打开',
          click: () => {
            if (serverUrl) void shell.openExternal(serverUrl);
          },
        },
        { type: 'separator' },
        {
          label: '彻底退出 Phone Life',
          click: () => {
            void gracefulQuit();
          },
        },
      ]);
      tray.setContextMenu(menu);
    };

    rebuildTrayMenu();
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.focus();
        mainWindow.webContents.focus();
      } else {
        showOrCreateMainWindow();
      }
    });
    tray.on('double-click', () => showOrCreateMainWindow());
  } catch (error) {
    writeLog('WARN', `Failed to setup tray: ${error}`);
    tray = null;
  }
}

ipcMain.handle('window:minimize', () => {
  mainWindow?.minimize();
});

ipcMain.handle('window:toggle-maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});

ipcMain.handle('window:close', () => {
  requestWindowClose();
});

ipcMain.handle('window:resolve-close', (_event, choice) => {
  const action = choice?.action === 'quit' ? 'quit' : 'tray';
  if (choice?.remember) {
    desktopPrefs = { ...desktopPrefs, closeBehavior: action };
    saveDesktopPrefs(desktopPrefs);
    sendWindowState();
    rebuildTrayMenu();
  }
  if (action === 'quit') {
    void gracefulQuit();
  } else if (tray) {
    mainWindow?.hide();
  } else {
    void gracefulQuit();
  }
});

ipcMain.handle('app:quit', () => {
  void gracefulQuit();
});

ipcMain.handle('app:restart-backend', async () => {
  await stopBackendGracefully();
  const url = await ensureBackend();
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(url);
  }
  return { ok: true, url };
});

ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false);

ipcMain.handle('window:toggle-top', () => {
  alwaysOnTop = !alwaysOnTop;
  mainWindow?.setAlwaysOnTop(alwaysOnTop);
  sendWindowState();
  rebuildTrayMenu();
  return alwaysOnTop;
});

ipcMain.handle('app:open-external', (_event, targetUrl) => {
  if (typeof targetUrl === 'string' && /^https?:\/\//i.test(targetUrl)) {
    return shell.openExternal(targetUrl);
  }
});

ipcMain.handle('desktop:get-prefs', () => ({
  closeBehavior: desktopPrefs.closeBehavior,
  autoStart: getAutoStartEnabled(),
  hasTray: Boolean(tray),
  logDir: getLogDirectory(),
}));

ipcMain.handle('desktop:set-prefs', (_event, patch) => {
  if (patch && typeof patch.closeBehavior === 'string') {
    desktopPrefs = { ...desktopPrefs, closeBehavior: normalizeCloseBehavior(patch.closeBehavior) };
    saveDesktopPrefs(desktopPrefs);
  }
  if (patch && typeof patch.autoStart === 'boolean') {
    setAutoStartEnabled(patch.autoStart);
  }
  sendWindowState();
  rebuildTrayMenu();
  return {
    closeBehavior: desktopPrefs.closeBehavior,
    autoStart: getAutoStartEnabled(),
    hasTray: Boolean(tray),
  };
});

ipcMain.handle('desktop:create-shortcuts', async (_event, options) => runShortcutScript(options));

ipcMain.handle('desktop:open-logs', () => shell.openPath(getLogDirectory()));

ipcMain.handle('pet:toggle', () => createOrTogglePetWindow());
ipcMain.handle('pet:is-open', () => Boolean(petWindow && !petWindow.isDestroyed()));
ipcMain.handle('pet:open-main', () => {
  showOrCreateMainWindow();
  return true;
});

ipcMain.handle('desktop:capture-screen', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1280, height: 720 },
  });
  const primary = sources[0];
  if (!primary) throw new Error('未检测到可采集的桌面屏幕');
  const dataUrl = primary.thumbnail.toDataURL();
  return {
    name: primary.name || '主屏幕',
    screenshotBase64: dataUrl,
  };
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (startupArgs.quit) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const incoming = parseDesktopArgs(commandLine);
    if (incoming.quit) {
      writeLog('INFO', 'Received --quit from second-instance invocation');
      void gracefulQuit();
      return;
    }
    if (!incoming.autostart) {
      showOrCreateMainWindow();
    }
  });

  app.whenReady().then(async () => {
    desktopPrefs = loadDesktopPrefs();
    // Enable native Windows WASAPI system-audio loopback when user explicitly starts desktop co-listening.
    session.defaultSession.setDisplayMediaRequestHandler(
      async (request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'] });
          const primary = sources[0];
          if (!primary) {
            callback({});
            return;
          }
          callback({
            video: primary,
            ...(request.audioRequested ? { audio: 'loopback' } : {}),
          });
        } catch {
          callback({});
        }
      },
      { useSystemPicker: false },
    );
    try {
      const url = await ensureBackend();
      setupTray();
      createWindow(url, { showOnReady: !startupArgs.autostart });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeLog('ERROR', `Startup failed: ${message}`);
      await stopBackendGracefully(3000);
      dialog.showErrorBox(
        'Phone Life 启动失败',
        `${message}\n\n详细日志已保存至：\n${getLogFilePath()}`,
      );
      isQuitting = true;
      app.exit(1);
    }
  });
}

app.on('activate', () => {
  showOrCreateMainWindow();
});

app.on('before-quit', (event) => {
  if (!quittingPromise) {
    event.preventDefault();
    void gracefulQuit();
  }
});

app.on('window-all-closed', () => {
  if (!tray && process.platform !== 'darwin') {
    void gracefulQuit();
  }
});
