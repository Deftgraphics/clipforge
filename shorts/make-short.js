#!/usr/bin/env node
'use strict';
/*
 * ClipForge Shorts — turn a 16:9 stream clip into a 1080x1920 vertical short.
 * Facecam card on top, gameplay below, optional text/image watermark.
 *
 * node make-short.js --input D:\stream.mp4 --start 600 --duration 25 \
 *   --facecam 24,750,426,315 --title "World's First Stolen Plane" \
 *   --watermark-text "@yourhandle" --watermark-pos bottom-right \
 *   --watermark-opacity 0.6 --watermark-size 42
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TOOLS = path.resolve(__dirname, '..', 'tools');
const FFMPEG = path.join(TOOLS, 'ffmpeg.exe');
const FFPROBE = path.join(TOOLS, 'ffprobe.exe');
const FONT = 'C\\:/Windows/Fonts/arialbd.ttf';

const W = 1080;
const H = 1920;
const CARD_X = 40;
const CARD_Y = 44;
const CARD_W = 1000;
const CARD_H = 560;
const GAME_Y = 640;
const GAME_H = H - GAME_Y; // 1280

function arg(name, def = null) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function num(v, def) {
  const n = parseFloat(v);
  return isNaN(n) ? def : n;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
    p.on('error', (e) => resolve({ code: -1, out, err: e.message }));
    opts.onStart && opts.onStart(p);
  });
}

function escText(t) {
  return String(t)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/\n/g, ' ');
}

function posExpr(pos, margin = 40) {
  switch (pos) {
    case 'top-left': return { x: `${margin}`, y: `${margin}` };
    case 'top-right': return { x: `w-tw-${margin}`, y: `${margin}` };
    case 'bottom-left': return { x: `${margin}`, y: `h-th-${margin}` };
    case 'center': return { x: `(w-tw)/2`, y: `(h-th)/2` };
    case 'bottom-right':
    default: return { x: `w-tw-${margin}`, y: `h-th-${margin}` };
  }
}

async function probe(file) {
  const r = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', file]);
  try {
    const j = JSON.parse(r.out);
    const v = (j.streams || []).find((s) => s.width);
    return { duration: parseFloat(j.format.duration) || 0, width: v ? v.width : 0, height: v ? v.height : 0 };
  } catch (_) {
    return { duration: 0, width: 0, height: 0 };
  }
}

async function loudness(file, start, dur) {
  const r = await run(FFMPEG, ['-hide_banner', '-ss', String(start), '-t', String(dur), '-i', file, '-af', 'ebur128', '-f', 'null', '-']);
  const m = [...r.err.matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)].pop();
  return m ? parseFloat(m[1]) : null;
}

async function cuts(file, start, dur) {
  const r = await run(FFMPEG, ['-hide_banner', '-ss', String(start), '-t', String(dur), '-i', file,
    '-vf', "scale=320:-2,select='gt(scene,0.30)',metadata=print", '-an', '-f', 'null', '-']);
  const times = [...r.err.matchAll(/pts_time:([\d.]+)/g)].map((m) => parseFloat(m[1]));
  return times.length;
}

function score(lufs, cutCount, duration, hasFacecam) {
  const loud = lufs == null ? 50 : Math.max(0, Math.min(100, ((lufs + 32) / 24) * 100));
  const cpm = (cutCount / Math.max(1, duration)) * 60;
  const cutScore = Math.max(0, Math.min(100, (cpm / 25) * 100));
  let durScore = 100;
  if (duration < 8) durScore = 40;
  else if (duration < 15) durScore = 70;
  else if (duration > 60) durScore = 60;
  else if (duration > 45) durScore = 80;
  const s = 0.42 * loud + 0.33 * cutScore + 0.15 * durScore + (hasFacecam ? 10 : 0);
  return {
    score: Math.round(Math.max(0, Math.min(100, s))),
    breakdown: {
      audio_energy: Math.round(loud),
      cuts_per_min: Math.round(cpm * 10) / 10,
      pacing: Math.round(cutScore),
      length_fit: Math.round(durScore),
      facecam: hasFacecam,
    },
  };
}

function hashtags(title) {
  const t = String(title || '').toLowerCase();
  const base = ['#gaming', '#gamingclips', '#streamer', '#twitch', '#youtubegaming'];
  const extra = [];
  if (/gta|plane|heist|car/.test(t)) extra.push('#gta6', '#gtaonline', '#gtaclips');
  if (/speed|ishowspeed/.test(t)) extra.push('#ishowspeed');
  if (/funny|fail|rage/.test(t)) extra.push('#funnygaming', '#gamingfails');
  if (/win|clutch|insane/.test(t)) extra.push('#clutch', '#epicmoment');
  const all = [...new Set([...extra, ...base])];
  return {
    youtube: [...all.slice(0, 8), '#shorts'].join(' '),
    instagram: [...all.slice(0, 10), '#reels', '#explorepage'].join(' '),
    facebook: [...all.slice(0, 6), '#reels'].join(' '),
    tiktok: [...all.slice(0, 7), '#fyp', '#foryou', '#viral'].join(' '),
  };
}

function metadata(title, source, start, duration) {
  const clean = String(title || 'Insane gaming moment').replace(/[#@]/g, '').trim();
  return {
    titles: [
      `${clean} 😱`,
      `You won't believe this ${clean} moment`,
      `${clean} — caught live on stream`,
    ],
    description:
      `${clean}\n\n` +
      `Captured live from ${source || 'a livestream'} at ${new Date().toISOString().slice(0, 10)}.\n` +
      `Clip length: ${Math.round(duration)}s. Full stream link in the comments.\n\n` +
      `Follow for daily gaming clips.\n\n` +
      `#gaming #gamingclips #shorts`,
    hashtags: hashtags(clean),
  };
}

async function main() {
  const input = arg('input');
  if (!input || !fs.existsSync(input)) {
    console.error('Missing --input <video file>');
    process.exit(1);
  }
  const info = await probe(input);
  const duration = num(arg('duration'), 25);
  let start = num(arg('start'), 0);
  if (arg('auto-moment') || start < 0) {
    // pick the busiest 30s window by scene cuts in the first pass
    const total = info.duration;
    let best = { t: 0, n: -1 };
    for (let t = 0; t + duration < total; t += Math.max(60, duration)) {
      const n = await cuts(input, t, duration);
      if (n > best.n) best = { t, n };
    }
    start = best.t;
    console.log(`auto-moment: ${start}s (${best.n} cuts)`);
  }

  const fcRaw = String(arg('facecam', '24,750,426,315')).split(',').map((n) => parseFloat(n));
  const [fx, fy, fw, fh] = fcRaw;

  const out = arg('output') || path.join(path.dirname(input), path.basename(input, path.extname(input)) + ' - short.mp4');
  const wmText = arg('watermark-text');
  const wmImage = arg('watermark-image');
  const wmOpacity = Math.max(0.05, Math.min(1, num(arg('watermark-opacity'), 0.7)));
  const wmSize = Math.max(12, num(arg('watermark-size'), 42));
  const wmPos = arg('watermark-pos', 'bottom-right');
  const wmWidth = Math.max(40, num(arg('watermark-width'), 180));

  const filters = [
    `[0:v]split=3[bg][gp][fc]`,
    `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=42:2,eq=brightness=-0.30:saturation=0.9[bgb]`,
    `[fc]crop=${fw}:${fh}:${fx}:${fy},scale=${CARD_W}:${CARD_H}:force_original_aspect_ratio=increase,crop=${CARD_W}:${CARD_H},unsharp=5:5:0.6[fcc]`,
    `[gp]scale=-2:${GAME_H},crop=${W}:${GAME_H}[gpc]`,
    `[bgb][fcc]overlay=${CARD_X}:${CARD_Y}[a1]`,
    `[a1][gpc]overlay=0:${GAME_Y}[a2]`,
    `[a2]drawbox=x=${CARD_X - 5}:y=${CARD_Y - 5}:w=${CARD_W + 10}:h=${CARD_H + 10}:color=0xffd479@0.85:t=5[a3]`,
  ];

  const inputs = ['-ss', String(start), '-t', String(duration), '-i', input];
  let last = 'a3';

  if (wmText) {
    const p = posExpr(wmPos);
    filters.push(`[${last}]drawtext=fontfile='${FONT}':text='${escText(wmText)}':fontcolor=white@${wmOpacity}:fontsize=${wmSize}:x=${p.x}:y=${p.y}:shadowcolor=black@0.55:shadowx=2:shadowy=2[a4]`);
    last = 'a4';
  }

  if (wmImage && fs.existsSync(wmImage)) {
    inputs.push('-i', wmImage);
    const idx = inputs.filter((x, i) => x === '-i').length; // number of inputs
    const p = posExpr(wmPos);
    filters.push(`[${idx - 1}:v]scale=${wmWidth}:-1,format=rgba,colorchannelmixer=aa=${wmOpacity}[wm]`);
    filters.push(`[${last}][wm]overlay=${p.x}:${p.y}[a5]`);
    last = 'a5';
  }

  filters.push(`[${last}]format=yuv420p[vout]`);

  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-r', '30', '-movflags', '+faststart',
    out,
  ];

  console.log('rendering…');
  const t0 = Date.now();
  const res = await run(FFMPEG, args);
  if (res.code !== 0) {
    console.error('render failed:\n' + res.err.slice(-1200));
    process.exit(1);
  }
  const outInfo = await probe(out);
  const lufs = await loudness(input, start, duration);
  const cutCount = await cuts(input, start, duration);
  const s = score(lufs, cutCount, duration, fw > 0 && fh > 0);
  const meta = metadata(arg('title') || path.basename(input, path.extname(input)), arg('source') || 'a livestream', start, duration);

  const metaPath = out.replace(/\.mp4$/i, '') + '.txt';
  const lines = [
    `SHORT: ${path.basename(out)}`,
    `Source: ${input}`,
    `Window: ${start}s → ${start + duration}s (${Math.round(duration)}s)`,
    `Output: ${outInfo.width}x${outInfo.height}, ${Math.round(outInfo.duration)}s`,
    `Render time: ${Math.round((Date.now() - t0) / 1000)}s`,
    '',
    `VIRAL SCORE: ${s.score}/100  (${s.score >= 75 ? 'strong' : s.score >= 60 ? 'good' : s.score >= 40 ? 'average' : 'weak'})`,
    `  audio energy : ${s.breakdown.audio_energy}`,
    `  cuts / min   : ${s.breakdown.cuts_per_min}`,
    `  pacing       : ${s.breakdown.pacing}`,
    `  length fit   : ${s.breakdown.length_fit}`,
    `  facecam      : ${s.breakdown.facecam ? 'yes' : 'no'}`,
    '',
    'TITLE OPTIONS',
    ...meta.titles.map((t, i) => `  ${i + 1}. ${t}`),
    '',
    'DESCRIPTION',
    meta.description,
    '',
    'HASHTAGS',
    `  YouTube   : ${meta.hashtags.youtube}`,
    `  Instagram : ${meta.hashtags.instagram}`,
    `  Facebook  : ${meta.hashtags.facebook}`,
    `  TikTok    : ${meta.hashtags.tiktok}`,
    '',
    'Note: the score is a local heuristic (audio energy, cut rate, length, facecam) — not a prediction of the algorithm.',
  ];
  fs.writeFileSync(metaPath, lines.join('\n'), 'utf8');

  console.log(lines.join('\n'));
  console.log('\nwrote:', out);
  console.log('meta :', metaPath);
}

main().catch((e) => { console.error(e); process.exit(1); });
