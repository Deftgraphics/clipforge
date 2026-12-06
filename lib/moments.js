'use strict';
const { spawn } = require('child_process');
const tools = require('./tools');
const shorts = require('./shorts');

function run(cmd, args, timeoutMs = 900000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out, err: e.message }); }
    const t = setTimeout(() => { try { p.kill(); } catch (_) {} }, timeoutMs);
    p.stdout.on('data', (d) => { out += d.toString(); if (out.length > 24e6) out = out.slice(-12e6); });
    p.stderr.on('data', (d) => { err += d.toString(); if (err.length > 8e6) err = err.slice(-4e6); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  });
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}

/** Per-second motion energy from FFmpeg scene scores. */
async function motionCurve(file, maxSeconds) {
  const args = ['-hide_banner', '-loglevel', 'error', '-i', file];
  if (maxSeconds) args.push('-t', String(maxSeconds));
  args.push('-vf', "scale=160:-2,select='gte(scene,0)',metadata=print:file=-", '-an', '-f', 'null', '-');
  const r = await run(tools.resolve('ffmpeg'), args);
  const re = /pts_time:([\d.]+)[\s\S]{0,80}?lavfi\.scene_score=([\d.]+)/g;
  const buckets = new Map();
  let m;
  while ((m = re.exec(r.out)) !== null) {
    const t = parseFloat(m[1]);
    const v = parseFloat(m[2]);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    const sec = Math.floor(t);
    const cur = buckets.get(sec);
    if (cur === undefined) buckets.set(sec, v);
    else buckets.set(sec, cur * 0.7 + v * 0.3);
  }
  return buckets;
}

/** Per-second peak loudness from EBU R128. */
async function loudnessCurve(file, maxSeconds) {
  const args = ['-hide_banner', '-loglevel', 'info', '-i', file];
  if (maxSeconds) args.push('-t', String(maxSeconds));
  args.push('-vn', '-af', 'ebur128=metadata=1,ametadata=print:key=lavfi.r128.M', '-f', 'null', '-');
  const r = await run(tools.resolve('ffmpeg'), args);
  const re = /pts_time:([\d.]+)[\s\S]{0,120}?lavfi\.r128\.M=(-?[\d.]+)/g;
  const buckets = new Map();
  let m;
  while ((m = re.exec(r.err)) !== null) {
    const t = parseFloat(m[1]);
    const v = parseFloat(m[2]);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    const sec = Math.floor(t);
    const cur = buckets.get(sec);
    if (cur === undefined || v > cur) buckets.set(sec, v);
  }
  return buckets;
}

async function find(file, opts = {}) {
  const clipLength = Math.max(8, Math.min(60, Number(opts.clipLength) || 25));
  const count = Math.max(1, Math.min(12, Number(opts.count) || 5));
  const info = await shorts.probe(file);
  const duration = Math.round(opts.maxSeconds ? Math.min(Number(opts.maxSeconds), info.duration) : info.duration);
  if (!duration || duration < clipLength) {
    return { duration, totalCuts: 0, motionSamples: 0, loudnessSamples: 0, clipLength, moments: [] };
  }

  const [motion, loud] = [await motionCurve(file, duration), await loudnessCurve(file, duration)];

  const motionVals = [...motion.values()].sort((a, b) => a - b);
  const loudVals = [...loud.values()].sort((a, b) => a - b);
  const mHi = Math.max(0.0001, pct(motionVals, 0.97));
  const lLo = pct(loudVals, 0.10);
  const lHi = pct(loudVals, 0.97);
  const lSpan = Math.max(0.5, lHi - lLo);

  const at = (map, sec) => (map.has(sec) ? map.get(sec) : 0);
  const motionNorm = (v) => Math.max(0, Math.min(1, v / mHi));
  const loudNorm = (v) => Math.max(0, Math.min(1, (v - lLo) / lSpan));

  // score every possible 1-second start
  const starts = [];
  for (let t = 0; t + clipLength <= duration; t += 1) {
    let mSum = 0;
    let lSum = 0;
    let lPeak = 0;
    for (let s = 0; s < clipLength; s++) {
      const mm = motionNorm(at(motion, t + s));
      const ll = loudNorm(at(loud, t + s));
      mSum += mm;
      lSum += ll;
      if (ll > lPeak) lPeak = ll;
    }
    const mAvg = mSum / clipLength;
    const lAvg = lSum / clipLength;
    const base = 0.55 * mAvg + 0.35 * lAvg + 0.10 * lPeak;
    // peak bonus: rewards windows whose best second clearly stands out
    const spread = Math.max(0, lPeak - lAvg);
    const score = Math.max(0, Math.min(100, Math.round(base * 88 + spread * 12)));
    starts.push({ start: t, score, motion: mAvg, loud: lAvg, peak: lPeak });
  }

  starts.sort((a, b) => b.score - a.score);
  const picked = [];
  const gap = Math.max(clipLength, Math.round(duration / (count * 1.7)));
  for (const s of starts) {
    if (picked.length >= count) break;
    if (picked.every((p) => Math.abs(p.start - s.start) >= gap)) picked.push(s);
  }

  const moments = picked
    .sort((a, b) => a.start - b.start)
    .map((s) => ({
      start: s.start,
      duration: clipLength,
      score: s.score,
      cuts: Math.round(s.motion * 100),
      peaks: Math.round(s.peak * 100),
      reason: `motion ${Math.round(s.motion * 100)}% · audio ${Math.round(s.loud * 100)}% · peak ${Math.round(s.peak * 100)}%`,
    }));

  return {
    duration,
    totalCuts: 0,
    motionSamples: motion.size,
    loudnessSamples: loud.size,
    clipLength,
    moments,
  };
}

module.exports = { find, motionCurve, loudnessCurve };
