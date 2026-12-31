const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const util = require('util');
const execFilePromise = util.promisify(execFile);

const MAX_OPEN_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: data: blob:",
  "media-src 'self' data: blob: https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join('; ');

// Autorise l'autoplay WebAudio sans blocage dans Electron
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow;

function isTrustedSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event && event.sender === mainWindow.webContents);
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
      sandbox: true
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

  // Sécurité : ouverture des liens externes HTTPS uniquement dans le navigateur système de l'OS
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString());
      }
    } catch (_) {}
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error(`[Renderer Load Error]: ${errorDescription} (${errorCode})`);
  });

  // Affiche les logs du renderer dans le terminal pour déboguer
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer]: ${message} (line ${line})`);
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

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

  const defaultPath = typeof data.defaultPath === 'string' && data.defaultPath.trim() 
    ? path.basename(data.defaultPath.trim()) 
    : 'mon_pattern.strudel';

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
const APP_ROOT = path.join(__dirname, '..');
const EXPECTED_REPO = 'HugoBirard/Strudel';
const ALLOWED_ORIGIN_REGEX = /^(https:\/\/github\.com\/HugoBirard\/Strudel(\.git)?|git@github\.com:HugoBirard\/Strudel(\.git)?)$/i;
const VALID_BRANCH_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.\-/]*$/;

async function verifyRemoteRepo() {
  try {
    const { stdout } = await execFilePromise('git', ['remote', 'get-url', 'origin'], { cwd: APP_ROOT });
    const url = stdout.trim();
    const isMatching = ALLOWED_ORIGIN_REGEX.test(url);
    return { url, isMatching, repoName: EXPECTED_REPO };
  } catch (e) {
    return { url: 'unknown', isMatching: false, repoName: EXPECTED_REPO };
  }
}

async function getCurrentBranch() {
  try {
    const { stdout } = await execFilePromise('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: APP_ROOT });
    const branch = stdout.trim();
    return (VALID_BRANCH_REGEX.test(branch) && !branch.includes('..')) ? branch : 'main';
  } catch (e) {
    return 'main';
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

    // 1. Récupération des nouveautés distantes
    await execFilePromise('git', ['fetch', '--', 'origin', branch], { cwd: APP_ROOT });

    // 2. Comparaison des hash commits
    const { stdout: localStdout } = await execFilePromise('git', ['rev-parse', '--short', 'HEAD'], { cwd: APP_ROOT });
    const { stdout: remoteStdout } = await execFilePromise('git', ['rev-parse', '--short', `origin/${branch}`], { cwd: APP_ROOT });

    const localCommit = localStdout.trim();
    const remoteCommit = remoteStdout.trim();

    if (localCommit !== remoteCommit) {
      const { stdout: logStdout } = await execFilePromise('git', ['log', '--oneline', `HEAD..origin/${branch}`, '--'], { cwd: APP_ROOT });
      return {
        hasUpdate: true,
        repo: repoInfo,
        branch: branch,
        currentVersion: localCommit,
        latestVersion: remoteCommit,
        changelog: logStdout.trim() || 'Nouvelles fonctionnalités et améliorations du moteur.'
      };
    }

    return {
      hasUpdate: false,
      repo: repoInfo,
      branch: branch,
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
  try {
    const repoInfo = await verifyRemoteRepo();
    if (!repoInfo.isMatching) {
      throw new Error(`Le dépôt distant (${repoInfo.url}) ne correspond pas à ${EXPECTED_REPO}`);
    }

    const branch = await getCurrentBranch();

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['Installer la mise à jour', 'Annuler'],
      defaultId: 0,
      cancelId: 1,
      title: 'Confirmer la mise à jour',
      message: `Installer la mise à jour depuis ${EXPECTED_REPO} (${branch}) ?`,
      detail: 'Cette opération va exécuter git pull --ff-only puis npm ci --ignore-scripts dans le dossier de l\'application.'
    });
    if (response !== 0) {
      return { success: false, canceled: true, error: 'Mise à jour annulée par l\'utilisateur.' };
    }

    // 1. Mise à jour sécurisée du code via git pull --ff-only
    await execFilePromise('git', ['pull', '--ff-only', '--', 'origin', branch], { cwd: APP_ROOT });

    // 2. Mise à jour des paquets npm sans scripts arbitraires
    if (process.platform === 'win32') {
      await execFilePromise('cmd.exe', ['/c', 'npm.cmd', 'ci', '--ignore-scripts'], { cwd: APP_ROOT });
    } else {
      await execFilePromise('npm', ['ci', '--ignore-scripts'], { cwd: APP_ROOT });
    }

    return { success: true };
  } catch (err) {
    console.error('Erreur installation mise à jour:', err);
    return { success: false, error: err.message };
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
