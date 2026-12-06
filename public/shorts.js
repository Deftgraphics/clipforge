'use strict';
/* ClipForge Shorts — vertical short builder (client) */
(function () {
  let inited = false;
  let clipsDir = '';
  let srcInfo = null;
  let srcPath = '';
  let crop = { x: 0, y: 0, w: 100, h: 100 };
  let pollTimer = null;
  let previewReady = false;
  let transcribeTimer = null;
  let draftTimer = null;
  let lastTranscript = null;
  let lastTranscriptOriginal = null;
  let lastTranscriptStart = null;

  const el = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const ASPECT = {
    '9:16': { W: 1080, H: 1920 },
    '4:5': { W: 1080, H: 1350 },
    '1:1': { W: 1080, H: 1080 },
  };

  const SAFE = {
    tiktok: { top: 130, bottom: 320, right: 120 },
    instagram: { top: 140, bottom: 350, right: 120 },
    youtube: { top: 130, bottom: 300, right: 100 },
    facebook: { top: 135, bottom: 340, right: 110 },
    x: { top: 120, bottom: 300, right: 90 },
  };

  const PRESETS = {
    clean: { color: '#ffffff', stroke: 3, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 0 },
    pop: { color: '#ffffff', stroke: 4, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 2 },
    beast: { color: '#ffffff', stroke: 6, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 8 },
    hormozi: { color: '#ffffff', stroke: 8, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 8 },
    karaoke: { color: '#ffffff', stroke: 4, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 2 },
    word: { color: '#ffffff', stroke: 4, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 2 },
    rainbow: { color: '#ffffff', stroke: 5, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 3 },
    typewriter: { color: '#ffffff', stroke: 3, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 0 },
    slide: { color: '#ffffff', stroke: 4, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 2 },
    shake: { color: '#ff3b5c', stroke: 5, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 3 },
    bounce: { color: '#ffffff', stroke: 4, strokeColor: '#000000', boxOn: false, box: '#000000', boxOp: 60, shadow: 2 },
    box: { color: '#ffffff', stroke: 0, strokeColor: '#000000', boxOn: true, box: '#000000', boxOp: 62, shadow: 0 },
    highlight: { color: '#111111', stroke: 0, strokeColor: '#111111', boxOn: true, box: '#ffd400', boxOp: 95, shadow: 0 },
    neon: { color: '#22d3ee', stroke: 5, strokeColor: '#00131a', boxOn: false, box: '#000000', boxOp: 60, shadow: 0 },
  };

  const hexRgba = (hex, a) => {
    const h = String(hex || '#000000').replace('#', '');
    const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  function wm() {
    return {
      text: el('wmText').value.trim(),
      image: el('wmImage').value.trim(),
      opacity: (+el('wmOpacity').value || 70) / 100,
      size: +el('wmSize').value || 42,
      width: +el('wmWidth').value || 180,
      position: el('wmPos').value || 'bottom-right',
      x: +el('wmX').value,
      y: +el('wmY').value,
      scale: (+el('wmZ').value || 100) / 100,
      color: el('wmColor').value || '#ffffff',
      font: el('wmFont').value || 'Arial',
      fontFile: el('wmFontFile').value.trim(),
    };
  }

  function cap() {
    return {
      text: el('capText').value.trim(),
      style: el('capStyle').value,
      position: el('capPos').value,
      color: el('capColor').value,
      highlightColor: el('capHighlight').value,
      strokeColor: el('capStrokeColor').value,
      stroke: +el('capStroke').value,
      shadow: +el('capShadow').value,
      shadowOn: el('capShadowOn').checked,
      shadowColor: el('capShadowColor').value,
      shadowOpacity: (+el('capShadowOp').value || 70) / 100,
      shadowX: +el('capShX').value,
      shadowY: +el('capShY').value,
      size: +el('capSize').value,
      wrap: +el('capWrap').value || 22,
      uppercase: el('capUpper').checked,
      boxColor: el('capBoxOn').checked ? el('capBox').value : '',
      boxOpacity: (+el('capBoxOp').value || 0) / 100,
      font: el('capFont').value,
      fontFile: el('capFontFile').value.trim(),
      x: +el('capX').value,
      y: +el('capY').value,
      scale: (+el('capZ').value || 100) / 100,
      mode: el('capChunk').checked ? 'chunks' : 'static',
      words: (() => {
        if (!el('capChunk').checked || !lastTranscript || !Array.isArray(lastTranscript.words)) return null;
        const cur = parseTime(el('shortStart').value) || 0;
        const dur = parseTime(el('shortDuration').value) || 30;
        const shift = (lastTranscriptStart || 0) - cur;
        return lastTranscript.words
          .map((w) => ({ ...w, start: Number(w.start) + shift, end: Number(w.end) + shift }))
          .filter((w) => w.end > 0 && w.start < dur);
      })(),
      wordsPerChunk: +el('capPerChunk').value || 4,
    };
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

  function syncCrop() {
    if (!srcInfo) return;
    crop.x = clamp(crop.x, 0, Math.max(0, srcInfo.width - 40));
    crop.y = clamp(crop.y, 0, Math.max(0, srcInfo.height - 40));
    crop.w = clamp(crop.w, 40, srcInfo.width - crop.x);
    crop.h = clamp(crop.h, 40, srcInfo.height - crop.y);
    const box = el('cropBox');
    box.style.left = (crop.x / srcInfo.width) * 100 + '%';
    box.style.top = (crop.y / srcInfo.height) * 100 + '%';
    box.style.width = (crop.w / srcInfo.width) * 100 + '%';
    box.style.height = (crop.h / srcInfo.height) * 100 + '%';
    el('fcX').value = Math.round(crop.x);
    el('fcY').value = Math.round(crop.y);
    el('fcW').value = Math.round(crop.w);
    el('fcH').value = Math.round(crop.h);
  }

  function stageMetrics() {
    const stage = el('previewStage');
    const A = ASPECT[el('shortAspect').value] || ASPECT['9:16'];
    return { stage, w: stage.clientWidth, h: stage.clientHeight, A };
  }

  function applyStageAspect() {
    const a = el('shortAspect').value.replace(':', '/');
    el('previewStage').style.aspectRatio = a;
    updateOverlays();
    renderSafeZones();
  }

  function captionsOff() { return !!el('capSkip')?.checked; }

  function updateOverlays() {
    const { stage, w, h, A } = stageMetrics();
    if (!w || !h) return;
    if (el('cleanExport').checked) {
      el('ovWm').style.display = 'none';
      el('ovCap').style.display = 'none';
      return;
    }
    const k = h / A.H;

    // watermark
    const wv = wm();
    const wmEl = el('ovWm');
    if (wv.text) {
      wmEl.style.display = 'block';
      wmEl.textContent = wv.text;
      wmEl.style.fontSize = wv.size * k + 'px';
      wmEl.style.color = wv.color;
      wmEl.style.opacity = wv.opacity;
      wmEl.style.fontFamily = `"${wv.font}", Arial, sans-serif`;
      wmEl.style.fontSize = wv.size * k * wv.scale + 'px';
      wmEl.style.left = wv.x + '%';
      wmEl.style.top = wv.y + '%';
      wmEl.style.right = 'auto';
      wmEl.style.bottom = 'auto';
      wmEl.style.transform = 'translate(-50%,-50%)';
    } else {
      wmEl.style.display = 'none';
    }

    // caption
    const cv = cap();
    const capEl = el('ovCap');
    if (!captionsOff() && cv.text) {
      let display = cv.text;
      if (cv.mode === 'chunks' && lastTranscript && Array.isArray(lastTranscript.words) && lastTranscript.words.length) {
        display = lastTranscript.words.slice(0, cv.wordsPerChunk).map((w) => String(w.word).trim()).join(' ');
      }
      const text = cv.uppercase ? display.toUpperCase() : display;
      const lines = wrapText(text, cv.wrap);
      capEl.style.display = 'block';
      capEl.innerHTML = lines.map((l) => `<span>${esc(l)}</span>`).join('');
      capEl.style.fontSize = cv.size * k * cv.scale + 'px';
      capEl.style.lineHeight = '1.16';
      capEl.style.color = cv.color;
      capEl.style.fontFamily = `"${cv.font}", Arial, sans-serif`;
      capEl.style.webkitTextStroke = cv.stroke > 0 ? `${Math.max(0.5, cv.stroke * k)}px ${cv.strokeColor}` : '0';
      capEl.style.background = el('capBoxOn').checked ? hexRgba(el('capBox').value, (+el('capBoxOp').value || 0) / 100) : 'transparent';
      capEl.style.padding = el('capBoxOn').checked ? `${Math.round(cv.size * 0.28 * k)}px ${Math.round(cv.size * 0.42 * k)}px` : '0';
      capEl.style.borderRadius = el('capBoxOn').checked ? Math.round(6 * k * 4) + 'px' : '0';
      capEl.style.left = cv.x + '%';
      capEl.style.top = cv.y + '%';
      capEl.style.transform = 'translate(-50%,-50%)';
    } else {
      capEl.style.display = 'none';
    }
  }

  function renderSafeZones() {
    const layer = el('safeLayer');
    if (!el('safeOn').checked) { layer.classList.add('hidden'); return; }
    layer.classList.remove('hidden');
    const { A } = stageMetrics();
    const s = SAFE[el('safePlatform').value] || SAFE.tiktok;
    layer.innerHTML = `
      <div class="safe-band top" style="height:${(s.top / A.H) * 100}%"><em>${esc(el('safePlatform').selectedOptions[0].textContent)} UI</em></div>
      <div class="safe-band bottom" style="height:${(s.bottom / A.H) * 100}%"></div>
      <div class="safe-band right" style="width:${(s.right / A.W) * 100}%"></div>`;
  }

  function bindDrag() {
    const wrap = el('cropWrap');
    const box = el('cropBox');
    const handle = box.querySelector('.crop-handle');
    let mode = null;
    let start = null;

    const toPx = (ev) => {
      const r = wrap.getBoundingClientRect();
      return { x: ((ev.clientX - r.left) / r.width) * srcInfo.width, y: ((ev.clientY - r.top) / r.height) * srcInfo.height };
    };

    box.addEventListener('pointerdown', (e) => {
      if (!srcInfo || e.target === handle) return;
      mode = 'move';
      start = { p: toPx(e), c: { ...crop } };
      try { box.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
    });

    handle.addEventListener('pointerdown', (e) => {
      if (!srcInfo) return;
      mode = 'resize';
      start = { p: toPx(e), c: { ...crop } };
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      e.stopPropagation();
    });

    wrap.addEventListener('pointermove', (e) => {
      if (!mode || !srcInfo) return;
      const p = toPx(e);
      const dx = p.x - start.p.x;
      const dy = p.y - start.p.y;
      if (mode === 'move') {
        crop.x = clamp(start.c.x + dx, 0, srcInfo.width - crop.w);
        crop.y = clamp(start.c.y + dy, 0, srcInfo.height - crop.h);
      } else {
        crop.w = clamp(start.c.w + dx, 40, srcInfo.width - crop.x);
        crop.h = clamp(start.c.h + dy, 40, srcInfo.height - crop.y);
      }
      syncCrop();
    });

    const stop = () => { mode = null; };
    wrap.addEventListener('pointerup', stop);
    wrap.addEventListener('pointercancel', stop);
  }

  async function refreshSources() {
    try {
      const d = await api('/api/clips');
      const sel = el('shortSource');
      const cur = sel.value;
      const vids = (d.clips || []).filter((c) => ['mp4', 'mkv', 'mov', 'webm', 'm4v', 'ts'].includes((c.format || '').toLowerCase()));
      sel.innerHTML = '<option value="">— choose a clip —</option>' +
        vids.map((c) => `<option value="${esc(clipsDir + '\\' + c.file)}">${esc(c.name)}</option>`).join('');
      if (cur) sel.value = cur;
    } catch (_) {}
  }

  async function loadSourceFile(path, title) {
    if (!path) return;
    el('shortInfo').textContent = 'Loading source…';
    try {
      const t = parseTime(el('shortStart').value) || 0;
      const d = await api('/api/shorts/frame', { method: 'POST', body: { path, time: t } });
      srcInfo = d.info;
      srcPath = path;
      el('cropVideo').src = '/api/fs/video?path=' + encodeURIComponent(path);
      try { el('cropVideo').load(); } catch (_) {}
      el('cropVideo').currentTime = Math.min(1, Math.max(0, (d.info.duration || 2) / 2));
      const saved = window.__cfLastCrop;
      crop = saved || {
        x: Math.round(srcInfo.width * 0.015),
        y: Math.round(srcInfo.height * 0.36),
        w: Math.round(srcInfo.width * 0.23),
        h: Math.round(srcInfo.height * 0.31),
      };
      syncCrop();
      if (title) el('shortTitle').value = title;
      const name = path.split('\\').pop();
      el('shortInfo').textContent = `${name} · ${srcInfo.width}×${srcInfo.height} · ${fmt(srcInfo.duration, true)}`;
      previewReady = false;
      el('previewImg').classList.add('hidden');
      el('previewPh').classList.remove('hidden');
      el('previewPh').textContent = 'Rendering preview…';
      updateOverlays();
      previewShort();
    } catch (e) {
      el('shortInfo').textContent = 'Could not read that file.';
      toast('Could not load source', e.message, 'err', 6000);
    }
  }

  async function previewShort() {
    if (!srcPath) { toast('Load a source first', 'Pick a clip or paste a file path', 'warn'); return; }
    const pv = el('previewVideo');
    pv.pause();
    pv.classList.add('hidden');
    el('previewPh').classList.remove('hidden');
    el('previewPh').textContent = 'Rendering preview…';
    el('previewImg').classList.add('hidden');
    try {
      const d = await api('/api/shorts/preview', {
        method: 'POST',
        body: {
          source: srcPath,
          start: parseTime(el('shortStart').value) || 0,
          duration: 5,
          facecam: crop,
          aspect: el('shortAspect').value,
          layout: layoutCfg(),
          watermark: {},
          caption: null,
        },
      });
      el('previewImg').src = d.image;
      el('previewImg').classList.remove('hidden');
      el('previewPh').classList.add('hidden');
      previewReady = true;
      updateOverlays();
      renderSafeZones();
    } catch (e) {
      el('previewPh').textContent = 'Preview failed — ' + e.message;
      toast('Preview failed', e.message, 'err', 7000);
    }
  }

  function showResult(j) {
    el('shortResult').classList.remove('hidden');
    const file = j.file;
    el('shortVideo').src = '/media/' + encodeURIComponent(file);
    el('shortDownload').href = '/download/' + encodeURIComponent(file);
    el('shortDownload').setAttribute('download', file);

    const score = j.meta && j.meta.score != null ? j.meta.score : '—';
    const ring = el('scoreRing');
    ring.textContent = score;
    ring.className = 'score-ring ' + (score >= 75 ? 'hot' : score >= 60 ? 'good' : score >= 40 ? 'avg' : 'low');
    const b = (j.meta && j.meta.breakdown) || {};
    el('scoreBreak').innerHTML = `<div class="score-lines">
      <span>Audio energy <b>${b.audio_energy ?? '—'}</b></span>
      <span>Cuts / min <b>${b.cuts_per_min ?? '—'}</b></span>
      <span>Pacing <b>${b.pacing ?? '—'}</b></span>
      <span>Length fit <b>${b.length_fit ?? '—'}</b></span>
      <span>Facecam <b>${b.facecam ? 'yes' : 'no'}</b></span>
    </div>`;
    el('titleList').innerHTML = ((j.meta && j.meta.titles) || []).map((t) => `<li>${esc(t)}</li>`).join('');
    const h = (j.meta && j.meta.hashtags) || {};
    el('hashList').innerHTML = ['youtube', 'instagram', 'facebook', 'tiktok']
      .map((k) => `<div class="hash-row"><b>${k}</b><span>${esc(h[k] || '')}</span></div>`).join('');

    el('shortResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
    el('renderShort').disabled = false;
  }

  function poll(id) {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        const j = await api('/api/shorts/' + id);
        el('shortBar').style.width = (j.progress || 0) + '%';
        el('shortStage').textContent =
          j.status === 'analyzing' ? 'Scoring and writing captions…' :
          j.status === 'done' ? 'Done' :
          j.status === 'error' ? 'Failed' :
          `Rendering ${j.progress || 0}%`;
        if (j.status === 'done') {
          clearInterval(pollTimer);
          showResult(j);
          toast('Short ready', j.file, 'ok', 4000);
          refreshSources();
        }
        if (j.status === 'error') {
          clearInterval(pollTimer);
          el('renderShort').disabled = false;
          toast('Render failed', j.error || '', 'err', 8000);
        }
      } catch (_) {}
    }, 1200);
  }

  async function renderShort() {
    if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
    const dur = parseTime(el('shortDuration').value) || 20;
    if (dur < 3 || dur > 180) { toast('Duration out of range', 'Use 3 seconds to 3 minutes', 'warn'); return; }
    el('renderShort').disabled = true;
    el('shortProgress').classList.remove('hidden');
    el('shortBar').style.width = '0%';
    el('shortStage').textContent = 'Starting…';
    try {
      const clean = el('cleanExport').checked;
      const musicPath = el('musicPath').value.trim();
      const j = await api('/api/shorts/render', {
        method: 'POST',
        body: {
          source: srcPath,
          start: parseTime(el('shortStart').value) || 0,
          duration: dur,
          facecam: crop,
          aspect: el('shortAspect').value,
          layout: layoutCfg(),
          watermark: clean ? {} : wm(),
          caption: clean || captionsOff() ? null : cap(),
          endCard: el('ecOn').checked ? {
            enabled: true,
            text: el('ecText').value.trim() || 'Follow for more',
            seconds: +el('ecSec').value || 3,
            bgColor: '#000000',
            textColor: '#ffffff',
          } : null,
          music: musicPath ? {
            path: musicPath,
            volume: (+el('musVol').value || 18) / 100,
            duck: el('musDuck').checked,
          } : null,
          title: el('shortTitle').value.trim() || 'Short',
          sourceName: srcPath.split('\\').pop(),
        },
      });
      poll(j.id);
    } catch (e) {
      el('renderShort').disabled = false;
      el('shortStage').textContent = 'Failed';
      toast('Could not start render', e.message, 'err', 7000);
    }
  }

  async function autoCaption() {
    if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
    const btn = el('autoCaption');
    btn.disabled = true;
    btn.textContent = 'Transcribing…';
    el('transcriptWrap').classList.remove('hidden');
    el('transcriptInfo').textContent = 'Starting… first run downloads the model';
    el('transcriptText').value = '';
    const trStart = parseTime(el('shortStart').value) || 0;
    lastTranscriptStart = trStart;
    try {
      const d = await api('/api/shorts/transcribe', {
        method: 'POST',
        body: {
          source: srcPath,
          start: trStart,
          duration: Math.min(parseTime(el('shortDuration').value) || 60, 120),
          model: el('trModel').value || 'small',
        },
      });
      pollTranscribe(d.id);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Auto captions';
      el('transcriptInfo').textContent = 'Failed: ' + e.message;
      toast('Transcription failed', e.message, 'err', 8000);
    }
  }

  function pollTranscribe(id) {
    clearInterval(transcribeTimer);
    const btn = el('autoCaption');
    transcribeTimer = setInterval(async () => {
      try {
        const j = await api('/api/shorts/transcribe/' + id);
        if (j.status === 'running') {
          el('transcriptInfo').textContent = 'Transcribing… (first run downloads the model)';
          return;
        }
        clearInterval(transcribeTimer);
        btn.disabled = false;
        btn.textContent = 'Auto captions';
        if (j.status === 'error') {
          el('transcriptInfo').textContent = 'Failed';
          el('transcriptText').value = j.error || '';
          toast('Transcription failed', j.error || '', 'err', 9000);
          return;
        }
        const r = j.result || {};
        lastTranscript = r;
        el('transcriptInfo').textContent = `${r.language || '?'} · ${r.word_count || 0} words · ${r.model || 'model'} | from ${fmt(lastTranscriptStart || 0)}`;
        el('transcriptText').value = r.text || '';
        el('capText').value = r.text || r.suggested_caption || el('capText').value;
        if (r.words && r.words.length) el('capChunk').checked = true;
        updateOverlays();
        toast('Transcript ready', `${r.word_count || 0} words`, 'ok', 4000);
      } catch (_) {}
    }, 2000);
  }

  function applyTranscriptEdit() {
    if (!lastTranscript || !Array.isArray(lastTranscript.words)) {
      toast('Run Auto captions first', 'There is no transcript to edit', 'warn');
      return;
    }
    const find = el('trFind').value.trim();
    if (!find) { toast('Type a word to find', '', 'warn'); return; }
    const repl = el('trReplace').value.trim();
    if (!lastTranscriptOriginal) lastTranscriptOriginal = JSON.parse(JSON.stringify(lastTranscript));
    const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/gi, '');
    const target = norm(find);
    let changed = 0;
    const out = [];
    for (const w of lastTranscript.words) {
      if (norm(w.word) === target) {
        changed++;
        if (repl) out.push({ ...w, word: repl });
      } else {
        out.push(w);
      }
    }
    lastTranscript.words = out;
    lastTranscript.text = out.map((w) => String(w.word).trim()).join(' ').replace(/\s+([?.!,])/g, '$1');
    lastTranscript.word_count = out.length;
    refreshTranscriptView();
    toast('Transcript updated', `${changed} word(s) ${repl ? 'replaced' : 'removed'}`, 'ok', 3000);
  }

  function undoTranscriptEdit() {
    if (!lastTranscriptOriginal) { toast('Nothing to undo', '', 'warn', 2000); return; }
    lastTranscript = JSON.parse(JSON.stringify(lastTranscriptOriginal));
    lastTranscriptOriginal = null;
    refreshTranscriptView();
    toast('Transcript restored', '', 'ok', 2000);
  }

  function refreshTranscriptView() {
    if (!lastTranscript) return;
    el('transcriptText').value = lastTranscript.text || '';
    if (el('capChunk').checked) el('capText').value = lastTranscript.text || '';
    updateOverlays();
  }

  async function playPreview() {
    if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
    const clean = el('cleanExport').checked;
    const musicPath = el('musicPath').value.trim();
    const btn = el('playPreview');
    btn.disabled = true;
    btn.textContent = 'Rendering…';
    try {
      const j = await api('/api/shorts/draft', {
        method: 'POST',
        body: {
          source: srcPath,
          start: parseTime(el('shortStart').value) || 0,
          duration: Math.min(30, parseTime(el('shortDuration').value) || 20),
          facecam: crop,
          aspect: el('shortAspect').value,
          layout: layoutCfg(),
          watermark: clean ? {} : wm(),
          caption: clean || captionsOff() ? null : cap(),
          endCard: el('ecOn').checked ? {
            enabled: true,
            text: el('ecText').value.trim() || 'Follow for more',
            seconds: +el('ecSec').value || 3,
            bgColor: '#000000',
            textColor: '#ffffff',
          } : null,
          music: musicPath ? { path: musicPath, volume: (+el('musVol').value || 18) / 100, duck: el('musDuck').checked } : null,
          title: el('shortTitle').value.trim() || 'Short',
        },
      });
      clearInterval(draftTimer);
      draftTimer = setInterval(async () => {
        try {
          const s = await api('/api/shorts/' + j.id);
          btn.textContent = s.status === 'done' ? 'Play' : `Rendering ${s.progress || 0}%`;
          if (s.status === 'done') {
            clearInterval(draftTimer);
            btn.disabled = false;
            btn.textContent = 'Play';
            const v = el('previewVideo');
            v.src = '/api/shorts/draft/' + j.id;
            v.classList.remove('hidden');
            el('previewImg').classList.add('hidden');
            el('previewPh').classList.add('hidden');
            v.play().catch(() => {});
          }
          if (s.status === 'error') {
            clearInterval(draftTimer);
            btn.disabled = false;
            btn.textContent = 'Play';
            toast('Draft failed', s.error || '', 'err', 8000);
          }
        } catch (_) {}
      }, 1200);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Play';
      toast('Draft failed', e.message, 'err', 7000);
    }
  }

  async function findMoments() {
    if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
    const btn = el('findMoments');
    btn.disabled = true;
    btn.textContent = 'Scanning…';
    el('moments').classList.remove('hidden');
    el('moments').innerHTML = '<div class="moments-head">Scanning scene changes…</div>';
    try {
      const j = await api('/api/shorts/moments', {
        method: 'POST',
        body: {
          source: srcPath,
          clipLength: parseTime(el('momLen').value) || 25,
          count: +el('momCount').value || 5,
        },
      });
      const timer = setInterval(async () => {
        try {
          const s = await api('/api/shorts/moments/' + j.id);
          if (s.status === 'running') return;
          clearInterval(timer);
          btn.disabled = false;
          btn.textContent = 'Scan source';
          if (s.status === 'error') {
            el('moments').innerHTML = `<div class="moments-head">Scan failed: ${esc(s.error || '')}</div>`;
            toast('Scan failed', s.error || '', 'err', 7000);
            return;
          }
          renderMoments(s.result);
        } catch (_) {}
      }, 2000);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Scan source';
      toast('Scan failed', e.message, 'err', 7000);
    }
  }

  function renderMoments(r) {
    const box = el('moments');
    box.classList.remove('hidden');
    if (!r || !r.moments || !r.moments.length) {
      box.innerHTML = '<div class="moments-head">No moments found — the source may be static.</div>';
      return;
    }
    box.innerHTML = `<div class="moments-head">${r.totalCuts} scene changes over ${fmt(r.duration, true)} · ${r.moments.length} moments</div>` +
      r.moments.map((m) => `<button class="moment" data-start="${m.start}" data-dur="${m.duration}">
        <span class="m-score ${m.score >= 70 ? 'hot' : m.score >= 45 ? 'mid' : 'low'}">${m.score}</span>
        <span class="m-time">${fmt(m.start, true)}</span>
        <span class="m-reason">${esc(m.reason)}</span>
      </button>`).join('');

    box.querySelectorAll('.moment').forEach((b) => b.addEventListener('click', () => {
      const st = +b.dataset.start;
      const du = +b.dataset.dur;
      el('shortStart').value = fmt(st);
      el('shortDuration').value = fmt(du);
      const v = el('cropVideo');
      if (v && v.src) v.currentTime = st;
      previewShort();
      toast('Moment loaded', fmt(st, true), 'ok', 2000);
    }));
  }

  let vState = { path: null, parent: null };

  function vq(label, p) {
    const b = document.createElement('button');
    b.className = 'dir-chip';
    b.textContent = label;
    b.addEventListener('click', () => loadVBrowse(p));
    return b;
  }

  async function openVideoPicker() {
    el('videoModal').classList.remove('hidden');
    await loadVBrowse(el('shortPath').value.trim() || '');
  }

  async function loadVBrowse(p) {
    try {
      const d = await api('/api/fs/browse' + (p ? '?path=' + encodeURIComponent(p) : ''));
      vState = d;
      el('vPath').textContent = d.path || 'This PC';
      const quick = el('vQuick');
      quick.innerHTML = '';
      if (d.path) quick.appendChild(vq('This PC', ''));
      (d.drives || []).forEach((x) => quick.appendChild(vq(x, x)));
      (d.shortcuts || []).forEach((s) => quick.appendChild(vq(s.name, s.path)));

      const list = el('vList');
      list.innerHTML = '';
      if (d.error) {
        list.innerHTML = `<div class="dir-empty">${esc(d.error)}</div>`;
        return;
      }
      (d.dirs || []).forEach((x) => {
        const row = document.createElement('div');
        row.className = 'dir-item';
        row.innerHTML = `<span class="ic">â–¸</span><span>${esc(x.name)}</span>`;
        row.addEventListener('click', () => loadVBrowse(x.path));
        list.appendChild(row);
      });
      (d.files || []).forEach((f) => {
        const row = document.createElement('div');
        row.className = 'dir-item file';
        row.innerHTML = `<span class="ic">â–¶</span><span>${esc(f.name)}</span><span class="f-size">${humanSize(f.size)}</span>`;
        row.addEventListener('click', () => {
          el('shortPath').value = f.path;
          el('videoModal').classList.add('hidden');
          loadSourceFile(f.path, f.name.replace(/\.[^.]+$/, ''));
        });
        list.appendChild(row);
      });
      if (!(d.dirs || []).length && !(d.files || []).length) {
        list.innerHTML = '<div class="dir-empty">No folders or videos here.</div>';
      }
    } catch (e) {
      toast('Could not browse', e.message, 'err');
    }
  }

  async function detectFaces() {
    if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
    const btn = el('detectFaces');
    btn.disabled = true;
    btn.textContent = 'Detecting…';
    el('faceRegions').classList.remove('hidden');
    el('faceRegions').innerHTML = '<div class="moments-head">Scanning for faces…</div>';
    try {
      const j = await api('/api/shorts/faces', { method: 'POST', body: { source: srcPath, samples: 24 } });
      const timer = setInterval(async () => {
        try {
          const s = await api('/api/shorts/faces/' + j.id);
          if (s.status === 'running') return;
          clearInterval(timer);
          btn.disabled = false;
          btn.textContent = 'Detect facecam';
          if (s.status === 'error') {
            el('faceRegions').innerHTML = `<div class="moments-head">Detection failed: ${esc(s.error || '')}</div>`;
            toast('Detection failed', s.error || '', 'err', 7000);
            return;
          }
          renderFaceRegions(s.result);
        } catch (_) {}
      }, 1500);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Detect facecam';
      toast('Detection failed', e.message, 'err', 7000);
    }
  }

  function renderFaceRegions(r) {
    const box = el('faceRegions');
    if (!r || !r.regions || !r.regions.length) {
      box.innerHTML = '<div class="moments-head">No face found — draw the box manually.</div>';
      return;
    }
    el('faceInfo').textContent = `${r.regions.length} candidate${r.regions.length > 1 ? 's' : ''} in ${r.sampled} frames`;
    box.innerHTML = `<div class="moments-head">Click a candidate to apply it</div>` +
      r.regions.map((g) => `<button class="moment" data-x="${g.x}" data-y="${g.y}" data-w="${g.w}" data-h="${g.h}" data-t="${g.previewTime}" data-hits="${g.hits}">
        <span class="m-score ${g.hits >= 8 ? 'hot' : g.hits >= 4 ? 'mid' : 'low'}">${g.hits}</span>
        <span class="m-time">${fmt(g.start, true)}</span>
        <span class="m-reason">${g.w}×${g.h} at ${g.x},${g.y}</span>
      </button>`).join('');

    box.querySelectorAll('.moment').forEach((b) => b.addEventListener('click', () => {
      if (!srcInfo) return;
      const gx = +b.dataset.x;
      const gy = +b.dataset.y;
      const gw = +b.dataset.w;
      const gh = +b.dataset.h;
      const gt = +b.dataset.t;
      const padX = gw * 0.9;
      const padY = gh * 0.75;
      crop = {
        x: clamp(gx - padX, 0, Math.max(0, srcInfo.width - 40)),
        y: clamp(gy - padY, 0, Math.max(0, srcInfo.height - 40)),
        w: 0,
        h: 0,
      };
      crop.w = clamp(gw + padX * 2, 40, srcInfo.width - crop.x);
      crop.h = clamp(gh + padY * 2, 40, srcInfo.height - crop.y);
      syncCrop();
      const v = el('cropVideo');
      if (v && v.src) v.currentTime = gt;
      previewShort();
      toast('Facecam applied', `${Math.round(crop.w)}×${Math.round(crop.h)}`, 'ok', 2500);
    }));
  }

  function layoutCfg() {
    return {
      mode: el('layoutMode').value,
      faceDest: { x: +el('lfX').value, y: +el('lfY').value, w: +el('lfW').value, h: +el('lfH').value },
      gameDest: { x: +el('lgX').value, y: +el('lgY').value, w: +el('lgW').value, h: +el('lgH').value },
    };
  }

  const LAYOUT_PRESETS = {
    top: { mode: 'stack', f: [4, 2, 92, 29], g: [0, 31, 100, 69] },
    bottom: { mode: 'stack', f: [4, 69, 92, 29], g: [0, 0, 100, 69] },
    left: { mode: 'pip', f: [0, 0, 32, 100], g: [32, 0, 68, 100] },
    right: { mode: 'pip', f: [68, 0, 32, 100], g: [0, 0, 68, 100] },
    pip: { mode: 'pip', f: [6, 68, 34, 22], g: [0, 0, 100, 100] },
    gameplay: { mode: 'gameplay', f: [4, 2, 92, 29], g: [0, 0, 100, 100] },
  };

  function applyLayoutPreset(name) {
    const p = LAYOUT_PRESETS[name];
    if (!p) return;
    el('layoutMode').value = p.mode;
    el('lfX').value = p.f[0];
    el('lfY').value = p.f[1];
    el('lfW').value = p.f[2];
    el('lfH').value = p.f[3];
    el('lgX').value = p.g[0];
    el('lgY').value = p.g[1];
    el('lgW').value = p.g[2];
    el('lgH').value = p.g[3];
    $$('#view-shorts [data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));
    if (previewReady) previewShort();
  }

  function updateLabels() {
    el('wmOpacityVal').textContent = el('wmOpacity').value + '%';
    el('wmSizeVal').textContent = el('wmSize').value;
    el('wmWidthVal').textContent = el('wmWidth').value;
    el('capSizeVal').textContent = el('capSize').value;
    el('capStrokeVal').textContent = el('capStroke').value;
    el('capBoxOpVal').textContent = el('capBoxOp').value + '%';
    el('capShadowVal').textContent = el('capShadow').value;
    el('capShadowOpVal').textContent = el('capShadowOp').value + '%';
    el('capShXVal').textContent = el('capShX').value;
    el('capShYVal').textContent = el('capShY').value;
    el('wmXVal').textContent = el('wmX').value + '%';
    el('wmYVal').textContent = el('wmY').value + '%';
    el('wmZVal').textContent = el('wmZ').value + '%';
    el('capXVal').textContent = el('capX').value + '%';
    el('capYVal').textContent = el('capY').value + '%';
    el('capZVal').textContent = el('capZ').value + '%';
    el('ecSecVal').textContent = el('ecSec').value;
    el('musVolVal').textContent = el('musVol').value + '%';
  }

  function applyPreset() {
    const p = PRESETS[el('capStyle').value] || PRESETS.clean;
    el('capColor').value = p.color;
    el('capStrokeColor').value = p.strokeColor;
    el('capStroke').value = p.stroke;
    el('capShadow').value = p.shadow;
    el('capBoxOn').checked = p.boxOn;
    el('capBox').value = p.box;
    el('capBoxOp').value = p.boxOp;
    updateLabels();
    updateOverlays();
  }

  async function saveDefaults() {
    try {
      await api('/api/config', {
        method: 'POST',
        body: { shorts: { aspect: el('shortAspect').value,
          layout: layoutCfg(), watermark: wm(), caption: captionsOff() ? null : cap() } },
      });
      toast('Defaults saved', 'Watermark and caption will be reused', 'ok', 3000);
    } catch (e) {
      toast('Could not save', e.message, 'err');
    }
  }

  function bind() {
    el('shortSource').addEventListener('change', (e) => {
      const opt = e.target.selectedOptions[0];
      if (!e.target.value) return;
      loadSourceFile(e.target.value, opt ? opt.textContent.replace(/\.[^.]+$/, '') : '');
    });
    el('shortLoad').addEventListener('click', () => loadSourceFile(el('shortPath').value.trim()));
    el('shortBrowse').addEventListener('click', openVideoPicker);
    el('vUp').addEventListener('click', () => { if (vState.path) loadVBrowse(vState.parent || ''); });
    $$('#videoModal [data-vclose]').forEach((x) => x.addEventListener('click', () => el('videoModal').classList.add('hidden')));
    el('shortPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSourceFile(el('shortPath').value.trim()); });
    el('shortPreviewBtn').addEventListener('click', previewShort);
    el('playPreview').addEventListener('click', playPreview);
    el('findMoments').addEventListener('click', findMoments);
    el('detectFaces').addEventListener('click', detectFaces);
    $$('#view-shorts [data-preset]').forEach((b) => b.addEventListener('click', () => applyLayoutPreset(b.dataset.preset)));
    el('layoutMode').addEventListener('change', () => {
      const m = el('layoutMode').value;
      applyLayoutPreset(m === 'gameplay' ? 'gameplay' : m === 'pip' ? 'pip' : 'top');
    });
    el('renderShort').addEventListener('click', renderShort);
    el('saveWatermark').addEventListener('click', saveDefaults);
    el('shortRefresh').addEventListener('click', refreshSources);
    el('shortAgain').addEventListener('click', () => {
      el('shortResult').classList.add('hidden');
      el('shortVideo').pause();
      el('shortVideo').removeAttribute('src');
    });
    el('clearCaption').addEventListener('click', () => { el('capText').value = ''; updateOverlays(); });
    el('autoCaption').addEventListener('click', autoCaption);
    el('trApply').addEventListener('click', applyTranscriptEdit);
    el('trUndo').addEventListener('click', undoTranscriptEdit);
    el('useHook').addEventListener('click', () => {
      if (!lastTranscript || !lastTranscript.suggested_caption) return;
      el('capText').value = lastTranscript.suggested_caption.toUpperCase();
      updateOverlays();
    });
    el('saveCover').addEventListener('click', async () => {
      if (!srcPath) { toast('Load a source first', '', 'warn'); return; }
      const btn = el('saveCover');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        const d = await api('/api/shorts/cover', { method: 'POST', body: { source: srcPath, time: parseTime(el('shortStart').value) || 0 } });
        toast('Cover frame saved', d.file, 'ok', 5000);
        refreshSources();
      } catch (e) {
        toast('Could not save cover', e.message, 'err', 6000);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save frame at Start';
      }
    });
    el('cleanExport').addEventListener('change', updateOverlays);
    el('capStyle').addEventListener('change', applyPreset);
    el('safeOn').addEventListener('change', renderSafeZones);
    el('safePlatform').addEventListener('change', renderSafeZones);
    el('shortAspect').addEventListener('change', applyStageAspect);

    ['wmOpacity', 'wmSize', 'wmWidth', 'wmText', 'wmColor', 'wmFont', 'wmFontFile', 'wmPos', 'wmX', 'wmY', 'wmZ'].forEach((id) => {
      el(id).addEventListener('input', () => { updateLabels(); updateOverlays(); });
      el(id).addEventListener('change', () => { updateLabels(); updateOverlays(); });
    });

    ['capText', 'capColor', 'capHighlight', 'capStrokeColor', 'capStroke', 'capShadow', 'capShadowOn', 'capShadowColor', 'capShadowOp', 'capShX', 'capShY', 'capSize', 'capWrap', 'capUpper', 'capBoxOn', 'capBox', 'capBoxOp', 'capPos', 'capFont', 'capFontFile', 'capX', 'capY', 'capZ', 'capChunk', 'capPerChunk', 'capSkip'].forEach((id) => {
      el(id).addEventListener('input', () => { updateLabels(); updateOverlays(); });
      el(id).addEventListener('change', () => { updateLabels(); updateOverlays(); });
    });
    ['ecSec', 'musVol'].forEach((id) => {
      el(id).addEventListener('input', updateLabels);
      el(id).addEventListener('change', updateLabels);
    });

    ['fcX', 'fcY', 'fcW', 'fcH'].forEach((id) => {
      el(id).addEventListener('change', () => {
        if (!srcInfo) return;
        crop = { x: +el('fcX').value || 0, y: +el('fcY').value || 0, w: +el('fcW').value || 100, h: +el('fcH').value || 100 };
        syncCrop();
      });
    });

    el('shortStart').addEventListener('change', () => {
      const v = parseTime(el('shortStart').value);
      if (v != null) el('shortStart').value = fmt(v);
    });
    el('shortDuration').addEventListener('change', () => {
      const v = parseTime(el('shortDuration').value);
      if (v != null) el('shortDuration').value = fmt(v);
    });

    window.addEventListener('resize', () => { updateOverlays(); renderSafeZones(); });
    bindDrag();
  }

  async function initShorts() {
    if (!inited) {
      bind();
      inited = true;
      try {
        const cfg = await api('/api/config');
        clipsDir = (cfg.paths && cfg.paths.clips) || '';
        const s = cfg.shorts || {};
        if (s.aspect) el('shortAspect').value = s.aspect;
        if (s.watermark) {
          const w = s.watermark;
          el('wmText').value = w.text || '';
          el('wmImage').value = w.image || '';
          if (w.position) el('wmPos').value = w.position;
          if (w.color) el('wmColor').value = w.color;
          if (w.font) el('wmFont').value = w.font;
          if (w.fontFile) el('wmFontFile').value = w.fontFile;
          el('wmOpacity').value = Math.round((w.opacity || 0.7) * 100);
          el('wmSize').value = w.size || 42;
          el('wmWidth').value = w.width || 180;
        }
        if (s.caption) {
          const c = s.caption;
          el('capText').value = c.text || '';
          if (c.style) el('capStyle').value = c.style;
          if (c.position) el('capPos').value = c.position;
          if (c.color) el('capColor').value = c.color;
          if (c.strokeColor) el('capStrokeColor').value = c.strokeColor;
          if (c.stroke != null) el('capStroke').value = c.stroke;
          if (c.size) el('capSize').value = c.size;
          if (c.wrap) el('capWrap').value = c.wrap;
          if (c.uppercase != null) el('capUpper').checked = c.uppercase;
          if (c.boxColor) { el('capBoxOn').checked = true; el('capBox').value = c.boxColor; }
          if (c.boxOpacity != null) el('capBoxOp').value = Math.round(c.boxOpacity * 100);
          if (c.font) el('capFont').value = c.font;
          if (c.fontFile) el('capFontFile').value = c.fontFile;
        }
        updateLabels();
        applyStageAspect();
      } catch (_) {}
    }
    updateLabels();
    applyStageAspect();
    await refreshSources();
  }

  window.initShorts = initShorts;
  window.shortsFromFile = async (file) => {
    setView('shorts');
    await initShorts();
    const p = clipsDir + '\\' + file;
    el('shortPath').value = p;
    await loadSourceFile(p, file.replace(/\.[^.]+$/, ''));
  };
})();





