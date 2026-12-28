'use strict';

/**
 * Live local quality scan. Counts real files and runs real parsers.
 * Never prints canned "0 Errors / 826,500 files / PHPStan Level 9" unless those
 * tools actually exist and those numbers were measured.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT } = require('./store');
const { sanitizeUnderRoots } = require('./safe-path');

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.electron-user-data',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
]);

const JS_EXT = new Set(['.js', '.cjs', '.mjs']);
const PY_EXT = new Set(['.py']);
const PS1_EXT = new Set(['.ps1']);
const PHP_EXT = new Set(['.php']);

function workspaceRoot() {
  return path.resolve(ROOT, '..');
}

function pythonBin() {
  const candidates = process.platform === 'win32'
    ? ['C:\\Python312\\python.exe', 'C:\\Python311\\python.exe', 'C:\\Python310\\python.exe']
    : ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3', '/usr/bin/python'];
  return candidates.find((bin) => fs.existsSync(bin)) || null;
}

function walkFiles(dir, acc, limits, allowedRoots) {
  if (acc.all >= limits.maxWalk) {
    return;
  }
  const resolved = path.resolve(dir);
  const workspace = path.resolve(allowedRoots[0] || ROOT);
  const pub = path.resolve(allowedRoots[1] || ROOT);
  if (
    resolved !== workspace
    && !resolved.startsWith(workspace + path.sep)
    && resolved !== pub
    && !resolved.startsWith(pub + path.sep)
  ) {
    return;
  }
  let entries;
  try {
    entries = fs.readdirSync(resolved, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (acc.all >= limits.maxWalk) {
      return;
    }
    if (entry.name.startsWith('.') && entry.name !== '.') {
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === '.git') continue;
    }
    const full = path.join(resolved, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, acc, limits, allowedRoots);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    acc.all += 1;
    if (JS_EXT.has(ext)) acc.js.push(full);
    else if (PY_EXT.has(ext)) acc.py.push(full);
    else if (PS1_EXT.has(ext)) acc.ps1.push(full);
    else if (PHP_EXT.has(ext)) acc.php.push(full);
  }
}

function runNodeCheck(files) {
  const errors = [];
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
      timeout: 8000,
    });
    if (r.status !== 0) {
      errors.push({
        file,
        message: (r.stderr || r.stdout || 'node --check failed').trim().slice(0, 400),
      });
    }
  }
  return errors;
}

function runPyCompile(files) {
  const bin = pythonBin();
  if (!bin) {
    return { skipped: true, reason: 'python3 not at a known absolute path', errors: [] };
  }
  const errors = [];
  for (const file of files) {
    const r = spawnSync(bin, ['-m', 'py_compile', file], {
      encoding: 'utf8',
      timeout: 8000,
    });
    if (r.status !== 0) {
      errors.push({
        file,
        message: (r.stderr || r.stdout || 'py_compile failed').trim().slice(0, 400),
      });
    }
  }
  return { skipped: false, errors };
}

function optionalTool(name) {
  const known = {
    phpstan: ['/usr/bin/phpstan', '/usr/local/bin/phpstan'],
    psalm: ['/usr/bin/psalm', '/usr/local/bin/psalm'],
  };
  const bin = (known[name] || []).find((p) => fs.existsSync(p));
  if (!bin) {
    return { installed: false, name };
  }
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000 });
  return {
    installed: true,
    name,
    status: r.status,
    output: ((r.stdout || '') + (r.stderr || '')).trim().slice(0, 800),
  };
}

function scanQuality(options = {}) {
  const started = Date.now();
  const workspace = path.resolve(workspaceRoot());
  const requested = options.root
    ? sanitizeUnderRoots(options.root, [workspace, ROOT])
    : workspace;
  const root = requested || workspace;
  const maxWalk = Number(options.maxWalk || 8000);
  const jsLimit = Number(options.jsLimit || 120);
  const pyLimit = Number(options.pyLimit || 40);

  const acc = { all: 0, js: [], py: [], ps1: [], php: [] };
  walkFiles(root, acc, { maxWalk }, [workspace, path.resolve(ROOT)]);

  const jsSample = acc.js.slice(0, jsLimit);
  const pySample = acc.py.slice(0, pyLimit);
  const jsErrors = runNodeCheck(jsSample);
  const py = runPyCompile(pySample);

  const phpstan = optionalTool('phpstan');
  const psalm = optionalTool('psalm');
  const eslintBin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'eslint.cmd' : 'eslint');
  let eslint = { installed: false, name: 'eslint' };
  if (fs.existsSync(eslintBin)) {
    const r = spawnSync(eslintBin, ['--version'], { encoding: 'utf8', timeout: 8000 });
    eslint = { installed: true, name: 'eslint', version: (r.stdout || '').trim() };
  }

  const errorCount = jsErrors.length + (py.errors || []).length;
  const result = {
    success: true,
    source: 'live-local-scan',
    simulator: false,
    root,
    checkedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    walkedFiles: acc.all,
    capped: acc.all >= maxWalk,
    counts: {
      js: acc.js.length,
      py: acc.py.length,
      ps1: acc.ps1.length,
      php: acc.php.length,
    },
    checked: {
      js: jsSample.length,
      py: py.skipped ? 0 : pySample.length,
    },
    errors: {
      js: jsErrors,
      py: py.errors || [],
    },
    skipped: {
      python: py.skipped ? py.reason : null,
      phpstan: phpstan.installed ? null : 'phpstan not on PATH — not claimed',
      psalm: psalm.installed ? null : 'psalm not on PATH — not claimed',
      pyright: ['/usr/bin/pyright', '/usr/local/bin/pyright'].some((p) => fs.existsSync(p))
        ? null
        : 'pyright not at a known absolute path — not claimed',
      eslint: eslint.installed ? null : 'eslint not installed in promo-publisher',
    },
    tools: { phpstan, psalm, eslint },
    errorCount,
  };
  result.log = formatQualityLog(result);
  return result;
}

function formatQualityLog(report) {
  const lines = [
    `[SOURCE] live-local-scan · ran on this PC · not a template`,
    `[ROOT] ${report.root}`,
    `[WALK] ${report.walkedFiles} files (skipped node_modules/.git)${report.capped ? ' · hit cap' : ''}`,
    `[JS] found ${report.counts.js} · node --check on ${report.checked.js} · ${report.errors.js.length} syntax errors`,
    `[PY] found ${report.counts.py} · ${report.skipped.python || `py_compile on ${report.checked.py} · ${report.errors.py.length} errors`}`,
    `[PS1] found ${report.counts.ps1} · counted only (no Invoke-ScriptAnalyzer unless installed)`,
    `[PHP] found ${report.counts.php} · ${report.skipped.phpstan}`,
    `[PSALM] ${report.skipped.psalm}`,
    `[PYRIGHT] ${report.skipped.pyright}`,
    `[ESLINT] ${report.skipped.eslint || report.tools.eslint.version}`,
    `[RESULT] ${report.errorCount} parse errors in the files actually checked`,
    `[TIME] ${report.elapsedMs}ms · ${report.checkedAt}`,
  ];
  for (const err of report.errors.js.slice(0, 8)) {
    lines.push(`[JS-ERR] ${err.file}`);
    lines.push(`         ${err.message.split('\n')[0]}`);
  }
  for (const err of report.errors.py.slice(0, 8)) {
    lines.push(`[PY-ERR] ${err.file}`);
    lines.push(`         ${err.message.split('\n')[0]}`);
  }
  return lines.join('\n');
}

module.exports = {
  scanQuality,
  formatQualityLog,
  workspaceRoot,
};
