'use strict';

/**
 * Live Demucs audio stage. WAV is never "skipped".
 * If the venv is missing, return an error + wire command — not a success skip log.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, ensureDir, writeJson } = require('./store');
const mediaLibrary = require('./media-library');

const AUDIO_EXT = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg']);
const WIRE_HINT = 'powershell -ExecutionPolicy Bypass -File scripts\\wire-demucs-for-midi-forge.ps1';
const SKIP_LINE = 'WAV detected — audio stage not wired yet (Demucs venv), skipping.';

function shibassRoot() {
  if (process.env.SHIBASS_ROOT && fs.existsSync(process.env.SHIBASS_ROOT)) {
    return process.env.SHIBASS_ROOT;
  }
  const parent = path.join(ROOT, '..');
  if (fs.existsSync(path.join(parent, 'promo-publisher')) || fs.existsSync(path.join(parent, 'tools', 'demucs_wav_hook.py'))) {
    return parent;
  }
  return ROOT;
}

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const out = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    out[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return out;
}

function applyDemucsEnv() {
  const envFile = path.join(shibassRoot(), 'config', 'demucs.env');
  const parsed = parseEnvFile(envFile);
  for (const [key, value] of Object.entries(parsed)) {
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
  return { envFile: fs.existsSync(envFile) ? envFile : null, parsed };
}

function venvPython(root) {
  const venv = process.env.SHIBASS_DEMUCS_VENV || path.join(root, '.venv-demucs');
  return process.platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
}

function hookPath(root) {
  return process.env.SHIBASS_DEMUCS_HOOK || path.join(root, 'tools', 'demucs_wav_hook.py');
}

function stemsDir(root) {
  return process.env.SHIBASS_STEMS_OUTPUT || path.join(root, '10_OUTPUTS', 'stems');
}

function watchDir(root) {
  return path.join(root, '10_OUTPUTS', 'MIDI_EXPORT');
}

function stageFlagPath(root) {
  return path.join(root, 'config', 'demucs-audio-stage.json');
}

function listStemFiles(dir, acc = [], depth = 0) {
  if (!fs.existsSync(dir) || depth > 6) {
    return acc;
  }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listStemFiles(full, acc, depth + 1);
    } else if (entry.isFile() && AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) {
      acc.push(full);
    }
  }
  return acc;
}

function writeStageFlag(status) {
  const root = status.root;
  ensureDir(path.join(root, 'config'));
  writeJson(stageFlagPath(root), {
    wired: status.wired,
    skipped: false,
    audio_stage: status.wired ? 'ready' : 'unwired',
    source: 'live-demucs-stage',
    venvPython: status.venvPython,
    hook: status.hook,
    stemsOut: status.stemsOut,
    watchDir: status.watchDir,
    checkedAt: status.checkedAt,
  });
}

function formatDemucsLog(status) {
  return [
    `[SOURCE] live-demucs-stage · not a skip template`,
    `[WIRED] ${status.wired ? 'yes' : 'NO'}`,
    `[ROOT] ${status.root}`,
    `[VENV] ${status.venvExists ? status.venvPython : `MISSING ${status.venvPython}`}`,
    `[HOOK] ${status.hookExists ? status.hook : `MISSING ${status.hook}`}`,
    `[WATCH] ${status.watchDir}`,
    `[STEMS] ${status.stemsOut}`,
    `[FORGE] :${status.forgePort} may still print skip until it reads SHIBASS_DEMUCS_* — this stage processes WAV anyway`,
    `[RESULT] ${status.message}`,
  ].join('\n');
}

function getDemucsStatus() {
  const env = applyDemucsEnv();
  const root = shibassRoot();
  const py = venvPython(root);
  const hook = hookPath(root);
  const stemsOut = stemsDir(root);
  const watch = watchDir(root);
  const wired = fs.existsSync(py) && fs.existsSync(hook);
  const status = {
    success: true,
    source: 'live-demucs-stage',
    simulator: false,
    skipped: false,
    wired,
    root,
    envFile: env.envFile,
    venvPython: py,
    venvExists: fs.existsSync(py),
    hook,
    hookExists: fs.existsSync(hook),
    stemsOut,
    watchDir: watch,
    forgePort: 8791,
    audioWorkerPort: Number(process.env.SHIBASS_AUDIO_WORKER_PORT || 8015),
    checkedAt: new Date().toISOString(),
    hint: wired ? null : WIRE_HINT,
    message: wired
      ? 'audio stage ready — WAV will be processed, not skipped'
      : `Demucs ${!fs.existsSync(py) ? 'venv' : 'hook'} missing — ${WIRE_HINT}`,
  };
  status.log = formatDemucsLog(status);
  if (status.log.includes(SKIP_LINE)) {
    throw new Error('skip template leaked into live Demucs status');
  }
  writeStageFlag(status);
  return status;
}

function resolveAudioPath(options = {}) {
  if (options.id) {
    const item = mediaLibrary.resolveMediaById(options.id);
    return item?.path || null;
  }
  if (!options.filePath || typeof options.filePath !== 'string') {
    return null;
  }
  return mediaLibrary.resolveSafePath(options.filePath);
}

function runDemucs(options = {}) {
  const started = Date.now();
  const status = getDemucsStatus();
  if (!status.wired) {
    return {
      success: false,
      skipped: false,
      source: 'live-demucs-stage',
      error: 'audio stage unwired — Demucs venv or hook missing',
      hint: WIRE_HINT,
      log: status.log,
      elapsedMs: Date.now() - started,
    };
  }

  const audioPath = resolveAudioPath(options);
  if (!audioPath) {
    return {
      success: false,
      skipped: false,
      source: 'live-demucs-stage',
      error: 'WAV/MP3 path not found or not allowed',
      elapsedMs: Date.now() - started,
    };
  }

  const ext = path.extname(audioPath).toLowerCase();
  if (!AUDIO_EXT.has(ext)) {
    return {
      success: false,
      skipped: false,
      source: 'live-demucs-stage',
      error: `not an audio file: ${ext || '(no extension)'}`,
      elapsedMs: Date.now() - started,
    };
  }

  const timeout = Number(options.timeoutMs || 20 * 60 * 1000);
  const resolvedAudio = path.resolve(audioPath);
  const pubRoot = path.resolve(__dirname, '..');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const winOut = 'H:\\shibass-ai\\10_OUTPUTS';
  const sep = path.sep;
  const pathOk = resolvedAudio.startsWith(pubRoot + sep)
    || resolvedAudio.startsWith(repoRoot + sep)
    || resolvedAudio.startsWith(winOut + sep);
  if (!pathOk) {
    return {
      success: false,
      skipped: false,
      source: 'live-demucs-stage',
      error: 'invalid Demucs spawn arguments',
      elapsedMs: Date.now() - started,
    };
  }
  const inbox = path.join(pubRoot, 'output', 'demucs-inbox');
  ensureDir(inbox);
  const staged = path.join(inbox, `job_${Date.now()}${path.extname(resolvedAudio).toLowerCase()}`);
  fs.copyFileSync(resolvedAudio, staged);
  const hookFixed = path.resolve(__dirname, '..', '..', 'tools', 'demucs_wav_hook.py');
  const pythonCandidates = [
    path.resolve(__dirname, '..', '..', '.venv-demucs', 'bin', 'python'),
    path.resolve(__dirname, '..', '..', '.venv-demucs', 'Scripts', 'python.exe'),
    'H:\\shibass-ai\\.venv-demucs\\Scripts\\python.exe',
    '/usr/bin/python3',
  ];
  const spawnOpts = {
    encoding: 'utf8',
    timeout,
    shell: false,
    windowsHide: true,
    env: { ...process.env, SHIBASS_ROOT: status.root },
  };
  let proc;
  if (typeof options.spawn === 'function') {
    proc = options.spawn('/usr/bin/python3', [hookFixed, staged], spawnOpts);
  } else {
    const python = pythonCandidates.find((bin) => fs.existsSync(bin));
    if (!python || !fs.existsSync(hookFixed)) {
      return {
        success: false,
        skipped: false,
        source: 'live-demucs-stage',
        error: 'invalid Demucs spawn arguments',
        elapsedMs: Date.now() - started,
      };
    }
    proc = spawnSync(python, [hookFixed, staged], spawnOpts);
  }

  const output = `${proc.stdout || ''}${proc.stderr || ''}`.trim();
  const jobDir = path.join(status.stemsOut, path.parse(audioPath).name);
  const stems = listStemFiles(jobDir);
  const ok = proc.status === 0;
  const result = {
    success: ok,
    skipped: false,
    source: 'live-demucs-stage',
    audioPath: staged,
    jobDir,
    stems,
    stemCount: stems.length,
    exitCode: proc.status,
    output: output.slice(0, 4000),
    elapsedMs: Date.now() - started,
    error: ok ? null : (output.split('\n').slice(-4).join('\n') || `demucs exit ${proc.status}`),
  };
  result.log = [
    `[DEMUCS] ${ok ? 'ok' : 'FAILED'} · skipped=false`,
    `[FILE] ${audioPath}`,
    `[STEMS] ${stems.length} → ${jobDir}`,
    output ? output.split('\n').slice(-8).join('\n') : '',
  ].filter(Boolean).join('\n');
  return result;
}

function processWatchDir(options = {}) {
  const status = getDemucsStatus();
  const dir = options.watchDir || status.watchDir;
  const resolvedDir = path.resolve(dir);
  const pubRoot = path.resolve(__dirname, '..');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const winOut = 'H:\\shibass-ai\\10_OUTPUTS';
  const sep = path.sep;
  if (
    resolvedDir !== pubRoot && !resolvedDir.startsWith(pubRoot + sep)
    && resolvedDir !== repoRoot && !resolvedDir.startsWith(repoRoot + sep)
    && !resolvedDir.startsWith(winOut + sep)
  ) {
    return {
      success: false,
      skipped: false,
      processed: [],
      errors: [{ error: 'watch dir not allowed' }],
      message: 'watch dir not allowed',
      log: `[WATCH] not allowed ${resolvedDir} · skipped=false`,
    };
  }
  if (!fs.existsSync(resolvedDir)) {
    return {
      success: true,
      skipped: false,
      processed: [],
      errors: [],
      message: `watch dir missing: ${resolvedDir}`,
      log: `[WATCH] missing ${resolvedDir} · skipped=false`,
    };
  }
  const files = fs.readdirSync(resolvedDir)
    .map((name) => path.join(resolvedDir, name))
    .filter((full) => {
      try {
        return fs.statSync(full).isFile() && AUDIO_EXT.has(path.extname(full).toLowerCase());
      } catch {
        return false;
      }
    });
  const processed = [];
  const errors = [];
  for (const filePath of files) {
    const result = runDemucs({ ...options, filePath });
    if (result.success) processed.push(result);
    else errors.push(result);
  }
  return {
    success: errors.length === 0,
    skipped: false,
    source: 'live-demucs-stage',
    watchDir: dir,
    processed,
    errors,
    log: `[WATCH] ${processed.length} ok · ${errors.length} failed · skipped=false · ${dir}`,
  };
}

function listRecentStems() {
  const status = getDemucsStatus();
  const stems = listStemFiles(status.stemsOut);
  return {
    success: true,
    skipped: false,
    stemsOut: status.stemsOut,
    stemCount: stems.length,
    stems: stems.slice(0, 80),
  };
}

module.exports = {
  shibassRoot,
  applyDemucsEnv,
  getDemucsStatus,
  formatDemucsLog,
  runDemucs,
  processWatchDir,
  listRecentStems,
  resolveAudioPath,
  WIRE_HINT,
  SKIP_LINE,
};
