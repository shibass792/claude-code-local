const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT } = require('../store');
const { appendLog } = require('./creation-log');

const URL_FILE_NAME = 'ShiBass שולחן עבודה.url';
const BAT_FILE_NAME = 'ShiBass Social Studio.bat';
const LNK_FILE_NAME = 'ShiBass Social Studio.lnk';
const DOWNLOAD_FILE_NAME = 'ShiBass-Desktop.url';

function studioUrl() {
  const port = Number(process.env.ENGINES_API_PORT ?? 4051);
  return `http://127.0.0.1:${port}`;
}

function internetShortcutContents(url) {
  const target = String(url ?? '').trim() || studioUrl();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('Shortcut URL must be http(s)');
  }
  return `[InternetShortcut]\r\nURL=${target}\r\n`;
}

function candidateDesktopDirs() {
  const home = os.homedir();
  const profile = process.env.USERPROFILE || home;
  return [
    process.env.SHIBASS_DESKTOP,
    path.join(profile, 'Desktop'),
    path.join(profile, 'שולחן העבודה'),
    path.join(home, 'Desktop'),
    path.join(home, 'שולחן העבודה'),
  ].filter(Boolean);
}

function isInside(root, candidate) {
  const base = path.resolve(root);
  const target = path.resolve(candidate);
  return target === base || target.startsWith(base + path.sep);
}

function assertSafeDesktopDir(dir) {
  const resolved = path.resolve(dir);
  const allowedRoots = [os.homedir(), os.tmpdir(), process.env.SHIBASS_DESKTOP].filter(Boolean);
  if (!allowedRoots.some((root) => isInside(root, resolved))) {
    throw new Error('Desktop folder is outside the allowed paths');
  }
  return resolved;
}

function resolveDesktopDir(override, { create = true } = {}) {
  if (override) {
    const resolved = assertSafeDesktopDir(override);
    if (create) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    return resolved;
  }
  const existing = candidateDesktopDirs().find((dir) => fs.existsSync(dir));
  if (existing) {
    return existing;
  }
  const fallback = path.join(os.homedir(), 'Desktop');
  if (create) {
    fs.mkdirSync(fallback, { recursive: true });
  }
  return fallback;
}

function launcherCmd() {
  return path.join(ROOT, 'START-DESKTOP.cmd');
}

function pinScript() {
  return path.join(ROOT, 'PIN-TO-DESKTOP.cmd');
}

function writeBatLauncher(filePath) {
  const body = [
    '@echo off',
    `cd /d "${ROOT}"`,
    'call START-DESKTOP.cmd',
    '',
  ].join('\r\n');
  fs.writeFileSync(filePath, body, 'utf8');
}

function tryCreateWindowsLnk(lnkPath, target, workDir) {
  if (process.platform !== 'win32') {
    return { ok: false, skipped: true };
  }
  if (!fs.existsSync(target)) {
    return { ok: false, error: `Launcher missing: ${target}` };
  }
  const script = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut(${JSON.stringify(lnkPath)})`,
    `$s.TargetPath = ${JSON.stringify(target)}`,
    `$s.WorkingDirectory = ${JSON.stringify(workDir)}`,
    `$s.Description = ${JSON.stringify('ShiBass Social Studio')}`,
    '$s.Save()',
  ].join('; ');
  const result = spawnSync(
    'powershell',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf-8', timeout: 20000, windowsHide: true },
  );
  if (result.status !== 0 || !fs.existsSync(lnkPath)) {
    return {
      ok: false,
      error: (result.stderr || result.stdout || 'lnk create failed').trim(),
    };
  }
  return { ok: true, path: lnkPath };
}

function getAccessInfo() {
  const desktopDir = resolveDesktopDir(undefined, { create: false });
  const urlPath = path.join(desktopDir, URL_FILE_NAME);
  const batPath = path.join(desktopDir, BAT_FILE_NAME);
  const lnkPath = path.join(desktopDir, LNK_FILE_NAME);
  return {
    url: studioUrl(),
    launcher: launcherCmd(),
    pinScript: pinScript(),
    urlFileName: URL_FILE_NAME,
    batFileName: BAT_FILE_NAME,
    lnkFileName: LNK_FILE_NAME,
    downloadFileName: DOWNLOAD_FILE_NAME,
    platform: process.platform,
    desktopDir,
    installed: {
      url: fs.existsSync(urlPath),
      bat: fs.existsSync(batPath),
      lnk: fs.existsSync(lnkPath),
    },
  };
}

function installShortcut({ desktopDir, url } = {}) {
  const destDir = resolveDesktopDir(desktopDir, { create: true });
  const targetUrl = url || studioUrl();
  const urlPath = path.join(destDir, URL_FILE_NAME);
  const batPath = path.join(destDir, BAT_FILE_NAME);
  const lnkPath = path.join(destDir, LNK_FILE_NAME);

  fs.writeFileSync(urlPath, internetShortcutContents(targetUrl), 'utf8');
  writeBatLauncher(batPath);
  const lnk = tryCreateWindowsLnk(lnkPath, launcherCmd(), ROOT);

  const result = {
    ok: true,
    url: targetUrl,
    desktopDir: destDir,
    files: {
      url: urlPath,
      bat: batPath,
      lnk: lnk.ok ? lnkPath : null,
    },
    lnk,
  };
  appendLog({
    engine: 'desktop',
    event: 'shortcut',
    message: `Installed desktop access in ${destDir}`,
    data: { url: targetUrl, files: result.files },
  });
  return result;
}

module.exports = {
  URL_FILE_NAME,
  BAT_FILE_NAME,
  LNK_FILE_NAME,
  DOWNLOAD_FILE_NAME,
  studioUrl,
  internetShortcutContents,
  resolveDesktopDir,
  getAccessInfo,
  installShortcut,
};
