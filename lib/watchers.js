'use strict';
const fs = require('fs');
const path = require('path');
const { DIRS, ensureDirs, readJSON, writeJSON, run, uid, fmtTime, safeName } = require('./util');
const tools = require('./tools');
const jobs = require('./jobs');

const FILE = path.join(DIRS.data, 'channels.json');
const POLL_MS = 60000;
const CHUNK_MIN = 60;      // continuous mode: record 60-minute chunks
const SAMPLE_MIN = 15;     // sampling mode: 15 minutes of each window
const SAMPLE_EVERY_MIN = 180;

const state = {
  channels: [],
  timer: null,
  busy: false,
  lastTick: 0,
};

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { writeJSON(FILE, { channels: state.channels }); } catch (e) { console.error('[channels] save', e.message); }
  }, 200);
}

function emit() {
  save();
  try { jobs.emitter.emit('channels', publicList()); } catch (_) {}
}

function publicList() {
  return state.channels.map((c) => ({
    id: c.id, name: c.name, url: c.url, platform: c.platform, enabled: c.enabled,
    mode: c.mode, quality: c.quality, status: c.status, statusText: c.statusText,
    lastCheck: c.lastCheck || null, lastLive: c.lastLive || null,
    videoId: c.videoId || null, videoTitle: c.videoTitle || null,
    activeJobId: c.activeJobId || null, nextCheckAt: c.nextCheckAt || null,
    addedAt: c.addedAt, error: c.error || null,
    chunkMinutes: CHUNK_MIN, sampleMinutes: SAMPLE_MIN, sampleEveryMinutes: SAMPLE_EVERY_MIN,
  }));
}

function load() {
  ensureDirs();
  const data = readJSON(FILE, { channels: [] });
  if (Array.isArray(data.channels)) {
    state.channels = data.channels.map((c) => ({
      ...c,
      activeJobId: null,
      status: 'idle',
      statusText: 'waiting',
      nextCheckAt: Date.now() + 2000,
    }));
  }
}

function normalize(input) {
  let raw = String(input || '').trim();
  if (!raw) return null;
  if (raw.startsWith('@')) raw = 'https://www.youtube.com/' + raw;
  if (!/^https?:\/\//i.test(raw)) raw = 'https://www.youtube.com/@' + raw.replace(/^@/, '');
  let u;
  try { u = new URL(raw); } catch (_) { return null; }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const platform = host.includes('twitch') ? 'twitch' : host.includes('youtube') || host.includes('youtu.be') ? 'youtube' : null;
  if (!platform) return null;

  let clean = u.origin + u.pathname.replace(/\/+$/, '');
  let checkUrl;
  if (platform === 'youtube') {
    if (!/\/live$/i.test(clean)) clean += '/live';
    checkUrl = clean;
  } else {
    checkUrl = clean;
  }

  let name = '';
  if (platform === 'youtube') {
    const m = clean.match(/\/@([^/]+)/);
    name = m ? '@' + m[1] : (clean.match(/\/(channel|c|user)\/([^/]+)/) || [])[2] || host;
  } else {
    name = clean.split('/').pop() || host;
  }

  return { url: checkUrl, platform, name };
}

async function checkChannel(ch) {
  const bin = tools.resolve('ytdlp');
  if (!bin) return { live: false, status: 'error', error: 'yt-dlp is not installed' };

  const args = [
    '--no-warnings', '--no-playlist', '--socket-timeout', '15',
    '--print', '%(is_live)s\t%(id)s\t%(title)s\t%(channel)s',
  ];
  const cfg = readJSON(path.join(DIRS.data, 'config.json'), {}) || {};
  if (cfg.cookiesPath && fs.existsSync(cfg.cookiesPath)) args.push('--cookies', cfg.cookiesPath);
  args.push(ch.url);

  const res = await run(bin, args, { timeoutMs: 60000 });
  if (res.code !== 0) {
    const msg = (res.stderr || '').split('\n').filter(Boolean).slice(-2).join(' ').trim();
    if (/not currently live|is offline|live event will begin|no live|premiere/i.test(msg)) {
      return { live: false, status: 'offline' };
    }
    return { live: false, status: 'error', error: msg.slice(0, 300) };
  }

  const line = (res.stdout || '').split(/\r?\n/).filter((l) => l.includes('\t')).pop() || '';
  const [isLive, id, title, channelName] = line.split('\t');
  const live = String(isLive).toLowerCase() === 'true';
  if (!live) return { live: false, status: 'offline', videoId: id || null, videoTitle: title || null };
  return {
    live: true,
    status: 'live',
    videoId: id || null,
    videoTitle: title || null,
    channelName: channelName || null,
    watchUrl: ch.platform === 'youtube' && id ? `https://www.youtube.com/watch?v=${id}` : ch.url,
  };
}

function diskFreeBytes() {
  try {
    const st = fs.statfsSync(DIRS.clips);
    return Number(st.bavail) * Number(st.bsize);
  } catch (_) {
    return null;
  }
}

function addChannel(input, opts = {}) {
  const norm = normalize(input);
  if (!norm) throw new Error('Paste a YouTube or Twitch channel URL, or an @handle.');
  if (state.channels.some((c) => c.url === norm.url)) throw new Error('That channel is already on the list.');
  const ch = {
    id: uid(),
    name: opts.name || norm.name,
    url: norm.url,
    platform: norm.platform,
    enabled: true,
    mode: opts.mode === 'sample' ? 'sample' : 'continuous',
    quality: ['480', '720', '1080'].includes(String(opts.quality)) ? String(opts.quality) : '720',
    status: 'idle',
    statusText: 'queued for first check',
    lastCheck: null,
    lastLive: null,
    videoId: null,
    videoTitle: null,
    activeJobId: null,
    nextCheckAt: Date.now() + 1500,
    addedAt: Date.now(),
    error: null,
  };
  state.channels.push(ch);
  emit();
  kick();
  return ch;
}

function updateChannel(id, patch) {
  const ch = state.channels.find((c) => c.id === id);
  if (!ch) return null;
  if (typeof patch.enabled === 'boolean') {
    ch.enabled = patch.enabled;
    if (!ch.enabled) { ch.status = 'paused'; ch.statusText = 'paused'; }
    else { ch.status = 'idle'; ch.statusText = 'waiting'; ch.nextCheckAt = Date.now() + 1000; }
  }
  if (patch.mode === 'continuous' || patch.mode === 'sample') ch.mode = patch.mode;
  if (['480', '720', '1080'].includes(String(patch.quality))) ch.quality = String(patch.quality);
  emit();
  kick();
  return ch;
}

function removeChannel(id) {
  const i = state.channels.findIndex((c) => c.id === id);
  if (i < 0) return false;
  const ch = state.channels[i];
  if (ch.activeJobId) { try { jobs.cancelJob(ch.activeJobId); } catch (_) {} }
  state.channels.splice(i, 1);
  emit();
  return true;
}

function scheduleNext(ch, ms) {
  ch.nextCheckAt = Date.now() + ms;
}

function cleanTitle(t) {
  let s = String(t || '').replace(/\s*\d{4}-\d{2}-\d{2}.*$/, '').trim();
  if (s.length > 42) s = s.slice(0, 42).trim();
  return s;
}

function startCapture(ch, info) {
  const free = diskFreeBytes();
  if (free != null && free < 1.5 * 1024 * 1024 * 1024) {
    ch.status = 'disk-full';
    ch.statusText = 'paused — less than 1.5 GB free';
    ch.error = 'Free up disk space to resume automatic capture.';
    scheduleNext(ch, 10 * 60000);
    save();
    return;
  }

  const minutes = ch.mode === 'sample' ? SAMPLE_MIN : CHUNK_MIN;
  const streamTitle = cleanTitle(info.videoTitle);
  const job = jobs.addJob({
    mode: 'live',
    url: info.watchUrl || ch.url,
    title: `${ch.name} — ${streamTitle || 'live stream'}`,
    platform: ch.platform,
    quality: ch.quality,
    recordDuration: minutes * 60,
    splitInto: 1,
    clipLength: minutes * 60,
    prefix: `${ch.name} - ${streamTitle || 'live'}`,
    channelId: ch.id,
    channelName: ch.name,
    videoTitle: info.videoTitle || '',
    videoId: info.videoId || null,
  });
  ch.activeJobId = job.id;
  ch.status = 'recording';
  ch.statusText = `recording ${fmtTime(minutes * 60)}`;
  ch.error = null;
  save();
  emit();
}

async function tick() {
  if (state.busy) return;
  if (jobs.isPaused && jobs.isPaused()) return;
  const now = Date.now();
  const due = state.channels.filter((c) => c.enabled && !c.activeJobId && (!c.nextCheckAt || now >= c.nextCheckAt));
  if (!due.length) return;
  state.busy = true;
  try {
    for (const ch of due) {
      if (ch.activeJobId || !ch.enabled) continue;
      ch.status = ch.status === 'recording' ? ch.status : 'checking';
      ch.statusText = 'checking…';
      emit();
      let info;
      try {
        info = await checkChannel(ch);
      } catch (e) {
        info = { live: false, status: 'error', error: e.message };
      }
      ch.lastCheck = Date.now();
      ch.nextCheckAt = Date.now() + POLL_MS + Math.round(Math.random() * 15000);

      if (info.status === 'error') {
        ch.status = 'error';
        ch.statusText = 'check failed';
        ch.error = info.error;
      } else if (!info.live) {
        ch.status = 'offline';
        ch.statusText = 'offline — waiting for the next stream';
        ch.error = null;
        ch.videoId = null;
        ch.videoTitle = null;
      } else {
        ch.status = 'live';
        ch.statusText = 'LIVE';
        ch.videoId = info.videoId;
        ch.videoTitle = info.videoTitle;
        ch.lastLive = Date.now();
        ch.error = null;
        if (ch.mode === 'sample') {
          ch.nextCheckAt = Date.now() + SAMPLE_EVERY_MIN * 60000;
        }
        startCapture(ch, info);
      }
      save();
      emit();
      await new Promise((r) => setTimeout(r, 1200));
    }
  } finally {
    state.busy = false;
  }
}

function kick() {
  setTimeout(() => { tick().catch(() => {}); }, 300);
}

// React to job completion so continuous mode can chain the next chunk.
jobs.emitter.on('job', (job) => {
  if (!['done', 'error', 'canceled'].includes(job.status)) return;
  const ch = state.channels.find((c) => c.activeJobId === job.id || (job.channelId && c.id === job.channelId));
  if (!ch) return;
  if (ch.activeJobId === job.id) ch.activeJobId = null;
  if (!ch.enabled) return;

  if (job.status === 'error') {
    ch.status = 'error';
    ch.statusText = 'capture failed';
    ch.error = job.error || 'capture failed';
    scheduleNext(ch, 5 * 60000);
  } else if (ch.mode === 'continuous') {
    ch.status = 'live';
    ch.statusText = 'live — starting next chunk';
    scheduleNext(ch, 8000);
  } else {
    ch.status = 'live';
    ch.statusText = 'live — next sample later';
    scheduleNext(ch, SAMPLE_EVERY_MIN * 60000);
  }
  save();
  emit();
});

function checkNow(id) {
  const ch = state.channels.find((c) => c.id === id);
  if (!ch) return false;
  if (ch.activeJobId) return false;
  ch.nextCheckAt = Date.now();
  kick();
  return true;
}

function start() {
  load();
  if (state.timer) clearInterval(state.timer);
  state.timer = setInterval(() => { tick().catch(() => {}); }, 15000);
  state.timer.unref && state.timer.unref();
  kick();
}

function status() {
  return {
    channels: publicList(),
    disk: { freeBytes: diskFreeBytes(), clipsBytes: jobs.storage().bytes },
    pollSeconds: POLL_MS / 1000,
    chunkMinutes: CHUNK_MIN,
    sampleMinutes: SAMPLE_MIN,
    sampleEveryMinutes: SAMPLE_EVERY_MIN,
  };
}

module.exports = { start, addChannel, updateChannel, removeChannel, status, checkChannel, tick, checkNow };
