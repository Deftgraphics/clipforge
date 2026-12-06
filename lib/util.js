'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DIRS = {
  root: ROOT,
  tools: path.join(ROOT, 'tools'),
  clips: path.join(ROOT, 'clips'),
  data: path.join(ROOT, 'data'),
  tmp: path.join(ROOT, 'tmp'),
  public: path.join(ROOT, 'public'),
};

function ensureDirs() {
  for (const d of Object.values(DIRS)) {
    try { fs.mkdirSync(d, { recursive: true }); } catch (_) {}
  }
}

/** Point the clips folder at any writable location. Returns false if it cannot be created. */
function setClipsDir(dir) {
  if (!dir || typeof dir !== 'string') return false;
  try {
    const resolved = path.resolve(dir.trim());
    fs.mkdirSync(resolved, { recursive: true });
    const probe = path.join(resolved, '.cf-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    DIRS.clips = resolved;
    return true;
  } catch (_) {
    return false;
  }
}

function loadClipsDir() {
  const cfg = readJSON(path.join(DIRS.data, 'config.json'), {}) || {};
  if (cfg.clipsDir) {
    const ok = setClipsDir(cfg.clipsDir);
    if (!ok) console.warn('[clips] configured folder is not writable, using default:', cfg.clipsDir);
  }
  return DIRS.clips;
}

function killTree(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2500);
    }
  } catch (_) {}
}

/**
 * Run a command, streaming output lines. Never rejects — returns a result object.
 */
function run(cmd, args, opts = {}) {
  const { cwd, env, onOut, onErr, timeoutMs, stallMs, input } = opts;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { ...process.env, ...(env || {}) },
        windowsHide: true,
      });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String(e), error: e });
    }
    const MAX_OUT = 8 * 1024 * 1024;
    const MAX_ERR = 512 * 1024;
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let settled = false;
    let timer = null;
    let stallTimer = null;
    let stalled = false;

    const armStall = () => {
      if (!stallMs) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        killTree(child);
      }, stallMs);
    };

    if (timeoutMs) timer = setTimeout(() => killTree(child), timeoutMs);
    armStall();

    // ffmpeg reports progress with carriage returns, not newlines. Split on both,
    // otherwise the whole progress stream becomes one giant "line" and the real
    // error is impossible to find.
    const flush = (buf, cb) => {
      let m;
      const re = /\r\n|\r|\n/;
      while ((m = re.exec(buf))) {
        const line = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        if (cb) { try { cb(line); } catch (_) {} }
      }
      return buf;
    };

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        stdout += d;
        if (stdout.length > MAX_OUT) stdout = stdout.slice(-MAX_OUT);
        outBuf += d;
        armStall();
        outBuf = flush(outBuf, onOut);
      });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => {
        stderr += d;
        if (stderr.length > MAX_ERR) stderr = stderr.slice(-MAX_ERR);
        errBuf += d;
        armStall();
        errBuf = flush(errBuf, onErr);
      });
    }

    const clearAll = () => {
      if (timer) clearTimeout(timer);
      if (stallTimer) clearTimeout(stallTimer);
    };

    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearAll();
      resolve({ code: -1, stdout, stderr: stderr + '\n' + String(e.message || e), error: e, pid: child.pid });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearAll();
      resolve({ code: code === null ? -1 : code, signal, stalled, stdout, stderr, pid: child.pid });
    });

    if (input != null && child.stdin) {
      try { child.stdin.write(input); child.stdin.end(); } catch (_) {}
    }
    return child;
  });
}

/** Spawn detached-ish long process and return the child plus a promise. */
function spawnLong(cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env || {}) },
    windowsHide: true,
  });
  const done = new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let settled = false;

    const flush = (buf, cb) => {
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (cb) { try { cb(line); } catch (_) {} }
      }
      return buf;
    };

    child.stdout && child.stdout.setEncoding('utf8');
    child.stderr && child.stderr.setEncoding('utf8');
    child.stdout && child.stdout.on('data', (d) => {
      stdout += d; outBuf += d; outBuf = flush(outBuf, opts.onOut);
    });
    child.stderr && child.stderr.on('data', (d) => {
      stderr += d; errBuf += d; errBuf = flush(errBuf, opts.onErr);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      resolve({ code: -1, stdout, stderr: stderr + '\n' + (e.message || e), error: e });
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ code: code === null ? -1 : code, signal, stdout, stderr });
    });
  });
  return { child, done };
}

function parseTime(input) {
  if (input == null) return null;
  let s = String(input).trim().replace(/：/g, ':').replace(/,/g, '.');
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/i);
  if (hm && (hm[1] || hm[2] || hm[3])) {
    return (parseFloat(hm[1] || 0) * 3600) + (parseFloat(hm[2] || 0) * 60) + parseFloat(hm[3] || 0);
  }
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => (p.trim() === '' ? NaN : parseFloat(p)));
  if (nums.some((n) => isNaN(n))) return null;
  if (nums.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

function fmtTime(sec, forceHours = false) {
  if (sec == null || isNaN(sec)) return '--:--';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n) => String(n).padStart(2, '0');
  if (h > 0 || forceHours) return `${p(h)}:${p(m)}:${p(s)}`;
  return `${p(m)}:${p(s)}`;
}

function parseClock(label) {
  // "1:02:03" -> seconds, used by probe durations
  return parseTime(label);
}

function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function safeName(name, max = 90) {
  return String(name || 'clip')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, max) || 'clip';
}

function shortId(len = 6) {
  return crypto.randomBytes(16).toString('hex').slice(0, len);
}

function uid() {
  return Date.now().toString(36) + shortId(4);
}

function fileSize(p) {
  try { return fs.statSync(p).size; } catch (_) { return 0; }
}

function humanSize(bytes) {
  if (!bytes) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function readJSON(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return fallback; }
}

function writeJSON(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, p);
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
}

function sanitizeBaseName(name) {
  const b = path.basename(String(name || ''));
  if (!b || b === '.' || b === '..' || b.includes('\0')) return null;
  return b;
}

module.exports = {
  ROOT, DIRS, ensureDirs, run, spawnLong, killTree, parseTime, fmtTime, parseClock,
  safeName, shortId, uid, fileSize, humanSize, readJSON, writeJSON, rmrf, sanitizeBaseName, localStamp,
  setClipsDir, loadClipsDir,
};
