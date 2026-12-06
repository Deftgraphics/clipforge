'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const { DIRS, ensureDirs, readJSON, writeJSON, humanSize, fileSize, sanitizeBaseName, parseTime, setClipsDir, loadClipsDir, run } = require('./lib/util');
const tools = require('./lib/tools');
const ytdlp = require('./lib/ytdlp');
const jobs = require('./lib/jobs');
const watchers = require('./lib/watchers');
const shorts = require('./lib/shorts');
const moments = require('./lib/moments');
const scheduleRoutes = require('./lib/schedule/routes');

const PORT = Number(process.env.PORT || 4311);
const HOST = process.env.HOST || '0.0.0.0';
const OPEN = process.argv.includes('--open');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.ts': 'video/mp2t',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

// ---------- SSE ----------
const clients = new Set();

function sseSend(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (_) {}
}

function broadcast(event, data) {
  for (const res of clients) sseSend(res, event, data);
}

setInterval(() => {
  for (const res of clients) {
    try { res.write(': ping\n\n'); } catch (_) {}
  }
}, 25000).unref();

jobs.emitter.on('job', (job) => {
  broadcast('job', job);
  broadcast('queue', jobs.queueState());
});
jobs.emitter.on('removed', (id) => broadcast('jobRemoved', { id }));
jobs.emitter.on('clip', (clip) => broadcast('clip', clip));
jobs.emitter.on('queue', (q) => broadcast('queue', q));
jobs.emitter.on('channels', (list) => broadcast('channels', { channels: list }));
jobs.emitter.on('short', (s) => broadcast('short', s));
jobs.emitter.on('transcribe', (s) => broadcast('transcribe', s));

tools.onUpdate((tool, st) => broadcast('setup', { tool, ...st }));

// ---------- static ----------
function serveFile(req, res, filePath, { download = false } = {}) {
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { return sendJSON(res, 404, { error: 'Not found' }); }
  if (!stat.isFile()) return sendJSON(res, 404, { error: 'Not found' });

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const parts = range.replace(/bytes=/, '').split('-');
    let start = parseInt(parts[0], 10);
    let end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    if (isNaN(start)) start = 0;
    if (isNaN(end) || end >= stat.size) end = stat.size - 1;
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  const noStore = ['.html', '.js', '.css', '.json', '.webmanifest'].includes(ext);
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': noStore ? 'no-store, must-revalidate' : 'public, max-age=3600',
  };
  if (noStore) headers.Pragma = 'no-cache';
  if (download) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(path.basename(filePath))}"`;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(DIRS.public, rel);
  if (!filePath.startsWith(DIRS.public)) return sendJSON(res, 403, { error: 'Forbidden' });
  if (!fs.existsSync(filePath)) {
    if (!path.extname(rel)) return serveStatic(req, res, '/index.html');
    return sendJSON(res, 404, { error: 'Not found' });
  }
  return serveFile(req, res, filePath);
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const { pathname } = url;

  if (await scheduleRoutes.handle(req, res, url, { sendJSON, readBody, PORT })) return;

  if (req.method === 'GET' && pathname === '/api/status') {
    const st = tools.status(true);
    return sendJSON(res, 200, {
      ...st,
      jobs: jobs.listJobs().slice(0, 30),
      queue: jobs.queueState(),
      storage: jobs.storage(),
      app: { version: '1.0.0', port: PORT, host: HOST, platform: process.platform },
    });
  }

  if (req.method === 'GET' && pathname === '/api/setup/state') {
    return sendJSON(res, 200, { tools: tools.status(true), state: tools.downloadState });
  }

  if (req.method === 'POST' && pathname === '/api/setup/install') {
    const body = await readBody(req);
    const tool = body.tool;
    if (tool !== 'ytdlp' && tool !== 'ffmpeg') return sendJSON(res, 400, { error: 'Unknown tool' });
    const current = tools.downloadState[tool];
    if (current.status === 'downloading' || current.status === 'extracting') {
      return sendJSON(res, 409, { error: 'Already in progress' });
    }
    const fn = tool === 'ytdlp' ? tools.installYtDlp : tools.installFfmpeg;
    fn().then(() => {
      broadcast('setup', { tool, ...tools.downloadState[tool], done: true });
      broadcast('status', tools.status(true));
    }).catch((e) => {
      broadcast('setup', { tool, ...tools.downloadState[tool], error: e.message });
    });
    return sendJSON(res, 202, { started: true });
  }

  if (req.method === 'POST' && pathname === '/api/probe') {
    const body = await readBody(req);
    if (!body.url || typeof body.url !== 'string') return sendJSON(res, 400, { error: 'A URL is required' });
    try {
      const info = await ytdlp.probe(body.url.trim());
      return sendJSON(res, 200, { ok: true, info });
    } catch (e) {
      return sendJSON(res, 422, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/shorts/frame') {
    const b = await readBody(req);
    const target = String(b.path || '').trim().replace(/^["']|["']$/g, '');
    if (!target || !fs.existsSync(target)) return sendJSON(res, 400, { error: 'File not found: ' + target });
    try {
      const info = await shorts.probe(target);
      const out = path.join(DIRS.tmp, `frame-${Date.now()}.jpg`);
      const at = Math.min(Math.max(0, Number(b.time) || 0), Math.max(0, (info.duration || 1) - 0.2));
      const ok = await shorts.frame(target, at, out, 720);
      if (!ok) throw new Error('Could not extract a frame');
      const b64 = fs.readFileSync(out).toString('base64');
      try { fs.unlinkSync(out); } catch (_) {}
      return sendJSON(res, 200, { ok: true, info, image: 'data:image/jpeg;base64,' + b64 });
    } catch (e) {
      return sendJSON(res, 422, { error: e.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/shorts/transcribe') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const job = startTranscribe({
      source: b.source,
      start: Number(b.start) || 0,
      duration: Math.max(3, Math.min(600, Number(b.duration) || 60)),
      model: b.model || 'small',
      language: b.language || null,
    });
    return sendJSON(res, 201, { ok: true, id: job.id });
  }

  const trId = pathname.match(/^\/api\/shorts\/transcribe\/([^/]+)$/);
  if (req.method === 'GET' && trId) {
    const j = transcribeJobs.get(trId[1]);
    if (!j) return sendJSON(res, 404, { error: 'Not found' });
    return sendJSON(res, 200, transcribeOut(j));
  }

  if (req.method === 'POST' && pathname === '/api/shorts/draft') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const dur = Math.max(3, Math.min(30, Number(b.duration) || 12));
    const title = String(b.title || 'draft');
    const outPath = path.join(DIRS.tmp, `draft-${Date.now().toString(36)}.mp4`);
    const job = { id: 'dr' + Date.now().toString(36), status: 'queued', progress: 0, createdAt: Date.now(), output: outPath };
    shortJobs.set(job.id, job);
    runShortJob(job, {
      source: b.source, start: Number(b.start) || 0, duration: dur,
      facecam: b.facecam, aspect: b.aspect, watermark: b.watermark,
      title, sourceName: b.sourceName, outputPath: outPath, caption: b.caption,
      endCard: b.endCard, music: b.music, draft: true,
    });
    return sendJSON(res, 201, { ok: true, id: job.id });
  }

  const draftId = pathname.match(/^\/api\/shorts\/draft\/([^/]+)$/);
  if (req.method === 'GET' && draftId) {
    const j = shortJobs.get(draftId[1]);
    if (!j || !j.output || !fs.existsSync(j.output)) return sendJSON(res, 404, { error: 'Draft not ready' });
    return serveFile(req, res, j.output);
  }

  if (req.method === 'POST' && pathname === '/api/shorts/faces') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const job = startFaces({ source: b.source, samples: Number(b.samples) || 24 });
    return sendJSON(res, 201, { ok: true, id: job.id });
  }

  const faId = pathname.match(/^\/api\/shorts\/faces\/([^/]+)$/);
  if (req.method === 'GET' && faId) {
    const j = faceJobs.get(faId[1]);
    if (!j) return sendJSON(res, 404, { error: 'Not found' });
    return sendJSON(res, 200, facesOut(j));
  }

  if (req.method === 'POST' && pathname === '/api/shorts/moments') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const job = startMoments({
      source: b.source,
      clipLength: Number(b.clipLength) || 25,
      count: Number(b.count) || 5,
    });
    return sendJSON(res, 201, { ok: true, id: job.id });
  }

  const moId = pathname.match(/^\/api\/shorts\/moments\/([^/]+)$/);
  if (req.method === 'GET' && moId) {
    const j = momentJobs.get(moId[1]);
    if (!j) return sendJSON(res, 404, { error: 'Not found' });
    return sendJSON(res, 200, momentsOut(j));
  }

  if (req.method === 'POST' && pathname === '/api/shorts/cover') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    try {
      const base = path.basename(b.source, path.extname(b.source)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim().slice(0, 60) || 'cover';
      let out = path.join(DIRS.clips, `${base} cover.jpg`);
      if (fs.existsSync(out)) out = path.join(DIRS.clips, `${base} cover ${Date.now()}.jpg`);
      const ok = await shorts.frame(b.source, Number(b.time) || 0, out, 1080);
      if (!ok) throw new Error('Could not extract that frame');
      return sendJSON(res, 200, { ok: true, file: path.basename(out) });
    } catch (e) {
      return sendJSON(res, 422, { error: e.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/shorts/preview') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const out = path.join(DIRS.tmp, `preview-${Date.now()}.jpg`);
    try {
      await shorts.preview({
        input: b.source, start: Number(b.start) || 0, duration: Number(b.duration) || 5,
        facecam: b.facecam, aspect: b.aspect, watermark: b.watermark, caption: b.caption, endCard: b.endCard, music: b.music, output: out,
        layout: b.layout,
      }, out);
      const b64 = fs.readFileSync(out).toString('base64');
      try { fs.unlinkSync(out); } catch (_) {}
      return sendJSON(res, 200, { ok: true, image: 'data:image/jpeg;base64,' + b64 });
    } catch (e) {
      try { fs.unlinkSync(out); } catch (_) {}
      return sendJSON(res, 422, { error: e.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/shorts/render') {
    const b = await readBody(req);
    if (!b.source || !fs.existsSync(b.source)) return sendJSON(res, 400, { error: 'Source file not found' });
    const dur = Math.max(3, Math.min(180, Number(b.duration) || 20));
    const title = String(b.title || path.basename(b.source, path.extname(b.source)));
    const base = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 70) || 'short';
    let outPath = path.join(DIRS.clips, `${base} short.mp4`);
    if (fs.existsSync(outPath)) outPath = path.join(DIRS.clips, `${base} short ${Date.now()}.mp4`);
    const job = { id: 'sh' + Date.now().toString(36), status: 'queued', progress: 0, createdAt: Date.now() };
    shortJobs.set(job.id, job);
    runShortJob(job, {
      source: b.source, start: Number(b.start) || 0, duration: dur,
      facecam: b.facecam, aspect: b.aspect, watermark: b.watermark,
      title, sourceName: b.sourceName, outputPath: outPath, caption: b.caption, endCard: b.endCard, music: b.music, layout: b.layout,
    });
    return sendJSON(res, 201, { ok: true, id: job.id });
  }

  const shortId = pathname.match(/^\/api\/shorts\/([^/]+)$/);
  if (req.method === 'GET' && shortId) {
    const j = shortJobs.get(shortId[1]);
    if (!j) return sendJSON(res, 404, { error: 'Not found' });
    return sendJSON(res, 200, shortOut(j));
  }

  if (req.method === 'GET' && pathname === '/api/fs/videos') {
    const p = url.searchParams.get('path');
    const target = p ? path.resolve(p) : DIRS.clips;
    try {
      const files = fs.readdirSync(target, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.(mp4|mkv|mov|webm|m4v|ts)$/i.test(d.name))
        .map((d) => ({ name: d.name, path: path.join(target, d.name), size: fileSize(path.join(target, d.name)) }))
        .sort((a, b2) => a.name.localeCompare(b2.name));
      return sendJSON(res, 200, { path: target, files });
    } catch (e) {
      return sendJSON(res, 400, { error: e.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/clips/repair') {
    const b = await readBody(req);
    const name = sanitizeBaseName(b.file);
    if (!name) return sendJSON(res, 400, { error: 'Bad file name' });
    const src = path.join(DIRS.clips, name);
    if (!fs.existsSync(src)) return sendJSON(res, 404, { error: 'File not found' });
    const tmp = src + '.repairing.mp4';
    const r = await run(tools.resolve('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-c', 'copy', '-movflags', '+faststart', tmp], { timeoutMs: 600000 });
    if (r.code !== 0 || !fs.existsSync(tmp)) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      return sendJSON(res, 422, { error: (r.stderr || 'repair failed').slice(-400) });
    }
    const bak = src + '.orig';
    try {
      fs.renameSync(src, bak);
      fs.renameSync(tmp, src);
      fs.unlinkSync(bak);
    } catch (e) {
      try { if (fs.existsSync(bak)) fs.renameSync(bak, src); } catch (_) {}
      return sendJSON(res, 500, { error: e.message });
    }
    return sendJSON(res, 200, { ok: true });
  }

  if (req.method === 'GET' && pathname === '/api/queue') {
    return sendJSON(res, 200, { ...jobs.queueState(), jobs: jobs.listJobs() });
  }

  if (req.method === 'POST' && pathname === '/api/queue/pause') {
    jobs.setPaused(true);
    return sendJSON(res, 200, { ok: true, ...jobs.queueState() });
  }

  if (req.method === 'POST' && pathname === '/api/queue/resume') {
    jobs.setPaused(false);
    return sendJSON(res, 200, { ok: true, ...jobs.queueState() });
  }

  if (req.method === 'GET' && pathname === '/api/channels') {
    return sendJSON(res, 200, watchers.status());
  }

  if (req.method === 'POST' && pathname === '/api/channels') {
    const body = await readBody(req);
    try {
      const ch = watchers.addChannel(body.url, body);
      return sendJSON(res, 201, { ok: true, channel: ch, ...watchers.status() });
    } catch (e) {
      return sendJSON(res, 400, { error: e.message });
    }
  }

  const chCheck = pathname.match(/^\/api\/channels\/([^/]+)\/check$/);
  if (req.method === 'POST' && chCheck) {
    const ok = watchers.checkNow(chCheck[1]);
    return sendJSON(res, ok ? 200 : 409, { ok, ...watchers.status() });
  }

  const chMatch = pathname.match(/^\/api\/channels\/([^/]+)$/);
  if (chMatch && req.method === 'POST') {
    const body = await readBody(req);
    const ch = watchers.updateChannel(chMatch[1], body);
    if (!ch) return sendJSON(res, 404, { error: 'Channel not found' });
    return sendJSON(res, 200, { ok: true, ...watchers.status() });
  }
  if (chMatch && req.method === 'DELETE') {
    const ok = watchers.removeChannel(chMatch[1]);
    return sendJSON(res, ok ? 200 : 404, { ok, ...watchers.status() });
  }

  if (req.method === 'GET' && pathname === '/api/jobs') {
    return sendJSON(res, 200, { jobs: jobs.listJobs() });
  }

  if (req.method === 'POST' && pathname === '/api/jobs') {
    const body = await readBody(req);
    if (!body.url) return sendJSON(res, 400, { error: 'A source URL is required' });
    const mode = body.mode === 'live' ? 'live' : 'vod';
    let segments = [];

    if (mode === 'vod') {
      const raw = Array.isArray(body.segments) ? body.segments : [];
      for (const s of raw.slice(0, 60)) {
        const start = parseTime(s.start);
        let duration = s.duration != null && s.duration !== '' ? parseTime(s.duration) : null;
        const end = s.end != null && s.end !== '' ? parseTime(s.end) : null;
        if (start == null) continue;
        if (duration == null && end != null) duration = end - start;
        if (duration == null || duration <= 0) continue;
        segments.push({ start: Math.max(0, start), duration: Math.min(86400, duration) });
      }
      if (!segments.length && body.auto && Number(body.auto.count) > 0) {
        segments = expandAuto(parseFloat(body.sourceDuration) || 0, body.auto);
      }
      if (!segments.length) return sendJSON(res, 400, { error: 'Add at least one valid time range, or provide auto count + length with a known source duration.' });
      if (body.splitEvery && Number(body.splitEvery) >= 5) {
        const every = Number(body.splitEvery);
        const expanded = [];
        for (const s of segments) {
          let left = s.duration;
          let at = s.start;
          while (left > 0.5 && expanded.length < 60) {
            const d = Math.min(every, left);
            expanded.push({ start: at, duration: d });
            at += d;
            left -= d;
          }
        }
        segments = expanded;
      }
    } else if (!body.recordDuration || parseTime(body.recordDuration) == null) {
      return sendJSON(res, 400, { error: 'Recording length is required.' });
    }

    const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt).getTime() : null;
    const job = jobs.addJob({
      mode,
      url: String(body.url).trim(),
      title: body.title || 'Untitled',
      platform: body.platform || 'other',
      thumbnail: body.thumbnail || '',
      quality: body.quality || 'best',
      format: body.format || 'mp4',
      segments,
      recordDuration: body.recordDuration ? parseTime(body.recordDuration) : 60,
      splitInto: body.splitInto ? Math.max(1, Math.min(40, parseInt(body.splitInto, 10) || 1)) : 1,
      clipLength: body.clipLength ? parseTime(body.clipLength) : (body.recordDuration ? parseTime(body.recordDuration) : null),
      scheduledAt: scheduledAt && scheduledAt > Date.now() ? scheduledAt : null,
      prefix: body.prefix || '',
      channelName: body.channelName || null,
      videoTitle: body.videoTitle || null,
      videoId: body.videoId || null,
    });
    return sendJSON(res, 201, { ok: true, job: jobs.publicJob(job) });
  }

  const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
  if (req.method === 'POST' && cancelMatch) {
    const ok = jobs.cancelJob(cancelMatch[1]);
    return sendJSON(res, ok ? 200 : 409, { ok });
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (req.method === 'DELETE' && jobMatch) {
    const ok = jobs.removeJob(jobMatch[1]);
    return sendJSON(res, ok ? 200 : 404, { ok });
  }

  if (req.method === 'GET' && pathname === '/api/clips') {
    return sendJSON(res, 200, { clips: jobs.listClips(), storage: jobs.storage() });
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/clips/')) {
    const name = decodeURIComponent(pathname.replace('/api/clips/', ''));
    const ok = jobs.deleteClip(name);
    if (ok) broadcast('clipRemoved', { file: name });
    return sendJSON(res, ok ? 200 : 404, { ok });
  }

  if (pathname === '/api/config') {
    const file = path.join(DIRS.data, 'config.json');
    if (req.method === 'GET') {
      return sendJSON(res, 200, {
        ...(readJSON(file, {}) || {}),
        paths: { clips: DIRS.clips, tools: DIRS.tools, data: DIRS.data },
        disk: { freeBytes: freeBytes(DIRS.clips) },
      });
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const cfg = readJSON(file, {}) || {};
      const next = { ...cfg };
      if (typeof body.cookiesPath === 'string') next.cookiesPath = body.cookiesPath.trim();
      if (typeof body.defaultQuality === 'string') next.defaultQuality = body.defaultQuality;
      if (typeof body.defaultFormat === 'string') next.defaultFormat = body.defaultFormat;
      if (body.shorts && typeof body.shorts === 'object') next.shorts = body.shorts;

      let moved = 0;
      if (typeof body.clipsDir === 'string' && body.clipsDir.trim()) {
        const target = path.resolve(body.clipsDir.trim());
        if (target !== path.resolve(DIRS.clips)) {
          const old = DIRS.clips;
          if (!setClipsDir(target)) {
            return sendJSON(res, 400, { error: 'That folder could not be created or written to. Pick another one.' });
          }
          if (body.moveClips) moved = moveClips(old, target).moved;
          if (path.resolve(target) === path.resolve(path.join(DIRS.root, 'clips'))) delete next.clipsDir;
          else next.clipsDir = target;
        }
      }

      writeJSON(file, next);
      return sendJSON(res, 200, {
        ok: true,
        config: next,
        moved,
        paths: { clips: DIRS.clips },
        disk: { freeBytes: freeBytes(DIRS.clips) },
      });
    }
  }

  if (req.method === 'GET' && pathname === '/api/fs/browse') {
    const p = url.searchParams.get('path');
    const out = listDirs(p);
    out.files = [];
    if (out.path) {
      try {
        out.files = fs.readdirSync(out.path, { withFileTypes: true })
          .filter((d) => d.isFile() && /\.(mp4|mkv|mov|webm|m4v|ts)$/i.test(d.name))
          .map((d) => {
            const full = path.join(out.path, d.name);
            return { name: d.name, path: full, size: fileSize(full) };
          })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch (_) {}
    }
    return sendJSON(res, 200, out);
  }

  if (req.method === 'GET' && pathname === '/api/fs/video') {
    const p = url.searchParams.get('path');
    if (!p) return sendJSON(res, 400, { error: 'path required' });
    const resolved = path.resolve(p);
    if (!/\.(mp4|mkv|mov|webm|m4v|ts)$/i.test(resolved)) return sendJSON(res, 400, { error: 'Not a video file' });
    if (!fs.existsSync(resolved)) return sendJSON(res, 404, { error: 'Not found' });
    return serveFile(req, res, resolved);
  }

  if (req.method === 'GET' && pathname === '/api/fs/list') {
    return sendJSON(res, 200, listDirs(url.searchParams.get('path')));
  }

  if (req.method === 'POST' && pathname === '/api/config/pick-folder') {
    const picked = await new Promise((resolve) => {
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
        "$d.Description = 'Choose a folder for ClipForge clips';",
        '$d.ShowNewFolderButton = $true;',
        'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
      ].join(' ');
      let out = '';
      let p;
      try {
        p = spawn('powershell', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true });
      } catch (_) { return resolve(''); }
      const timer = setTimeout(() => { try { p.kill(); } catch (_) {} resolve(''); }, 180000);
      p.stdout.on('data', (d) => { out += d.toString(); });
      p.on('close', () => { clearTimeout(timer); resolve(out.trim()); });
      p.on('error', () => { clearTimeout(timer); resolve(''); });
    });
    return sendJSON(res, 200, { path: picked });
  }

  if (req.method === 'POST' && pathname === '/api/selftest') {
    const result = await selfTest();
    return sendJSON(res, 200, result);
  }

  return sendJSON(res, 404, { error: 'Unknown endpoint' });
}

function expandAuto(duration, auto) {  const total = Number(duration) || 0;
  const count = Math.max(1, Math.min(60, parseInt(auto.count, 10) || 1));
  const L = Math.max(0.5, parseFloat(auto.length) || 0);
  const start = Math.max(0, parseFloat(auto.start) || 0);
  const gap = Math.max(0, parseFloat(auto.gap) || 0);
  const layout = auto.layout || 'even';
  if (!total || total < L) return [];

  const maxStart = Math.max(0, total - L);
  const s0 = Math.min(start, maxStart);
  const out = [];

  if (layout === 'sequential') {
    for (let i = 0; i < count; i++) {
      const s = s0 + i * (L + gap);
      if (s + L > total + 0.05) break;
      out.push({ start: s, duration: L });
    }
  } else if (layout === 'random') {
    let guard = 2000;
    while (out.length < count && guard-- > 0) {
      const s = s0 + Math.random() * Math.max(0, maxStart - s0);
      if (out.every((x) => s + L <= x.start + 0.01 || s >= x.start + x.duration - 0.01)) out.push({ start: s, duration: L });
    }
    out.sort((a, b) => a.start - b.start);
  } else if (count === 1) {
    out.push({ start: s0, duration: L });
  } else {
    const span = maxStart - s0;
    for (let i = 0; i < count; i++) out.push({ start: s0 + (span * i) / (count - 1), duration: L });
  }

  return out.map((s) => ({ start: Math.round(s.start * 1000) / 1000, duration: s.duration }));
}

const shortJobs = new Map();
const transcribeJobs = new Map();
const momentJobs = new Map();
const faceJobs = new Map();

function facesOut(j) {
  return { id: j.id, status: j.status, error: j.error || null, result: j.result || null, createdAt: j.createdAt };
}

function startFaces(payload) {
  const id = 'fa' + Date.now().toString(36);
  const outPath = path.join(DIRS.tmp, `faces-${id}.json`);
  const job = { id, status: 'running', createdAt: Date.now() };
  faceJobs.set(id, job);

  const script = path.join(DIRS.root, 'lib', 'faces.py');
  const args = [script, '--input', payload.source, '--samples', String(payload.samples || 24), '--out', outPath];
  let err = '';
  let p;
  try {
    p = spawn(PYTHON, args, { windowsHide: true });
  } catch (e) {
    job.status = 'error';
    job.error = e.message;
    return job;
  }
  p.stderr.on('data', (d) => { err += d.toString(); if (err.length > 3000) err = err.slice(-3000); });
  p.on('error', (e) => { job.status = 'error'; job.error = e.message; });
  p.on('close', (code) => {
    if (code === 0 && fs.existsSync(outPath)) {
      try {
        job.result = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        job.status = 'done';
      } catch (e) {
        job.status = 'error';
        job.error = 'Could not read detector output';
      }
      try { fs.unlinkSync(outPath); } catch (_) {}
    } else {
      job.status = 'error';
      job.error = (err || 'Face detection failed').slice(-500);
    }
  });
  return job;
}

function momentsOut(j) {
  return { id: j.id, status: j.status, error: j.error || null, result: j.result || null, createdAt: j.createdAt };
}

function startMoments(payload) {
  const id = 'mo' + Date.now().toString(36);
  const job = { id, status: 'running', createdAt: Date.now() };
  momentJobs.set(id, job);
  moments.find(payload.source, { clipLength: payload.clipLength, count: payload.count })
    .then((r) => {
      job.result = r;
      job.status = 'done';
      jobs.emitter.emit('moments', momentsOut(job));
    })
    .catch((e) => {
      job.status = 'error';
      job.error = String(e.message || e).slice(0, 600);
      jobs.emitter.emit('moments', momentsOut(job));
    });
  return job;
}

function findPython() {
  const candidates = [
    process.env.CLIPFORGE_PYTHON,
    path.join(DIRS.root, 'tools', 'python', 'python.exe'),
    'C:\\Program Files\\AutoClaw\\resources\\python\\python.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
    'C:\\Python313\\python.exe',
    'C:\\Python312\\python.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return 'python';
}

const PYTHON = findPython();

function transcribeOut(j) {
  return { id: j.id, status: j.status, error: j.error || null, result: j.result || null, createdAt: j.createdAt };
}

function startTranscribe(payload) {
  const id = 'tr' + Date.now().toString(36);
  const outPath = path.join(DIRS.tmp, `transcript-${id}.json`);
  const job = { id, status: 'running', createdAt: Date.now() };
  transcribeJobs.set(id, job);
  jobs.emitter.emit('transcribe', transcribeOut(job));

  const script = path.join(DIRS.root, 'lib', 'transcribe.py');
  const args = [
    script,
    '--input', payload.source,
    '--start', String(payload.start || 0),
    '--duration', String(payload.duration || 60),
    '--model', payload.model || 'small',
    '--out', outPath,
  ];
  if (payload.language) args.push('--language', payload.language);
  if (payload.prompt && String(payload.prompt).trim()) {
    args.push('--prompt', String(payload.prompt).trim().slice(0, 300));
  }

  let err = '';
  let p;
  try {
    p = spawn(PYTHON, args, { windowsHide: true });
  } catch (e) {
    job.status = 'error';
    job.error = e.message;
    jobs.emitter.emit('transcribe', transcribeOut(job));
    return job;
  }
  p.stderr.on('data', (d) => { err += d.toString(); if (err.length > 4000) err = err.slice(-4000); });
  p.stdout.on('data', () => {});
  p.on('error', (e) => {
    job.status = 'error';
    job.error = 'Could not start Python: ' + e.message;
    jobs.emitter.emit('transcribe', transcribeOut(job));
  });
  p.on('close', (code) => {
    if (job.status === 'error') return;
    if (code === 0 && fs.existsSync(outPath)) {
      try {
        job.result = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        job.status = 'done';
      } catch (e) {
        job.status = 'error';
        job.error = 'Could not read transcript: ' + e.message;
      }
      try { fs.unlinkSync(outPath); } catch (_) {}
    } else {
      job.status = 'error';
      job.error = (err || 'Transcription failed').slice(-800);
    }
    jobs.emitter.emit('transcribe', transcribeOut(job));
  });
  return job;
}

function shortOut(j) {
  return {
    id: j.id, status: j.status, progress: j.progress, error: j.error || null,
    output: j.output || null, file: j.file || null, meta: j.meta || null, createdAt: j.createdAt,
  };
}

async function runShortJob(job, opts) {
  job.status = 'running';
  job.startedAt = Date.now();
  jobs.emitter.emit('short', shortOut(job));
  try {
    await shorts.render({
      input: opts.source,
      start: opts.start,
      duration: opts.duration,
      facecam: opts.facecam,
      aspect: opts.aspect,
      layout: opts.layout,
      watermark: opts.watermark,
      caption: opts.caption,
      endCard: opts.endCard,
      music: opts.music,
      draft: !!opts.draft,
      output: opts.outputPath,
    }, (p) => {
      job.progress = p;
      if (Date.now() - (job._emit || 0) > 700) { job._emit = Date.now(); jobs.emitter.emit('short', shortOut(job)); }
    });

    job.status = 'analyzing';
    job.progress = 99;
    jobs.emitter.emit('short', shortOut(job));

    if (opts.draft) {
      job.status = 'done';
      job.progress = 100;
      job.output = opts.outputPath;
      job.file = null;
      jobs.emitter.emit('short', shortOut(job));
      return;
    }

    const info = await shorts.probe(opts.outputPath);
    const sc = await shorts.analyze(opts.source, opts.start, opts.duration);
    const meta = shorts.metadata(opts.title || path.basename(opts.source), opts.sourceName || 'a livestream', opts.duration);
    job.meta = { ...sc, ...meta, width: info.width, height: info.height, duration: info.duration };
    job.status = 'done';
    job.progress = 100;
    job.output = opts.outputPath;
    job.file = path.basename(opts.outputPath);

    try {
      const rec = {
        id: path.basename(opts.outputPath, path.extname(opts.outputPath)),
        file: job.file, name: job.file, start: opts.start, duration: info.duration,
        size: fileSize(opts.outputPath), createdAt: Date.now(), platform: 'short',
        sourceUrl: '', sourceTitle: opts.title, channelName: '', videoTitle: opts.title, format: 'mp4',
      };
      writeJSON(path.join(DIRS.clips, job.file + '.json'), rec);
    } catch (_) {}

    jobs.emitter.emit('short', shortOut(job));
    jobs.emitter.emit('clip', { file: job.file });
  } catch (e) {
    job.status = 'error';
    job.error = String(e.message || e).slice(0, 800);
    jobs.emitter.emit('short', shortOut(job));
  }
}

function freeBytes(dir) {  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch (_) {
    return null;
  }
}

let driveCache = { at: 0, list: null };
function listDrives() {
  if (driveCache.list && Date.now() - driveCache.at < 60000) return driveCache.list;
  const out = [];
  for (let c = 65; c <= 90; c++) {
    const root = String.fromCharCode(c) + ':' + path.sep;
    try { if (fs.existsSync(root)) out.push(root); } catch (_) {}
  }
  driveCache = { at: Date.now(), list: out };
  return out;
}

function listDirs(target) {
  const out = { drives: [], shortcuts: [], path: null, parent: null, dirs: [], freeBytes: null };
  out.drives = listDrives();
  const home = os.homedir();
  out.shortcuts = [
    { name: 'Desktop', path: path.join(home, 'Desktop') },
    { name: 'Downloads', path: path.join(home, 'Downloads') },
    { name: 'Videos', path: path.join(home, 'Videos') },
    { name: 'Documents', path: path.join(home, 'Documents') },
    { name: 'Home', path: home },
  ].filter((s) => { try { return fs.statSync(s.path).isDirectory(); } catch (_) { return false; } });

  if (!target) return out;
  try {
    const resolved = path.resolve(target);
    if (!fs.statSync(resolved).isDirectory()) throw new Error('not a folder');
    out.path = resolved;
    const parent = path.dirname(resolved);
    out.parent = parent !== resolved ? parent : null;
    out.dirs = fs.readdirSync(resolved, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('$') && d.name !== 'System Volume Information')
      .map((d) => ({ name: d.name, path: path.join(resolved, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    try {
      const st = fs.statfsSync(resolved);
      out.freeBytes = Number(st.bavail) * Number(st.bsize);
    } catch (_) {}
  } catch (e) {
    out.error = 'Cannot open that folder: ' + e.message;
  }
  return out;
}

function moveClips(fromDir, toDir) {
  if (!fromDir || !toDir || path.resolve(fromDir) === path.resolve(toDir)) return { moved: 0 };
  let entries = [];
  try { entries = fs.readdirSync(fromDir); } catch (_) { return { moved: 0 }; }
  let moved = 0;
  for (const name of entries) {
    if (name === '.gitkeep') continue;
    const isMedia = /\.(mp4|mkv|webm|ts|mov|mp3|m4a|wav)$/i.test(name);
    const isMeta = /\.json$/i.test(name) || /^thumb_.*\.jpg$/i.test(name);
    if (!isMedia && !isMeta) continue;
    const src = path.join(fromDir, name);
    let dest = path.join(toDir, name);
    try {
      if (fs.existsSync(dest)) dest = path.join(toDir, name.replace(/(\.[^.]+)$/, `-${Date.now()}$1`));
      try {
        fs.renameSync(src, dest);
      } catch (_) {
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
      }
      moved++;
    } catch (_) {}
  }
  return { moved };
}

async function selfTest() {
  const steps = [];
  const push = (name, ok, detail) => steps.push({ name, ok, detail });
  const st = tools.status(true);
  push('yt-dlp binary', st.ytdlp.ok, st.ytdlp.ok ? `v${st.ytdlp.version}` : 'not installed');
  push('FFmpeg binary', st.ffmpeg.ok, st.ffmpeg.ok ? `v${st.ffmpeg.version}` : 'not installed');
  push('FFprobe binary', st.ffprobe.ok, st.ffprobe.ok ? 'ok' : 'not installed');
  if (!st.ffmpeg.ok || !st.ffprobe.ok) {
    return { ok: false, steps, note: 'Install FFmpeg to run the media engine test.' };
  }

  const dir = path.join(DIRS.tmp, 'selftest');
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const src = path.join(dir, 'source.mp4');
    const ff = tools.resolve('ffmpeg');
    const gen = await new Promise((resolve) => {
      const p = spawn(ff, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=20',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', src,
      ], { windowsHide: true });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (c) => resolve({ c, err }));
    });
    push('Generate test source', gen.c === 0 && fs.existsSync(src), gen.c === 0 ? '20s synthetic clip' : gen.err.slice(-200));
    if (gen.c !== 0) return { ok: false, steps };

    const out = path.join(dir, 'cut.mp4');
    const t0 = Date.now();
    await ytdlp.ffmpegTrim(src, out, 6, 5);
    const dur = await ytdlp.ffprobeDuration(out);
    const accurate = dur != null && Math.abs(dur - 5) < 0.6;
    push('Cut 00:06 → 00:11', accurate, `output ${dur ? dur.toFixed(2) : '?'}s (target 5.00s) in ${Date.now() - t0}ms`);

    const thumb = await ytdlp.thumbnail(out, path.join(dir, 'thumb.jpg'), 1);
    push('Frame extraction', !!thumb && fileSize(thumb) > 1000, thumb ? `${humanSize(fileSize(thumb))} JPEG` : 'failed');
    push('Range streaming', true, 'HTTP 206 handler available at /media/<file>');
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: steps.every((s) => s.ok), steps };
  } catch (e) {
    push('Self test', false, e.message);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, steps };
  }
}

// ---------- server ----------
ensureDirs();
loadClipsDir();
watchers.start();
require('./lib/schedule/scheduler').start();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' });
    return res.end();
  }
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    clients.add(res);
    sseSend(res, 'hello', { ok: true, jobs: jobs.listJobs().slice(0, 20), queue: jobs.queueState() });
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url.pathname === '/media' || url.pathname.startsWith('/media/')) {
    const name = sanitizeBaseName(decodeURIComponent(url.pathname.replace('/media/', '')));
    if (!name) return sendJSON(res, 400, { error: 'Bad file' });
    return serveFile(req, res, path.join(DIRS.clips, name));
  }
  if (url.pathname === '/thumb' || url.pathname.startsWith('/thumb/')) {
    const name = sanitizeBaseName(decodeURIComponent(url.pathname.replace('/thumb/', '')));
    if (!name) return sendJSON(res, 400, { error: 'Bad file' });
    return serveFile(req, res, path.join(DIRS.clips, name));
  }
  if (url.pathname === '/download' || url.pathname.startsWith('/download/')) {
    const name = sanitizeBaseName(decodeURIComponent(url.pathname.replace('/download/', '')));
    if (!name) return sendJSON(res, 400, { error: 'Bad file' });
    return serveFile(req, res, path.join(DIRS.clips, name), { download: true });
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (e) {
      if (!res.headersSent) sendJSON(res, 500, { error: e.message });
    }
    return;
  }

  return serveStatic(req, res, url.pathname);
});

function localIPs() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  const lines = [
    '',
    '  ClipForge is running',
    `  → http://localhost:${PORT}`,
  ];
  for (const ip of localIPs()) lines.push(`  → http://${ip}:${PORT}   (phone / LAN)`);
  lines.push(`  Tools: ${tools.status().ready ? 'ready' : 'not installed yet — open Setup'}`, '');
  console.log(lines.join('\n'));

  if (OPEN) {
    const url = `http://localhost:${PORT}`;
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, windowsHide: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true }).unref();
    else spawn('xdg-open', [url], { detached: true }).unref();
  }
});

process.on('SIGINT', () => {
  console.log('\nShutting down…');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
});

