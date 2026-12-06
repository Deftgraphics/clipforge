'use strict';
const path = require('path');
const fs = require('fs');
const { run, parseTime } = require('./util');
const tools = require('./tools');

function findNode() {
  const candidates = [
    process.env.CLIPFORGE_NODE,
    path.join(__dirname, '..', 'tools', 'node', 'node.exe'),
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files\\AutoClaw\\resources\\node\\node.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return null;
}

/** yt-dlp needs a JavaScript runtime for YouTube extraction (EJS). */
function jsRuntimeArgs() {
  const node = findNode();
  if (!node) return [];
  return ['--js-runtimes', `node:${node}`];
}

function buildFormat(quality, preferHls = false) {
  const q = String(quality || 'best');
  const h = parseInt(q, 10);
  const cap = q !== 'best' && h > 0 ? `[height<=${h}]` : '';
  if (!preferHls) {
    if (!cap) return 'bv*+ba/b';
    return `bv*${cap}[vcodec^=avc1]+ba/bv*${cap}+ba/b${cap}`;
  }
  // Live replays (was_live) only expose useful ranges as HLS fragments.
  // The native fragment downloader fetches them in parallel; the ffmpeg
  // downloader reads the timeline sequentially and crawls (~0.15x).
  const hlsCap = cap || '[height<=1080]';
  const hlsAvc = `bv*${hlsCap}[protocol^=m3u8][vcodec^=avc1]+ba[protocol^=m3u8]`;
  const hlsAny = `bv*${hlsCap}[protocol^=m3u8]+ba[protocol^=m3u8]`;
  return `${hlsAvc}/${hlsAny}/bv*${cap}[vcodec^=avc1]+ba/bv*${cap}+ba/b${cap}`;
}

/** Turn a noisy yt-dlp/ffmpeg stderr into the few lines that matter. */
function cleanTail(text, n = 4) {
  const lines = String(text || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^frame=\s*\d+/.test(l) && !/^\[download\]\s+[\d.]+%/.test(l));
  const errors = lines.filter((l) => /error|failed|unable|cannot|forbidden|denied|not available|timed out|stalled|invalid|unsupported/i.test(l));
  const picked = errors.length ? errors.slice(-n) : lines.slice(-n);
  return picked.join(' | ').slice(0, 700);
}

function platformOf(info, url) {
  const ext = String(info?.extractor_key || info?.extractor || '').toLowerCase();
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch (_) { return ''; } })();
  if (ext.includes('twitch') || host.includes('twitch.tv')) return 'twitch';
  if (ext.includes('youtube') || host.includes('youtube') || host.includes('youtu.be')) return 'youtube';
  if (host) return host.replace(/^www\./, '');
  return 'other';
}

async function probe(url, { cookiesPath } = {}) {
  const bin = tools.resolve('ytdlp');
  if (!bin) throw new Error('yt-dlp is not installed yet. Open Setup and install it.');
  const args = ['-J', '--no-warnings', '--no-playlist', '--no-progress', '--socket-timeout', '20', ...jsRuntimeArgs()];
  if (cookiesPath) args.push('--cookies', cookiesPath);
  args.push(url);

  const res = await run(bin, args, { timeoutMs: 90000 });
  if (res.code !== 0) {
    const raw = res.stderr || '';
    if (/confirm you.{0,3}re not a bot|Sign in to confirm/i.test(raw)) {
      throw new Error(
        'YouTube is blocking this PC with a bot check. Fix: export cookies.txt while logged in to YouTube ' +
        '(browser extension \'Get cookies.txt LOCALLY\'), then set it in Setup -> Preferences -> Cookies file.'
      );
    }
    const msg = raw.split('\n').filter((l) => l.trim() && !l.startsWith('WARNING')).slice(-3).join(' ').trim();
    throw new Error(msg || 'Could not read that URL.');
  }
  let info;
  try { info = JSON.parse(res.stdout); } catch (_) { throw new Error('Unexpected response from yt-dlp.'); }

  const liveStatus = info.live_status || (info.is_live ? 'is_live' : 'not_live');
  return {
    id: info.id,
    title: info.title || 'Untitled',
    duration: Number(info.duration) || 0,
    isLive: !!info.is_live || liveStatus === 'is_live',
    liveStatus,
    wasLive: !!info.was_live,
    uploader: info.uploader || info.channel || info.uploader_id || '',
    thumbnail: info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.length ? info.thumbnails[info.thumbnails.length - 1].url : ''),
    webpageUrl: info.webpage_url || url,
    extractor: info.extractor_key || info.extractor || '',
    platform: platformOf(info, url),
    viewCount: info.view_count || null,
    uploadDate: info.upload_date || null,
    chapters: Array.isArray(info.chapters) ? info.chapters.map((c) => ({ title: c.title, start: c.start_time, end: c.end_time })) : [],
  };
}

/**
 * Download one exact range from a VOD / finished stream.
 * Returns the produced file path.
 */
async function downloadSegment(opts) {
  const {
    url, start, end, quality = 'best', format = 'mp4', outTemplate,
    cookiesPath, onProgress, onLine,
  } = opts;
  const bin = tools.resolve('ytdlp');
  if (!bin) throw new Error('yt-dlp is not installed');

  const args = [
    '--no-playlist', '--no-warnings', '--newline', '--no-mtime',
    '--retries', '10', '--fragment-retries', '10', '--socket-timeout', '20',
    '--ffmpeg-location', tools.ffmpegLocation(),
    ...jsRuntimeArgs(),
  ];
  if (cookiesPath) args.push('--cookies', cookiesPath);

  if (format === 'audio') {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    args.push('-f', buildFormat(quality, true));
    args.push('--merge-output-format', format === 'mkv' ? 'mkv' : 'mp4');
    // Do NOT use --force-keyframes-at-cuts here. It runs a full libx264 pass
    // (measured ~0.15x on this PC: 15 s of video took 90 s to encode) and long
    // ranges then stall with zero output. Cutting on the nearest keyframe is at
    // most a few seconds off and costs nothing.
    args.push('--concurrent-fragments', '8');
  }

  const from = Number(start).toFixed(3);
  const to = Number(end).toFixed(3);
  args.push('--download-sections', `*${from}-${to}`, '-o', outTemplate, url);

  const budgetMs = Math.max(1000 * 60 * 10, Math.min(1000 * 60 * 180, Number(end - start) * 1000 * 4));
  const res = await run(bin, args, {
    timeoutMs: budgetMs,
    stallMs: 1000 * 60 * 3,
    onOut: (line) => { try { onLine && onLine(line); } catch (_) {} },
    onErr: (line) => {
      const m = line.match(/\[download\]\s+([\d.]+)%/);
      if (m) { try { onProgress && onProgress(parseFloat(m[1])); } catch (_) {} }
      try { onLine && onLine(line); } catch (_) {}
    },
  });

  if (res.code !== 0) {
    const allErr = res.stderr || '';
    if (/confirm you.{0,3}re not a bot|Sign in to confirm/i.test(allErr)) {
      throw new Error(
        'YouTube bot check triggered. Add cookies.txt in Setup -> Preferences (export it while logged in to YouTube), then retry.'
      );
    }
    if (/partially downloaded|fragment .* not found/i.test(allErr)) {
      throw new Error(`This source cannot be cut at that offset (live or fragmented stream): ${cleanTail(allErr)}`);
    }
    if (res.stalled) {
      const mins = Math.round((Number(end) - Number(start)) / 60);
      throw new Error(
        `YouTube stopped sending data (no bytes for 3 minutes) while fetching a ${mins}-minute range. ` +
        'This is server-side throttling, not a crash. Try a shorter range or a lower quality.'
      );
    }
    throw new Error(cleanTail(allErr) || 'yt-dlp failed to download this range.');
  }
  return res;
}

/**
 * Run a local ffmpeg trim — used by self-test and by live finalization.
 */
async function ffmpegTrim(input, output, start, duration, { copy = false } = {}) {
  const ff = tools.resolve('ffmpeg');
  if (!ff) throw new Error('ffmpeg is not installed');
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (copy) {
    args.push('-ss', String(start), '-i', input, '-t', String(duration), '-c', 'copy', '-movflags', '+faststart', output);
  } else {
    args.push('-i', input, '-ss', String(start), '-t', String(duration),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output);
  }
  const res = await run(ff, args, { timeoutMs: 1000 * 60 * 30 });
  if (res.code !== 0) throw new Error('ffmpeg trim failed: ' + (res.stderr || '').slice(-300));
  return output;
}

async function ffprobeDuration(file) {
  const bin = tools.resolve('ffprobe');
  if (!bin) return null;
  const res = await run(bin, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeoutMs: 30000 });
  const n = parseFloat(String(res.stdout || '').trim());
  return isNaN(n) ? null : n;
}

async function thumbnail(file, out, at = 1) {
  const ff = tools.resolve('ffmpeg');
  if (!ff) return null;
  const res = await run(ff, [
    '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', file,
    '-frames:v', '1', '-vf', 'scale=560:-2', '-q:v', '4', out,
  ], { timeoutMs: 30000 });
  return res.code === 0 ? out : null;
}

/**
 * Join downloaded parts with stream copy (no re-encode).
 */
async function concat(files, output) {
  const ff = tools.resolve('ffmpeg');
  if (!ff) throw new Error('ffmpeg is not installed');
  const listPath = path.join(path.dirname(output), 'concat-' + Date.now() + '.txt');
  const body = files
    .map((f) => `file '${String(f).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
    .join('\n');
  fs.writeFileSync(listPath, body + '\n', 'utf8');
  const res = await run(ff, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-c', 'copy', '-movflags', '+faststart', output,
  ], { timeoutMs: 1000 * 60 * 60 });
  try { fs.unlinkSync(listPath); } catch (_) {}
  if (res.code !== 0) throw new Error('Could not join the downloaded parts: ' + cleanTail(res.stderr));
  return output;
}

module.exports = { probe, downloadSegment, buildFormat, ffmpegTrim, ffprobeDuration, thumbnail, platformOf, concat, cleanTail };
