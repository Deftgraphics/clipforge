'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { DIRS, run, rmrf, ensureDirs } = require('./util');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_URLS = [
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
  'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
];

const downloadState = {
  ytdlp: { status: 'idle', pct: 0, received: 0, total: 0, message: '' },
  ffmpeg: { status: 'idle', pct: 0, received: 0, total: 0, message: '' },
};

let listener = () => {};
function onUpdate(fn) { listener = fn; }
function emit(tool) { try { listener(tool, downloadState[tool]); } catch (_) {} }

function localPath(exe) {
  return path.join(DIRS.tools, exe);
}

function exists(p) {
  try { return fs.statSync(p).isFile() && fs.statSync(p).size > 1024; } catch (_) { return false; }
}

function inPath(exe) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(cmd, [exe], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  const line = String(r.stdout || '').split(/\r?\n/).filter(Boolean)[0];
  return line && exists(line) ? line : null;
}

const cache = { at: 0, value: null };

function resolve(name) {
  const exe = name === 'ytdlp' ? 'yt-dlp.exe' : name === 'ffmpeg' ? 'ffmpeg.exe' : 'ffprobe.exe';
  const p = localPath(exe);
  if (exists(p)) return p;
  const w = inPath(exe.replace(/\.exe$/, ''));
  return w || null;
}

function versionOf(bin, args) {
  if (!bin) return null;
  const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (r.status !== 0) return null;
  const out = String(r.stdout || r.stderr || '').trim();
  const line = out.split(/\r?\n/)[0] || '';
  const m = line.match(/(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)/);
  if (m) return m[1];
  const m2 = line.match(/version\s+(\S+)/i);
  if (m2) return m2[1];
  return line.slice(0, 40) || null;
}

function status(force = false) {
  if (!force && cache.value && Date.now() - cache.at < 5000) return cache.value;
  const yt = resolve('ytdlp');
  const ff = resolve('ffmpeg');
  const fp = resolve('ffprobe');
  const value = {
    ytdlp: { ok: !!yt, path: yt, version: versionOf(yt, ['--version']), state: downloadState.ytdlp },
    ffmpeg: { ok: !!ff, path: ff, version: versionOf(ff, ['-version']), state: downloadState.ffmpeg },
    ffprobe: { ok: !!fp, path: fp, version: versionOf(fp, ['-version']) },
    ready: !!yt && !!ff && !!fp,
    platform: process.platform,
    toolsDir: DIRS.tools,
  };
  cache.at = Date.now();
  cache.value = value;
  return value;
}

async function download(url, dest, tool, label) {
  const st = downloadState[tool];
  st.status = 'downloading';
  st.pct = 0;
  st.received = 0;
  st.total = 0;
  st.message = label;
  emit(tool);

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') || 0);
  st.total = total;

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    let received = 0;
    let last = 0;
    const reader = res.body.getReader();
    const pump = () => reader.read().then(({ done, value }) => {
      if (done) { out.end(); return; }
      received += value.length;
      st.received = received;
      st.pct = total ? Math.min(99, Math.round((received / total) * 100)) : 0;
      const now = Date.now();
      if (now - last > 400) { last = now; emit(tool); }
      if (out.write(Buffer.from(value))) pump();
      else out.once('drain', pump);
    }).catch(reject);
    out.on('error', reject);
    out.on('finish', resolve);
    pump();
  });
}

async function installYtDlp() {
  ensureDirs();
  const dest = localPath('yt-dlp.exe');
  const tmp = dest + '.download';
  try {
    await download(YTDLP_URL, tmp, 'ytdlp', 'Downloading yt-dlp…');
    if (!exists(tmp)) throw new Error('Downloaded file looks empty');
    try { fs.rmSync(dest, { force: true }); } catch (_) {}
    fs.renameSync(tmp, dest);
    downloadState.ytdlp.status = 'done';
    downloadState.ytdlp.pct = 100;
    downloadState.ytdlp.message = 'yt-dlp installed';
    cache.value = null;
    emit('ytdlp');
    return status(true);
  } catch (e) {
    rmrf(tmp);
    downloadState.ytdlp.status = 'error';
    downloadState.ytdlp.message = e.message;
    emit('ytdlp');
    throw e;
  }
}

function psExpand(zip, dest) {
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`,
    ], { windowsHide: true });
    let err = '';
    ps.stderr.on('data', (d) => { err += d.toString(); });
    ps.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Unzip failed: ' + err.slice(0, 300)))));
    ps.on('error', reject);
  });
}

function findFile(root, name) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.toLowerCase() === name.toLowerCase()) return p;
    }
  }
  return null;
}

async function installFfmpeg() {
  ensureDirs();
  const zip = path.join(DIRS.tmp, 'ffmpeg.zip');
  const extractDir = path.join(DIRS.tmp, 'ffmpeg-extract');
  try {
    rmrf(extractDir);
    let lastErr = null;
    for (const url of FFMPEG_URLS) {
      try {
        await download(url, zip, 'ffmpeg', 'Downloading FFmpeg…');
        if (exists(zip)) { lastErr = null; break; }
      } catch (e) {
        lastErr = e;
        rmrf(zip);
      }
    }
    if (lastErr) throw lastErr;
    downloadState.ffmpeg.status = 'extracting';
    downloadState.ffmpeg.message = 'Extracting FFmpeg…';
    downloadState.ffmpeg.pct = 100;
    emit('ffmpeg');

    await psExpand(zip, extractDir);
    const ff = findFile(extractDir, 'ffmpeg.exe');
    const fp = findFile(extractDir, 'ffprobe.exe');
    if (!ff) throw new Error('ffmpeg.exe not found in archive');
    fs.copyFileSync(ff, localPath('ffmpeg.exe'));
    if (fp) fs.copyFileSync(fp, localPath('ffprobe.exe'));

    downloadState.ffmpeg.status = 'done';
    downloadState.ffmpeg.message = 'FFmpeg installed';
    cache.value = null;
    emit('ffmpeg');
    rmrf(extractDir);
    rmrf(zip);
    return status(true);
  } catch (e) {
    downloadState.ffmpeg.status = 'error';
    downloadState.ffmpeg.message = e.message;
    emit('ffmpeg');
    rmrf(zip);
    throw e;
  }
}

function ffmpegLocation() {
  return DIRS.tools;
}

module.exports = {
  status, resolve, installYtDlp, installFfmpeg, onUpdate, downloadState, ffmpegLocation,
  localPath, exists,
};
