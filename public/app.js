'use strict';

/* ---------------- helpers ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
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

function fmt(sec, forceHours = false) {
  if (sec == null || isNaN(sec) || sec < 0) return '--:--:--';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}`;
}

function humanSize(bytes) {
  if (!bytes) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function platformFromUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes('youtube') || h.includes('youtu.be')) return 'youtube';
    if (h.includes('twitch')) return 'twitch';
    return 'other';
  } catch (_) { return null; }
}

function platIcon(p) {
  if (p === 'youtube') {
    return '<svg viewBox="0 0 24 24" fill="none"><rect x="2.5" y="5.5" width="19" height="13" rx="4" fill="currentColor"/><path d="m10 9.4 4.6 2.6L10 14.6z" fill="#0a0a0f"/></svg>';
  }
  if (p === 'twitch') {
    return '<svg viewBox="0 0 24 24" fill="none"><path d="M4.2 3.5h15.6v10.2l-4.4 4.4h-3.3l-2.9 2.4H6.6v-2.4H4.2z" fill="currentColor"/><path d="M10.4 8v4M15 8v4" stroke="#0a0a0f" stroke-width="2" stroke-linecap="round"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.6"/><path d="M8.6 12h6.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

/* ---------------- toasts ---------------- */
function toast(title, msg = '', type = 'info', ms = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="t-dot"></span><div class="t-body"><span class="t-title">${esc(title)}</span>${msg ? esc(msg) : ''}</div>`;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 260);
  }, ms);
}

/* ---------------- state ---------------- */
const state = {
  view: 'new',
  status: null,
  info: null,
  segments: [{ start: '00:00:00', len: '00:00:30' }],
  clipMode: 'manual',
  auto: { count: 5, length: '00:00:30', layout: 'even', start: '00:00:00', gap: '00:00:00' },
  live: { info: null, mode: 'now' },
  clips: [],
  jobs: [],
  channels: [],
  queuePaused: false,
  queueStats: {},
  filter: '',
  lastJobCount: 0,
};

/* ---------------- navigation ---------------- */
const crumbMap = {
  new: ['New clip', 'YouTube · Twitch'],
  live: ['Live recorder', 'capture forward'],
  shorts: ['Shorts', 'vertical + captions'],
  channels: ['Channels', 'auto capture'],
  library: ['Library', 'local files'],
  schedule: ['Schedule', 'queue + publish'],
  queue: ['Queue', 'pause · cancel'],
  setup: ['Setup', 'engine & preferences'],
};

function setView(v) {
  if (!crumbMap[v]) v = 'new';
  state.view = v;
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === v));
  const [a, b] = crumbMap[v];
  $('#crumbMain').textContent = a;
  $('#crumbSub').textContent = b;
  if (v === 'library') loadClips();
  if (v === 'schedule' && window.loadSchedule) window.loadSchedule();
  if (v === 'shorts' && window.initShorts) window.initShorts();
  if (v === 'channels') loadChannels();
  if (v === 'queue') loadQueue();
  if (v === 'setup') loadSetup();
  window.scrollTo(0, 0);
  $('.scroller').scrollTop = 0;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (btn) {
    e.preventDefault();
    setView(btn.dataset.view);
  }
});

/* ---------------- status / engine ---------------- */
async function refreshStatus() {
  try {
    const st = await api('/api/status');
    state.status = st;
    state.jobs = st.jobs || state.jobs;
    renderEngine(st);
    renderStorage(st.storage);
    renderMiniQueue();
  } catch (e) {
    $('#toolText').textContent = 'Server unreachable';
    $('#toolDot').className = 'dot bad';
  }
}

function renderEngine(st) {
  const dot = $('#toolDot');
  const pill = $('#enginePill');
  const ok = st.ready;
  dot.className = 'dot ' + (ok ? 'ok' : 'bad');
  $('#toolText').textContent = ok ? 'Engine ready' : 'Engine needs setup';
  pill.className = 'pill ' + (ok ? 'ok' : 'bad');
  pill.innerHTML = `<i></i> ${ok ? `yt-dlp ${esc(st.ytdlp.version || '')} · ffmpeg ${esc(st.ffmpeg.version || '')}` : 'setup required'}`;
  $('#setupBadge').classList.toggle('hidden', ok);
}

function renderStorage(s) {
  if (!s) return;
  $('#storageText').textContent = `${s.count} clip${s.count === 1 ? '' : 's'} · ${humanSize(s.bytes)}`;
  $('#libBadge').textContent = s.count;
}

/* ---------------- URL fields ---------------- */
function bindUrlField(inputSel, clearSel, badgeSel, onFetch) {
  const input = $(inputSel);
  const clear = $(clearSel);
  const badge = $(badgeSel);

  const update = () => {
    const p = platformFromUrl(input.value.trim());
    badge.className = 'plat-badge' + (p ? ' ' + p : '');
    badge.innerHTML = platIcon(p);
    clear.classList.toggle('hidden', !input.value);
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); onFetch(); }
  });
  clear.addEventListener('click', () => { input.value = ''; update(); input.focus(); });
  update();
}

/* ---------------- source fetching ---------------- */
async function fetchSource() {
  const url = $('#urlInput').value.trim();
  if (!url) { toast('Paste a link first', 'YouTube or Twitch URL', 'warn'); return; }
  const btn = $('#fetchBtn');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = 'Reading…';
  try {
    const data = await api('/api/probe', { method: 'POST', body: { url } });
    state.info = data.info;
    renderSource(data.info);
    ensureSegments();
    toast('Source loaded', data.info.title, 'ok');
  } catch (e) {
    toast('Could not read that link', e.message, 'err', 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

function renderSource(info) {
  const card = $('#sourceCard');
  card.classList.remove('hidden');
  const img = $('#posterImg');
  const ph = $('#posterPh');
  if (info.thumbnail) {
    img.src = info.thumbnail;
    img.style.display = '';
    ph.style.display = 'none';
    img.onerror = () => { img.style.display = 'none'; ph.style.display = 'grid'; };
  } else {
    img.removeAttribute('src');
    img.style.display = 'none';
    ph.style.display = 'grid';
  }
  $('#srcPlatform').textContent = info.platform;
  $('#srcUploader').textContent = info.uploader || 'unknown channel';
  $('#srcTitle').textContent = info.title;
  $('#liveTag').classList.toggle('hidden', !info.isLive);
  $('#durTag').textContent = info.isLive ? 'LIVE' : (info.duration ? fmt(info.duration, true) : '—');

  const facts = [];
  if (info.wasLive && !info.isLive) facts.push('past live stream');
  if (info.duration) facts.push(`${fmt(info.duration, true)} long`);
  if (info.viewCount) facts.push(`${Number(info.viewCount).toLocaleString()} views`);
  if (info.uploadDate) facts.push(`${info.uploadDate.slice(0, 4)}-${info.uploadDate.slice(4, 6)}-${info.uploadDate.slice(6, 8)}`);
  if (!facts.length) facts.push('ready');
  $('#srcFacts').innerHTML = (info.isLive ? '<span style="color:#ff6b81">LIVE now</span>' : '')
    + facts.map((f) => `<span>${esc(f)}</span>`).join('');

  $('#clipPanel').classList.remove('hidden');
  $('#outputPanel').classList.remove('hidden');
  state._autoKey = null;
  state._autoSeg = null;
  if (state.clipMode === 'auto') renderAutoPreview();
  renderTimeline();
  updateEstimate();
}

function ensureSegments() {
  if (!state.segments.length) state.segments = [{ start: '00:00:00', len: '00:00:30' }];
  renderSegments();
}

/* ---------------- segments ---------------- */
function renderSegments() {
  const wrap = $('#segments');
  wrap.innerHTML = '';
  state.segments.forEach((seg, i) => {
    const row = document.createElement('div');
    row.className = 'seg-row';
    row.dataset.i = i;
    row.innerHTML = `
      <div class="seg-idx">${String(i + 1).padStart(2, '0')}</div>
      <div class="seg-field"><input data-k="start" value="${esc(seg.start)}" placeholder="00:00:00" spellcheck="false" aria-label="Start time"></div>
      <div class="seg-field"><input data-k="len" value="${esc(seg.len)}" placeholder="00:00:30" spellcheck="false" aria-label="Length"></div>
      <div class="seg-field readonly"><input data-k="end" value="—" readonly tabindex="-1" aria-label="End time"></div>
      <button class="seg-del" title="Remove range" ${state.segments.length === 1 ? 'disabled' : ''}>×</button>`;
    wrap.appendChild(row);
  });

  $$('.seg-row').forEach((row) => {
    const i = Number(row.dataset.i);
    $$('input', row).forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.k;
        if (k === 'end') return;
        state.segments[i][k] = inp.value;
        syncRow(i);
        renderTimeline();
        updateEstimate();
      });
      inp.addEventListener('blur', () => {
        const k = inp.dataset.k;
        if (k === 'end') return;
        const v = parseTime(state.segments[i][k]);
        if (v != null) {
          state.segments[i][k] = fmt(v);
          inp.value = state.segments[i][k];
        }
        syncRow(i);
      });
    });
    $('.seg-del', row).addEventListener('click', () => {
      if (state.segments.length === 1) return;
      state.segments.splice(i, 1);
      renderSegments();
      renderTimeline();
      updateEstimate();
    });
    syncRow(i);
  });
}

function syncRow(i) {
  const row = $(`.seg-row[data-i="${i}"]`);
  if (!row) return;
  const s = parseTime(state.segments[i].start) || 0;
  const d = parseTime(state.segments[i].len);
  const endInput = $('input[data-k="end"]', row);
  endInput.value = d && d > 0 ? fmt(s + d, s + d >= 3600) : '—';
}

function segNumbers() {
  const out = [];
  for (const seg of state.segments) {
    const start = parseTime(seg.start);
    const dur = parseTime(seg.len);
    if (start == null || dur == null || dur <= 0) continue;
    out.push({ start: Math.max(0, start), duration: dur });
  }
  return out;
}

/* ---------------- auto generator ---------------- */
function readAuto() {
  return {
    count: Math.max(1, Math.min(60, parseInt($('#autoCount').value, 10) || 1)),
    length: parseTime($('#autoLength').value) || 0,
    layout: $('#autoLayout').value || 'even',
    start: parseTime($('#autoStart').value) || 0,
    gap: parseTime($('#autoGap').value) || 0,
  };
}

function autoSegments() {
  const a = readAuto();
  const dur = state.info && state.info.duration ? state.info.duration : 0;
  if (!dur || !a.length || a.length <= 0) return [];
  const key = JSON.stringify([a, dur]);
  if (state._autoKey === key && state._autoSeg) return state._autoSeg;

  const L = Math.max(0.5, a.length);
  const maxStart = Math.max(0, dur - L);
  const s0 = Math.min(Math.max(0, a.start), maxStart);
  const out = [];

  if (a.layout === 'sequential') {
    for (let i = 0; i < a.count; i++) {
      const s = s0 + i * (L + Math.max(0, a.gap));
      if (s + L > dur + 0.05) break;
      out.push({ start: s, duration: L });
    }
  } else if (a.layout === 'random') {
    let guard = 600;
    while (out.length < a.count && guard-- > 0) {
      const s = s0 + Math.random() * Math.max(0, maxStart - s0);
      const free = out.every((x) => s + L <= x.start + 0.01 || s >= x.start + x.duration - 0.01);
      if (free) out.push({ start: s, duration: L });
    }
    out.sort((x, y) => x.start - y.start);
  } else {
    if (a.count === 1) out.push({ start: s0, duration: L });
    else {
      const span = maxStart - s0;
      for (let i = 0; i < a.count; i++) out.push({ start: s0 + (span * i) / (a.count - 1), duration: L });
    }
  }

  const rounded = out.map((s) => ({ start: Math.round(s.start * 1000) / 1000, duration: s.duration }));
  state._autoKey = key;
  state._autoSeg = rounded;
  return rounded;
}

function currentPlan() {
  return state.clipMode === 'auto' ? autoSegments() : segNumbers();
}

function renderAutoPreview() {
  const wrap = $('#autoPreview');
  const sum = $('#autoSummary');
  if (!wrap) return;
  const dur = state.info && state.info.duration ? state.info.duration : 0;
  if (!dur) {
    sum.innerHTML = '<span>Load a source first — the plan needs its duration.</span>';
    wrap.innerHTML = '';
    return;
  }
  const a = readAuto();
  const segs = autoSegments();
  const total = segs.reduce((x, s) => x + s.duration, 0);

  if (!a.length) {
    sum.innerHTML = '<span>Enter how long each clip should be.</span>';
    wrap.innerHTML = '';
    return;
  }

  const missing = a.count - segs.length;
  sum.innerHTML = `<span><strong>${segs.length}</strong> clip${segs.length === 1 ? '' : 's'} × ${fmt(a.length, a.length >= 3600)} = <strong>${fmt(total, true)}</strong> new footage</span>`
    + `<span>${dur ? fmt(dur, true) + ' source' : ''}</span>`;

  wrap.innerHTML = segs.map((s, i) =>
    `<div class="auto-item"><b>${String(i + 1).padStart(2, '0')}</b><span>${fmt(s.start, s.start >= 3600)} → ${fmt(s.start + s.duration, s.start + s.duration >= 3600)}</span></div>`
  ).join('') + (missing > 0
    ? `<div class="auto-note">Only ${segs.length} of ${a.count} fit before the end of the source. Shorten the length, lower the count, or reduce the start offset.</div>`
    : '');
}

function setClipMode(mode) {
  state.clipMode = mode === 'auto' ? 'auto' : 'manual';
  $$('#clipMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.clipMode));
  $('#manualWrap').classList.toggle('hidden', state.clipMode !== 'manual');
  $('#autoWrap').classList.toggle('hidden', state.clipMode !== 'auto');
  $('#clipPanelSub').textContent = state.clipMode === 'auto'
    ? 'Choose how many clips you want and how long each one should be — ClipForge spaces them out for you.'
    : 'Pick exact times by hand, or switch to Auto to generate a batch from a count and length.';
  if (state.clipMode === 'auto') renderAutoPreview();
  renderTimeline();
  updateEstimate();
}

function renderTimeline() {
  const tl = $('#timeline');
  if (!tl) return;
  const total = state.info && state.info.duration ? state.info.duration : null;
  tl.innerHTML = '';
  const valid = currentPlan();
  if (!total) {
    $('#tlEnd').textContent = state.info && state.info.isLive ? 'live' : '—';
    $('#tlMid').textContent = '—';
    tl.innerHTML = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:10.5px;color:#5e5e6e;font-family:var(--mono)">duration unknown</div>';
    return;
  }
  $('#tlEnd').textContent = fmt(total, true);
  $('#tlMid').textContent = fmt(total / 2, true);
  for (const seg of valid) {
    const left = Math.min(100, (seg.start / total) * 100);
    const width = Math.max(0.35, Math.min(100 - left, (seg.duration / total) * 100));
    const d = document.createElement('div');
    d.className = 'tl-seg';
    d.style.left = left + '%';
    d.style.width = width + '%';
    d.title = `${fmt(seg.start)} → ${fmt(seg.start + seg.duration)}`;
    tl.appendChild(d);
  }
  if (!valid.length) {
    tl.innerHTML = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:10.5px;color:#5e5e6e;font-family:var(--mono)">add a range</div>';
  }
}

function updateEstimate() {
  const el = $('#estText');
  const btn = $('#createBtn');
  if (!state.info) {
    el.textContent = 'Load a source first';
    btn.disabled = true;
    return;
  }

  if (state.clipMode === 'auto') {
    const segs = autoSegments();
    const a = readAuto();
    const total = segs.reduce((x, s) => x + s.duration, 0);
    if (!a.length) {
      el.textContent = 'Enter a clip length';
      btn.disabled = true;
      return;
    }
    if (!segs.length) {
      el.textContent = 'That range does not fit in this source';
      btn.disabled = true;
      return;
    }
    const heavyAuto = segs.filter((sg) => sg.duration > 1800);
    if (heavyAuto.length) {
      el.textContent = `${segs.length} clip(s) - ${heavyAuto.length} over 30 min. Long ranges download slowly; 3-20 min clips are far faster.`;
    } else {
      el.textContent = `${segs.length} clip${segs.length > 1 ? 's' : ''} × ${fmt(a.length)} · ${fmt(total, true)} total`;
    }
    btn.disabled = false;
    return;
  }

  const segs = segNumbers();
  const total = segs.reduce((a, s) => a + s.duration, 0);
  if (!segs.length) {
    el.textContent = 'Add a valid range to continue';
    btn.disabled = true;
    return;
  }
  const heavy = segs.filter((s) => s.duration > 1800);
  if (heavy.length) {
    el.textContent = `${segs.length} clip(s) - ${heavy.length} over 30 min. YouTube throttles very long ranges; 3-20 minute cuts are reliable.`;
    btn.disabled = false;
    return;
  }
  if (state.info.duration) {
    const over = segs.filter((s) => s.start + s.duration > state.info.duration + 1);
    if (over.length) {
      el.textContent = `${over.length} range(s) run past the end of the source`;
    } else {
      el.textContent = `${segs.length} clip${segs.length > 1 ? 's' : ''} · ${fmt(total, true)} total`;
    }
  } else {
    el.textContent = `${segs.length} clip${segs.length > 1 ? 's' : ''} · ${fmt(total, true)} total`;
  }
  btn.disabled = false;
}

/* ---------------- bulk list ---------------- */
$('#bulkToggle').addEventListener('click', () => {
  $('#bulkWrap').classList.toggle('hidden');
});

$('#bulkApply').addEventListener('click', () => {
  const text = $('#bulkText').value.trim();
  if (!text) { toast('Nothing to parse', 'Paste timestamps first', 'warn'); return; }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const next = [];
  const bad = [];
  for (const line of lines) {
    const nums = line.match(/\d{1,3}(?::\d{1,2}){0,2}(?:\.\d+)?/g);
    if (!nums || !nums.length) { bad.push(line); continue; }
    const start = parseTime(nums[0]);
    if (start == null) { bad.push(line); continue; }
    let duration = null;
    if (/[+-]\s*\d/.test(line) && nums[1]) duration = parseTime(nums[1].replace(/^[+-]/, ''));
    else if (nums[1] && line.includes('-') && nums.length >= 2 && !line.slice(line.indexOf(nums[0]) + nums[0].length).trim().startsWith('+')) {
      const maybeEnd = parseTime(nums[1]);
      if (maybeEnd != null && maybeEnd > start) duration = maybeEnd - start;
      else if (nums[1]) duration = parseTime(nums[1]);
    } else if (nums[1]) duration = parseTime(nums[1]);
    if (duration == null || duration <= 0) { bad.push(line); continue; }
    next.push({ start: fmt(start), len: fmt(duration) });
  }
  if (!next.length) { toast('Could not read those lines', 'Try: 00:12:30 45', 'err'); return; }
  state.segments = next;
  renderSegments();
  renderTimeline();
  updateEstimate();
  toast(`Parsed ${next.length} range${next.length > 1 ? 's' : ''}`, bad.length ? `${bad.length} line(s) skipped` : 'ready to queue', 'ok');
});

/* ---------------- create job ---------------- */
$('#createBtn').addEventListener('click', async () => {
  const usingAuto = state.clipMode === 'auto';
  const segs = usingAuto ? autoSegments() : segNumbers();
  if (!segs.length || !state.info) return;
  const btn = $('#createBtn');
  btn.disabled = true;
  btn.textContent = 'Queueing…';
  try {
    const body = {
      mode: 'vod',
      url: $('#urlInput').value.trim(),
      title: state.info.title,
      platform: state.info.platform,
      thumbnail: state.info.thumbnail,
      quality: $('#quality').value,
      format: $('#format').value,
      prefix: $('#prefix').value.trim(),
      segments: segs,
      sourceDuration: state.info.duration || 0,
      auto: usingAuto ? readAuto() : null,
    };
    const data = await api('/api/jobs', { method: 'POST', body });
    toast('Queued', `${segs.length} clip${segs.length > 1 ? 's' : ''} · ${state.info.title}`, 'ok');
    upsertJob(data.job);
    refreshStatus();
  } catch (e) {
    toast('Could not queue', e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create clips';
    updateEstimate();
  }
});

/* ---------------- live ---------------- */
$('#liveFetchBtn').addEventListener('click', async () => {
  const url = $('#liveUrl').value.trim();
  if (!url) { toast('Paste a live link', '', 'warn'); return; }
  const btn = $('#liveFetchBtn');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    const data = await api('/api/probe', { method: 'POST', body: { url } });
    state.live.info = data.info;
    renderLive(data.info);
    toast(data.info.isLive ? 'Stream is live' : 'Source loaded', data.info.title, 'ok');
  } catch (e) {
    toast('Could not read that link', e.message, 'err', 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check stream';
  }
});

function renderLive(info) {
  $('#liveCard').classList.remove('hidden');
  const img = $('#livePoster');
  const ph = $('#livePosterPh');
  if (info.thumbnail) {
    img.src = info.thumbnail;
    img.style.display = '';
    ph.style.display = 'none';
    img.onerror = () => { img.style.display = 'none'; ph.style.display = 'grid'; };
  } else {
    img.style.display = 'none';
    ph.style.display = 'grid';
  }
  $('#livePlatform').textContent = info.platform;
  $('#liveUploader').textContent = info.uploader || 'unknown channel';
  $('#liveTitle').textContent = info.title;
  $('#liveStatusTag').classList.toggle('hidden', !info.isLive);
  $('#liveStatusTag').innerHTML = info.isLive ? '<i></i> LIVE' : 'OFFLINE';
  if (!info.isLive) {
    $('#liveStatusTag').style.background = '#3a3a46';
    $('#liveStatusTag').classList.remove('hidden');
  } else {
    $('#liveStatusTag').style.background = '';
  }
  const facts = [];
  if (info.isLive) facts.push('live now');
  if (info.duration) facts.push(`${fmt(info.duration, true)} elapsed`);
  if (info.viewCount) facts.push(`${Number(info.viewCount).toLocaleString()} watching`);
  $('#liveFacts').innerHTML = facts.map((f) => `<span>${esc(f)}</span>`).join('');
}

$$('#durChips button').forEach((b) => {
  b.addEventListener('click', () => {
    $('#liveDuration').value = b.dataset.sec;
    updateLiveEstimate();
  });
});
$('#liveDuration').addEventListener('input', updateLiveEstimate);
$('#liveCount').addEventListener('input', updateLiveEstimate);

function liveCountValue() {
  return Math.max(1, Math.min(40, parseInt($('#liveCount').value, 10) || 1));
}

function updateLiveEstimate() {
  const d = parseTime($('#liveDuration').value);
  const n = liveCountValue();
  const total = d ? d * n : 0;
  const totalEl = $('#liveTotal');
  if (totalEl) totalEl.textContent = d ? `Total capture: ${fmt(total, true)} (${n} × ${fmt(d)})` : 'Enter a length';
  $('#liveEst').textContent = d
    ? `${n} clip${n > 1 ? 's' : ''} × ${fmt(d)} · up to 1080p MP4`
    : 'Enter a valid length';
}

$$('[data-lstep]').forEach((b) => {
  b.addEventListener('click', () => {
    const next = liveCountValue() + Number(b.dataset.lstep);
    $('#liveCount').value = Math.max(1, Math.min(40, next));
    updateLiveEstimate();
  });
});

$$('.mode').forEach((m) => {
  m.addEventListener('click', () => {
    $$('.mode').forEach((x) => x.classList.toggle('active', x === m));
    state.live.mode = m.dataset.mode;
    $('#schedField').classList.toggle('hidden', state.live.mode !== 'schedule');
    if (state.live.mode === 'schedule' && !$('#schedAt').value) {
      const d = new Date(Date.now() + 5 * 60000);
      d.setSeconds(0, 0);
      const pad = (n) => String(n).padStart(2, '0');
      $('#schedAt').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  });
});

$('#liveStartBtn').addEventListener('click', async () => {
  const url = $('#liveUrl').value.trim();
  if (!url) { toast('Paste a live link first', '', 'warn'); return; }
  const dur = parseTime($('#liveDuration').value);
  const count = liveCountValue();
  if (!dur || dur < 5) { toast('Capture length is too short', 'Minimum 5 seconds', 'warn'); return; }
  if (dur * count > 3 * 3600) { toast('That is too long', 'Maximum total capture is 3 hours', 'warn'); return; }
  if (!state.status || !state.status.ready) {
    toast('Engine not ready', 'Install yt-dlp and FFmpeg in Setup', 'err');
    setView('setup');
    return;
  }
  const btn = $('#liveStartBtn');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    const body = {
      mode: 'live',
      url,
      title: (state.live.info && state.live.info.title) || 'Live capture',
      platform: (state.live.info && state.live.info.platform) || platformFromUrl(url) || 'other',
      thumbnail: (state.live.info && state.live.info.thumbnail) || '',
      recordDuration: dur,
      splitInto: count,
      clipLength: dur,
      prefix: $('#livePrefix').value.trim(),
    };
    if (state.live.mode === 'schedule') {
      if (!$('#schedAt').value) throw new Error('Pick a start time');
      body.scheduledAt = new Date($('#schedAt').value).toISOString();
    }
    const data = await api('/api/jobs', { method: 'POST', body });
    upsertJob(data.job);
    toast(state.live.mode === 'schedule' ? 'Capture scheduled' : 'Recording started',
      `${count} clip${count > 1 ? 's' : ''} × ${fmt(dur)} · keep ClipForge open`, 'ok');
    refreshStatus();
  } catch (e) {
    toast('Could not start', e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Start capture';
  }
});

/* ---------------- jobs ---------------- */
function upsertJob(job) {
  const i = state.jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) state.jobs[i] = { ...state.jobs[i], ...job };
  else state.jobs.unshift(job);
  renderMiniQueue();
}

function renderMiniQueue() {
  const wrap = $('#miniQueue');
  if (!wrap) return;
  const jobs = state.jobs.slice(0, 7);
  if (!jobs.length) {
    wrap.innerHTML = '<div class="empty-mini">No jobs yet.</div>';
    return;
  }
  wrap.innerHTML = jobs.map((j) => {
    const pct = Math.round(j.progress || 0);
    const label = j.mode === 'live' ? 'LIVE' : 'CLIP';
    const sub = j.status === 'error' ? (j.error || 'failed') : (j.message || j.stage || '');
    return `<div class="mini-job ${esc(j.status)}" title="${esc(sub)}">
      <div class="mini-job-top">
        <span class="state-dot ${esc(j.status)}"></span>
        <span class="name">${esc(j.title || 'Untitled')}</span>
        <span class="pct">${esc(label)} ${j.status === 'done' ? '✓' : pct + '%'}</span>
      </div>
      <div class="mini-bar"><i style="width:${j.status === 'done' ? 100 : pct}%"></i></div>
      <div class="mini-sub">${esc(sub)}</div>
    </div>`;
  }).join('');
}

$('#clearDone').addEventListener('click', async () => {
  const done = state.jobs.filter((j) => ['done', 'error', 'canceled'].includes(j.status));
  if (!done.length) return;
  for (const j of done) {
    try { await api('/api/jobs/' + j.id, { method: 'DELETE' }); } catch (_) {}
  }
  state.jobs = state.jobs.filter((j) => !done.includes(j));
  renderMiniQueue();
  renderQueue();
});

$('#pauseBtn').addEventListener('click', async () => {
  const btn = $('#pauseBtn');
  btn.disabled = true;
  try {
    const path = state.queuePaused ? '/api/queue/resume' : '/api/queue/pause';
    const q = await api(path, { method: 'POST' });
    applyQueue(q);
    toast(q.paused ? 'Queue paused' : 'Queue resumed', q.paused ? 'The running job finishes; new jobs wait' : 'Starting the next job', 'ok', 2600);
  } catch (e) {
    toast('Queue action failed', e.message, 'err');
  } finally {
    btn.disabled = false;
  }
});

$('#cancelAllBtn').addEventListener('click', async () => {
  const active = state.jobs.filter((j) => ['queued', 'running', 'scheduled'].includes(j.status));
  if (!active.length) { toast('Nothing to cancel', '', 'warn', 2000); return; }
  if (!confirm(`Cancel ${active.length} active job${active.length > 1 ? 's' : ''}?`)) return;
  for (const j of active) {
    try { await api('/api/jobs/' + j.id + '/cancel', { method: 'POST' }); } catch (_) {}
  }
  toast('Canceled', `${active.length} job${active.length > 1 ? 's' : ''} stopped`, 'ok', 2600);
  await loadQueue();
});

$('#clearFinishedBtn').addEventListener('click', async () => {
  const done = state.jobs.filter((j) => ['done', 'error', 'canceled'].includes(j.status));
  if (!done.length) { toast('Nothing to clear', '', 'warn', 2000); return; }
  for (const j of done) {
    try { await api('/api/jobs/' + j.id, { method: 'DELETE' }); } catch (_) {}
  }
  toast('Cleared', `${done.length} finished job${done.length > 1 ? 's' : ''} removed`, 'ok', 2400);
  await loadQueue();
});

/* ---------------- library ---------------- */
async function loadClips() {
  try {
    const data = await api('/api/clips');
    state.clips = data.clips;
    renderClips();
    renderStorage(data.storage);
  } catch (e) {
    toast('Could not load library', e.message, 'err');
  }
}

function renderClips() {
  const grid = $('#clipGrid');
  const q = state.filter.toLowerCase();
  const list = state.clips.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.sourceTitle || '').toLowerCase().includes(q));
  $('#libSub').innerHTML = `${state.clips.length} clip${state.clips.length === 1 ? '' : 's'} · ${humanSize(state.clips.reduce((a, c) => a + c.size, 0))} · stored in <code>clips/</code>`;
  $('#libEmpty').classList.toggle('hidden', list.length > 0);
  grid.innerHTML = list.map((c) => {
    const thumb = c.thumb ? `/thumb/${encodeURIComponent(c.thumb)}` : '';
    return `<article class="clip-card" data-file="${esc(c.file)}">
      <div class="clip-thumb">
        ${thumb ? `<img src="${thumb}" alt="" loading="lazy">` : `<div class="ph"><svg viewBox="0 0 24 24" fill="none"><path d="M4 6.8A2.8 2.8 0 0 1 6.8 4h10.4A2.8 2.8 0 0 1 20 6.8v10.4a2.8 2.8 0 0 1-2.8 2.8H6.8A2.8 2.8 0 0 1 4 17.2z" stroke="currentColor" stroke-width="1.4"/><path d="m10 9 5 3-5 3z" fill="currentColor"/></svg></div>`}
        <div class="play-badge"><span><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10-6.5z"/></svg></span></div>
        ${c.duration ? `<span class="clip-dur">${fmt(c.duration, true)}</span>` : ''}
      </div>
      <div class="clip-body">
        <div class="clip-name" title="${esc(c.name)}">${esc(c.name)}</div>
        <div class="clip-sub">
          <span class="plat">${esc(c.channelName || c.platform)}</span>
          <span>${humanSize(c.size)}</span><span>${c.format.toUpperCase()}</span>
        </div>
        <div class="clip-actions"><button class="btn ghost sm" data-sched="${esc(c.file)}">Schedule</button></div>
      </div>
    </article>`;
  }).join('');

  $$('.clip-card', grid).forEach((card) => {
    card.addEventListener('click', () => openClip(card.dataset.file));
    const sb = card.querySelector('[data-sched]');
    if (sb) {
      sb.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.scheduleClip) window.scheduleClip(sb.dataset.sched);
      });
    }
  });
}

$('#libSearch').addEventListener('input', (e) => {
  state.filter = e.target.value;
  renderClips();
});
$('#libRefresh').addEventListener('click', loadClips);

let modalFile = null;
function openClip(file) {
  const c = state.clips.find((x) => x.file === file);
  if (!c) return;
  modalFile = file;
  $('#modalTitle').textContent = c.name;
  const facts = [];
  if (c.channelName) facts.push('channel: ' + c.channelName);
  facts.push(c.platform, c.format.toUpperCase(), humanSize(c.size));
  if (c.duration) facts.push(fmt(c.duration, true));
  if (c.videoTitle) facts.push(c.videoTitle);
  else if (c.sourceTitle) facts.push(c.sourceTitle);
  $('#modalFacts').innerHTML = facts.map((f) => `<span>${esc(f)}</span>`).join('')
    + (c.sourceUrl ? `<a href="${esc(c.sourceUrl)}" target="_blank" rel="noreferrer" style="color:#a970ff">open source</a>` : '');
  $('#modalVideo').src = `/media/${encodeURIComponent(file)}`;
  const dl = $('#modalDownload');
  dl.href = `/download/${encodeURIComponent(file)}`;
  dl.setAttribute('download', file);
  $('#modal').classList.remove('hidden');
}

function closeModal() {
  $('#modal').classList.add('hidden');
  const v = $('#modalVideo');
  v.pause();
  v.removeAttribute('src');
  v.load();
  modalFile = null;
}

$$('#modal [data-close]').forEach((el) => el.addEventListener('click', closeModal));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
});

$('#modalShort').addEventListener('click', () => {
  const file = modalFile;
  if (!file) return;
  closeModal();
  if (window.shortsFromFile) window.shortsFromFile(file);
});

$('#modalRepair').addEventListener('click', async () => {
  if (!modalFile) return;
  const btn = $('#modalRepair');
  btn.disabled = true;
  btn.textContent = 'Repairing…';
  try {
    await api('/api/clips/repair', { method: 'POST', body: { file: modalFile } });
    toast('Repaired', 'Container rewritten with faststart', 'ok', 3500);
    closeModal();
    loadClips();
  } catch (e) {
    toast('Repair failed', e.message, 'err', 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Repair';
  }
});

$('#modalDelete').addEventListener('click', async () => {
  if (!modalFile) return;
  if (!confirm(`Delete "${modalFile}" permanently?`)) return;
  try {
    await api('/api/clips/' + encodeURIComponent(modalFile), { method: 'DELETE' });
    toast('Clip deleted', modalFile, 'ok');
    closeModal();
    loadClips();
  } catch (e) {
    toast('Delete failed', e.message, 'err');
  }
});

/* ---------------- channels ---------------- */
async function loadChannels() {
  try {
    const d = await api('/api/channels');
    applyChannels(d);
  } catch (e) {
    toast('Could not load channels', e.message, 'err');
  }
}

function applyChannels(d) {
  if (!d) return;
  state.channels = d.channels || [];
  const badge = $('#chBadge');
  const liveCount = state.channels.filter((c) => ['live', 'recording'].includes(c.status)).length;
  if (badge) {
    badge.textContent = liveCount;
    badge.classList.toggle('hidden', !liveCount);
  }
  renderChannels(d);
}

function fmtAgo(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${Math.max(1, s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

function renderChannels(d) {
  const list = $('#channelList');
  if (!list) return;
  const chs = state.channels;
  $('#chEmpty').classList.toggle('hidden', chs.length > 0);
  if (d && d.disk && d.disk.freeBytes != null) {
    $('#chEst').textContent = `${humanSize(d.disk.freeBytes)} free on disk · continuous ≈ 1.1 GB/hour at 720p`;
  }
  list.innerHTML = chs.map((c) => `
    <div class="ch-item" data-id="${esc(c.id)}">
      <div class="ch-top">
        <span class="ch-dot ${esc(c.status)}"></span>
        <span class="ch-name">${esc(c.name)}</span>
        <span class="ch-status ${esc(c.status)}">${esc(c.statusText || c.status)}</span>
        <div class="ch-btns">
          <select data-act="mode">
            <option value="continuous" ${c.mode === 'continuous' ? 'selected' : ''}>Continuous</option>
            <option value="sample" ${c.mode === 'sample' ? 'selected' : ''}>Sampling</option>
          </select>
          <select data-act="quality">
            <option value="480" ${c.quality === '480' ? 'selected' : ''}>480p</option>
            <option value="720" ${c.quality === '720' ? 'selected' : ''}>720p</option>
            <option value="1080" ${c.quality === '1080' ? 'selected' : ''}>1080p</option>
          </select>
          <button class="ch-btn" data-act="check">Check</button>
          <button class="ch-btn" data-act="toggle">${c.enabled ? 'Pause' : 'Resume'}</button>
          <button class="ch-btn danger" data-act="remove">Remove</button>
        </div>
      </div>
      <div class="ch-sub">
        <span>${esc(c.url)}</span>
        <span>checked ${fmtAgo(c.lastCheck)}</span>
        <span>${c.mode === 'sample' ? '15 min every 3 h' : '60 min chunks'}</span>
        ${c.videoId ? `<a href="https://www.youtube.com/watch?v=${esc(c.videoId)}" target="_blank" rel="noreferrer">current stream</a>` : ''}
      </div>
      ${c.error ? `<div class="ch-error">${esc(c.error)}</div>` : ''}
    </div>`).join('');
}

$('#chAdd').addEventListener('click', async () => {
  const url = $('#chUrl').value.trim();
  if (!url) { toast('Paste a channel first', '@handle or full URL', 'warn'); return; }
  const btn = $('#chAdd');
  btn.disabled = true;
  try {
    const d = await api('/api/channels', { method: 'POST', body: { url, mode: $('#chMode').value, quality: $('#chQuality').value } });
    $('#chUrl').value = '';
    applyChannels(d);
    toast('Channel added', 'First check runs in a few seconds', 'ok');
  } catch (e) {
    toast('Could not add that channel', e.message, 'err', 6000);
  } finally {
    btn.disabled = false;
  }
});

$('#chCheckAll').addEventListener('click', async () => {
  const enabled = state.channels.filter((c) => c.enabled);
  if (!enabled.length) { toast('No channels to check', '', 'warn', 2000); return; }
  toast('Checking channels', `${enabled.length} queued — results appear as they respond`, 'info');
  for (const c of enabled) {
    try { await api('/api/channels/' + c.id + '/check', { method: 'POST' }); } catch (_) {}
  }
  setTimeout(loadChannels, 3000);
});

$('#channelList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const row = btn.closest('.ch-item');
  if (!row) return;
  const id = row.dataset.id;
  const act = btn.dataset.act;
  const ch = state.channels.find((c) => c.id === id);
  if (!ch) return;
  try {
    if (act === 'check') {
      btn.disabled = true;
      btn.textContent = 'Checking…';
      await api('/api/channels/' + id + '/check', { method: 'POST' });
      setTimeout(loadChannels, 2500);
    } else if (act === 'toggle') {
      await api('/api/channels/' + id, { method: 'POST', body: { enabled: !ch.enabled } });
      await loadChannels();
    } else if (act === 'remove') {
      if (!confirm(`Stop watching ${ch.name}?`)) return;
      await api('/api/channels/' + id, { method: 'DELETE' });
      await loadChannels();
      toast('Channel removed', ch.name, 'ok', 2200);
    }
  } catch (err) {
    toast('Action failed', err.message, 'err');
    btn.disabled = false;
  }
});

$('#channelList').addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-act]');
  if (!sel) return;
  const row = sel.closest('.ch-item');
  if (!row) return;
  const patch = {};
  patch[sel.dataset.act] = sel.value;
  try {
    await api('/api/channels/' + row.dataset.id, { method: 'POST', body: patch });
    await loadChannels();
  } catch (err) {
    toast('Could not update', err.message, 'err');
  }
});

/* ---------------- queue ---------------- */
async function loadQueue() {
  try {
    const d = await api('/api/queue');
    state.jobs = d.jobs || [];
    applyQueue(d);
    renderQueue();
    renderMiniQueue();
  } catch (e) {
    toast('Could not read queue', e.message, 'err');
  }
}

function applyQueue(q) {
  if (!q) return;
  state.queuePaused = !!q.paused;
  state.queueStats = q;
  const badge = $('#queueBadge');
  if (badge) {
    badge.textContent = q.active || 0;
    badge.classList.toggle('hidden', !q.active);
  }
  const btn = $('#pauseBtn');
  if (btn) btn.textContent = q.paused ? 'Resume queue' : 'Pause queue';
  const banner = $('#pauseBanner');
  if (banner) banner.classList.toggle('hidden', !q.paused);
  const sub = $('#queueSub');
  if (sub) {
    sub.textContent = q.active
      ? `${q.active} active · ${q.running} running · ${q.queued} queued${q.scheduled ? ` · ${q.scheduled} scheduled` : ''}`
      : 'Nothing running. Jobs you start appear here.';
  }
}

function jobDetail(j) {
  const bits = [];
  if (j.mode === 'live') bits.push(`${j.splitInto || 1} × ${fmt(j.clipLength || j.recordDuration)}`);
  else bits.push(`${(j.segments || []).length} range${(j.segments || []).length === 1 ? '' : 's'}`);
  if (j.scheduledAt) bits.push('starts ' + new Date(j.scheduledAt).toLocaleString());
  if (j.status === 'done' && j.clips) bits.push(`${j.clips.length} file${j.clips.length === 1 ? '' : 's'}`);
  return bits.join(' · ');
}

function renderQueue() {
  const list = $('#queueList');
  if (!list) return;
  const jobs = state.jobs;
  const empty = $('#queueEmpty');
  if (empty) empty.classList.toggle('hidden', jobs.length > 0);
  list.innerHTML = jobs.map((j) => {
    const active = ['queued', 'running', 'scheduled'].includes(j.status);
    const pct = j.status === 'done' ? 100 : Math.round(j.progress || 0);
    const label = j.status === 'running' ? `${pct}%` : j.status === 'scheduled' ? 'scheduled' : j.status;
    return `<div class="q-item ${esc(j.status)}" data-id="${esc(j.id)}">
      <div class="q-top">
        <span class="state-dot ${esc(j.status)}"></span>
        <span class="q-title">${esc(j.title || 'Untitled')}</span>
        <span class="q-status">${esc(label)}</span>
        <div class="q-btns">
          ${active ? '<button class="q-btn danger" data-act="cancel">Cancel</button>' : '<button class="q-btn" data-act="remove">Remove</button>'}
        </div>
      </div>
      <div class="q-bar"><i style="width:${pct}%"></i></div>
      <div class="q-sub">
        <span class="q-mode">${j.mode === 'live' ? 'LIVE' : 'CLIP'}</span>
        <span>${esc(jobDetail(j))}</span>
        ${j.message ? `<span>${esc(j.message)}</span>` : ''}
        ${j.error ? `<span class="err">${esc(j.error)}</span>` : ''}
      </div>
    </div>`;
  }).join('');

  $$('.q-item', list).forEach((row) => {
    const id = row.dataset.id;
    $$('[data-act]', row).forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.act === 'cancel') cancelJob(id);
      else removeJob(id);
    }));
  });
}

async function cancelJob(id) {
  try {
    await api('/api/jobs/' + id + '/cancel', { method: 'POST' });
    toast('Canceled', 'The job has been stopped', 'ok', 2200);
    await loadQueue();
  } catch (e) {
    toast('Could not cancel', e.message, 'err');
  }
}

async function removeJob(id) {
  try {
    await api('/api/jobs/' + id, { method: 'DELETE' });
    state.jobs = state.jobs.filter((j) => j.id !== id);
    renderQueue();
    renderMiniQueue();
  } catch (e) {
    toast('Could not remove', e.message, 'err');
  }
}

/* ---------------- setup ---------------- */
const TOOL_INFO = [
  { key: 'ytdlp', name: 'yt-dlp', desc: 'Reads YouTube and Twitch sources and downloads only the range you asked for.', install: 'ytdlp', args: '--version' },
  { key: 'ffmpeg', name: 'FFmpeg', desc: 'Re-encodes cut points, remuxes containers and pulls thumbnails.', install: 'ffmpeg', args: '-version' },
  { key: 'ffprobe', name: 'FFprobe', desc: 'Inspects the finished file so ClipForge can report real durations.', install: null, args: '-version' },
];

async function loadSetup() {
  try {
    const st = await api('/api/status');
    state.status = st;
    renderTools(st);
    const cfg = await api('/api/config');
    $('#cookiesPath').value = cfg.cookiesPath || '';
    if ($('#clipsDir')) $('#clipsDir').value = cfg.paths ? cfg.paths.clips : '';
    if ($('#dirInfo') && cfg.disk && cfg.disk.freeBytes != null) {
      $('#dirInfo').textContent = `${humanSize(cfg.disk.freeBytes)} free in this folder`;
    }
  } catch (e) {
    toast('Could not read setup state', e.message, 'err');
  }
}

function renderTools(st) {
  const grid = $('#toolGrid');
  grid.innerHTML = TOOL_INFO.map((t) => {
    const info = st[t.key] || {};
    const ds = tools_dl(t.key);
    return `<div class="tool-card" data-tool="${t.key}">
      <div class="tool-top">
        <div class="tool-name"><span class="led ${info.ok ? 'ok' : ''}"></span>${t.name}</div>
        <span class="tool-ver">${info.ok ? 'v' + esc(info.version || '?') : 'missing'}</span>
      </div>
      <div class="tool-desc">${esc(t.desc)}</div>
      <div class="progress"><i data-bar="${t.key}" style="width:${ds.pct || (info.ok ? 100 : 0)}%"></i></div>
      <div class="tool-status ${info.ok ? 'ok' : ''}" data-status="${t.key}">${info.ok ? 'installed' : 'not installed'}</div>
      ${t.install && !info.ok ? `<button class="btn sm" data-install="${t.install}">Install ${t.name}</button>` : ''}
      ${t.install && info.ok ? `<button class="btn ghost sm" data-install="${t.install}">Reinstall / update</button>` : ''}
    </div>`;
  }).join('');

  $$('[data-install]', grid).forEach((b) => {
    b.addEventListener('click', () => installTool(b.dataset.install, b));
  });

  $$('[data-tool]', grid).forEach((card) => {
    const key = card.dataset.tool;
    const ds = tools_dl(key);
    if (ds && ds.status === 'downloading') {
      card.querySelector(`[data-bar="${key}"]`).style.width = (ds.pct || 0) + '%';
      card.querySelector(`[data-status="${key}"]`).textContent = `${ds.message || 'downloading'} ${ds.pct || 0}%`;
    }
  });
}

function tools_dl(key) {
  const st = state.status;
  if (!st || !st[key]) return {};
  return (st[key].state) || {};
}

async function installTool(tool, btn) {
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    await api('/api/setup/install', { method: 'POST', body: { tool } });
    toast('Install started', tool === 'ffmpeg' ? '~90 MB download' : 'yt-dlp download', 'info');
  } catch (e) {
    toast('Install failed', e.message, 'err');
    btn.disabled = false;
    btn.textContent = 'Retry';
  }
}

$('#systemRefresh').addEventListener('click', async () => {
  await refreshStatus();
  await loadSetup();
  toast('Re-checked', '', 'ok', 2000);
});

$('#selfTestBtn').addEventListener('click', async () => {
  const btn = $('#selfTestBtn');
  const out = $('#selfTestOut');
  btn.disabled = true;
  btn.textContent = 'Running…';
  out.innerHTML = '<span class="muted">Generating a synthetic video and cutting 5 seconds…</span>';
  try {
    const res = await api('/api/selftest', { method: 'POST' });
    out.innerHTML = res.steps.map((s) => `<div class="test-line ${s.ok ? 'pass' : 'fail'}"><span class="tick">${s.ok ? '✓' : '✕'}</span><span>${esc(s.name)} <span class="detail">— ${esc(s.detail || '')}</span></span></div>`).join('')
      + (res.note ? `<div class="test-line fail"><span class="tick">!</span><span>${esc(res.note)}</span></div>` : '');
    toast(res.ok ? 'Self-test passed' : 'Self-test found problems', res.ok ? 'Media engine is working' : 'See the output above', res.ok ? 'ok' : 'err');
  } catch (e) {
    out.innerHTML = `<div class="test-line fail"><span class="tick">✕</span><span>${esc(e.message)}</span></div>`;
    toast('Self-test failed', e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run test';
  }
});

$('#saveCfg').addEventListener('click', async () => {
  const btn = $('#saveCfg');
  btn.disabled = true;
  try {
    const data = await api('/api/config', {
      method: 'POST',
      body: {
        cookiesPath: $('#cookiesPath').value.trim(),
        defaultQuality: $('#quality').value,
        defaultFormat: $('#format').value,
        clipsDir: $('#clipsDir').value.trim(),
        moveClips: $('#moveClips').checked,
      },
    });
    $('#clipsDir').value = data.paths ? data.paths.clips : $('#clipsDir').value;
    $('#moveClips').checked = false;
    if (data.disk && data.disk.freeBytes != null) $('#dirInfo').textContent = `${humanSize(data.disk.freeBytes)} free in this folder`;
    toast('Preferences saved', data.moved ? `${data.moved} file(s) moved to the new folder` : 'Folder updated', 'ok', 3000);
    await loadClips();
  } catch (e) {
    toast('Could not save', e.message, 'err', 6000);
  } finally {
    btn.disabled = false;
  }
});

$('#browseDir').addEventListener('click', () => openDirPicker());

let dirState = { path: null, parent: null, freeBytes: null };

async function openDirPicker(start) {
  $('#dirModal').classList.remove('hidden');
  await loadDir(start || $('#clipsDir').value.trim() || '');
}

function mkQuick(label, p) {
  const b = document.createElement('button');
  b.className = 'dir-chip';
  b.textContent = label;
  b.addEventListener('click', () => loadDir(p));
  return b;
}

async function loadDir(p) {
  try {
    const d = await api('/api/fs/list' + (p ? '?path=' + encodeURIComponent(p) : ''));
    dirState = d;
    $('#dirPath').textContent = d.path || 'This PC';
    const quick = $('#dirQuick');
    quick.innerHTML = '';
    if (d.path) quick.appendChild(mkQuick('This PC', ''));
    (d.drives || []).forEach((dr) => quick.appendChild(mkQuick(dr, dr)));
    (d.shortcuts || []).forEach((s) => quick.appendChild(mkQuick(s.name, s.path)));
    const list = $('#dirList');
    if (d.error) {
      list.innerHTML = `<div class="dir-empty">${esc(d.error)}</div>`;
      $('#dirUse').disabled = true;
      return;
    }
    list.innerHTML = '';
    if (!d.path) {
      list.innerHTML = '<div class="dir-empty">Pick a drive or shortcut above.</div>';
    } else if (!d.dirs.length) {
      list.innerHTML = '<div class="dir-empty">No subfolders here — you can use this folder.</div>';
    } else {
      d.dirs.forEach((x) => {
        const el = document.createElement('div');
        el.className = 'dir-item';
        el.innerHTML = `<span class="ic">▸</span><span>${esc(x.name)}</span>`;
        el.addEventListener('click', () => loadDir(x.path));
        list.appendChild(el);
      });
    }
    $('#dirUse').disabled = !d.path;
  } catch (e) {
    toast('Could not browse folders', e.message, 'err');
  }
}

$('#dirUp').addEventListener('click', () => {
  if (dirState.path) loadDir(dirState.parent || '');
});

$('#dirUse').addEventListener('click', () => {
  if (dirState.path) $('#clipsDir').value = dirState.path;
  $('#dirModal').classList.add('hidden');
});

$$('#dirModal [data-dclose]').forEach((el) => el.addEventListener('click', () => $('#dirModal').classList.add('hidden')));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#dirModal').classList.contains('hidden')) $('#dirModal').classList.add('hidden');
});

/* ---------------- SSE ---------------- */
function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('job', (e) => {
    try {
      upsertJob(JSON.parse(e.data));
      if (state.view === 'queue') renderQueue();
    } catch (_) {}
  });
  es.addEventListener('queue', (e) => {
    try {
      applyQueue(JSON.parse(e.data));
      if (state.view === 'queue') renderQueue();
    } catch (_) {}
  });
  es.addEventListener('channels', (e) => {
    try {
      const d = JSON.parse(e.data);
      if (!d.channels) return;
      if (state.view === 'channels') {
        applyChannels(d);
      } else {
        state.channels = d.channels;
        const liveCount = state.channels.filter((c) => ['live', 'recording'].includes(c.status)).length;
        const badge = $('#chBadge');
        if (badge) { badge.textContent = liveCount; badge.classList.toggle('hidden', !liveCount); }
      }
    } catch (_) {}
  });
  es.addEventListener('hello', (e) => {
    try {
      const d = JSON.parse(e.data);
      if (d.queue) applyQueue(d.queue);
    } catch (_) {}
  });
  es.addEventListener('clip', () => {
    if (state.view === 'library') loadClips();
    else loadClips();
  });
  es.addEventListener('clipRemoved', () => { if (state.view === 'library') loadClips(); });
  es.addEventListener('jobRemoved', (e) => {
    try {
      const { id } = JSON.parse(e.data);
      state.jobs = state.jobs.filter((j) => j.id !== id);
      renderMiniQueue();
    } catch (_) {}
  });
  es.addEventListener('setup', (e) => {
    try {
      const d = JSON.parse(e.data);
      const bar = $(`[data-bar="${d.tool}"]`);
      const st = $(`[data-status="${d.tool}"]`);
      if (bar && d.pct != null) bar.style.width = d.pct + '%';
      if (st) {
        st.textContent = d.message || d.status;
        st.className = 'tool-status ' + (d.status === 'error' ? 'err' : d.status === 'done' ? 'ok' : '');
      }
      if (d.done) { refreshStatus().then(loadSetup); toast('Installed', d.tool, 'ok'); }
      if (d.error) toast('Install failed', d.error, 'err', 7000);
    } catch (_) {}
  });
  es.addEventListener('status', () => { refreshStatus(); });
  es.onerror = () => { /* browser auto-reconnects */ };
}

/* ---------------- init ---------------- */
function initDefaults() {
  $('#liveDuration').value = '00:01:00';
  updateLiveEstimate();
  const q = localStorage.getItem('cf_quality');
  const f = localStorage.getItem('cf_format');
  if (q) $('#quality').value = q;
  if (f) $('#format').value = f;
  $('#quality').addEventListener('change', () => localStorage.setItem('cf_quality', $('#quality').value));
  $('#format').addEventListener('change', () => localStorage.setItem('cf_format', $('#format').value));
}

async function boot() {
  initDefaults();
  bindUrlField('#urlInput', '#clearUrl', '#urlPlat', fetchSource);
  bindUrlField('#liveUrl', '#clearLiveUrl', '#livePlat', () => $('#liveFetchBtn').click());
  $('#fetchBtn').addEventListener('click', fetchSource);

  const onAutoChange = () => {
    $('#gapField').classList.toggle('hidden', $('#autoLayout').value !== 'sequential');
    state._autoKey = null;
    state._autoSeg = null;
    renderAutoPreview();
    renderTimeline();
    updateEstimate();
  };
  $$('#clipMode button').forEach((b) => b.addEventListener('click', () => setClipMode(b.dataset.mode)));
  ['#autoCount', '#autoLength', '#autoLayout', '#autoStart', '#autoGap'].forEach((sel) => {
    const el = $(sel);
    el.addEventListener('input', onAutoChange);
    el.addEventListener('change', onAutoChange);
  });
  $$('#autoWrap [data-step]').forEach((b) => {
    b.addEventListener('click', () => {
      const cur = parseInt($('#autoCount').value, 10) || 1;
      $('#autoCount').value = Math.max(1, Math.min(60, cur + Number(b.dataset.step)));
      onAutoChange();
    });
  });
  $('#autoCount').addEventListener('blur', () => {
    $('#autoCount').value = Math.max(1, Math.min(60, parseInt($('#autoCount').value, 10) || 1));
    onAutoChange();
  });
  ['#autoLength', '#autoStart', '#autoGap'].forEach((sel) => {
    const el = $(sel);
    el.addEventListener('blur', () => {
      const v = parseTime(el.value);
      if (v != null) el.value = fmt(v);
      onAutoChange();
    });
  });
  $('#liveDuration').addEventListener('blur', () => {
    const v = parseTime($('#liveDuration').value);
    if (v != null) $('#liveDuration').value = fmt(v);
    updateLiveEstimate();
  });

  $('#addSegBtn').addEventListener('click', () => {
    const last = state.segments[state.segments.length - 1];
    const s = parseTime(last.start) || 0;
    const d = parseTime(last.len) || 30;
    state.segments.push({ start: fmt(s + d), len: '00:00:30' });
    renderSegments();
    renderTimeline();
    updateEstimate();
  });
  $('#changeSrc').addEventListener('click', () => {
    $('#urlInput').value = '';
    $('#urlInput').dispatchEvent(new Event('input'));
    state.info = null;
    $('#sourceCard').classList.add('hidden');
    $('#clipPanel').classList.add('hidden');
    $('#outputPanel').classList.add('hidden');
    $('#urlInput').focus();
  });
  $('#refreshBtn').addEventListener('click', async () => {
    await refreshStatus();
    if (state.view === 'library') loadClips();
    toast('Refreshed', '', 'ok', 1600);
  });

  await refreshStatus();
  await loadClips();
  await loadQueue();
  await loadChannels();
  updateEstimate();
  connectEvents();

  // Soft first-run nudge
  if (state.status && !state.status.ready) {
    setTimeout(() => {
      toast('One-time setup needed', 'Install yt-dlp and FFmpeg in Setup — takes a minute.', 'warn', 8000);
    }, 900);
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

boot();
