'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const tools = require('./tools');
const captions = require('./captions');

const FONT = 'C\\:/Windows/Fonts/arialbd.ttf';

const ASPECTS = {
  '9:16': { W: 1080, H: 1920, card: { x: 40, y: 44, w: 1000, h: 560 }, gameY: 640 },
  '1:1': { W: 1080, H: 1080, card: { x: 40, y: 36, w: 1000, h: 400 }, gameY: 470 },
  '4:5': { W: 1080, H: 1350, card: { x: 40, y: 40, w: 1000, h: 470 }, gameY: 545 },
};

function ffmpeg() { return tools.resolve('ffmpeg'); }
function ffprobe() { return tools.resolve('ffprobe'); }

function run(cmd, args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out, err: e.message }); }
    const t = setTimeout(() => { try { p.kill(); } catch (_) {} }, timeoutMs);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  });
}

async function probe(file) {
  const r = await run(ffprobe(), ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=width,height,r_frame_rate,codec_type', '-of', 'json', file], 30000);
  try {
    const j = JSON.parse(r.out);
    const v = (j.streams || []).find((s) => s.width && s.codec_type === 'video');
    return {
      duration: parseFloat(j.format.duration) || 0,
      width: v ? v.width : 0,
      height: v ? v.height : 0,
      fps: v && v.r_frame_rate ? v.r_frame_rate : '30/1',
    };
  } catch (_) {
    return { duration: 0, width: 0, height: 0, fps: '30/1' };
  }
}

async function frame(file, at, outPath, width = 720) {
  const r = await run(ffmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1',
    '-vf', `scale=${width}:-2`, '-q:v', '4', outPath], 60000);
  return r.code === 0 && fs.existsSync(outPath) ? outPath : null;
}

function escText(t) {
  return String(t).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/:/g, '\\:').replace(/%/g, '\\%').replace(/\n/g, ' ');
}

function ffColor(c, fb) {
  const s = String(c || fb || '#ffffff').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return '0x' + s.slice(1);
  if (/^[a-z]+$/i.test(s)) return s;
  return fb || 'white';
}

function fontPath(family, custom) {
  if (custom && fs.existsSync(custom)) {
    return custom.replace(/\\/g, '/').replace(/:/g, '\\:');
  }
  const map = {
    Arial: 'arialbd.ttf', Impact: 'impact.ttf', Verdana: 'verdanab.ttf',
    Tahoma: 'tahomabd.ttf', Georgia: 'georgiab.ttf', 'Courier New': 'courbd.ttf',
    'Comic Sans MS': 'comicbd.ttf', 'Trebuchet MS': 'trebucbd.ttf',
  };
  const f = map[family] || 'arialbd.ttf';
  return `C\\:/Windows/Fonts/${f}`;
}

function wrapText(t, max) {
  const words = String(t).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; }
    else cur = (cur ? cur + ' ' : '') + w;
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 4);
}

function posExpr(pos, W, H, margin = 40) {
  switch (pos) {
    case 'top-left': return { x: `${margin}`, y: `${margin}` };
    case 'top-right': return { x: `w-tw-${margin}`, y: `${margin}` };
    case 'bottom-left': return { x: `${margin}`, y: `h-th-${margin}` };
    case 'center': return { x: `(w-tw)/2`, y: `(h-th)/2` };
    default: return { x: `w-tw-${margin}`, y: `h-th-${margin}` };
  }
}

function build(opts, { still = false, stillWidth = 540 } = {}) {
  const A = ASPECTS[opts.aspect] || ASPECTS['9:16'];
  const { W, H, card, gameY } = A;
  const gameH = H - gameY;
const fc = opts.facecam || { x: 0, y: 0, w: 100, h: 100 };
  const wm = opts.watermark || {};
  const layout = opts.layout || {};
  const mode = layout.mode === 'pip' || layout.mode === 'gameplay' ? layout.mode : 'stack';
  const hasCam = mode !== 'gameplay' && Number(fc.w) > 4 && Number(fc.h) > 4;

  const pctRect = (r, fb) => {
    const s = r && typeof r === 'object' ? r : fb;
    return {
      x: Math.round(W * Math.max(0, Math.min(100, Number(s.x) || 0)) / 100),
      y: Math.round(H * Math.max(0, Math.min(100, Number(s.y) || 0)) / 100),
      w: Math.max(16, Math.round(W * Math.max(2, Math.min(100, Number(s.w) || 100)) / 100)),
      h: Math.max(16, Math.round(H * Math.max(2, Math.min(100, Number(s.h) || 100)) / 100)),
    };
  };

  const LAYOUT_DEFAULTS = {
    stack: { face: { x: 4, y: 2, w: 92, h: 29 }, game: { x: 0, y: 31, w: 100, h: 69 } },
    pip: { face: { x: 6, y: 68, w: 34, h: 22 }, game: { x: 0, y: 0, w: 100, h: 100 } },
    gameplay: { face: { x: 4, y: 2, w: 92, h: 29 }, game: { x: 0, y: 0, w: 100, h: 100 } },
  };
  const ld = LAYOUT_DEFAULTS[mode];
  const fr = pctRect(layout.faceDest, ld.face);
  const gr = pctRect(layout.gameDest, ld.game);

  const inputs = ['-ss', String(opts.start || 0), '-t', String(opts.duration || 20), '-i', opts.input];
  const splitLine = hasCam ? '[0:v]split=3[bg][gp][fc]' : '[0:v]split=2[bg][gp]';
  const f = [
    splitLine,
    `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=42:2,eq=brightness=-0.30:saturation=0.9[bgb]`,
    `[gp]scale=${gr.w}:${gr.h}:force_original_aspect_ratio=increase,crop=${gr.w}:${gr.h}[gpc]`,
  ];
  if (hasCam) {
    f.push(`[fc]crop=${Math.max(2, Math.round(Number(fc.w)))}:${Math.max(2, Math.round(Number(fc.h)))}:${Math.max(0, Math.round(Number(fc.x)))}:${Math.max(0, Math.round(Number(fc.y)))},scale=${fr.w}:${fr.h}:force_original_aspect_ratio=increase,crop=${fr.w}:${fr.h},unsharp=5:5:0.6[fcc]`);
  }
  f.push(`[bgb][gpc]overlay=${gr.x}:${gr.y}[a1]`);
  let last = 'a1';
  if (hasCam) {
    f.push(`[a1][fcc]overlay=${fr.x}:${fr.y}[a2]`);
    f.push(`[a2]drawbox=x=${fr.x - 5}:y=${fr.y - 5}:w=${fr.w + 10}:h=${fr.h + 10}:color=0xffd479@0.85:t=5[a3]`);
    last = 'a3';
  }



  const cap = opts.caption;
  const capWords = cap && Array.isArray(cap.words) ? cap.words.filter((w) => w && String(w.word).trim()) : [];
  if (cap && (cap.text || capWords.length)) {
    const capDur = Number(opts.duration) || 20;
    const assText = captions.build({ ...cap, duration: capDur }, W, H, capDur);
    const assPath = path.join(os.tmpdir(), `cf-cap-${Date.now()}-${Math.random().toString(36).slice(2)}.ass`);
    fs.writeFileSync(assPath, assText, 'utf8');
    opts.__ass = assPath;
    const assFilterPath = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
    f.push(`[${last}]ass='${assFilterPath}'[caps]`);
    last = 'caps';
  }

  if (wm.text) {
    const p = posExpr(wm.position || 'bottom-right', W, H);
    const wscale = Math.min(3, Math.max(0.3, Number(wm.scale) || 1));
    const size = Math.max(10, Math.round((Number(wm.size) || 42) * wscale));
    const op = Math.min(1, Math.max(0.05, wm.opacity == null ? 0.7 : wm.opacity));
    const color = ffColor(wm.color, '#ffffff');
    const fp = fontPath(wm.font, wm.fontFile);
    const free = wm.x != null && wm.y != null;
    const xExpr = free ? `(W*${Number(wm.x).toFixed(2)}/100)-tw/2` : p.x;
    const yExpr = free ? `(H*${Number(wm.y).toFixed(2)}/100)-th/2` : p.y;
    f.push(`[${last}]drawtext=fontfile='${fp}':text='${escText(wm.text)}':fontcolor=${color}@${op}:fontsize=${size}:x=${xExpr}:y=${yExpr}:shadowcolor=black@0.55:shadowx=2:shadowy=2[a4]`);
    last = 'a4';
  }

  if (wm.image && fs.existsSync(wm.image)) {
    inputs.push('-i', wm.image);
    const p = posExpr(wm.position || 'bottom-right', W, H);
    const op = Math.min(1, Math.max(0.05, wm.opacity == null ? 0.7 : wm.opacity));
    const wwidth = Math.max(40, Math.round(wm.width || 180));
    f.push(`[1:v]scale=${wwidth}:-1,format=rgba,colorchannelmixer=aa=${op}[wm]`);
    f.push(`[${last}][wm]overlay=${p.x}:${p.y}[a5]`);
    last = 'a5';
  }

  const ec = opts.endCard;
  if (ec && ec.enabled) {
    const secs = Math.max(1, Math.min(10, Number(ec.seconds) || 3));
    const at = Math.max(0, (Number(opts.duration) || 20) - secs);
    const bg = ffColor(ec.bgColor, '#000000');
    const fg = ffColor(ec.textColor, '#ffffff');
    const txt = escText(ec.text || 'Follow for more');
    const fs2 = Math.round(W * 0.055);
    f.push(`[${last}]drawbox=x=0:y=0:w=iw:h=ih:color=${bg}@1:t=fill:enable='gte(t,${at})'[ec1]`);
    f.push(`[ec1]drawtext=fontfile='${fontPath(ec.font, ec.fontFile)}':text='${txt}':fontcolor=${fg}:fontsize=${fs2}:x=(w-tw)/2:y=(h-th)/2:enable='gte(t,${at})'[ec2]`);
    last = 'ec2';
  }

  let audioMap = '0:a?';
  if (opts.music && opts.music.path && fs.existsSync(opts.music.path)) {
    inputs.push('-stream_loop', '-1', '-i', opts.music.path);
    const idx = inputs.filter((x) => x === '-i').length - 1;
    const vol = Math.min(1, Math.max(0.02, Number(opts.music.volume) || 0.18));
    f.push(`[${idx}:a]aresample=48000,volume=${vol}[mus]`);
    if (opts.music.duck !== false) {
      f.push(`[0:a]aresample=48000[voice];[voice][mus]sidechaincompress=threshold=0.03:ratio=8:attack=15:release=420[aout]`);
    } else {
      f.push(`[0:a]aresample=48000[voice];[voice][mus]amix=inputs=2:duration=first:dropout_transition=0[aout]`);
    }
    audioMap = '[aout]';
  }

  if (still) {
    f.push(`[${last}]scale=${stillWidth}:-2,format=yuvj420p[vout]`);
  } else if (opts.draft) {
    f.push(`[${last}]scale=540:-2,format=yuv420p[vout]`);
  } else {
    f.push(`[${last}]format=yuv420p[vout]`);
  }

  const args = ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', f.join(';')];
  if (still) {
    args.push('-map', '[vout]', '-frames:v', '1', '-q:v', '4', opts.output);
  } else {
    args.push('-map', '[vout]', '-map', audioMap, '-c:v', 'libx264', '-preset', opts.draft ? 'ultrafast' : 'medium', '-crf', opts.draft ? '30' : '20',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-r', '30', '-movflags', '+faststart',
      '-progress', 'pipe:1', '-nostats', opts.output);
  }
  return args;
}

async function preview(opts, outPath) {
  const o = { ...opts, output: outPath };
  const args = build(o, { still: true, stillWidth: 540 });
  const r = await run(ffmpeg(), args, 90000);
  if (o.__ass) { try { fs.unlinkSync(o.__ass); } catch (_) {} }
  if (r.code !== 0 || !fs.existsSync(outPath)) throw new Error((r.err || 'preview failed').slice(-400));
  return outPath;
}

async function render(opts, onProgress) {
  const args = build(opts);
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg(), args, { windowsHide: true });
    let err = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const m = line.match(/^out_time_ms=(\d+)/);
        if (m && onProgress) {
          const done = Number(m[1]) / 1e6;
          onProgress(Math.max(0, Math.min(99, Math.round((done / (opts.duration || 1)) * 100))));
        }
      }
    });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('close', (code) => {
      if (opts.__ass) { try { fs.unlinkSync(opts.__ass); } catch (_) {} }
      if (code === 0 && fs.existsSync(opts.output)) resolve(opts.output);
      else reject(new Error((err || 'render failed').slice(-800)));
    });
    p.on('error', (e) => reject(e));
  });
}

async function loudness(file, start, dur) {
  const r = await run(ffmpeg(), ['-hide_banner', '-ss', String(start), '-t', String(dur), '-i', file, '-af', 'ebur128', '-f', 'null', '-'], 120000);
  const m = [...r.err.matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)].pop();
  return m ? parseFloat(m[1]) : null;
}

async function cuts(file, start, dur) {
  const r = await run(ffmpeg(), ['-hide_banner', '-ss', String(start), '-t', String(dur), '-i', file,
    '-vf', "scale=320:-2,select='gt(scene,0.30)',metadata=print", '-an', '-f', 'null', '-'], 120000);
  return [...r.err.matchAll(/pts_time:([\d.]+)/g)].length;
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
      facecam: !!hasFacecam,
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

function metadata(title, source, duration) {
  const clean = String(title || 'Insane gaming moment').replace(/[#@]/g, '').trim();
  return {
    titles: [
      `${clean} 😱`,
      `You won't believe this ${clean} moment`,
      `${clean} — caught live on stream`,
    ],
    description:
      `${clean}\n\nCaptured live from ${source || 'a livestream'} on ${new Date().toISOString().slice(0, 10)}.\n` +
      `Clip length: ${Math.round(duration)}s. Full stream link in the comments.\n\nFollow for daily gaming clips.\n\n#gaming #gamingclips #shorts`,
    hashtags: hashtags(clean),
  };
}

async function analyze(input, start, duration) {
  const [lufs, cutCount] = await Promise.all([loudness(input, start, duration), cuts(input, start, duration)]);
  return score(lufs, cutCount, duration, true);
}

module.exports = { ASPECTS, probe, frame, preview, render, analyze, metadata, score };
