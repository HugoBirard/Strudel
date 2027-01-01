const { app, BrowserWindow, ipcMain, dialog, session, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const { execFile } = require('child_process');
const util = require('util');
const execFilePromise = util.promisify(execFile);

const APP_ROOT = path.resolve(__dirname, '..');
const REAL_APP_ROOT = fs.realpathSync(APP_ROOT);
const APP_ORIGIN = 'app://strudel';
const APP_INDEX_URL = `${APP_ORIGIN}/src/index.html`;
const MAX_OPEN_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const CMD_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
const GIT_SAFE_ARGS = [
  '-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c', 'core.fsmonitor=false',
  '-c', 'protocol.ext.allow=never'
];
const PINNED_UPDATE_BRANCH = 'main';
const UPDATER_CHECK_TIMEOUT_MS = 30000;
const UPDATER_INSTALL_TIMEOUT_MS = 120000;

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: https://raw.githubusercontent.com https://cdn.jsdelivr.net https://cdn.freesound.org https://strudel.cc",
  "media-src 'self' data: blob: https://raw.githubusercontent.com https://cdn.jsdelivr.net https://cdn.freesound.org https://strudel.cc",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join('; ');

const ALLOWED_APP_PREFIXES = ['/src/', '/assets/', '/node_modules/@strudel/'];
const ALLOWED_APP_PREFIX_REALPATHS = new Map();
for (const prefix of ALLOWED_APP_PREFIXES) {
  try {
    ALLOWED_APP_PREFIX_REALPATHS.set(prefix, fs.realpathSync(path.join(APP_ROOT, prefix.slice(1, -1))));
  } catch {
    // Subdirectory may not exist yet
  }
}
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac'
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

// Autorise l'autoplay WebAudio sans blocage dans Electron
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow;
let isUpdating = false;

function isContainedPath(baseDir, targetPath) {
  const base = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir;
  const target = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const rel = path.relative(base, target);
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveAppProtocolFile(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'app:' || parsed.hostname !== 'strudel') return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (!decodedPath || decodedPath.includes('\0') || decodedPath.includes('\\')) return null;

  const normalized = path.posix.normalize(decodedPath);
  const matchedPrefix = ALLOWED_APP_PREFIXES.find((prefix) => normalized.startsWith(prefix));
  if (!matchedPrefix) return null;

  const relNative = normalized.slice(1).split('/').join(path.sep);
  const candidate = path.resolve(APP_ROOT, relNative);
  if (!isContainedPath(APP_ROOT, candidate)) return null;

  try {
    const lst = fs.lstatSync(candidate);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const realTarget = fs.realpathSync(candidate);
    if (!isContainedPath(REAL_APP_ROOT, realTarget)) return null;
    let allowedSubRoot = ALLOWED_APP_PREFIX_REALPATHS.get(matchedPrefix);
    if (!allowedSubRoot) {
      allowedSubRoot = fs.realpathSync(path.join(APP_ROOT, matchedPrefix.slice(1, -1)));
      ALLOWED_APP_PREFIX_REALPATHS.set(matchedPrefix, allowedSubRoot);
    }
    if (!isContainedPath(allowedSubRoot, realTarget)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

function isTrustedSender(event) {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    event &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    String(event.senderFrame?.url || '').startsWith(APP_INDEX_URL)
  );
}

function createWindow() {
  const isHeadless = process.argv.includes('--ozone-platform=headless') || process.env.HEADLESS_TEST === '1';
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.svg');

  mainWindow = new BrowserWindow({
    width: 1300,
    height: 850,
    minWidth: 480,
    minHeight: 360,
    frame: false,
    show: !isHeadless,
    title: 'Strudel Studio',
    backgroundColor: '#07080c',
    icon: isHeadless ? undefined : iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      sandbox: true,
      spellcheck: false
    }
  });

  // Événements d'état de la fenêtre pour la synchronisation de l'icône maximiser/restaurer
  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window:maximize-change', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window:maximize-change', false);
  });

  // Protection Navigation : bloque toute navigation hors de l'application
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  // Sécurité : bloque toute création de <webview>
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  // Sécurité : bloque toute ouverture de nouvelle fenêtre / popup
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error(`[Renderer Load Error]: ${errorDescription} (${errorCode})`);
  });

  // Affiche les logs du renderer dans le terminal pour déboguer
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer]: ${message} (line ${line})`);
  });

  mainWindow.loadURL(APP_INDEX_URL);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 0. GESTION DE LA FENÊTRE SYSTÈME (BARRE DE TITRE STYLE TODOLIST)
ipcMain.on('window:minimize', (event) => {
  if (!isTrustedSender(event)) return;
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:maximize', (event) => {
  if (!isTrustedSender(event)) return;
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('window:close', (event) => {
  if (!isTrustedSender(event)) return;
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('window:isMaximized', (event) => {
  if (!isTrustedSender(event)) return false;
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.on('window:setBounds', (event, bounds) => {
  if (!isTrustedSender(event)) return;
  if (!bounds || typeof bounds !== 'object') return;
  const { x, y, width, height } = bounds;
  if (
    !Number.isInteger(x) || !Number.isInteger(y) ||
    !Number.isInteger(width) || !Number.isInteger(height) ||
    width < 480 || height < 360 ||
    width > 16384 || height > 16384 ||
    Math.abs(x) > 32768 || Math.abs(y) > 32768
  ) {
    return;
  }
  if (mainWindow && !mainWindow.isMaximized()) {
    mainWindow.setBounds({ x, y, width, height });
  }
});

ipcMain.handle('window:getBounds', (event) => {
  if (!isTrustedSender(event)) return { x: 0, y: 0, width: 1200, height: 800 };
  return mainWindow ? mainWindow.getBounds() : { x: 0, y: 0, width: 1200, height: 800 };
});

// 1. DIALOGUES DE FICHIERS NATIFS SÉCURISÉS
ipcMain.handle('dialog:openFile', async (event) => {
  if (!isTrustedSender(event)) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Ouvrir un morceau Strudel',
    filters: [
      { name: 'Fichiers Strudel & JavaScript', extensions: ['strudel', 'js', 'txt'] },
      { name: 'Tous les fichiers', extensions: ['*'] }
    ],
    properties: ['openFile']
  });

  if (canceled || filePaths.length === 0) return null;

  try {
    const filePath = filePaths[0];
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return null;

    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_OPEN_FILE_BYTES) {
      dialog.showErrorBox(
        'Fichier trop volumineux',
        'Le fichier sélectionné dépasse la taille maximale autorisée de 5 Mo.'
      );
      return null;
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    return { path: filePath, content, filename: path.basename(filePath) };
  } catch (err) {
    console.error('Erreur lecture fichier:', err);
    return null;
  }
});

ipcMain.handle('dialog:saveFile', async (event, data) => {
  if (!isTrustedSender(event)) return null;
  if (!data || typeof data.content !== 'string') return null;

  if (Buffer.byteLength(data.content, 'utf8') > MAX_OPEN_FILE_BYTES) {
    dialog.showErrorBox(
      'Fichier trop volumineux',
      'Le contenu à sauvegarder dépasse la taille maximale autorisée de 5 Mo.'
    );
    return null;
  }

  let defaultPath = 'mon_pattern.strudel';
  if (typeof data.defaultPath === 'string' && data.defaultPath.trim()) {
    const cleaned = path.basename(data.defaultPath.trim())
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '');
    if (cleaned) {
      if (/\.(strudel|js)$/i.test(cleaned)) {
        const ext = path.extname(cleaned).toLowerCase();
        const stem = cleaned.slice(0, -ext.length).slice(0, 120 - ext.length) || 'mon_pattern';
        defaultPath = `${stem}${ext}`;
      } else {
        const stem = cleaned.slice(0, 120 - '.strudel'.length) || 'mon_pattern';
        defaultPath = `${stem}.strudel`;
      }
    }
  }

  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Sauvegarder le morceau',
    defaultPath: defaultPath,
    filters: [
      { name: 'Fichier Strudel', extensions: ['strudel'] },
      { name: 'Fichier JavaScript', extensions: ['js'] }
    ]
  });

  if (canceled || !filePath) return null;

  try {
    fs.writeFileSync(filePath, data.content, 'utf-8');
    return { path: filePath, filename: path.basename(filePath) };
  } catch (err) {
    console.error('Erreur sauvegarde:', err);
    return null;
  }
});

// 2. SYSTÈME SÉCURISÉ DE VÉRIFICATION ET INSTALLATION DE MISES À JOUR
const EXPECTED_REPO = 'HugoBirard/Strudel';
const ALLOWED_ORIGIN_REGEX = /^(https:\/\/github\.com\/HugoBirard\/Strudel(\.git)?|git@github\.com:HugoBirard\/Strudel(\.git)?)$/i;

async function verifyRemoteRepo() {
  try {
    const { stdout } = await execFilePromise('git', [...GIT_SAFE_ARGS, 'remote', 'get-url', 'origin'], {
      cwd: APP_ROOT,
      timeout: UPDATER_CHECK_TIMEOUT_MS
    });
    const url = stdout.trim();
    const isMatching = ALLOWED_ORIGIN_REGEX.test(url);
    return { url, isMatching, repoName: EXPECTED_REPO };
  } catch (e) {
    return { url: 'unknown', isMatching: false, repoName: EXPECTED_REPO };
  }
}

async function getCurrentBranch() {
  try {
    const { stdout } = await execFilePromise('git', [...GIT_SAFE_ARGS, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: APP_ROOT,
      timeout: UPDATER_CHECK_TIMEOUT_MS
    });
    return stdout.trim();
  } catch (e) {
    return null;
  }
}

ipcMain.handle('updater:check', async (event) => {
  if (!isTrustedSender(event)) return { hasUpdate: false, error: 'Unauthorized sender' };
  try {
    // Vérification stricte de conformité du dépôt distant
    const repoInfo = await verifyRemoteRepo();
    if (!repoInfo.isMatching) {
      return {
        hasUpdate: false,
        repo: repoInfo,
        error: `Le dépôt distant (${repoInfo.url}) ne correspond pas à ${EXPECTED_REPO}`
      };
    }

    const branch = await getCurrentBranch();
    if (branch !== PINNED_UPDATE_BRANCH) {
      return {
        hasUpdate: false,
        repo: repoInfo,
        branch: branch || 'unknown',
        error: `Les mises à jour automatiques sont uniquement autorisées sur la branche ${PINNED_UPDATE_BRANCH} (branche actuelle : ${branch || 'inconnue'}).`
      };
    }

    // 1. Récupération des nouveautés distantes
    await execFilePromise('git', [...GIT_SAFE_ARGS, 'fetch', '--', 'origin', PINNED_UPDATE_BRANCH], {
      cwd: APP_ROOT,
      timeout: UPDATER_CHECK_TIMEOUT_MS
    });

    // 2. Comparaison des hash commits
    const { stdout: localStdout } = await execFilePromise('git', [...GIT_SAFE_ARGS, 'rev-parse', '--short', 'HEAD'], {
      cwd: APP_ROOT,
      timeout: UPDATER_CHECK_TIMEOUT_MS
    });
    const { stdout: remoteStdout } = await execFilePromise('git', [...GIT_SAFE_ARGS, 'rev-parse', '--short', `origin/${PINNED_UPDATE_BRANCH}`], {
      cwd: APP_ROOT,
      timeout: UPDATER_CHECK_TIMEOUT_MS
    });

    const localCommit = localStdout.trim();
    const remoteCommit = remoteStdout.trim();

    if (localCommit !== remoteCommit) {
      const { stdout: logStdout } = await execFilePromise('git', [...GIT_SAFE_ARGS, 'log', '--oneline', `HEAD..origin/${PINNED_UPDATE_BRANCH}`, '--'], {
        cwd: APP_ROOT,
        timeout: UPDATER_CHECK_TIMEOUT_MS
      });
      return {
        hasUpdate: true,
        repo: repoInfo,
        branch: PINNED_UPDATE_BRANCH,
        currentVersion: localCommit,
        latestVersion: remoteCommit,
        changelog: logStdout.trim() || 'Nouvelles fonctionnalités et améliorations du moteur.'
      };
    }

    return {
      hasUpdate: false,
      repo: repoInfo,
      branch: PINNED_UPDATE_BRANCH,
      currentVersion: localCommit,
      latestVersion: remoteCommit
    };
  } catch (err) {
    console.warn('Avertissement vérification mise à jour:', err.message);
    return { hasUpdate: false, error: err.message };
  }
});

ipcMain.handle('updater:install', async (event) => {
  if (!isTrustedSender(event)) return { success: false, error: 'Unauthorized sender' };
  if (isUpdating) {
    return { success: false, error: 'Une mise à jour est déjà en cours.' };
  }
  isUpdating = true;
  try {
    const repoInfo = await verifyRemoteRepo();
    if (!repoInfo.isMatching) {
      throw new Error(`Le dépôt distant (${repoInfo.url}) ne correspond pas à ${EXPECTED_REPO}`);
    }

    const branch = await getCurrentBranch();
    if (branch !== PINNED_UPDATE_BRANCH) {
      throw new Error(`Les mises à jour automatiques sont uniquement autorisées sur la branche ${PINNED_UPDATE_BRANCH} (branche actuelle : ${branch || 'inconnue'}).`);
    }

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['Installer la mise à jour', 'Annuler'],
      defaultId: 0,
      cancelId: 1,
      title: 'Confirmer la mise à jour',
      message: `Installer la mise à jour depuis ${EXPECTED_REPO} (${PINNED_UPDATE_BRANCH}) ?`,
      detail: 'Cette opération va exécuter git pull --ff-only puis npm ci --ignore-scripts dans le dossier de l\'application.'
    });
    if (response !== 0) {
      return { success: false, canceled: true, error: 'Mise à jour annulée par l\'utilisateur.' };
    }

    // 1. Mise à jour sécurisée du code via git pull --ff-only
    await execFilePromise('git', [...GIT_SAFE_ARGS, 'pull', '--ff-only', '--', 'origin', PINNED_UPDATE_BRANCH], {
      cwd: APP_ROOT,
      timeout: UPDATER_INSTALL_TIMEOUT_MS
    });

    // 2. Mise à jour des paquets npm sans scripts arbitraires
    if (process.platform === 'win32') {
      await execFilePromise(CMD_EXE, ['/c', 'npm.cmd', 'ci', '--ignore-scripts'], {
        cwd: APP_ROOT,
        timeout: UPDATER_INSTALL_TIMEOUT_MS
      });
    } else {
      await execFilePromise('npm', ['ci', '--ignore-scripts'], {
        cwd: APP_ROOT,
        timeout: UPDATER_INSTALL_TIMEOUT_MS
      });
    }

    return { success: true };
  } catch (err) {
    console.error('Erreur installation mise à jour:', err);
    return { success: false, error: err.message };
  } finally {
    isUpdating = false;
  }
});

ipcMain.handle('updater:restart', (event) => {
  if (!isTrustedSender(event)) return;
  app.relaunch();
  app.exit(0);
});

// 3. CYCLE DE VIE ELECTRON
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (ev) => {
    ev.preventDefault();
  });
});

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });

  protocol.handle('app', async (request) => {
    const targetFile = resolveAppProtocolFile(request.url);
    if (!targetFile) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'X-Content-Type-Options': 'nosniff' }
      });
    }
    try {
      const stat = await fs.promises.stat(targetFile);
      const ext = path.extname(targetFile).toLowerCase();
      const headers = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': String(stat.size),
        'X-Content-Type-Options': 'nosniff'
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = CSP_HEADER;
        headers['X-Frame-Options'] = 'DENY';
      }
      const stream = Readable.toWeb(fs.createReadStream(targetFile));
      return new Response(stream, { status: 200, headers });
    } catch {
      return new Response('Not Found', {
        status: 404,
        headers: { 'X-Content-Type-Options': 'nosniff' }
      });
    }
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders || {}) };
    delete responseHeaders['Content-Security-Policy'];
    delete responseHeaders['content-security-policy'];
    responseHeaders['Content-Security-Policy'] = [CSP_HEADER];
    callback({ responseHeaders });
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
