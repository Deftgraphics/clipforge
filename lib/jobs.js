'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const {
  DIRS, ensureDirs, fileSize, fmtTime, readJSON, writeJSON, rmrf, safeName, uid, killTree, spawnLong, run, localStamp,
} = require('./util');
const ytdlp = require('./ytdlp');
const tools = require('./tools');

const emitter = new EventEmitter();
const JOBS_FILE = path.join(DIRS.data, 'jobs.json');

const state = {
  jobs: [],
  running: null,
  currentChild: null,
  queueTimer: null,
  paused: false,
};

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { writeJSON(JOBS_FILE, { jobs: state.jobs }); } catch (e) { console.error('[jobs] save failed', e.message); }
  }, 250);
}

function cleanStaleTmp() {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  let entries = [];
  try { entries = fs.readdirSync(DIRS.tmp); } catch (_) { return; }
  for (const name of entries) {
    if (!name.startsWith('job-')) continue;
    const full = path.join(DIRS.tmp, name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) rmrf(full);
    } catch (_) {}
  }
}

function load() {
  ensureDirs();
  cleanStaleTmp();
  const data = readJSON(JOBS_FILE, { jobs: [] });
  if (Array.isArray(data.jobs)) {
    state.jobs = data.jobs.map((j) => {
      if (j.status === 'running') {
        return { ...j, status: 'error', error: 'Interrupted — the app was closed while this job was running.', finishedAt: Date.now() };
      }
      return j;
    });
  }
  const q = readJSON(path.join(DIRS.data, 'queue.json'), { paused: false });
  state.paused = !!q.paused;
}

function queueState() {
  return {
    paused: state.paused,
    active: state.jobs.filter((j) => ['queued', 'running', 'scheduled'].includes(j.status)).length,
    queued: state.jobs.filter((j) => j.status === 'queued').length,
    running: state.jobs.filter((j) => j.status === 'running').length,
    scheduled: state.jobs.filter((j) => j.status === 'scheduled').length,
    done: state.jobs.filter((j) => ['done', 'error', 'canceled'].includes(j.status)).length,
  };
}

function setPaused(value) {
  state.paused = !!value;
  try { writeJSON(path.join(DIRS.data, 'queue.json'), { paused: state.paused }); } catch (_) {}
  emitter.emit('queue', queueState());
  if (!state.paused) pump();
  return state.paused;
}

function isPaused() { return state.paused; }

function emitJob(job) {
  save();
  emitter.emit('job', publicJob(job));
}

function publicJob(job) {
  return {
    id: job.id, mode: job.mode, status: job.status, progress: job.progress || 0,
    stage: job.stage || '', message: job.message || '', error: job.error || null,
    url: job.url, title: job.title, platform: job.platform, thumbnail: job.thumbnail,
    quality: job.quality, format: job.format, segments: job.segments,
    splitInto: job.splitInto || 1, clipLength: job.clipLength || job.recordDuration,
    scheduledAt: job.scheduledAt || null, createdAt: job.createdAt,
    startedAt: job.startedAt || null, finishedAt: job.finishedAt || null,
    channelId: job.channelId || null,
    channelName: job.channelName || null,
    videoTitle: job.videoTitle || null,
    clips: job.clips || [],
  };
}

function listJobs() {
  return state.jobs.slice().sort((a, b) => b.createdAt - a.createdAt).map(publicJob);
}

function getJob(id) {
  return state.jobs.find((j) => j.id === id) || null;
}

function addJob(input) {
  const job = {
    id: uid(),
    mode: input.mode === 'live' ? 'live' : 'vod',
    status: input.scheduledAt && input.scheduledAt > Date.now() ? 'scheduled' : 'queued',
    url: input.url,
    title: input.title || 'Untitled',
    platform: input.platform || 'other',
    thumbnail: input.thumbnail || '',
    quality: input.quality || 'best',
    format: input.format || 'mp4',
    segments: Array.isArray(input.segments) ? input.segments : [],
    recordDuration: input.recordDuration || 60,
    splitInto: Math.max(1, Math.min(40, Number(input.splitInto) || 1)),
    clipLength: Number(input.clipLength) || Number(input.recordDuration) || 60,
    scheduledAt: input.scheduledAt || null,
    prefix: input.prefix || '',
    progress: 0,
    stage: input.scheduledAt && input.scheduledAt > Date.now() ? 'scheduled' : 'queued',
    message: input.scheduledAt && input.scheduledAt > Date.now() ? 'Waiting for schedule' : 'Queued',
    error: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    clips: [],
    cancelRequested: false,
    channelId: input.channelId || null,
    channelName: input.channelName || null,
    videoTitle: input.videoTitle || null,
    videoId: input.videoId || null,
  };
  state.jobs.unshift(job);
  save();
  emitter.emit('job', publicJob(job));
  pump();
  return job;
}

function cancelJob(id) {
  const job = getJob(id);
  if (!job) return false;
  if (job.status === 'done' || job.status === 'error' || job.status === 'canceled') return false;
  job.cancelRequested = true;
  if (state.running === job.id && state.currentChild) killTree(state.currentChild);
  job.status = 'canceled';
  job.stage = 'canceled';
  job.message = 'Canceled';
  job.finishedAt = Date.now();
  emitJob(job);
  return true;
}

function removeJob(id) {
  const i = state.jobs.findIndex((j) => j.id === id);
  if (i < 0) return false;
  cancelJob(id);
  state.jobs.splice(i, 1);
  save();
  emitter.emit('removed', id);
  return true;
}

function pump() {
  if (state.running || state.paused) return;
  const next = state.jobs.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!next) return;
  runJob(next).catch((e) => console.error('[jobs] run error', e));
}

async function runJob(job) {
  state.running = job.id;
  job.status = 'running';
  job.startedAt = Date.now();
  job.stage = 'starting';
  job.message = 'Starting…';
  emitJob(job);
  try {
    if (job.mode === 'live') await runLive(job);
    else await runVod(job);
    if (job.status === 'canceled') return;
    job.status = 'done';
    job.stage = 'done';
    job.progress = 100;
    job.message = `${job.clips.length} clip${job.clips.length === 1 ? '' : 's'} ready`;
    job.finishedAt = Date.now();
    emitJob(job);
  } catch (e) {
    if (job.status === 'canceled') return;
    job.status = 'error';
    job.stage = 'error';
    job.error = String(e.message || e).slice(0, 1200);
    if (job._tail && job._tail.length) appendLog(job, job._tail.slice(-80).join('\n'));
    job.message = 'Failed';
    job.finishedAt = Date.now();
    emitJob(job);
  } finally {
    state.running = null;
    state.currentChild = null;
    save();
    setImmediate(pump);
  }
}

function findProduced(dir, base) {
  let files = [];
  try { files = fs.readdirSync(dir); } catch (_) { return null; }
  const matches = files
    .filter((f) => f.startsWith(base + '.') && !f.endsWith('.part') && !f.endsWith('.ytdl') && !f.endsWith('.json'))
    .map((f) => path.join(dir, f))
    .filter((p) => fileSize(p) > 0)
    .sort((a, b) => fileSize(b) - fileSize(a));
  return matches[0] || null;
}

function clipName(job, start, index, ext) {
  const base = safeName(job.prefix || job.title || 'clip', 70);
  const tc = fmtTime(start, true).replace(/:/g, '-');
  const part = job.segments.length > 1 ? ` p${String(index + 1).padStart(2, '0')}` : '';
  return `${base} ${tc}${part}.${ext}`;
}

function addClip(job, file, meta) {
  const name = path.basename(file);
  const thumbName = `thumb_${name.replace(/\.[^.]+$/, '')}.jpg`;
  const thumbPath = path.join(DIRS.clips, thumbName);
  const record = {
    id: path.basename(name, path.extname(name)),
    file: name,
    name,
    thumb: fs.existsSync(thumbPath) ? thumbName : null,
    start: meta.start,
    duration: meta.duration,
    size: fileSize(file),
    createdAt: Date.now(),
    platform: job.platform,
    sourceUrl: job.url,
    sourceTitle: job.title,
    channelName: job.channelName || null,
    videoTitle: job.videoTitle || null,
    videoId: job.videoId || null,
    jobId: job.id,
    format: path.extname(name).slice(1),
  };
  try {
    writeJSON(path.join(DIRS.clips, name + '.json'), record);
  } catch (e) { console.error('[jobs] sidecar failed', e.message); }
  job.clips.push(record);
  emitter.emit('clip', record);
  return record;
}

const MAX_CHUNK = Math.max(5, Number(process.env.CLIPFORGE_CHUNK_SEC) || 1200); // 20 min default - YouTube throttles very long ranges

function jobLogPath(job) {
  const dir = path.join(DIRS.data, 'logs');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return path.join(dir, 'job-' + job.id + '.log');
}

function appendLog(job, text) {
  if (!text) return;
  try {
    fs.appendFileSync(jobLogPath(job), '[' + new Date().toISOString() + '] ' + text + '\n');
  } catch (_) {}
}

async function downloadPiece(job, from, len, tmpdir, base, label, onProgress) {
  const template = path.join(tmpdir, base + '.%(ext)s');
  await ytdlp.downloadSegment({
    url: job.url,
    start: from,
    end: from + len,
    quality: job.quality,
    format: job.format,
    outTemplate: template,
    cookiesPath: readCookies(),
    onProgress,
    onLine: (line) => {
      const t = String(line || '').trim();
      if (!t) return;
      if (/^\[download\]\s+[\d.]+%/.test(t)) return;
      if (/^frame=/.test(t)) return;
      job._tail.push(t);
      if (job._tail.length > 300) job._tail.shift();
    },
  });
  const produced = findProduced(tmpdir, base);
  if (!produced) throw new Error(label + ': no file was produced');
  return produced;
}

async function runVod(job) {
  const total = job.segments.length || 1;
  job._tail = job._tail || [];
  for (let i = 0; i < job.segments.length; i++) {
    if (job.cancelRequested) throw new Error('canceled');
    const phaseStart = Date.now();
    const seg = job.segments[i];
    const start = Number(seg.start) || 0;
    const duration = Math.max(0.5, Number(seg.duration) || 0);
    const end = start + duration;

    job.stage = 'downloading';
    job.message = 'Clip ' + (i + 1) + '/' + total + ' - ' + fmtTime(start) + ' to ' + fmtTime(end);
    emitJob(job);

    const tmpdir = path.join(DIRS.tmp, 'job-' + job.id + '-' + i);
    rmrf(tmpdir);
    fs.mkdirSync(tmpdir, { recursive: true });

    const chunkCount = Math.max(1, Math.ceil(duration / MAX_CHUNK));
    const parts = [];

    const tick = setInterval(() => {
      if (job.status !== 'running') return;
      const secs = Math.round((Date.now() - phaseStart) / 1000);
      const partNote = chunkCount > 1 ? ' - part ' + Math.min(parts.length + 1, chunkCount) + '/' + chunkCount : '';
      job.message = 'Clip ' + (i + 1) + '/' + total + ' - ' + fmtTime(start) + ' to ' + fmtTime(end) + partNote + ' - working ' + secs + 's';
      emitJob(job);
    }, 3000);

    try {
      for (let c = 0; c < chunkCount; c++) {
        if (job.cancelRequested) throw new Error('canceled');
        const cs = start + c * MAX_CHUNK;
        const cd = Math.min(MAX_CHUNK, duration - c * MAX_CHUNK);
        const base = 'part' + String(c).padStart(2, '0');
        job.message = 'Clip ' + (i + 1) + '/' + total + ' - ' + fmtTime(cs) + ' to ' + fmtTime(cs + cd) +
          (chunkCount > 1 ? ' (part ' + (c + 1) + '/' + chunkCount + ')' : '');
        emitJob(job);

        let attempt = 0;
        let file = null;
        while (attempt < 2 && !file) {
          attempt++;
          try {
            file = await downloadPiece(job, cs, cd, tmpdir, base, 'Clip ' + (i + 1) + ' part ' + (c + 1), (pct) => {
              const overall = ((i + (c + Math.min(99, pct) / 100) / chunkCount) / total) * 100;
              job.progress = Math.min(99, Math.round(overall));
              if (Date.now() - (job._lastEmit || 0) > 500) { job._lastEmit = Date.now(); emitJob(job); }
            });
          } catch (e) {
            appendLog(job, 'attempt ' + attempt + ' failed: ' + (e.message || e));
            if (attempt >= 2) throw new Error('Clip ' + (i + 1) + ': ' + (e.message || e));
            job.message = 'Clip ' + (i + 1) + '/' + total + ' - network glitch, retrying...';
            emitJob(job);
            await new Promise((r) => setTimeout(r, 4000));
          }
        }
        parts.push(file);
      }
    } finally {
      clearInterval(tick);
    }

    if (job.cancelRequested) throw new Error('canceled');

    let produced = parts[0];
    if (parts.length > 1) {
      job.stage = 'joining';
      job.message = 'Clip ' + (i + 1) + '/' + total + ' - joining ' + parts.length + ' parts';
      emitJob(job);
      produced = path.join(tmpdir, 'joined.mp4');
      await ytdlp.concat(parts, produced);
    }

    const ext = path.extname(produced).slice(1).toLowerCase();
    const finalName = clipName(job, start, i, ext);
    const finalPath = path.join(DIRS.clips, finalName);
    try { fs.renameSync(produced, finalPath); }
    catch (_) { fs.copyFileSync(produced, finalPath); }

    job.stage = 'thumbnail';
    job.message = 'Clip ' + (i + 1) + '/' + total + ' - making thumbnail';
    emitJob(job);

    const at = Math.min(1.2, duration * 0.25);
    const thumbName = 'thumb_' + finalName.replace(/\.[^.]+$/, '') + '.jpg';
    if (ext !== 'mp3') await ytdlp.thumbnail(finalPath, path.join(DIRS.clips, thumbName), at);

    addClip(job, finalPath, { start, duration, end });
    job.progress = Math.round(((i + 1) / total) * 100);
    emitJob(job);
    rmrf(tmpdir);
  }
}

function readCookies() {
  const cfg = readJSON(path.join(DIRS.data, 'config.json'), {}) || {};
  if (cfg.cookiesPath && fs.existsSync(cfg.cookiesPath)) return cfg.cookiesPath;
  return null;
}

async function runLive(job) {
  const per = Math.max(5, Number(job.clipLength || job.recordDuration) || 60);
  const count = Math.max(1, Math.min(40, Number(job.splitInto) || 1));
  const duration = Math.min(per * count, 3 * 3600);
  const tmpdir = path.join(DIRS.tmp, `job-${job.id}`);
  rmrf(tmpdir);
  fs.mkdirSync(tmpdir, { recursive: true });
  const outFile = path.join(tmpdir, 'live.mp4');

  const bin = tools.resolve('ytdlp');
  const ff = tools.resolve('ffmpeg');
  if (!bin) throw new Error('yt-dlp is not installed');
  if (!ff) throw new Error('FFmpeg is not installed');

  job.stage = 'resolving';
  job.message = 'Resolving the live stream…';
  job.progress = 1;
  emitJob(job);

  const cap = job.quality && /^\d+$/.test(String(job.quality)) ? Number(job.quality) : 1080;
  const fmt = `bv*[height<=${cap}]+ba/b[height<=${cap}]/b`;
  const gargs = ['-g', '--no-warnings', '--no-playlist', '--socket-timeout', '20', '-f', fmt, '--ffmpeg-location', tools.ffmpegLocation()];
  const cookies = readCookies();
  if (cookies) gargs.push('--cookies', cookies);
  gargs.push(job.url);

  const resolved = await run(bin, gargs, { timeoutMs: 90000 });
  if (resolved.code !== 0) {
    const tail = (resolved.stderr || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ');
    throw new Error(tail || 'Could not resolve this live stream. It may be offline or private.');
  }
  const urls = (resolved.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
  if (!urls.length) throw new Error('No playable stream URL was returned. The stream may be offline or restricted.');

  job.stage = 'recording';
  job.message = `Recording ${fmtTime(duration)} from the live edge…`;
  job.progress = 2;
  emitJob(job);

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  if (urls.length >= 2) {
    args.push('-i', urls[0], '-i', urls[1], '-map', '0:v:0', '-map', '1:a:0');
  } else {
    args.push('-i', urls[0]);
  }
  args.push(
    '-t', String(duration),
    '-c', 'copy',
    '-movflags', '+faststart',
    '-avoid_negative_ts', 'make_zero',
    outFile
  );

  const started = Date.now();
  const { child, done } = spawnLong(ff, args, {
    onErr: (line) => { if (line.trim()) job._ffErr = line.trim(); },
  });
  state.currentChild = child;

  const ticker = setInterval(() => {
    if (job.cancelRequested) return;
    const elapsed = (Date.now() - started) / 1000;
    job.progress = Math.min(98, Math.round((elapsed / duration) * 96) + 2);
    job.message = `Recording · ${fmtTime(Math.min(elapsed, duration))} / ${fmtTime(duration)}`;
    emitJob(job);
  }, 1500);

  const hardStop = setTimeout(() => killTree(child), (duration + 90) * 1000);
  const result = await done;
  clearInterval(ticker);
  clearTimeout(hardStop);
  state.currentChild = null;

  if (job.cancelRequested) { rmrf(tmpdir); throw new Error('canceled'); }
  if (!fs.existsSync(outFile) || fileSize(outFile) < 4096) {
    rmrf(tmpdir);
    throw new Error(job._ffErr || result.stderr.slice(-300) || 'No data was recorded. The stream may be offline or blocked.');
  }

  job.stage = 'finalizing';
  job.message = 'Finalizing the recording…';
  emitJob(job);

  const stamp = localStamp();
  const base = safeName(`${job.prefix || job.title || 'live'} ${stamp}`, 90);
  const finalPath = path.join(DIRS.clips, `${base}.mp4`);
  try { fs.renameSync(outFile, finalPath); }
  catch (_) { fs.copyFileSync(outFile, finalPath); }

  const actual = (await ytdlp.ffprobeDuration(finalPath)) || Math.round((Date.now() - started) / 1000);

  if (count > 1) {
    job.stage = 'splitting';
    job.message = `Splitting into ${count} clips…`;
    emitJob(job);
    const parts = Math.min(count, Math.max(1, Math.ceil(actual / per)));
    for (let i = 0; i < parts; i++) {
      const s = i * per;
      const d = Math.min(per, actual - s);
      if (d < 1) break;
      const partPath = path.join(DIRS.clips, `${base} p${String(i + 1).padStart(2, '0')}.mp4`);
      await ytdlp.ffmpegTrim(finalPath, partPath, s, d);
      const partThumb = `thumb_${path.basename(partPath).replace(/\.[^.]+$/, '')}.jpg`;
      await ytdlp.thumbnail(partPath, path.join(DIRS.clips, partThumb), Math.min(2, Math.max(0.5, d / 3)));
      addClip(job, partPath, { start: s, duration: d });
      job.progress = Math.min(99, 90 + Math.round(((i + 1) / parts) * 9));
      job.message = `Clip ${i + 1}/${parts} ready`;
      emitJob(job);
    }
    try { fs.rmSync(finalPath, { force: true }); } catch (_) {}
  } else {
    const thumbName = `thumb_${path.basename(finalPath).replace(/\.[^.]+$/, '')}.jpg`;
    await ytdlp.thumbnail(finalPath, path.join(DIRS.clips, thumbName), Math.min(2, Math.max(0.5, actual / 3)));
    addClip(job, finalPath, { start: 0, duration: actual });
  }

  job.progress = 100;
  emitJob(job);
  rmrf(tmpdir);
}

// Scheduler tick
function startScheduler() {
  state.queueTimer = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const job of state.jobs) {
      if (job.status === 'scheduled' && job.scheduledAt && now >= job.scheduledAt) {
        job.status = 'queued';
        job.stage = 'queued';
        job.message = 'Queued';
        changed = true;
        emitJob(job);
      }
    }
    if (changed) pump();
    pump();
  }, 5000);
}

// -------- library --------
const MEDIA = new Set(['mp4', 'mkv', 'webm', 'ts', 'mov', 'mp3', 'm4a', 'wav']);

function listClips() {
  ensureDirs();
  let files = [];
  try { files = fs.readdirSync(DIRS.clips); } catch (_) { return []; }
  const clips = [];
  for (const f of files) {
    const ext = path.extname(f).slice(1).toLowerCase();
    if (!MEDIA.has(ext)) continue;
    const full = path.join(DIRS.clips, f);
    const meta = readJSON(full + '.json', null);
    const thumbName = `thumb_${path.basename(f, path.extname(f))}.jpg`;
    clips.push({
      id: meta?.id || path.basename(f, path.extname(f)),
      file: f,
      name: f,
      start: meta?.start ?? null,
      duration: meta?.duration ?? null,
      size: fileSize(full),
      createdAt: meta?.createdAt || (() => { try { return fs.statSync(full).mtimeMs; } catch (_) { return 0; } })(),
      platform: meta?.platform || 'other',
      sourceUrl: meta?.sourceUrl || '',
      sourceTitle: meta?.sourceTitle || '',
      channelName: meta?.channelName || '',
      videoTitle: meta?.videoTitle || '',
      format: ext,
      thumb: fs.existsSync(path.join(DIRS.clips, thumbName)) ? thumbName : null,
    });
  }
  return clips.sort((a, b) => b.createdAt - a.createdAt);
}

function deleteClip(file) {
  const base = path.basename(String(file || ''));
  if (!base || base.includes('..')) return false;
  const full = path.join(DIRS.clips, base);
  if (!full.startsWith(DIRS.clips)) return false;
  const stem = base.replace(/\.[^.]+$/, '');
  try { fs.rmSync(full, { force: true }); } catch (_) {}
  try { fs.rmSync(full + '.json', { force: true }); } catch (_) {}
  try { fs.rmSync(path.join(DIRS.clips, `thumb_${stem}.jpg`), { force: true }); } catch (_) {}
  return true;
}

function storage() {
  const clips = listClips();
  const bytes = clips.reduce((a, c) => a + c.size, 0);
  return { count: clips.length, bytes };
}

load();
startScheduler();

module.exports = {
  emitter, addJob, listJobs, getJob, cancelJob, removeJob, listClips, deleteClip, storage, publicJob, pump,
  queueState, setPaused, isPaused,
};
